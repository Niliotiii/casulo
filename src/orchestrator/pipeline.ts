import crypto from 'node:crypto';
import path from 'node:path';
import type { AppConfig } from '../config.js';
import type { CasuloRepository } from '../db/repository.js';
import type { InternalMcpClient } from '../mcp/client.js';
import type { GenerateNarrationOutput } from '../mcp/tools/generate-narration.js';
import type { GenerateSceneVisualOutput } from '../mcp/tools/generate-scene.js';
import {
  selectVisualStyleForContent,
  type PickTopicOutput,
} from '../mcp/tools/pick-topic.js';
import type { PublishYoutubeShortOutput } from '../mcp/tools/publish-youtube.js';
import type { RenderShortToolOutput } from '../mcp/tools/render-short.js';
import type { ResearchTopicOutput } from '../mcp/tools/research-topic.js';
import type { SubmitForApprovalOutput } from '../mcp/tools/submit-approval.js';
import type { WriteScriptOutput } from '../mcp/tools/write-script.js';
import type { GeminiProvider } from '../providers/gemini.js';
import type { ArtifactStore } from '../storage/artifacts.js';
import type {
  Category,
  RevisionPlan,
  RunOverrides,
  RunRecord,
  RunStatus,
  ScenePlan,
  ScriptStoryboard,
  VisualStyle,
} from '../types.js';
import { estimateCostUsd } from '../utils/cost.js';
import { planRevision } from './revision-planner.js';

export const BACKLOG_ALERT_SENT_KEY = 'backlog_alert_sent';

type PendingRevisionStage =
  | 'pick_topic'
  | 'research'
  | 'script'
  | 'narration'
  | 'scenes'
  | 'render'
  | 'submit';

interface PendingRevisionState {
  targetVersion: number;
  plan: RevisionPlan;
  feedbackText: string;
  completedStages: PendingRevisionStage[];
  completedSceneIndices: number[];
  previousScenePrompts?: Record<string, string>;
  researchPath?: string;
  pickedAngle?: string;
  excludeTrackId?: string;
  reuseExistingImage?: boolean;
  skipPromptMutation?: boolean;
  persistedOverrides: RunOverrides;
  sceneOverrides: RunOverrides;
}

function musicTrackSettingKey(runId: string): string {
  return `run:${runId}:music_track`;
}

function pendingRevisionSettingKey(runId: string): string {
  return `run:${runId}:pending_revision`;
}

function isPartialScenesOnlyPlan(plan: RevisionPlan): boolean {
  return (
    plan.target === 'scenes_only' &&
    Boolean(plan.sceneIndices && plan.sceneIndices.length > 0)
  );
}

function mergeRevisionOverrides(
  existing: RunOverrides | null | undefined,
  plan: RevisionPlan,
): RunOverrides {
  const merged: RunOverrides = { ...(existing ?? {}) };
  const incoming = plan.overrides;
  const partialScenesOnly = isPartialScenesOnlyPlan(plan);
  if (incoming) {
    if (incoming.imageModel !== undefined) merged.imageModel = incoming.imageModel;
    if (incoming.ttsProvider !== undefined) merged.ttsProvider = incoming.ttsProvider;
    if (incoming.voice !== undefined) merged.ttsVoice = incoming.voice;
    if (incoming.animateAi !== undefined && !partialScenesOnly) {
      merged.animateAi = incoming.animateAi;
    }
    if (incoming.videoModel !== undefined) merged.videoModel = incoming.videoModel;
    if (incoming.captionStyle !== undefined) merged.captionStyle = incoming.captionStyle;
    if (incoming.musicTrackId !== undefined) merged.musicTrackId = incoming.musicTrackId;
  }
  if (plan.changeMusicTrack && incoming?.musicTrackId === undefined) {
    delete merged.musicTrackId;
  }
  return merged;
}

function buildSceneOverrides(persistedOverrides: RunOverrides, plan: RevisionPlan): RunOverrides {
  const sceneOverrides: RunOverrides = { ...persistedOverrides };
  if (plan.overrides?.animateAi !== undefined) {
    sceneOverrides.animateAi = plan.overrides.animateAi;
  }
  return sceneOverrides;
}

function applySceneInstruction(originalPrompt: string, instruction: string): string {
  const trimmed = instruction.trim();
  if (!trimmed || originalPrompt.includes(trimmed)) {
    return originalPrompt;
  }
  return `${originalPrompt}. Ajuste visual solicitado: ${trimmed}`;
}

function toOverridesOrNull(overrides: RunOverrides): RunOverrides | null {
  return Object.keys(overrides).length > 0 ? overrides : null;
}

function selectScenes(scenes: ScenePlan[], sceneIndices?: number[]): ScenePlan[] {
  const sorted = [...scenes].sort((a, b) => a.index - b.index);
  if (!sceneIndices || sceneIndices.length === 0) {
    return sorted;
  }
  const wanted = new Set(sceneIndices);
  return sorted.filter((scene) => wanted.has(scene.index));
}

export interface PipelineOrchestratorDeps {
  mcp: InternalMcpClient;
  repo: CasuloRepository;
  store: ArtifactStore;
  gemini: GeminiProvider;
  config: AppConfig;
  notifyOwnerAlert?: (message: string) => Promise<void>;
  notifyRunFailed?: (runId: string, errorMessage: string) => Promise<void>;
  generateRunId?: () => string;
}

