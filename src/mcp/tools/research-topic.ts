import { z } from 'zod';
import { CATEGORIES, type ResearchDossier } from '../../types.js';
import type { CasuloRepository } from '../../db/repository.js';
import type { ArtifactStore } from '../../storage/artifacts.js';
import type { GeminiProvider } from '../../providers/gemini.js';
import { estimateCostUsd } from '../../utils/cost.js';
import { isHttpUrl } from '../../utils/url.js';

export { isHttpUrl };

export const researchTopicInputSchema = z.object({
  runId: z.string().min(1),
  category: z.enum(CATEGORIES),
  topic: z.string().min(1),
  angle: z.string().optional(),
  llmModel: z.string().optional(),
});

export type ResearchTopicInput = z.infer<typeof researchTopicInputSchema>;

export interface ResearchTopicOutput extends ResearchDossier {
  researchPath: string;
  estimatedCostUsd: number;
}

export interface ResearchTopicDeps {
  repo: CasuloRepository;
  store: ArtifactStore;
  gemini: GeminiProvider;
}

const MIN_VERIFIABLE_FACTS = 3;

export async function researchTopic(
  deps: ResearchTopicDeps,
  rawInput: ResearchTopicInput,
): Promise<ResearchTopicOutput> {
  const input = researchTopicInputSchema.parse(rawInput);

  if (!deps.repo.getRun(input.runId)) {
    deps.repo.createRun({
      id: input.runId,
      slotKey: `mcp:${input.runId}`,
      replacementCount: 0,
      status: 'RESEARCHING',
      category: input.category,
      topic: input.topic,
    });
  }

  const dossier = await deps.gemini.researchWithSearch({
    topic: input.topic,
    category: input.category,
    angle: input.angle,
    model: input.llmModel,
  });

  const validFacts = dossier.facts
    .filter((fact) => fact.claim.trim().length > 0 && isHttpUrl(fact.sourceUrl))
    .map((fact) => ({
      ...fact,
      sourceUrl: fact.sourceUrl.trim(),
    }));

  if (validFacts.length < MIN_VERIFIABLE_FACTS) {
    throw new Error(
      `Pesquisa insuficiente para "${input.topic}": encontrados ${validFacts.length} fatos com fonte verificável (sourceUrl), mínimo exigido é ${MIN_VERIFIABLE_FACTS} fatos.`,
    );
  }

  const enrichedDossier: ResearchDossier = {
    runId: input.runId,
    category: input.category,
    topic: dossier.topic?.trim() || input.topic,
    ...(dossier.angle?.trim() || input.angle
      ? { angle: dossier.angle?.trim() || input.angle }
      : {}),
    facts: validFacts,
    summary: dossier.summary,
    caveats: dossier.caveats ?? [],
    researchedAt: dossier.researchedAt ?? new Date().toISOString(),
  };

  const researchPath = await deps.store.writeJson(input.runId, 'research.json', enrichedDossier);
  const resolvedLlmModel = input.llmModel ?? deps.gemini.defaultLlmModel ?? 'gemini-3.5-flash-lite';
  const costKind = resolvedLlmModel.includes('pro') ? 'gemini_pro_text' : 'gemini_flash_search';
  const estimatedCostUsd = estimateCostUsd(costKind);
  deps.repo.recordCostEvent({
    runId: input.runId,
    stage: 'pesquisa',
    tool: 'gemini_search',
    model: resolvedLlmModel,
    amountUsd: estimatedCostUsd,
  });

  return {
    ...enrichedDossier,
    researchPath,
    estimatedCostUsd,
  };
}
