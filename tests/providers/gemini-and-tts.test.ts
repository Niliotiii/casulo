import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { GeminiProvider, zodToJsonSchema } from '../../src/providers/gemini.js';
import { GeminiTtsProvider, wrapPcmAsWav } from '../../src/providers/tts.js';

describe('GeminiProvider', () => {
  it('extracts grounding chunks as fallback URLs in researchWithSearch', async () => {
    const mockClient = {
      models: {
        generateContent: vi.fn().mockResolvedValue({
          text: '```json\n{"facts":[{"claim":"Fato A","numbersOrDates":"2024"}],"summary":"Resumo"}\n```',
          candidates: [
            {
              groundingMetadata: {
                groundingChunks: [
                  { web: { title: 'Fonte Oficial', uri: 'https://example.com/a' } },
                ],
              },
            },
          ],
        }),
      },
    };

    const provider = new GeminiProvider('test-key', { client: mockClient as never });
    const dossier = await provider.researchWithSearch({
      topic: 'Ouro digital',
      category: 'financas',
    });

    expect(dossier.topic).toBe('Ouro digital');
    expect(dossier.facts).toHaveLength(1);
    expect(dossier.facts[0]).toMatchObject({
      claim: 'Fato A',
      numbersOrDates: '2024',
      sourceTitle: 'Fonte Oficial',
      sourceUrl: 'https://example.com/a',
    });
  });

  it('extracts structured JSON in a second step when grounded search returns natural prose', async () => {
    const generateContent = vi
      .fn()
      .mockResolvedValueOnce({
        text: 'Em 2008, três grandes bancos da Islândia faliram e 25 banqueiros foram condenados.',
        candidates: [
          {
            groundingMetadata: {
              groundingChunks: [
                { web: { title: 'Financial Times', uri: 'https://ig.ft.com/iceland' } },
              ],
            },
          },
        ],
      })
      .mockResolvedValueOnce({
        text: JSON.stringify({
          topic: 'Crise bancária da Islândia 2008',
          facts: [
            {
              claim: '25 banqueiros foram condenados à prisão.',
              numbersOrDates: '2008; 25 banqueiros',
              sourceTitle: 'Financial Times',
              sourceUrl: 'https://ig.ft.com/iceland',
            },
          ],
          summary: 'A Islândia deixou os bancos falirem e processou executivos.',
          caveats: [],
        }),
      });

    const provider = new GeminiProvider('test-key', {
      client: { models: { generateContent } } as never,
    });
    const dossier = await provider.researchWithSearch({
      topic: 'Crise bancária da Islândia 2008',
      category: 'financas',
    });

    expect(generateContent).toHaveBeenCalledTimes(2);
    expect(dossier.facts).toHaveLength(1);
    expect(dossier.facts[0]?.sourceUrl).toBe('https://ig.ft.com/iceland');
  });

  it('converts Zod schemas into JSON Schema and passes responseJsonSchema to Gemini', async () => {
    const schema = z.object({
      narrationText: z.string().min(1),
      estimatedSeconds: z.number().positive(),
      scenes: z
        .array(
          z.object({
            index: z.number().int().positive(),
            durationSec: z.number().positive(),
            cameraMotion: z.enum(['zoom_in', 'pan_left']),
            overlayEmphasis: z.string().optional(),
          }),
        )
        .min(5)
        .max(7),
    });

    const jsonSchema = zodToJsonSchema(schema);
    expect(jsonSchema).toMatchObject({
      type: 'object',
      required: ['narrationText', 'estimatedSeconds', 'scenes'],
      properties: {
        narrationText: { type: 'string' },
        estimatedSeconds: { type: 'number' },
        scenes: {
          type: 'array',
          items: {
            type: 'object',
            required: ['index', 'durationSec', 'cameraMotion'],
            properties: {
              index: { type: 'integer' },
              durationSec: { type: 'number' },
              cameraMotion: { type: 'string', enum: ['zoom_in', 'pan_left'] },
              overlayEmphasis: { type: 'string' },
            },
          },
        },
      },
    });
    expect((jsonSchema.properties as Record<string, Record<string, unknown>>).scenes).not.toHaveProperty('minItems');
    expect((jsonSchema.properties as Record<string, Record<string, unknown>>).scenes).not.toHaveProperty('maxItems');

    const generateContent = vi.fn().mockResolvedValue({
      text: JSON.stringify({
        narrationText: 'Teste',
        estimatedSeconds: 30,
        scenes: Array.from({ length: 5 }, (_, i) => ({
          index: i + 1,
          durationSec: 6,
          cameraMotion: 'zoom_in',
        })),
      }),
    });
    const provider = new GeminiProvider('test-key', {
      client: { models: { generateContent } } as never,
    });
    await provider.generateStructuredJson({ prompt: 'Gere roteiro', schema });
    expect(generateContent).toHaveBeenCalledWith(
      expect.objectContaining({
        config: expect.objectContaining({
          responseMimeType: 'application/json',
          responseJsonSchema: jsonSchema,
        }),
      }),
    );
  });

  it('rejects researchWithSearch when Google Search grounding returns no valid http(s) chunks and backfills invalid fact URLs', async () => {
    const emptyGroundingClient = {
      models: {
        generateContent: vi.fn().mockResolvedValue({
          text: '{"facts":[{"claim":"Fato","sourceUrl":"https://example.com/fake"}],"summary":"Resumo"}',
          candidates: [{ groundingMetadata: { groundingChunks: [] } }],
        }),
      },
    };
    const emptyProvider = new GeminiProvider('test-key', { client: emptyGroundingClient as never });
    await expect(
      emptyProvider.researchWithSearch({ topic: 'Tema sem busca', category: 'ciencia' }),
    ).rejects.toThrow(/grounding vazio/i);

    const invalidChunkClient = {
      models: {
        generateContent: vi.fn().mockResolvedValue({
          text: '{"facts":[{"claim":"Fato","sourceUrl":"javascript:alert(1)"}],"summary":"Resumo"}',
          candidates: [
            {
              groundingMetadata: {
                groundingChunks: [
                  { web: { title: 'Ruim', uri: 'ftp://example.com/x' } },
                ],
              },
            },
          ],
        }),
      },
    };
    const invalidChunkProvider = new GeminiProvider('test-key', {
      client: invalidChunkClient as never,
    });
    await expect(
      invalidChunkProvider.researchWithSearch({ topic: 'Tema inválido', category: 'ciencia' }),
    ).rejects.toThrow(/grounding vazio/i);

    const backfillClient = {
      models: {
        generateContent: vi.fn().mockResolvedValue({
          text: '{"facts":[{"claim":"Fato B","sourceUrl":"javascript:alert(1)"}],"summary":"Resumo"}',
          candidates: [
            {
              groundingMetadata: {
                groundingChunks: [
                  { web: { title: 'Fonte Válida', uri: 'https://verified.example/b' } },
                ],
              },
            },
          ],
        }),
      },
    };
    const backfillProvider = new GeminiProvider('test-key', { client: backfillClient as never });
    const dossier = await backfillProvider.researchWithSearch({
      topic: 'Tema backfill',
      category: 'ciencia',
    });
    expect(dossier.facts[0]).toMatchObject({
      sourceTitle: 'Fonte Válida',
      sourceUrl: 'https://verified.example/b',
    });
  });

  it('validates generateStructuredJson output with zod and returns 1K 9:16 image buffer', async () => {
    const pngBytes = Buffer.from('fake-png-bytes');
    const mockClient = {
      models: {
        generateContent: vi
          .fn()
          .mockResolvedValueOnce({ text: '{"ok":true,"count":3}' })
          .mockResolvedValueOnce({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      inlineData: {
                        mimeType: 'image/png',
                        data: pngBytes.toString('base64'),
                      },
                    },
                  ],
                },
              },
            ],
          })
          .mockResolvedValueOnce({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      inlineData: {
                        mimeType: 'image/png',
                        data: pngBytes.toString('base64'),
                      },
                    },
                  ],
                },
              },
            ],
          }),
      },
    };

    const provider = new GeminiProvider('test-key', { client: mockClient as never });
    const structured = await provider.generateStructuredJson({
      prompt: 'return json',
      schema: z.object({ ok: z.boolean(), count: z.number() }),
    });
    expect(structured).toEqual({ ok: true, count: 3 });

    const img = await provider.generateImage1k({ prompt: 'vertical scene' });
    expect(img.equals(pngBytes)).toBe(true);
    expect(mockClient.models.generateContent).toHaveBeenLastCalledWith(
      expect.objectContaining({
        model: 'gemini-2.5-flash-image',
        config: expect.objectContaining({
          imageConfig: { aspectRatio: '9:16', imageSize: '1K' },
        }),
      }),
    );

    const refBuf = Buffer.from('anchor-frame-1');
    const imgWithRef = await provider.generateImage1k({
      prompt: 'next scene zoomed in',
      referenceImages: [{ data: refBuf, mimeType: 'image/png' }],
    });
    expect(imgWithRef.equals(pngBytes)).toBe(true);
    expect(mockClient.models.generateContent).toHaveBeenLastCalledWith(
      expect.objectContaining({
        contents: [
          { inlineData: { mimeType: 'image/png', data: refBuf.toString('base64') } },
          { text: 'next scene zoomed in' },
        ],
      }),
    );
  });

  it('parses unfenced and prose-wrapped top-level JSON arrays in generateStructuredJson', async () => {
    const mockClient = {
      models: {
        generateContent: vi
          .fn()
          .mockResolvedValueOnce({ text: '[{"a":1},{"a":2}]' })
          .mockResolvedValueOnce({ text: 'Resultado:\n[{"a":3},{"a":4}]\nFim.' }),
      },
    };

    const provider = new GeminiProvider('test-key', { client: mockClient as never });
    const schema = z.array(z.object({ a: z.number() }));

    const unfenced = await provider.generateStructuredJson({ prompt: 'array 1', schema });
    expect(unfenced).toEqual([{ a: 1 }, { a: 2 }]);

    const proseWrapped = await provider.generateStructuredJson({ prompt: 'array 2', schema });
    expect(proseWrapped).toEqual([{ a: 3 }, { a: 4 }]);
  });
});