export interface DiscardRunResult {
  discarded: RunRecord;
  replacement: RunRecord | null;
  capReached: boolean;
}

export class PipelineOrchestrator {
  private readonly generateRunId: () => string;

  constructor(private readonly deps: PipelineOrchestratorDeps) {
    this.generateRunId = deps.generateRunId ?? (() => `run_${crypto.randomUUID().slice(0, 8)}`);
  }

  async startScheduledRun(slotKey: string, category?: Category): Promise<RunRecord | null> {
    const pendingCount = this.deps.repo.countByStatus('AWAITING_APPROVAL');
    if (pendingCount >= this.deps.config.maxPendingApprovals) {
      if (this.deps.repo.getSetting(BACKLOG_ALERT_SENT_KEY) !== 'true') {
        await this.deps.notifyOwnerAlert?.(
          `Fila de aprovação atingiu ${pendingCount} vídeos pendentes (limite: ${this.deps.config.maxPendingApprovals}). Geração agendada pausada automaticamente até o backlog diminuir.`,
        );
        this.deps.repo.setSetting(BACKLOG_ALERT_SENT_KEY, 'true');
      }
      return null;
    }

    this.syncBacklogAlertFlag(pendingCount);
    const queued = this.deps.repo.popNextQueuedTopic();
    if (queued) {
      return this.executeNewRun({
        slotKey,
        replacementCount: 0,
        category: category ?? queued.category ?? undefined,
        customTopic: queued.topic,
      });
    }
    return this.executeNewRun({ slotKey, replacementCount: 0, category });
  }

  async startManualRun(
    category?: Category,
    customTopic?: string,
    opts?: { visualStyle?: VisualStyle; targetDurationSec?: number; animateAll?: boolean },
  ): Promise<RunRecord> {
    const slotKey = `manual:${new Date().toISOString()}`;
    return this.executeNewRun({
      slotKey,
      replacementCount: 0,
      category,
      customTopic,
      visualStyle: opts?.visualStyle,
      targetDurationSec: opts?.targetDurationSec,
      animateAll: opts?.animateAll,
    });
  }

  async reviseRun(runId: string, feedbackText: string): Promise<RunRecord> {
    const claimed = this.deps.repo.transitionRunStatus(
      runId,
      ['AWAITING_APPROVAL'],
      'REVISING',
      { lastError: null },
    );
    if (!claimed) {
      const current = this.requireRun(runId);
      throw new Error(
        `Cannot revise run "${runId}" in status ${current.status}; only AWAITING_APPROVAL runs can be revised`,
      );
    }

    try {
      const script = await this.deps.store.readJson<ScriptStoryboard>(runId, 'script.json');
      const revisionLlmModel = claimed.overridesJson?.llmModel ?? this.deps.config.defaultLlmModel;
      const plan = await planRevision(this.deps.gemini, {
        feedback: feedbackText,
        script,
        llmModel: revisionLlmModel,
      });
      this.deps.repo.recordCostEvent({
        runId,
        stage: 'revisao',
        tool: 'gemini_llm',
        model: revisionLlmModel,
        amountUsd: estimateCostUsd(
          revisionLlmModel.includes('pro') ? 'gemini_pro_text' : 'gemini_flash_text',
        ),
      });

      const nextVersion = claimed.version + 1;
      const persistedOverrides = mergeRevisionOverrides(claimed.overridesJson, plan);
      const sceneOverrides = buildSceneOverrides(persistedOverrides, plan);
      const excludeTrackId =
        plan.changeMusicTrack && !plan.overrides?.musicTrackId
          ? (this.deps.repo.getSetting(musicTrackSettingKey(runId)) ??
            claimed.overridesJson?.musicTrackId ??
            undefined)
          : undefined;

      const pending: PendingRevisionState = {
        targetVersion: nextVersion,
        plan,
        feedbackText,
        completedStages: [],
        completedSceneIndices: [],
        ...(excludeTrackId ? { excludeTrackId } : {}),
        persistedOverrides,
        sceneOverrides,
      };

      this.deps.repo.updateRun(runId, {
        status: 'REVISING',
        version: nextVersion,
        overridesJson: toOverridesOrNull(persistedOverrides),
        lastError: null,
      });

      this.deps.repo.addRevision({
        runId,
        version: nextVersion,
        feedbackText,
        revisionPlan: plan,
      });

      this.savePendingRevision(runId, pending);
      return await this.executeRevision(runId, pending);
    } catch (err) {
      await this.handleRunFailure(runId, err);
      throw err;
    }
  }

  async approveAndPublishRun(runId: string): Promise<RunRecord> {
    const claimed = this.deps.repo.transitionRunStatus(
      runId,
      ['AWAITING_APPROVAL'],
      'APPROVED',
      { lastError: null },
    );
    if (!claimed) {
      const current = this.requireRun(runId);
      throw new Error(
        `Cannot approve run "${runId}" in status ${current.status}; only AWAITING_APPROVAL runs can be approved`,
      );
    }
    this.syncBacklogAlertFlag();

    try {
      const result = await this.deps.mcp.callTool<PublishYoutubeShortOutput>(
        'publish_youtube_short',
        { runId },
      );

      const after = this.requireRun(runId);
      if (after.status === 'PUBLISHED' || after.status === 'UPLOADED_PRIVATE') {
        return after;
      }

      const finalStatus =
        result.actualPrivacyStatus === 'private' ? 'UPLOADED_PRIVATE' : 'PUBLISHED';
      return this.deps.repo.updateRun(runId, { status: finalStatus, lastError: null });
    } catch (err) {
      await this.handleRunFailure(runId, err);
      throw err;
    }
  }

