import type { CasuloRepository } from '../../db/repository.js';
import type { Category, RunRecord, RunStatus } from '../../types.js';

export interface EnsureRunDefaults {
  status?: RunStatus;
  category?: Category;
  version?: number;
}

export function ensureRunRecord(
  repo: CasuloRepository,
  runId: string,
  defaults: EnsureRunDefaults = {},
): RunRecord {
  const existing = repo.getRun(runId);
  if (existing) {
    return existing;
  }

  return repo.createRun({
    id: runId,
    slotKey: `mcp:${runId}`,
    replacementCount: 0,
    status: defaults.status ?? 'PRODUCING',
    category: defaults.category ?? 'ciencia',
    version: defaults.version ?? 1,
  });
}
