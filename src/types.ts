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
  characterSheet?: string;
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

export interface QueuedTopicRecord {
  id: number;
  category: Category | null;
  topic: string;
  createdAt: string;
}

export interface PublishedVideoViewsRow {
  runId: string;
  youtubeVideoId: string;
  youtubeUrl: string;
  title: string;
  category: Category;
  publishedAt: string;
  viewCount: number | null;
  likeCount: number | null;
  commentCount: number | null;
  syncedAt: string | null;
}

export const COST_STAGES = [
  'pesquisa',
  'roteiro',
  'narracao',
  'imagens',
  'recorte_25d',
  'animacao_ia',
  'revisao',
  'publicacao',
  'legado',
] as const;
export type CostStage = (typeof COST_STAGES)[number];

export const COST_TOOLS = [
  'gemini_search',
  'gemini_llm',
  'gemini_image',
  'gemini_tts',
  'groq_whisper',
  'fal_cutout',
  'fal_video',
  'legacy',
] as const;
export type CostTool = (typeof COST_TOOLS)[number];

export interface RecordCostEventInput {
  runId: string;
  stage: CostStage;
  tool: CostTool;
  model: string;
  amountUsd: number;
  isEstimatedBackfill?: boolean;
  createdAt?: string;
}

export interface CostEventRecord {
  id: number;
  runId: string;
  stage: CostStage;
  tool: CostTool;
  model: string;
  amountUsd: number;
  isEstimatedBackfill: boolean;
  createdAt: string;
}

export type DashboardStatusFilter = RunStatus | 'PUBLISHED_ALL' | 'IN_PROGRESS';

export interface DashboardFilter {
  days?: number | 'all';
  category?: Category;
  status?: DashboardStatusFilter;
  timezone?: string;
  nowIso?: string;
}

export interface YouTubeStatsSyncStatus {
  syncedAt: string | null;
  syncedCount: number;
  needsReauth: boolean;
  error: string | null;
}

export interface DashboardSummary {
  totalRuns: number;
  published: number;
  uploadedPrivate: number;
  discarded: number;
  withRevisions: number;
  totalRevisions: number;
  pendingApproval: number;
  failed: number;
  inProgress: number;
  approvalRatePct: number | null;
  failureRatePct: number | null;
  totalCostUsd: number;
  avgCostPerRunUsd: number;
  effectiveCostPerPublishedUsd: number | null;
  wastedCostUsd: number;
  wastedCostPct: number;
  totalViews: number;
  avgViewsPerPublished: number | null;
  totalLikes: number;
  totalComments: number;
  engagementRatePct: number | null;
  costPer1kViewsUsd: number | null;
  viewsSyncedAt: string | null;
}

export interface DashboardStageRow {
  stage: CostStage;
  label: string;
  costUsd: number;
  sharePct: number;
  calls: number;
  avgCostUsd: number;
}

export interface DashboardToolRow {
  tool: CostTool;
  model: string;
  label: string;
  costUsd: number;
  sharePct: number;
  calls: number;
  avgCostUsd: number;
}

export interface DashboardCategoryRow {
  category: Category;
  generated: number;
  published: number;
  discarded: number;
  failed: number;
  costUsd: number;
  views: number;
  likes: number;
}

export interface DashboardDailyPoint {
  date: string;
  generated: number;
  published: number;
  discarded: number;
  costUsd: number;
}

export interface DashboardVideoBreakdownItem {
  stage: CostStage;
  stageLabel: string;
  tool: CostTool;
  toolLabel: string;
  model: string;
  costUsd: number;
  calls: number;
  isEstimated: boolean;
}

export interface DashboardVideoRow {
  id: string;
  createdAt: string;
  category: Category;
  topic: string | null;
  hookFormula: string | null;
  status: RunStatus;
  version: number;
  revisionCount: number;
  costUsd: number;
  youtubeUrl: string | null;
  viewCount: number | null;
  likeCount: number | null;
  commentCount: number | null;
  statsSyncedAt: string | null;
  lastError: string | null;
  breakdown: DashboardVideoBreakdownItem[];
}

export interface DashboardMetricsData {
  summary: DashboardSummary;
  byStage: DashboardStageRow[];
  byTool: DashboardToolRow[];
  byCategory: DashboardCategoryRow[];
  dailySeries: DashboardDailyPoint[];
  videos: DashboardVideoRow[];
}