  private hasVideoAnimatorConfigured(): boolean {
    const cfg = this.deps.config;
    const hasModal = Boolean(cfg.modalVideoUrl && cfg.modalApiToken);
    if (cfg.videoProvider === 'modal') {
      return hasModal;
    }
    if (cfg.videoProvider === 'fal') {
      return Boolean(cfg.falApiKey);
    }
    return hasModal || Boolean(cfg.falApiKey);
  }

  async animateHookAndResubmit(runId: string): Promise<RunRecord> {
    return this.animateScenesAndResubmit(runId, 'hook');
  }

  async animateAllScenesAndResubmit(runId: string): Promise<RunRecord> {
    return this.animateScenesAndResubmit(runId, 'all');
  }

  private async animateScenesAndResubmit(
    runId: string,
    mode: 'hook' | 'all',
  ): Promise<RunRecord> {
    if (!this.hasVideoAnimatorConfigured()) {
      throw new Error(
        'Nenhum animador de vídeo está configurado (configure MODAL_VIDEO_URL/MODAL_API_TOKEN ou FAL_API_KEY).',
      );
    }

    const existing = this.requireRun(runId);
    if (existing.status !== 'AWAITING_APPROVAL') {
      throw new Error(
        `Cannot animate ${mode === 'all' ? 'all scenes' : 'hook'} for run "${runId}" in status ${existing.status}; only AWAITING_APPROVAL runs can be animated`,
      );
    }

    const script = await this.deps.store.readJson<ScriptStoryboard>(runId, 'script.json');
    const sortedScenes = selectScenes(script.scenes);
    if (sortedScenes.length === 0) {
      throw new Error(`Cannot animate run "${runId}": script.json has no scenes`);
    }

    let candidateScenes: ScenePlan[];
    if (mode === 'all') {
      candidateScenes = sortedScenes;
    } else {
      const maxHooks = Math.max(1, this.deps.config.maxHybridAiScenes);
      const markedScenes = sortedScenes.filter((scene) => scene.animateWithAi);
      candidateScenes = (markedScenes.length > 0 ? markedScenes : [sortedScenes[0]!]).slice(
        0,
        maxHooks,
      );
    }

    const targetScenes = candidateScenes.filter(
      (scene) => !this.deps.store.exists(this.deps.store.getScenePath(runId, scene.index, 'mp4')),
    );
    if (targetScenes.length === 0) {
      throw new Error(
        mode === 'all'
          ? `Todas as cenas da execução "${runId}" já estão animadas com vídeo IA.`
          : `O gancho da execução "${runId}" já está animado com vídeo IA.`,
      );
    }

    const claimed = this.deps.repo.transitionRunStatus(
      runId,
      ['AWAITING_APPROVAL'],
      'REVISING',
      { lastError: null },
    );
    if (!claimed) {
      const current = this.requireRun(runId);
      throw new Error(
        `Cannot animate ${mode === 'all' ? 'all scenes' : 'hook'} for run "${runId}" in status ${current.status}; only AWAITING_APPROVAL runs can be animated`,
      );
    }

    try {
      const targetIndices = targetScenes.map((scene) => scene.index);
      const nextVersion = claimed.version + 1;
      const persistedOverrides: RunOverrides = { ...(claimed.overridesJson ?? {}) };
      if (persistedOverrides.animateAi === false) {
        delete persistedOverrides.animateAi;
      }
      if (!persistedOverrides.musicTrackId) {
        const previousTrack = this.deps.repo.getSetting(musicTrackSettingKey(runId))?.trim();
        if (previousTrack) {
          persistedOverrides.musicTrackId = previousTrack;
        }
      }
      const sceneOverrides: RunOverrides = { ...persistedOverrides, animateAi: true };

      const revisionPlan: RevisionPlan = {
        target: 'scenes_only',
        rationale:
          mode === 'all'
            ? `Animação completa: animar ${targetIndices.length} cena(s) com vídeo IA reutilizando as imagens aprovadas.`
            : 'Estágio 2: animar cena(s) de gancho com vídeo IA reutilizando a imagem aprovada.',
        sceneIndices: targetIndices,
        overrides: { animateAi: true },
      };

      const pending: PendingRevisionState = {
        targetVersion: nextVersion,
        plan: revisionPlan,
        feedbackText:
          mode === 'all'
            ? 'Animar todas as cenas com vídeo IA'
            : 'Animar gancho com vídeo IA (Estágio 2)',
        completedStages: [],
        completedSceneIndices: [],
        reuseExistingImage: true,
        skipPromptMutation: true,
        persistedOverrides,
        sceneOverrides,
      };

      this.deps.repo.updateRun(runId, {
        status: 'REVISING',
        version: nextVersion,
        overridesJson: toOverridesOrNull(persistedOverrides),
        lastError: null,
      });

      this.deps.repo.addRevision({
        runId,
        version: nextVersion,
        feedbackText: pending.feedbackText,
        revisionPlan,
      });

      this.savePendingRevision(runId, pending);
      return await this.executeRevision(runId, pending);
    } catch (err) {
      await this.handleRunFailure(runId, err);
      throw err;
    }
  }

