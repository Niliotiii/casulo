export const CATEGORIES = ['financas', 'tecnologia', 'ciencia', 'historia'] as const;
export type Category = (typeof CATEGORIES)[number];

export const VISUAL_STYLES = ['2d_cartoon', '8bit_code', 'minimal_25d', 'cutaway_3d'] as const;
export type VisualStyle = (typeof VISUAL_STYLES)[number];

export const VISUAL_STYLE_LABELS: Record<VisualStyle, string> = {
  '2d_cartoon': '2D Cartoon',
  '8bit_code': 'Pixel Art 8-bit/16-bit',
  minimal_25d: 'Minimalista 2.5D',
  cutaway_3d: '3D Matte Cutaway',
};

export const VISUAL_STYLE_MODES = [
  'auto',
  '2d_cartoon',
  '8bit_code',
  'minimal_25d',
  'cutaway_3d',
] as const;
export type VisualStyleMode = (typeof VISUAL_STYLE_MODES)[number];

export const SHORT_DURATION_MODES = ['30s', '60s', 'auto'] as const;
export type ShortDurationMode = (typeof SHORT_DURATION_MODES)[number];

export const PIXEL_SCENE_THEMES = [
  'desert_pyramids',
  'sky_airplane',
  'ocean_ship',
  'city_bank',
  'space_cosmos',
  'lab_science',
  'tech_server',
  'history_castle',
] as const;
export type PixelSceneTheme = (typeof PIXEL_SCENE_THEMES)[number];

export const PIXEL_EXPRESSIONS = ['curious', 'shocked', 'explaining', 'thinking'] as const;
export type PixelExpression = (typeof PIXEL_EXPRESSIONS)[number];

export const PIXEL_ACTIONS = [
  'pressure_stress',
  'water_tank_test',
  'domino_collapse',
  'chart_spike',
  'mechanism_gears',
  'signal_beam',
  'timeline_build',
  'explosion_shockwave',
  'zoom_compare',
] as const;
export type PixelAction = (typeof PIXEL_ACTIONS)[number];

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
  visualStyle?: VisualStyle;
  targetDurationSec?: number;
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
  narrationExcerpt?: string;
  animateWithAi?: boolean;
  motionPrompt?: string;
  pixelScene?: PixelSceneTheme;
  pixelExpression?: PixelExpression;
  pixelAction?: PixelAction;
}

export interface ScriptStoryboard {
  titleCard?: string;
  characterSheet?: string;
  visualStyle?: VisualStyle;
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
  'modal_video',
  'pixel_code',
  'legacy',
] as const;
export type CostTool = (typeof COST_TOOLS)[number];

export interface StrategyGroupMetric {
  key: string;
  label: string;
  videoCount: number;
  syncedCount: number;
  totalViews: number;
  avgViews: number | null;
}

export interface ChannelStrategySummary {
  totalPublished: number;
  batchSize: number;
  currentBatchNumber: number;
  currentBatchProgress: number;
  remainingInBatch: number;
  byStyle: StrategyGroupMetric[];
  byFormat: StrategyGroupMetric[];
  byCategory: StrategyGroupMetric[];
}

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
