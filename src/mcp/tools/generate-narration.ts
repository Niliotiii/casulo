import path from 'node:path';
import { z } from 'zod';
import type { CaptionTrack, WordTimestamp } from '../../types.js';
import type { CasuloRepository } from '../../db/repository.js';
import type { ArtifactStore } from '../../storage/artifacts.js';
import type { TtsProvider } from '../../providers/tts.js';
import { transcribeWordTimestamps } from '../../providers/groq-whisper.js';
import { probeMediaDuration } from '../../media/ffmpeg.js';
import { estimateCostUsd } from '../../utils/cost.js';
import { ensureRunRecord } from './ensure-run.js';

const MIN_NARRATION_SEC = 22;
const MAX_NARRATION_SEC = 40;

export const generateNarrationInputSchema = z.object({
  runId: z.string().min(1),
  narrationText: z.string().min(1),
  provider: z.string().optional(),
  voice: z.string().optional(),
  model: z.string().optional(),
  speed: z.number().positive().optional(),
});

export type GenerateNarrationInput = z.input<typeof generateNarrationInputSchema>;

export interface GenerateNarrationOutput {
  audioPath: string;
  captionsPath: string;
  durationSec: number;
  words: WordTimestamp[];
  captionSource: 'groq' | 'fallback';
  durationWarning?: string;
  estimatedCostUsd: number;
}

export interface GenerateNarrationDeps {
  repo: CasuloRepository;
  store: ArtifactStore;
  tts: TtsProvider;
  groqApiKey?: string;
  probeDuration?: (audioPath: string) => Promise<number>;
}

export async function generateNarration(
  deps: GenerateNarrationDeps,
  rawInput: GenerateNarrationInput,
): Promise<GenerateNarrationOutput> {
  const input = generateNarrationInputSchema.parse(rawInput);

  ensureRunRecord(deps.repo, input.runId, { status: 'PRODUCING' });
  const runDir = await deps.store.ensureRunDir(input.runId);
  const audioPath = path.join(runDir, 'narration.wav');

  const ttsResult = await deps.tts.synthesize({
    text: input.narrationText,
    outputPath: audioPath,
    ...(input.voice ? { voice: input.voice } : {}),
    ...(input.model ? { model: input.model } : {}),
  });

  const durationSec =
    Number.isFinite(ttsResult.durationSec) && ttsResult.durationSec > 0
      ? ttsResult.durationSec
      : await (deps.probeDuration ?? probeMediaDuration)(audioPath);

  const transcription = await transcribeWordTimestamps(
    audioPath,
    input.narrationText,
    durationSec,
    deps.groqApiKey,
  );

  const captionTrack: CaptionTrack = {
    audioPath,
    durationSec,
    words: transcription.words,
    source: transcription.source,
  };
  const captionsPath = await deps.store.writeJson(input.runId, 'captions.json', captionTrack);

  let durationWarning: string | undefined;
  if (durationSec < MIN_NARRATION_SEC) {
    durationWarning = `Narration duration ${durationSec.toFixed(1)}s is below the ${MIN_NARRATION_SEC}–${MAX_NARRATION_SEC}s target window`;
  } else if (durationSec > MAX_NARRATION_SEC) {
    durationWarning = `Narration duration ${durationSec.toFixed(1)}s exceeds the ${MIN_NARRATION_SEC}–${MAX_NARRATION_SEC}s target window`;
  }

  const ttsCostUsd = estimateCostUsd('gemini_tts');
  const whisperCostUsd = transcription.source === 'groq' ? estimateCostUsd('groq_whisper') : 0;
  const estimatedCostUsd = Number((ttsCostUsd + whisperCostUsd).toFixed(6));
  deps.repo.recordCostEvent({
    runId: input.runId,
    stage: 'narracao',
    tool: 'gemini_tts',
    model: input.model ?? deps.tts.defaultModel ?? 'gemini-2.5-flash-preview-tts',
    amountUsd: ttsCostUsd,
  });
  if (transcription.source === 'groq') {
    deps.repo.recordCostEvent({
      runId: input.runId,
      stage: 'narracao',
      tool: 'groq_whisper',
      model: 'whisper-large-v3-turbo',
      amountUsd: whisperCostUsd,
    });
  }

  return {
    audioPath,
    captionsPath,
    durationSec,
    words: transcription.words,
    captionSource: transcription.source,
    ...(durationWarning ? { durationWarning } : {}),
    estimatedCostUsd,
  };
}