  async discardRun(runId: string): Promise<DiscardRunResult> {
    const discarded = this.deps.repo.transitionRunStatus(
      runId,
      ['AWAITING_APPROVAL', 'FAILED'],
      'DISCARDED',
      { lastError: null },
    );
    if (!discarded) {
      const current = this.requireRun(runId);
      throw new Error(
        `Cannot discard run "${runId}" in status ${current.status}; only AWAITING_APPROVAL or FAILED runs can be discarded`,
      );
    }
    this.clearPendingRevision(runId);
    this.syncBacklogAlertFlag();

    if (discarded.replacementCount >= this.deps.config.maxAutoReplacementsPerSlot) {
      await this.deps.notifyOwnerAlert?.(
        `Limite de substituições automáticas atingido (${this.deps.config.maxAutoReplacementsPerSlot}) para o slot ${discarded.slotKey}. Nenhuma nova tentativa será iniciada automaticamente.`,
      );
      return { discarded, replacement: null, capReached: true };
    }

    const replacement = await this.executeNewRun({
      slotKey: discarded.slotKey,
      replacementCount: discarded.replacementCount + 1,
      excludeTopicIds: [discarded.id],
    });

    return { discarded, replacement, capReached: false };
  }

  async retryFailedRun(runId: string): Promise<RunRecord> {
    const pendingRevision = this.loadPendingRevision(runId);
    const nextStatus: RunStatus = pendingRevision ? 'REVISING' : 'RESEARCHING';
    let run = this.deps.repo.transitionRunStatus(runId, ['FAILED'], nextStatus, {
      lastError: null,
    });
    if (!run) {
      const current = this.requireRun(runId);
      throw new Error(
        `Cannot retry run "${runId}" in status ${current.status}; only FAILED runs can be retried`,
      );
    }

    if (pendingRevision) {
      try {
        return await this.executeRevision(runId, pendingRevision);
      } catch (err) {
        await this.handleRunFailure(runId, err);
        throw err;
      }
    }

    const runDir = this.deps.store.getRunDir(runId);
    const defaultResearchPath = path.join(runDir, 'research.json');
    const scriptPath = path.join(runDir, 'script.json');
    const narrationPath = path.join(runDir, 'narration.wav');
    const captionsPath = path.join(runDir, 'captions.json');
    const outputVideoPath = this.deps.store.getOutputVideoPath(runId, run.version);
    const overrides = run.overridesJson ?? {};

    try {
      let pickedAngle: string | undefined;
      if (!run.topic || !run.hookFormula) {
        const pickArgs: Record<string, unknown> = run.topic
          ? { customTopic: run.topic }
          : { category: run.category };
        const picked = await this.deps.mcp.callTool<PickTopicOutput>('pick_topic', pickArgs);
        pickedAngle = picked.angle;
        run = this.deps.repo.updateRun(runId, {
          category: picked.category,
          topic: picked.topic,
          hookFormula: picked.hookFormula,
          status: 'RESEARCHING',
          lastError: null,
        });
      }

      let researchPath = defaultResearchPath;
      if (!this.deps.store.exists(defaultResearchPath)) {
        run = this.deps.repo.updateRun(runId, { status: 'RESEARCHING', lastError: null });
        const research = await this.deps.mcp.callTool<ResearchTopicOutput>('research_topic', {
          runId,
          category: run.category,
          topic: run.topic!,
          ...(pickedAngle ? { angle: pickedAngle } : {}),
          ...(overrides.llmModel ? { llmModel: overrides.llmModel } : {}),
        });
        researchPath = research.researchPath;
      }

      let script: ScriptStoryboard;
      if (!this.deps.store.exists(scriptPath)) {
        run = this.deps.repo.updateRun(runId, { status: 'SCRIPTING', lastError: null });
        script = await this.deps.mcp.callTool<WriteScriptOutput>('write_script_and_storyboard', {
          runId,
          researchPath,
          hookFormula: run.hookFormula!,
          ...(overrides.llmModel ? { llmModel: overrides.llmModel } : {}),
          ...(overrides.visualStyle ? { visualStyle: overrides.visualStyle } : {}),
          ...(overrides.targetDurationSec ? { targetDurationSec: overrides.targetDurationSec } : {}),
        });
      } else {
        script = await this.deps.store.readJson<ScriptStoryboard>(runId, 'script.json');
      }

      let markedProducing = false;
      const ensureProducing = (): void => {
        if (!markedProducing) {
          this.deps.repo.updateRun(runId, { status: 'PRODUCING', lastError: null });
          markedProducing = true;
        }
      };

      if (!this.deps.store.exists(narrationPath) || !this.deps.store.exists(captionsPath)) {
        ensureProducing();
        await this.generateNarrationStage(runId, script.narrationText, overrides);
      }

      const missingScenes = selectScenes(script.scenes).filter((scene) => {
        const pngPath = this.deps.store.getScenePath(runId, scene.index, 'png');
        const mp4Path = this.deps.store.getScenePath(runId, scene.index, 'mp4');
        if (overrides.animateAi === true) {
          return !this.deps.store.exists(mp4Path);
        }
        return !this.deps.store.exists(pngPath) && !this.deps.store.exists(mp4Path);
      });

      if (missingScenes.length > 0) {
        ensureProducing();
        await this.generateScenesStage(runId, missingScenes, overrides);
      }

      if (!this.deps.store.exists(outputVideoPath)) {
        ensureProducing();
        await this.renderShortStage(runId, run.version, overrides);
      }

      await this.submitForApprovalStage(runId);
      return this.requireRun(runId);
    } catch (err) {
      await this.handleRunFailure(runId, err);
      throw err;
    }
  }

