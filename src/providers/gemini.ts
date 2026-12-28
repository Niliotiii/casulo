import { GoogleGenAI } from '@google/genai';
import { z } from 'zod';
import type { Category, FactItem, ResearchDossier } from '../types.js';
import { withRetry } from '../utils/retry.js';
import { isHttpUrl } from '../utils/url.js';

export interface GeminiProviderOptions {
  defaultLlmModel?: string;
  defaultImageModel?: string;
  client?: GoogleGenAI;
}

export interface ResearchWithSearchInput {
  topic: string;
  category?: Category;
  angle?: string;
  model?: string;
  prompt?: string;
}

export interface GenerateStructuredJsonInput<T> {
  prompt: string;
  schema: z.ZodType<T, z.ZodTypeDef, unknown>;
  systemInstruction?: string;
  model?: string;
  temperature?: number;
}

export interface GenerateImage1kInput {
  prompt: string;
  aspectRatio?: string;
  model?: string;
  referenceImages?: Array<{ data: Buffer; mimeType?: string }>;
}

const rawFactSchema = z.object({
  claim: z.string().min(1),
  numbersOrDates: z.string().optional(),
  sourceTitle: z.string().default(''),
  sourceUrl: z.string().default(''),
});

const rawResearchResponseSchema = z.object({
  topic: z.string().optional(),
  angle: z.string().optional(),
  facts: z.array(rawFactSchema).default([]),
  summary: z.string().default(''),
  caveats: z.array(z.string()).default([]),
});

type RawResearchResponse = z.infer<typeof rawResearchResponseSchema>;

function extractJsonText(rawText: string): string {
  const trimmed = rawText.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced && fenced[1]) {
    return fenced[1].trim();
  }
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      JSON.parse(trimmed);
      return trimmed;
    } catch {
      // Fall through to delimiter extraction in case trailing prose is present
    }
  }
  const firstBrace = trimmed.indexOf('{');
  const firstBracket = trimmed.indexOf('[');
  if (firstBracket !== -1 && (firstBrace === -1 || firstBracket < firstBrace)) {
    const lastBracket = trimmed.lastIndexOf(']');
    if (lastBracket > firstBracket) {
      return trimmed.slice(firstBracket, lastBracket + 1);
    }
  }
  if (firstBrace !== -1) {
    const lastBrace = trimmed.lastIndexOf('}');
    if (lastBrace > firstBrace) {
      return trimmed.slice(firstBrace, lastBrace + 1);
    }
  }
  return trimmed;
}

