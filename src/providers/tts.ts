import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { GoogleGenAI } from '@google/genai';
import { probeMediaDuration, resolveFfmpegBin } from '../media/ffmpeg.js';
import { withRetry } from '../utils/retry.js';

const execFileAsync = promisify(execFile);

export interface TtsSynthesizeInput {
  text: string;
  outputPath: string;
  voice?: string;
  model?: string;
}

export interface TtsSynthesizeResult {
  audioPath: string;
  durationSec: number;
  provider: string;
  voice: string;
}

export interface TtsProvider {
  readonly name: string;
  readonly defaultModel?: string;
  synthesize(input: TtsSynthesizeInput): Promise<TtsSynthesizeResult>;
}

export interface GeminiTtsProviderOptions {
  defaultModel?: string;
  defaultVoice?: string;
  defaultTempo?: number;
  stylePrompt?: string;
  client?: GoogleGenAI;
}

const DEFAULT_TTS_STYLE_PROMPT =
  'Say enthusiastically, expressively, and at a brisk, engaging pace in Brazilian Portuguese like a viral YouTube Shorts curiosity narrator, with clear articulation and no long pauses';

export function wrapPcmAsWav(
  pcmData: Buffer,
  sampleRate = 24000,
  channels = 1,
  bitsPerSample = 16,
): Buffer {
  const byteRate = sampleRate * channels * (bitsPerSample / 8);
  const blockAlign = channels * (bitsPerSample / 8);
  const header = Buffer.alloc(44);

  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + pcmData.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(pcmData.length, 40);

  return Buffer.concat([header, pcmData]);
}

export class GeminiTtsProvider implements TtsProvider {
  readonly name = 'gemini-tts';
  private readonly client: GoogleGenAI;
  readonly defaultModel: string;
  private readonly defaultVoice: string;
  private readonly defaultTempo: number;
  private readonly stylePrompt: string;

  constructor(apiKey: string, opts: GeminiTtsProviderOptions = {}) {
    if (!opts.client && !apiKey.trim()) {
      throw new Error('GEMINI_API_KEY is required for GeminiTtsProvider');
    }
    this.client = opts.client ?? new GoogleGenAI({ apiKey });
    this.defaultModel = opts.defaultModel ?? 'gemini-2.5-flash-preview-tts';
    this.defaultVoice = opts.defaultVoice ?? 'Puck';
    this.defaultTempo = opts.defaultTempo ?? 1.06;
    this.stylePrompt = opts.stylePrompt ?? DEFAULT_TTS_STYLE_PROMPT;
  }

  async synthesize(input: TtsSynthesizeInput): Promise<TtsSynthesizeResult> {
    const model = input.model ?? this.defaultModel;
    const voice = input.voice ?? this.defaultVoice;
    const styledPrompt = `${this.stylePrompt}: ${input.text}`;

    const response = await withRetry(() =>
      this.client.models.generateContent({
        model,
        contents: styledPrompt,
        config: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: {
                voiceName: voice,
              },
            },
          },
        },
      }),
    );

    const parts = response.candidates?.[0]?.content?.parts ?? [];
    const audioPart = parts.find((part) => Boolean(part.inlineData?.data));
    const base64Audio = audioPart?.inlineData?.data;
    if (!base64Audio) {
      throw new Error(`Gemini TTS model "${model}" returned no audio inlineData`);
    }

    const rawBytes = Buffer.from(base64Audio, 'base64');
    const isAlreadyWav =
      rawBytes.length >= 12 &&
      rawBytes.subarray(0, 4).toString('ascii') === 'RIFF' &&
      rawBytes.subarray(8, 12).toString('ascii') === 'WAVE';
    const wavBuffer = isAlreadyWav ? rawBytes : wrapPcmAsWav(rawBytes, 24000, 1, 16);

    fs.mkdirSync(path.dirname(input.outputPath), { recursive: true });
    const rawTmpPath = `${input.outputPath}.raw.${process.pid}.${Date.now()}.wav`;
    fs.writeFileSync(rawTmpPath, wavBuffer);

    try {
      const tempoFilter =
        Math.abs(this.defaultTempo - 1) > 0.01 ? `atempo=${this.defaultTempo.toFixed(2)},` : '';
      const audioFilter = `highpass=f=80,acompressor=threshold=-18dB:ratio=3:attack=5:release=60,${tempoFilter}loudnorm=I=-15:TP=-1.5:LRA=9`;
      await execFileAsync(resolveFfmpegBin(), [
        '-y',
        '-nostdin',
        '-i',
        rawTmpPath,
        '-af',
        audioFilter,
        '-ar',
        '24000',
        '-ac',
        '1',
        '-c:a',
        'pcm_s16le',
        input.outputPath,
      ]);
    } finally {
      fs.rmSync(rawTmpPath, { force: true });
    }

    const durationSec = await probeMediaDuration(input.outputPath);

    return {
      audioPath: input.outputPath,
      durationSec,
      provider: this.name,
      voice,
    };
  }
}