  private async executeRevision(runId: string, pending: PendingRevisionState): Promise<RunRecord> {
    const { plan, feedbackText, targetVersion, persistedOverrides, sceneOverrides } = pending;
    const isDone = (stage: PendingRevisionStage): boolean =>
      pending.completedStages.includes(stage);
    const markDone = (stage: PendingRevisionStage): void => {
      if (!pending.completedStages.includes(stage)) {
        pending.completedStages.push(stage);
      }
      this.savePendingRevision(runId, pending);
    };
    const markSceneDone = (sceneIndex: number): void => {
      if (!pending.completedSceneIndices.includes(sceneIndex)) {
        pending.completedSceneIndices.push(sceneIndex);
      }
      this.savePendingRevision(runId, pending);
    };

    const runDir = this.deps.store.getRunDir(runId);
    let run = this.requireRun(runId);

    switch (plan.target) {
      case 'render_only': {
        if (!isDone('render')) {
          await this.renderShortStage(
            runId,
            targetVersion,
            persistedOverrides,
            pending.excludeTrackId,
            plan,
          );
          markDone('render');
        }
        break;
      }
      case 'scenes_only': {
        const script = await this.deps.store.readJson<ScriptStoryboard>(runId, 'script.json');
        if (!isDone('scenes')) {
          const instruction = (plan.instructions ?? feedbackText).trim();
          const targetIndexSet =
            plan.sceneIndices && plan.sceneIndices.length > 0
              ? new Set(plan.sceneIndices)
              : null;

          let scriptChanged = false;
          const updatedScenes = pending.skipPromptMutation
            ? script.scenes
            : script.scenes.map((scene) => {
                if (targetIndexSet && !targetIndexSet.has(scene.index)) {
                  return scene;
                }
                const nextPrompt = applySceneInstruction(scene.visualPrompt, instruction);
                if (nextPrompt !== scene.visualPrompt) {
                  scriptChanged = true;
                  return { ...scene, visualPrompt: nextPrompt };
                }
                return scene;
              });

          if (scriptChanged) {
            await this.deps.store.writeJson(runId, 'script.json', {
              ...script,
              scenes: updatedScenes,
            });
          }

          const pendingScenes = selectScenes(updatedScenes, plan.sceneIndices).filter(
            (scene) => !pending.completedSceneIndices.includes(scene.index),
          );
          await this.generateScenesStage(
            runId,
            pendingScenes,
            sceneOverrides,
            markSceneDone,
            pending.reuseExistingImage === true,
          );
          markDone('scenes');
        }

        if (!isDone('render')) {
          await this.renderShortStage(
            runId,
            targetVersion,
            persistedOverrides,
            pending.excludeTrackId,
            plan,
          );
          markDone('render');
        }
        break;
      }
      case 'narration_only': {
        const script = await this.deps.store.readJson<ScriptStoryboard>(runId, 'script.json');
        if (!isDone('narration')) {
          await this.generateNarrationStage(runId, script.narrationText, persistedOverrides);
          markDone('narration');
        }
        if (!isDone('render')) {
          await this.renderShortStage(
            runId,
            targetVersion,
            persistedOverrides,
            pending.excludeTrackId,
            plan,
          );
          markDone('render');
        }
        break;
      }
      case 'script_revision': {
        let researchPath = pending.researchPath ?? path.join(runDir, 'research.json');
        if (plan.needsNewResearch && !isDone('research')) {
          const research = await this.deps.mcp.callTool<ResearchTopicOutput>('research_topic', {
            runId,
            category: run.category,
            topic: run.topic ?? runId,
            ...(persistedOverrides.llmModel ? { llmModel: persistedOverrides.llmModel } : {}),
          });
          researchPath = research.researchPath;
          pending.researchPath = researchPath;
          markDone('research');
        }

        let activeScript: ScriptStoryboard;
        if (!isDone('script')) {
          if (!pending.previousScenePrompts) {
            try {
              const prevScript = await this.deps.store.readJson<ScriptStoryboard>(
                runId,
                'script.json',
              );
              pending.previousScenePrompts = Object.fromEntries(
                prevScript.scenes.map((scene) => [String(scene.index), scene.visualPrompt]),
              );
            } catch {
              pending.previousScenePrompts = {};
            }
            this.savePendingRevision(runId, pending);
          }

          activeScript = await this.deps.mcp.callTool<WriteScriptOutput>(
            'write_script_and_storyboard',
            {
              runId,
              researchPath,
              hookFormula: run.hookFormula ?? 'E se...',
              feedback: plan.instructions ?? feedbackText,
              previousScriptPath: path.join(runDir, 'script.json'),
              ...(persistedOverrides.llmModel ? { llmModel: persistedOverrides.llmModel } : {}),
            },
          );
          markDone('script');
        } else {
          activeScript = await this.deps.store.readJson<ScriptStoryboard>(runId, 'script.json');
        }

        if (!isDone('narration')) {
          await this.generateNarrationStage(runId, activeScript.narrationText, persistedOverrides);
          markDone('narration');
        }

        if (!isDone('scenes')) {
          const previousPromptByIndex = pending.previousScenePrompts ?? {};
          const requestedIndices = new Set(plan.sceneIndices ?? []);
          const regenerateAll = requestedIndices.size === 0;
          const pendingScenes = selectScenes(activeScript.scenes).filter((scene) => {
            if (pending.completedSceneIndices.includes(scene.index)) {
              return false;
            }
            if (regenerateAll || requestedIndices.has(scene.index)) {
              return true;
            }
            const pngPath = this.deps.store.getScenePath(runId, scene.index, 'png');
            const mp4Path = this.deps.store.getScenePath(runId, scene.index, 'mp4');
            const hasAsset =
              sceneOverrides.animateAi === true
                ? this.deps.store.exists(mp4Path)
                : this.deps.store.exists(pngPath) || this.deps.store.exists(mp4Path);
            if (!hasAsset) {
              return true;
            }
            const prevPrompt = previousPromptByIndex[String(scene.index)];
            return prevPrompt === undefined || prevPrompt !== scene.visualPrompt;
          });
          await this.generateScenesStage(runId, pendingScenes, sceneOverrides, markSceneDone);
          await this.deps.store.removeOrphanSceneFiles(
            runId,
            activeScript.scenes.map((scene) => scene.index),
          );
          markDone('scenes');
        }

        if (!isDone('render')) {
          await this.renderShortStage(
            runId,
            targetVersion,
            persistedOverrides,
            pending.excludeTrackId,
            plan,
          );
          markDone('render');
        }
        break;
      }
      case 'full_restart': {
        if (!isDone('pick_topic')) {
          const previousTopic = run.topic?.trim() || undefined;
          if (previousTopic) {
            this.deps.repo.recordRejectedTopic(previousTopic);
          }
          const picked = await this.deps.mcp.callTool<PickTopicOutput>('pick_topic', {
            category: run.category,
            excludeTopicIds: previousTopic ? [runId, previousTopic] : [runId],
          });

          run = this.deps.repo.updateRun(runId, {
            category: picked.category,
            topic: picked.topic,
            hookFormula: picked.hookFormula,
            lastError: null,
          });
          pending.pickedAngle = picked.angle;
          markDone('pick_topic');
        }

        let researchPath = pending.researchPath ?? path.join(runDir, 'research.json');
        if (!isDone('research')) {
          const research = await this.deps.mcp.callTool<ResearchTopicOutput>('research_topic', {
            runId,
            category: run.category,
            topic: run.topic ?? runId,
            ...(pending.pickedAngle ? { angle: pending.pickedAngle } : {}),
            ...(persistedOverrides.llmModel ? { llmModel: persistedOverrides.llmModel } : {}),
          });
          researchPath = research.researchPath;
          pending.researchPath = researchPath;
          markDone('research');
        }

        let activeScript: ScriptStoryboard;
        if (!isDone('script')) {
          activeScript = await this.deps.mcp.callTool<WriteScriptOutput>(
            'write_script_and_storyboard',
            {
              runId,
              researchPath,
              hookFormula: run.hookFormula ?? 'E se...',
              ...(persistedOverrides.llmModel ? { llmModel: persistedOverrides.llmModel } : {}),
              ...(persistedOverrides.visualStyle ? { visualStyle: persistedOverrides.visualStyle } : {}),
              ...(persistedOverrides.targetDurationSec
                ? { targetDurationSec: persistedOverrides.targetDurationSec }
                : {}),
            },
          );
          markDone('script');
        } else {
          activeScript = await this.deps.store.readJson<ScriptStoryboard>(runId, 'script.json');
        }

        if (!isDone('narration')) {
          await this.generateNarrationStage(runId, activeScript.narrationText, persistedOverrides);
          markDone('narration');
        }

        if (!isDone('scenes')) {
          if (pending.completedSceneIndices.length === 0) {
            await this.deps.store.clearScenesDir(runId);
          }
          const pendingScenes = selectScenes(activeScript.scenes).filter(
            (scene) => !pending.completedSceneIndices.includes(scene.index),
          );
          await this.generateScenesStage(runId, pendingScenes, sceneOverrides, markSceneDone);
          markDone('scenes');
        }

        if (!isDone('render')) {
          await this.renderShortStage(
            runId,
            targetVersion,
            persistedOverrides,
            pending.excludeTrackId,
            plan,
          );
          markDone('render');
        }
        break;
      }
    }

    if (!isDone('submit')) {
      await this.submitForApprovalStage(runId);
      markDone('submit');
    }

    this.clearPendingRevision(runId);
    return this.requireRun(runId);
  }