describe('GeminiTtsProvider', () => {
  it('wraps raw 24kHz mono 16-bit PCM into a valid RIFF/WAVE buffer', () => {
    const pcm = Buffer.alloc(4800); // 0.1s at 24kHz mono 16-bit
    const wav = wrapPcmAsWav(pcm);
    expect(wav.subarray(0, 4).toString('ascii')).toBe('RIFF');
    expect(wav.subarray(8, 12).toString('ascii')).toBe('WAVE');
    expect(wav.readUInt16LE(22)).toBe(1);
    expect(wav.readUInt32LE(24)).toBe(24000);
    expect(wav.readUInt16LE(34)).toBe(16);
    expect(wav.readUInt32LE(40)).toBe(4800);
    expect(wav.length).toBe(44 + 4800);
  });

  it('synthesizes audio, wraps PCM, and normalizes loudness via FFmpeg loudnorm', async () => {
    const pcm = Buffer.alloc(24000 * 2); // 1.0s silence
    const mockClient = {
      models: {
        generateContent: vi.fn().mockResolvedValue({
          candidates: [
            {
              content: {
                parts: [
                  {
                    inlineData: {
                      mimeType: 'audio/L16;rate=24000',
                      data: pcm.toString('base64'),
                    },
                  },
                ],
              },
            },
          ],
        }),
      },
    };

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'casulo-tts-'));
    const outPath = path.join(tmpDir, 'narration.wav');
    try {
      const tts = new GeminiTtsProvider('test-key', { client: mockClient as never });
      const res = await tts.synthesize({ text: 'Teste de voz', outputPath: outPath });
      expect(res.provider).toBe('gemini-tts');
      expect(res.voice).toBe('Puck');
      expect(res.durationSec).toBeGreaterThan(0.8);
      expect(fs.existsSync(outPath)).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