function parseJsonResponse<T>(
  rawText: string | undefined,
  schema: z.ZodType<T, z.ZodTypeDef, unknown>,
  context: string,
): T {
  if (!rawText || !rawText.trim()) {
    throw new Error(`Gemini returned empty response for ${context}`);
  }
  const jsonText = extractJsonText(rawText);
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch (err) {
    throw new Error(
      `Failed to parse Gemini JSON for ${context}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  return schema.parse(parsed);
}

function isOptionalZod(schema: z.ZodTypeAny): boolean {
  const typeName = (schema._def as { typeName?: string }).typeName;
  if (typeName === 'ZodOptional' || typeName === 'ZodDefault') {
    return true;
  }
  if (typeName === 'ZodEffects') {
    return isOptionalZod((schema._def as { schema: z.ZodTypeAny }).schema);
  }
  return false;
}

export function zodToJsonSchema(schema: z.ZodTypeAny): Record<string, unknown> {
  const def = schema._def as Record<string, unknown>;
  const typeName = def.typeName as string | undefined;

  switch (typeName) {
    case 'ZodOptional':
    case 'ZodDefault':
      return zodToJsonSchema(def.innerType as z.ZodTypeAny);
    case 'ZodNullable': {
      const inner = zodToJsonSchema(def.innerType as z.ZodTypeAny);
      return { anyOf: [inner, { type: 'null' }] };
    }
    case 'ZodEffects':
      return zodToJsonSchema(def.schema as z.ZodTypeAny);
    case 'ZodString':
      return { type: 'string' };
    case 'ZodNumber': {
      const checks = (def.checks as Array<{ kind?: string }> | undefined) ?? [];
      const isInt = checks.some((c) => c.kind === 'int');
      return { type: isInt ? 'integer' : 'number' };
    }
    case 'ZodBoolean':
      return { type: 'boolean' };
    case 'ZodEnum':
      return { type: 'string', enum: [...(def.values as string[])] };
    case 'ZodLiteral':
      return { const: def.value };
    case 'ZodUnion':
      return {
        anyOf: (def.options as z.ZodTypeAny[]).map((opt) => zodToJsonSchema(opt)),
      };
    case 'ZodArray': {
      // Intentionally omit minItems/maxItems from Gemini responseJsonSchema:
      // Gemini's grammar compiler multiplies FSM states across nested array bounds
      // and rejects complex schemas with HTTP 400 "too many states for serving".
      // Exact array length constraints are still strictly enforced locally via Zod parse().
      return {
        type: 'array',
        items: zodToJsonSchema(def.type as z.ZodTypeAny),
      };
    }
    case 'ZodObject': {
      const shapeFn = def.shape as (() => Record<string, z.ZodTypeAny>) | Record<string, z.ZodTypeAny>;
      const shape = typeof shapeFn === 'function' ? shapeFn() : shapeFn;
      const properties: Record<string, unknown> = {};
      const required: string[] = [];
      for (const [key, fieldSchema] of Object.entries(shape)) {
        properties[key] = zodToJsonSchema(fieldSchema);
        if (!isOptionalZod(fieldSchema)) {
          required.push(key);
        }
      }
      const out: Record<string, unknown> = {
        type: 'object',
        properties,
        additionalProperties: false,
      };
      if (required.length > 0) {
        out.required = required;
      }
      return out;
    }
    default:
      return {};
  }
}

export class GeminiProvider {
  private readonly client: GoogleGenAI;
  readonly defaultLlmModel: string;
  readonly defaultImageModel: string;

  constructor(apiKey: string, opts: GeminiProviderOptions = {}) {
    if (!opts.client && !apiKey.trim()) {
      throw new Error('GEMINI_API_KEY is required for GeminiProvider');
    }
    this.client = opts.client ?? new GoogleGenAI({ apiKey });
    this.defaultLlmModel = opts.defaultLlmModel ?? 'gemini-3.5-flash-lite';
    this.defaultImageModel = opts.defaultImageModel ?? 'gemini-2.5-flash-image';
  }

  async researchWithSearch(input: ResearchWithSearchInput): Promise<ResearchDossier> {
    const model = input.model ?? this.defaultLlmModel;
    const prompt =
      input.prompt ??
      [
        'Busque na web usando Google Search fatos concretos, números, datas, marcos históricos e fontes confiáveis sobre o tema abaixo.',
        `Categoria: ${input.category ?? 'geral'}`,
        `Tema: ${input.topic}`,
        input.angle ? `Ângulo: ${input.angle}` : undefined,
        '',
        'Liste pelo menos 4 fatos verificáveis distintos com números ou datas reais e informe o título/link das fontes encontradas.',
        'Escreva um breve resumo factual em português do Brasil e eventuais ressalvas importantes.',
      ]
        .filter((line): line is string => line !== undefined)
        .join('\n');

    const response = await withRetry(() =>
      this.client.models.generateContent({
        model,
        contents: prompt,
        config: {
          tools: [{ googleSearch: {} }],
        },
      }),
    );

    const groundingChunks =
      response.candidates?.[0]?.groundingMetadata?.groundingChunks
        ?.map((chunk) => ({
          title: chunk.web?.title?.trim() || '',
          uri: chunk.web?.uri?.trim() || '',
        }))
        .filter((chunk) => isHttpUrl(chunk.uri)) ?? [];

    if (groundingChunks.length === 0) {
      throw new Error(
        `Pesquisa web não retornou fontes verificadas (grounding vazio) para "${input.topic}"`,
      );
    }

    let parsed: RawResearchResponse | null = null;
    try {
      parsed = parseJsonResponse<RawResearchResponse>(
        response.text,
        rawResearchResponseSchema,
        `researchWithSearch(${input.topic})`,
      );
    } catch {
      parsed = null;
    }

    if (!parsed) {
      const groundingList = groundingChunks
        .map((c, idx) => `${idx + 1}. ${c.title || c.uri} — ${c.uri}`)
        .join('\n');
      const extractionPrompt = [
        'Extraia e estruture em JSON os fatos verificáveis da pesquisa web abaixo, usando exclusivamente as informações e fontes fornecidas.',
        `Tema: ${input.topic}`,
        input.angle ? `Ângulo: ${input.angle}` : undefined,
        '',
        '=== PESQUISA WEB ===',
        response.text ?? '',
        '',
        '=== FONTES VERIFICADAS (GROUNDING) ===',
        groundingList,
        '',
        'Responda EXCLUSIVAMENTE com JSON no formato:',
        '{',
        '  "topic": string,',
        '  "angle": string,',
        '  "facts": [',
        '    { "claim": string, "numbersOrDates": string, "sourceTitle": string, "sourceUrl": string }',
        '  ],',
        '  "summary": string,',
        '  "caveats": string[]',
        '}',
        '',
        'Regras:',
        '- Inclua pelo menos 4 fatos distintos com números ou datas reais presentes na pesquisa.',
        '- Use URLs das fontes verificadas acima (http/https). Não invente URLs nem estatísticas.',
      ]
        .filter((line): line is string => line !== undefined)
        .join('\n');

      parsed = await this.generateStructuredJson({
        model,
        prompt: extractionPrompt,
        schema: rawResearchResponseSchema,
      });
    }

    let fallbackIdx = 0;
    const facts: FactItem[] = parsed.facts.map((fact) => {
      let sourceUrl = fact.sourceUrl.trim();
      let sourceTitle = fact.sourceTitle.trim();
      if (!isHttpUrl(sourceUrl)) {
        const chunk = groundingChunks[fallbackIdx % groundingChunks.length]!;
        fallbackIdx += 1;
        sourceUrl = chunk.uri;
        if (!sourceTitle) {
          sourceTitle = chunk.title || chunk.uri;
        }
      } else if (!sourceTitle) {
        const matchingChunk = groundingChunks.find((c) => c.uri === sourceUrl);
        sourceTitle = matchingChunk?.title || sourceUrl;
      }

      return {
        claim: fact.claim,
        ...(fact.numbersOrDates ? { numbersOrDates: fact.numbersOrDates } : {}),
        sourceTitle,
        sourceUrl,
      };
    });

    return {
      ...(input.category ? { category: input.category } : {}),
      topic: parsed.topic?.trim() || input.topic,
      ...(parsed.angle?.trim() || input.angle ? { angle: parsed.angle?.trim() || input.angle } : {}),
      facts,
      summary: parsed.summary,
      caveats: parsed.caveats,
      researchedAt: new Date().toISOString(),
    };
  }

  async generateStructuredJson<T>(input: GenerateStructuredJsonInput<T>): Promise<T> {
    const model = input.model ?? this.defaultLlmModel;
    const responseJsonSchema = zodToJsonSchema(input.schema);
    const response = await withRetry(() =>
      this.client.models.generateContent({
        model,
        contents: input.prompt,
        config: {
          responseMimeType: 'application/json',
          ...(Object.keys(responseJsonSchema).length > 0 ? { responseJsonSchema } : {}),
          ...(input.systemInstruction ? { systemInstruction: input.systemInstruction } : {}),
          ...(input.temperature !== undefined ? { temperature: input.temperature } : {}),
        },
      }),
    );

    return parseJsonResponse(response.text, input.schema, `generateStructuredJson(${model})`);
  }

  async generateImage1k(input: GenerateImage1kInput): Promise<Buffer> {
    const model = input.model ?? this.defaultImageModel;
    const aspectRatio = input.aspectRatio ?? '9:16';

    const refs = (input.referenceImages ?? []).filter((ref) => ref.data.length > 0);
    const contents =
      refs.length > 0
        ? [
            ...refs.map((ref) => ({
              inlineData: {
                mimeType: ref.mimeType ?? 'image/png',
                data: ref.data.toString('base64'),
              },
            })),
            { text: input.prompt },
          ]
        : input.prompt;

    const response = await withRetry(() =>
      this.client.models.generateContent({
        model,
        contents,
        config: {
          responseModalities: ['IMAGE'],
          imageConfig: {
            aspectRatio,
            imageSize: '1K',
          },
        },
      }),
    );

    const parts = response.candidates?.[0]?.content?.parts ?? [];
    for (const part of parts) {
      if (part.inlineData?.data) {
        return Buffer.from(part.inlineData.data, 'base64');
      }
    }

    throw new Error(`Gemini image model "${model}" returned no inline image data`);
  }
}