  private resolveTargetDurationSec(explicitDurationSec?: number): number {
    if (explicitDurationSec !== undefined) {
      return explicitDurationSec;
    }
    const mode = this.deps.config.shortDurationMode ?? '60s';
    if (mode === '30s') {
      return 32;
    }
    if (mode === '60s') {
      return 60;
    }
    const latest = this.deps.repo.listRecentRuns(1)[0];
    const lastTarget = latest?.overridesJson?.targetDurationSec;
    return lastTarget && lastTarget >= 45 ? 32 : 60;
  }

  private async executeNewRun(params: {
    slotKey: string;
    replacementCount: number;
    category?: Category;
    customTopic?: string;
    excludeTopicIds?: string[];
    visualStyle?: VisualStyle;
    targetDurationSec?: number;
    animateAll?: boolean;
  }): Promise<RunRecord> {
    const recentStylesBeforeRun = this.deps.repo.listRecentVisualStyles(8);
    const resolvedTargetDurationSec = this.resolveTargetDurationSec(params.targetDurationSec);
    const runId = this.generateRunId();
    const run = this.deps.repo.createRun({
      id: runId,
      slotKey: params.slotKey,
      replacementCount: params.replacementCount,
      status: 'PENDING',
      category: params.category ?? 'ciencia',
      topic: params.customTopic ?? null,
      version: 1,
    });

    try {
      const pickArgs: Record<string, unknown> = {};
      if (params.category) pickArgs.category = params.category;
      if (params.customTopic) pickArgs.customTopic = params.customTopic;
      if (params.excludeTopicIds && params.excludeTopicIds.length > 0) {
        pickArgs.excludeTopicIds = params.excludeTopicIds;
      }

      const picked = await this.deps.mcp.callTool<PickTopicOutput>('pick_topic', pickArgs);
      const resolvedVisualStyle = selectVisualStyleForContent({
        mode: this.deps.config.visualStyleMode ?? 'auto',
        recentStyles: recentStylesBeforeRun,
        category: picked.category,
        hookFormula: picked.hookFormula,
        explicitStyle: params.visualStyle,
      });

      const overrides: RunOverrides = {
        ...(run.overridesJson ?? {}),
        visualStyle: resolvedVisualStyle,
        targetDurationSec: resolvedTargetDurationSec,
        ...(params.animateAll ? { animateAi: true } : {}),
      };

      this.deps.repo.updateRun(runId, {
        category: picked.category,
        topic: picked.topic,
        hookFormula: picked.hookFormula,
        overridesJson: overrides,
        status: 'RESEARCHING',
        lastError: null,
      });

      const research = await this.deps.mcp.callTool<ResearchTopicOutput>('research_topic', {
        runId,
        category: picked.category,
        topic: picked.topic,
        angle: picked.angle,
        ...(overrides.llmModel ? { llmModel: overrides.llmModel } : {}),
      });

      this.deps.repo.updateRun(runId, { status: 'SCRIPTING' });

      const script = await this.deps.mcp.callTool<WriteScriptOutput>(
        'write_script_and_storyboard',
        {
          runId,
          researchPath: research.researchPath,
          hookFormula: picked.hookFormula,
          targetDurationSec: resolvedTargetDurationSec,
          visualStyle: resolvedVisualStyle,
          ...(overrides.llmModel ? { llmModel: overrides.llmModel } : {}),
        },
      );

      this.deps.repo.updateRun(runId, { status: 'PRODUCING' });

      await this.generateNarrationStage(runId, script.narrationText, overrides);
      await this.generateScenesStage(runId, selectScenes(script.scenes), overrides);
      await this.renderShortStage(runId, run.version, overrides);
      await this.submitForApprovalStage(runId);

      return this.requireRun(runId);
    } catch (err) {
      await this.handleRunFailure(runId, err);
      throw err;
    }
  }

