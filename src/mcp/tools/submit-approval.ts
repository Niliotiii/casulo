import { z } from 'zod';
import type { CasuloRepository } from '../../db/repository.js';
import type { ArtifactStore } from '../../storage/artifacts.js';
import { ensureRunRecord } from './ensure-run.js';

export const submitForApprovalInputSchema = z.object({
  runId: z.string().min(1),
});

export type SubmitForApprovalInput = z.input<typeof submitForApprovalInputSchema>;

export interface ApprovalNotificationResult {
  telegramMessageId: number;
  telegramVideoMessageId?: number;
}

export type ApprovalNotifier = (runId: string) => Promise<ApprovalNotificationResult>;

export interface SubmitForApprovalOutput {
  runId: string;
  status: 'AWAITING_APPROVAL';
  telegramMessageId: number;
  telegramVideoMessageId?: number;
  videoPath: string;
}

export interface SubmitForApprovalDeps {
  repo: CasuloRepository;
  store: ArtifactStore;
  notifyOwner: ApprovalNotifier;
}

export async function submitForApproval(
  deps: SubmitForApprovalDeps,
  rawInput: SubmitForApprovalInput,
): Promise<SubmitForApprovalOutput> {
  const input = submitForApprovalInputSchema.parse(rawInput);

  const run = ensureRunRecord(deps.repo, input.runId, { status: 'PRODUCING' });
  const videoPath = deps.store.getOutputVideoPath(input.runId, run.version);
  if (!deps.store.exists(videoPath)) {
    throw new Error(
      `Rendered video not found for run "${input.runId}" (v${run.version}): ${videoPath}`,
    );
  }

  const notification = await deps.notifyOwner(input.runId);

  deps.repo.updateRun(input.runId, {
    status: 'AWAITING_APPROVAL',
    telegramMessageId: notification.telegramMessageId,
    ...(notification.telegramVideoMessageId !== undefined
      ? { telegramVideoMessageId: notification.telegramVideoMessageId }
      : {}),
  });

  return {
    runId: input.runId,
    status: 'AWAITING_APPROVAL',
    telegramMessageId: notification.telegramMessageId,
    ...(notification.telegramVideoMessageId !== undefined
      ? { telegramVideoMessageId: notification.telegramVideoMessageId }
      : {}),
    videoPath,
  };
}
