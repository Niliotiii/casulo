export const CATEGORIES = ['financas', 'tecnologia', 'ciencia', 'historia'] as const;
export type Category = (typeof CATEGORIES)[number];

export type RunStatus =
  | 'PENDING'
  | 'RESEARCHING'
  | 'SCRIPTING'
  | 'PRODUCING'
  | 'AWAITING_APPROVAL'
  | 'REVISING'
  | 'APPROVED'
  | 'PUBLISHING'
  | 'PUBLISHED'
  | 'UPLOADED_PRIVATE'
  | 'DISCARDED'
  | 'FAILED';

export type MusicMood = 'suspense' | 'science' | 'finance' | 'history' | 'neutral';

export type CameraMotion =
  | 'zoom_in'
  | 'zoom_out'
  | 'pan_left'
  | 'pan_right'
  | 'diagonal_drift';

export interface RunOverrides {
  imageModel?: string;
  llmModel?: string;
  ttsProvider?: string;
  ttsVoice?: string;
  animateAi?: boolean;
  videoModel?: string;
  musicTrackId?: string;
  captionStyle?: string;
}

export interface RunRecord {
  id: string;
  slotKey: string;
  replacementCount: number;
  status: RunStatus;
  category: Category;
  topic?: string | null;
  hookFormula?: string | null;
  version: number;
  telegramMessageId?: number | null;
  telegramVideoMessageId?: number | null;
  overridesJson?: RunOverrides | null;
  estimatedCostUsd: number;
  lastError?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface FactItem {
  claim: string;
  numbersOrDates?: string;
  sourceTitle: string;
  sourceUrl: string;
}

export interface ResearchDossier {
  runId?: string;
  category?: Category;
  topic: string;
  angle?: string;
  facts: FactItem[];
  summary: string;
  caveats?: string[];
  researchedAt?: string;
}

export interface ScenePlan {
  index: number;
  durationSec: number;
  visualPrompt: string;
  cameraMotion: CameraMotion;
  overlayEmphasis?: string;
  animateWithAi?: boolean;
  motionPrompt?: string;
}

export interface ScriptStoryboard {
  titleCard?: string;
  narrationText: string;
  estimatedSeconds: number;
  scenes: ScenePlan[];
  musicMood: MusicMood;
  factCheckNotes?: string[];
}

export interface WordTimestamp {
  word: string;
  startSec: number;
  endSec: number;
}

export interface CaptionTrack {
  audioPath: string;
  durationSec: number;
  words: WordTimestamp[];
  source?: 'groq' | 'fallback';
}

export type RevisionTarget =
  | 'render_only'
  | 'scenes_only'
  | 'narration_only'
  | 'script_revision'
  | 'full_restart';

export interface RevisionPlan {
  target: RevisionTarget;
  rationale?: string;
  sceneIndices?: number[];
  changeMusicTrack?: boolean;
  needsNewResearch?: boolean;
  instructions?: string;
  overrides?: {
    animateAi?: boolean;
    imageModel?: string;
    voice?: string;
    ttsProvider?: string;
    videoModel?: string;
    captionStyle?: string;
    musicTrackId?: string;
  };
}

export interface PublishedRecord {
  id: string;
  runId: string;
  category: Category;
  topic: string;
  hookFormula: string;
  youtubeVideoId: string;
  youtubeUrl: string;
  title: string;
  publishedAt: string;
}