  private async generateNarrationStage(
    runId: string,
    narrationText: string,
    overrides: RunOverrides,
  ): Promise<GenerateNarrationOutput> {
    return this.deps.mcp.callTool<GenerateNarrationOutput>('generate_narration', {
      runId,
      narrationText,
      ...(overrides.ttsProvider ? { provider: overrides.ttsProvider } : {}),
      ...(overrides.ttsVoice ? { voice: overrides.ttsVoice } : {}),
    });
  }

  private async generateScenesStage(
    runId: string,
    scenes: ScenePlan[],
    overrides: RunOverrides,
    onSceneComplete?: (sceneIndex: number) => void,
    reuseExistingImage = false,
  ): Promise<GenerateSceneVisualOutput[]> {
    const runRecord = this.deps.repo.getRun(runId);
    const visualStyle = overrides.visualStyle;
    const hybridAllowed =
      overrides.animateAi === undefined &&
      this.deps.config.hybridAiVideoEnabled &&
      !this.deps.config.deferAiVideoToApproval &&
      this.hasVideoAnimatorConfigured();
    const maxHybrid = this.deps.config.maxHybridAiScenes;
    let hybridUsed = 0;

    const plannedCalls = scenes.map((scene) => {
      let animateAi: boolean | undefined = overrides.animateAi;
      if (animateAi === undefined && hybridAllowed && scene.animateWithAi && hybridUsed < maxHybrid) {
        animateAi = true;
        hybridUsed += 1;
      }
      return { scene, animateAi };
    });

    const animatedCount = plannedCalls.filter((item) => item.animateAi === true).length;
    const isModalActive =
      this.deps.config.videoProvider !== 'fal' &&
      Boolean(this.deps.config.modalVideoUrl && this.deps.config.modalApiToken);
    const concurrency =
      animatedCount > 1
        ? isModalActive
          ? Math.max(1, this.deps.config.modalVideoConcurrency ?? 4)
          : 2
        : 1;

    const results: GenerateSceneVisualOutput[] = new Array(plannedCalls.length);

    const runOne = async (idx: number): Promise<void> => {
      const { scene, animateAi } = plannedCalls[idx]!;
      const output = await this.deps.mcp.callTool<GenerateSceneVisualOutput>(
        'generate_scene_visual',
        {
          runId,
          sceneIndex: scene.index,
          visualPrompt: scene.visualPrompt,
          ...(scene.motionPrompt ? { motionPrompt: scene.motionPrompt } : {}),
          aspectRatio: '9:16',
          durationSec: animateAi ? this.deps.config.falVideoDurationSec : scene.durationSec,
          ...(reuseExistingImage ? { reuseExistingImage: true } : {}),
          ...(overrides.imageModel ? { imageModel: overrides.imageModel } : {}),
          ...(animateAi !== undefined ? { animateAi } : {}),
          ...(overrides.videoModel ? { videoModel: overrides.videoModel } : {}),
          ...(visualStyle ? { visualStyle } : {}),
          ...(runRecord?.category ? { category: runRecord.category } : {}),
          ...(runRecord?.topic ? { topic: runRecord.topic } : {}),
          ...(scene.narrationExcerpt ? { narrationExcerpt: scene.narrationExcerpt } : {}),
          ...(scene.cameraMotion ? { cameraMotion: scene.cameraMotion } : {}),
          ...(scene.overlayEmphasis ? { overlayEmphasis: scene.overlayEmphasis } : {}),
          ...(scene.pixelScene ? { pixelScene: scene.pixelScene } : {}),
          ...(scene.pixelExpression ? { pixelExpression: scene.pixelExpression } : {}),
          ...(scene.pixelAction ? { pixelAction: scene.pixelAction } : {}),
        },
      );
      results[idx] = output;
      onSceneComplete?.(scene.index);
    };

    // When generating brand-new scenes in parallel (e.g. /gerar animar), generate the first scene
    // first so scene-1.png is written on disk and acts as the visual continuity anchor for scenes 2..N.
    let nextIdx = 0;
    if (concurrency > 1 && !reuseExistingImage && plannedCalls.length > 1) {
      await runOne(0);
      nextIdx = 1;
    }

    const runWorker = async (): Promise<void> => {
      while (true) {
        const myIdx = nextIdx++;
        if (myIdx >= plannedCalls.length) return;
        await runOne(myIdx);
      }
    };

    const remaining = Math.max(0, plannedCalls.length - nextIdx);
    const workerCount = Math.min(concurrency, remaining);
    if (workerCount > 0) {
      await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
    }
    return results;
  }

