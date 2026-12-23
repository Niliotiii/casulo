import crypto from 'node:crypto';
import path from 'node:path';
import type { AppConfig } from '../config.js';
import type { CasuloRepository } from '../db/repository.js';
import type { InternalMcpClient } from '../mcp/client.js';
import type { GenerateNarrationOutput } from '../mcp/tools/generate-narration.js';
import type { GenerateSceneVisualOutput } from '../mcp/tools/generate-scene.js';
import type { PickTopicOutput } from '../mcp/tools/pick-topic.js';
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
  ScenePlan,
  ScriptStoryboard,
} from '../types.js';
import { planRevision } from './revision-planner.js';

export const BACKLOG_ALERT_SENT_KEY = 'backlog_alert_sent';

function musicTrackSettingKey(runId: string): string {
  return `run:${runId}:music_track`;
}

function mergeRevisionOverrides(
  existing: RunOverrides | null | undefined,
  plan: RevisionPlan,
): RunOverrides {
  const merged: RunOverrides = { ...(existing ?? {}) };
  const incoming = plan.overrides;
  if (incoming) {
    if (incoming.imageModel !== undefined) merged.imageModel = incoming.imageModel;
    if (incoming.ttsProvider !== undefined) merged.ttsProvider = incoming.ttsProvider;
    if (incoming.voice !== undefined) merged.ttsVoice = incoming.voice;
    if (incoming.animateAi !== undefined) merged.animateAi = incoming.animateAi;
    if (incoming.videoModel !== undefined) merged.videoModel = incoming.videoModel;
    if (incoming.captionStyle !== undefined) merged.captionStyle = incoming.captionStyle;
    if (incoming.musicTrackId !== undefined) merged.musicTrackId = incoming.musicTrackId;
  }
  if (plan.changeMusicTrack && incoming?.musicTrackId === undefined) {
    delete merged.musicTrackId;
  }
  return merged;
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
        this.deps.repo.setSetting(BACKLOG_ALERT_SENT_KEY, 'true');
        await this.deps.notifyOwnerAlert?.(
          `Fila de aprovação atingiu ${pendingCount} vídeos pendentes (limite: ${this.deps.config.maxPendingApprovals}). Geração agendada pausada automaticamente até o backlog diminuir.`,
        );
      }
      return null;
    }

    this.syncBacklogAlertFlag(pendingCount);
    return this.executeNewRun({ slotKey, replacementCount: 0, category });
  }

  async startManualRun(category?: Category): Promise<RunRecord> {
    const slotKey = `manual:${new Date().toISOString()}`;
    return this.executeNewRun({ slotKey, replacementCount: 0, category });
  }

  async reviseRun(runId: string, feedbackText: string): Promise<RunRecord> {
    const run = this.requireRun(runId);

    try {
      const script = await this.deps.store.readJson<ScriptStoryboard>(runId, 'script.json');
      const plan = await planRevision(this.deps.gemini, {
        feedback: feedbackText,
        script,
        llmModel: run.overridesJson?.llmModel ?? this.deps.config.defaultLlmModel,
      });

      const nextVersion = run.version + 1;
      const mergedOverrides = mergeRevisionOverrides(run.overridesJson, plan);
      const excludeTrackId =
        plan.changeMusicTrack && !plan.overrides?.musicTrackId
          ? (this.deps.repo.getSetting(musicTrackSettingKey(runId)) ??
            run.overridesJson?.musicTrackId ??
            undefined)
          : undefined;

      this.deps.repo.updateRun(runId, {
        status: 'REVISING',
        version: nextVersion,
        overridesJson: toOverridesOrNull(mergedOverrides),
        lastError: null,
      });

      this.deps.repo.addRevision({
        runId,
        version: nextVersion,
        feedbackText,
        revisionPlan: plan,
      });

      switch (plan.target) {
        case 'render_only': {
          await this.renderShortStage(runId, nextVersion, mergedOverrides, excludeTrackId);
          break;
        }
        case 'scenes_only': {
          const targetScenes = selectScenes(script.scenes, plan.sceneIndices);
          await this.generateScenesStage(runId, targetScenes, mergedOverrides);
          await this.renderShortStage(runId, nextVersion, mergedOverrides, excludeTrackId);
          break;
        }
        case 'narration_only': {
          await this.generateNarrationStage(runId, script.narrationText, mergedOverrides);
          await this.renderShortStage(runId, nextVersion, mergedOverrides, excludeTrackId);
          break;
        }
        case 'script_revision': {
          const runDir = this.deps.store.getRunDir(runId);
          let researchPath = path.join(runDir, 'research.json');
          if (plan.needsNewResearch) {
            const research = await this.deps.mcp.callTool<ResearchTopicOutput>('research_topic', {
              runId,
              category: run.category,
              topic: run.topic ?? runId,
              ...(mergedOverrides.llmModel ? { llmModel: mergedOverrides.llmModel } : {}),
            });
            researchPath = research.researchPath;
          }

          const newScript = await this.deps.mcp.callTool<WriteScriptOutput>(
            'write_script_and_storyboard',
            {
              runId,
              researchPath,
              hookFormula: run.hookFormula ?? 'E se...',
              feedback: plan.instructions ?? feedbackText,
              previousScriptPath: path.join(runDir, 'script.json'),
              ...(mergedOverrides.llmModel ? { llmModel: mergedOverrides.llmModel } : {}),
            },
          );

          await this.generateNarrationStage(runId, newScript.narrationText, mergedOverrides);
          const targetScenes = selectScenes(newScript.scenes, plan.sceneIndices);
          await this.generateScenesStage(runId, targetScenes, mergedOverrides);
          await this.renderShortStage(runId, nextVersion, mergedOverrides, excludeTrackId);
          break;
        }
        case 'full_restart': {
          const picked = await this.deps.mcp.callTool<PickTopicOutput>('pick_topic', {
            category: run.category,
            excludeTopicIds: [runId],
          });

          this.deps.repo.updateRun(runId, {
            category: picked.category,
            topic: picked.topic,
            hookFormula: picked.hookFormula,
            lastError: null,
          });

          const research = await this.deps.mcp.callTool<ResearchTopicOutput>('research_topic', {
            runId,
            category: picked.category,
            topic: picked.topic,
            angle: picked.angle,
            ...(mergedOverrides.llmModel ? { llmModel: mergedOverrides.llmModel } : {}),
          });

          const newScript = await this.deps.mcp.callTool<WriteScriptOutput>(
            'write_script_and_storyboard',
            {
              runId,
              researchPath: research.researchPath,
              hookFormula: picked.hookFormula,
              ...(mergedOverrides.llmModel ? { llmModel: mergedOverrides.llmModel } : {}),
            },
          );

          await this.generateNarrationStage(runId, newScript.narrationText, mergedOverrides);
          await this.generateScenesStage(runId, selectScenes(newScript.scenes), mergedOverrides);
          await this.renderShortStage(runId, nextVersion, mergedOverrides, excludeTrackId);
          break;
        }
      }

      await this.submitForApprovalStage(runId);
      return this.requireRun(runId);
    } catch (err) {
      await this.handleRunFailure(runId, err);
      throw err;
    }
  }

  async approveAndPublishRun(runId: string): Promise<RunRecord> {
    const run = this.requireRun(runId);
    if (
      run.status === 'PUBLISHED' ||
      run.status === 'UPLOADED_PRIVATE' ||
      run.status === 'DISCARDED'
    ) {
      throw new Error(`Cannot approve run "${runId}" in status ${run.status}`);
    }

    this.deps.repo.updateRun(runId, { status: 'APPROVED', lastError: null });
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

  async discardRun(runId: string): Promise<DiscardRunResult> {
    const run = this.requireRun(runId);
    const discarded = this.deps.repo.updateRun(runId, {
      status: 'DISCARDED',
      lastError: null,
    });
    this.syncBacklogAlertFlag();

    if (run.replacementCount >= this.deps.config.maxAutoReplacementsPerSlot) {
      await this.deps.notifyOwnerAlert?.(
        `Limite de substituições automáticas atingido (${this.deps.config.maxAutoReplacementsPerSlot}) para o slot ${run.slotKey}. Nenhuma nova tentativa será iniciada automaticamente.`,
      );
      return { discarded, replacement: null, capReached: true };
    }

    const replacement = await this.executeNewRun({
      slotKey: run.slotKey,
      replacementCount: run.replacementCount + 1,
      excludeTopicIds: [run.id],
    });

    return { discarded, replacement, capReached: false };
  }

  async retryFailedRun(runId: string): Promise<RunRecord> {
    let run = this.requireRun(runId);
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
        const picked = await this.deps.mcp.callTool<PickTopicOutput>('pick_topic', {
          category: run.category,
        });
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

  private async executeNewRun(params: {
    slotKey: string;
    replacementCount: number;
    category?: Category;
    excludeTopicIds?: string[];
  }): Promise<RunRecord> {
    const runId = this.generateRunId();
    const run = this.deps.repo.createRun({
      id: runId,
      slotKey: params.slotKey,
      replacementCount: params.replacementCount,
      status: 'PENDING',
      category: params.category ?? 'ciencia',
      version: 1,
    });
    const overrides = run.overridesJson ?? {};

    try {
      const pickArgs: Record<string, unknown> = {};
      if (params.category) pickArgs.category = params.category;
      if (params.excludeTopicIds && params.excludeTopicIds.length > 0) {
        pickArgs.excludeTopicIds = params.excludeTopicIds;
      }

      const picked = await this.deps.mcp.callTool<PickTopicOutput>('pick_topic', pickArgs);

      this.deps.repo.updateRun(runId, {
        category: picked.category,
        topic: picked.topic,
        hookFormula: picked.hookFormula,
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
  ): Promise<GenerateSceneVisualOutput[]> {
    const results: GenerateSceneVisualOutput[] = [];
    for (const scene of scenes) {
      const output = await this.deps.mcp.callTool<GenerateSceneVisualOutput>(
        'generate_scene_visual',
        {
          runId,
          sceneIndex: scene.index,
          visualPrompt: scene.visualPrompt,
          aspectRatio: '9:16',
          durationSec: scene.durationSec,
          ...(overrides.imageModel ? { imageModel: overrides.imageModel } : {}),
          ...(overrides.animateAi !== undefined ? { animateAi: overrides.animateAi } : {}),
          ...(overrides.videoModel ? { videoModel: overrides.videoModel } : {}),
        },
      );
      results.push(output);
    }
    return results;
  }

  private async renderShortStage(
    runId: string,
    version: number,
    overrides: RunOverrides,
    excludeTrackId?: string,
  ): Promise<RenderShortToolOutput> {
    const result = await this.deps.mcp.callTool<RenderShortToolOutput>('render_short', {
      runId,
      version,
      ...(overrides.musicTrackId ? { musicTrackId: overrides.musicTrackId } : {}),
      ...(excludeTrackId ? { excludeTrackId } : {}),
      ...(overrides.captionStyle ? { captionStyle: overrides.captionStyle } : {}),
      ...(overrides.animateAi === false ? { forceImageOnly: true } : {}),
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
    await this.deps.notifyRunFailed?.(runId, message);
  }

  private requireRun(runId: string): RunRecord {
    const run = this.deps.repo.getRun(runId);
    if (!run) {
      throw new Error(`Run not found: ${runId}`);
    }
    return run;
  }
}