  private async renderShortStage(
    runId: string,
    version: number,
    overrides: RunOverrides,
    excludeTrackId?: string,
    plan?: RevisionPlan,
  ): Promise<RenderShortToolOutput> {
    const forceImageOnly = overrides.animateAi === false && plan?.overrides?.animateAi !== true;
    const result = await this.deps.mcp.callTool<RenderShortToolOutput>('render_short', {
      runId,
      version,
      ...(overrides.musicTrackId ? { musicTrackId: overrides.musicTrackId } : {}),
      ...(excludeTrackId ? { excludeTrackId } : {}),
      ...(overrides.captionStyle ? { captionStyle: overrides.captionStyle } : {}),
      ...(forceImageOnly ? { forceImageOnly: true } : {}),
    });

    if (result.musicTrackUsed) {
      this.deps.repo.setSetting(musicTrackSettingKey(runId), result.musicTrackUsed);
    }

    return result;
  }

  private async submitForApprovalStage(runId: string): Promise<SubmitForApprovalOutput> {
    const result = await this.deps.mcp.callTool<SubmitForApprovalOutput>('submit_for_approval', {
      runId,
    });

    this.deps.repo.updateRun(runId, {
      status: 'AWAITING_APPROVAL',
      lastError: null,
      ...(result.telegramMessageId !== undefined
        ? { telegramMessageId: result.telegramMessageId }
        : {}),
      ...(result.telegramVideoMessageId !== undefined
        ? { telegramVideoMessageId: result.telegramVideoMessageId }
        : {}),
    });

    return result;
  }

  private loadPendingRevision(runId: string): PendingRevisionState | null {
    const raw = this.deps.repo.getSetting(pendingRevisionSettingKey(runId));
    if (!raw || !raw.trim()) {
      return null;
    }
    return JSON.parse(raw) as PendingRevisionState;
  }

  private savePendingRevision(runId: string, state: PendingRevisionState): void {
    this.deps.repo.setSetting(pendingRevisionSettingKey(runId), JSON.stringify(state));
  }

  private clearPendingRevision(runId: string): void {
    this.deps.repo.deleteSetting(pendingRevisionSettingKey(runId));
  }

  private syncBacklogAlertFlag(currentPendingCount?: number): void {
    const pendingCount = currentPendingCount ?? this.deps.repo.countByStatus('AWAITING_APPROVAL');
    if (
      pendingCount < this.deps.config.maxPendingApprovals &&
      this.deps.repo.getSetting(BACKLOG_ALERT_SENT_KEY) === 'true'
    ) {
      this.deps.repo.setSetting(BACKLOG_ALERT_SENT_KEY, 'false');
    }
  }

  private async handleRunFailure(runId: string, err: unknown): Promise<void> {
    const message = err instanceof Error ? err.message : String(err);
    this.deps.repo.updateRun(runId, {
      status: 'FAILED',
      lastError: message,
    });
    if (this.deps.notifyRunFailed) {
      await this.deps.notifyRunFailed(runId, message);
      if (err && typeof err === 'object') {
        (err as { ownerNotified?: boolean }).ownerNotified = true;
      }
    }
  }

  private requireRun(runId: string): RunRecord {
    const run = this.deps.repo.getRun(runId);
    if (!run) {
      throw new Error(`Run not found: ${runId}`);
    }
    return run;
  }
}
