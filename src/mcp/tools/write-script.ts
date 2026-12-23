import fs from 'node:fs';
import { z } from 'zod';
import { CATEGORIES, type ResearchDossier, type ScriptStoryboard } from '../../types.js';
import type { CasuloRepository } from '../../db/repository.js';
import type { ArtifactStore } from '../../storage/artifacts.js';
import type { GeminiProvider } from '../../providers/gemini.js';
import { estimateCostUsd } from '../../utils/cost.js';

export const writeScriptInputSchema = z.object({
  runId: z.string().min(1),
  researchPath: z.string().min(1),
  hookFormula: z.string().min(1),
  feedback: z.string().optional(),
  previousScriptPath: z.string().optional(),
  llmModel: z.string().optional(),
});

export type WriteScriptInput = z.infer<typeof writeScriptInputSchema>;

export const scenePlanSchema = z.object({
  index: z.number().int().positive(),
  durationSec: z.number().positive(),
  visualPrompt: z.string().min(1),
  cameraMotion: z.enum(['zoom_in', 'zoom_out', 'pan_left', 'pan_right', 'diagonal_drift']),
  overlayEmphasis: z.string().optional(),
});

export const scriptStoryboardSchema = z.object({
  narrationText: z.string().min(1),
  estimatedSeconds: z.number().positive(),
  scenes: z.array(scenePlanSchema).min(5).max(7),
  musicMood: z.enum(['suspense', 'science', 'finance', 'history', 'neutral']),
  factCheckNotes: z.array(z.string()).optional(),
});

export interface WriteScriptOutput extends ScriptStoryboard {
  scriptPath: string;
  estimatedCostUsd: number;
}

export interface WriteScriptDeps {
  repo: CasuloRepository;
  store: ArtifactStore;
  gemini: GeminiProvider;
}

const researchFactSchema = z.object({
  claim: z.string().min(1),
  numbersOrDates: z.string().optional(),
  sourceTitle: z.string().default(''),
  sourceUrl: z.string().min(1),
});

const researchFileSchema = z.object({
  runId: z.string().optional(),
  category: z.enum(CATEGORIES).optional(),
  topic: z.string().min(1),
  angle: z.string().optional(),
  facts: z.array(researchFactSchema).min(1),
  summary: z.string().default(''),
  caveats: z.array(z.string()).optional(),
});

function buildScriptPrompt(params: {
  research: ResearchDossier;
  hookFormula: string;
  feedback?: string;
  previousScriptRaw?: string;
}): string {
  const factsText = params.research.facts
    .map(
      (fact, idx) =>
        `${idx + 1}. ${fact.claim}${fact.numbersOrDates ? ` [${fact.numbersOrDates}]` : ''} — Fonte: ${fact.sourceTitle || fact.sourceUrl} (${fact.sourceUrl})`,
    )
    .join('\n');

  const revisionSection =
    params.feedback || params.previousScriptRaw
      ? [
          '',
          'REVISÃO SOLICITADA PELO EDITOR:',
          params.feedback ? `Feedback: ${params.feedback}` : undefined,
          params.previousScriptRaw ? `Roteiro anterior:\n${params.previousScriptRaw}` : undefined,
        ]
          .filter((line): line is string => line !== undefined)
          .join('\n')
      : undefined;

  return [
    'Você é roteirista sênior de YouTube Shorts em Português do Brasil (pt-BR).',
    'Escreva um roteiro autoral, denso e envolvente ancorado EXCLUSIVAMENTE nos fatos verificados abaixo.',
    '',
    `Tema: ${params.research.topic}`,
    params.research.category ? `Categoria: ${params.research.category}` : undefined,
    params.research.angle ? `Ângulo: ${params.research.angle}` : undefined,
    `Fórmula de gancho obrigatória: "${params.hookFormula}"`,
    `Resumo da pesquisa: ${params.research.summary}`,
    '',
    'Fatos verificados disponíveis (NÃO invente dados, números ou eventos fora desta lista):',
    factsText,
    revisionSection,
    '',
    'Estrutura narrativa obrigatória em 4 atos:',
    '1. Gancho (0–3s): abertura impactante usando a fórmula de gancho.',
    '2. Premissa factual (3–12s): contexto real e números/datas do dossiê de pesquisa.',
    '3. Efeito dominó (12–28s): cadeia causal surpreendente mostrando o que mudaria na prática.',
    '4. Fechamento provocativo (28–35s): conclusão memorável ou pergunta que gera debate.',
    '',
    'Restrições técnicas obrigatórias:',
    '- Duração-alvo da narração: 25 a 35 segundos (~65 a 95 palavras em pt-BR, ritmo ~155–175 palavras/min).',
    '- Storyboard com EXATAMENTE 5 a 7 cenas (scenes) numeradas sequencialmente (index 1..N).',
    '- Cada cena deve ter visualPrompt cinematográfico detalhado para formato vertical 9:16, sem texto embutido na imagem.',
    '- cameraMotion deve ser um de: zoom_in, zoom_out, pan_left, pan_right, diagonal_drift.',
    '- musicMood deve ser um de: suspense, science, finance, history, neutral.',
    '- factCheckNotes deve listar os dados/fontes do dossiê efetivamente citados.',
    '',
    'Responda EXCLUSIVAMENTE com um objeto JSON válido com estas chaves exatas:',
    '{',
    '  "narrationText": string,',
    '  "estimatedSeconds": number,',
    '  "scenes": [',
    '    { "index": number, "durationSec": number, "visualPrompt": string, "cameraMotion": "zoom_in"|"zoom_out"|"pan_left"|"pan_right"|"diagonal_drift", "overlayEmphasis"?: string }',
    '  ],',
    '  "musicMood": "suspense"|"science"|"finance"|"history"|"neutral",',
    '  "factCheckNotes": string[]',
    '}',
  ]
    .filter((line): line is string => line !== undefined)
    .join('\n');
}

export async function writeScriptAndStoryboard(
  deps: WriteScriptDeps,
  rawInput: WriteScriptInput,
): Promise<WriteScriptOutput> {
  const input = writeScriptInputSchema.parse(rawInput);

  const researchPath = deps.store.resolvePathInsideDataDir(input.researchPath);
  const researchRaw = await fs.promises.readFile(researchPath, 'utf8');
  const research = researchFileSchema.parse(JSON.parse(researchRaw)) as ResearchDossier;

  if (!deps.repo.getRun(input.runId)) {
    deps.repo.createRun({
      id: input.runId,
      slotKey: `mcp:${input.runId}`,
      replacementCount: 0,
      status: 'SCRIPTING',
      category: research.category ?? 'ciencia',
      topic: research.topic,
      hookFormula: input.hookFormula,
    });
  }

  let previousScriptRaw: string | undefined;
  if (input.previousScriptPath) {
    const previousScriptPath = deps.store.resolvePathInsideDataDir(input.previousScriptPath);
    previousScriptRaw = await fs.promises.readFile(previousScriptPath, 'utf8');
  }

  const prompt = buildScriptPrompt({
    research,
    hookFormula: input.hookFormula,
    feedback: input.feedback,
    previousScriptRaw,
  });

  const rawStoryboard = await deps.gemini.generateStructuredJson({
    prompt,
    schema: scriptStoryboardSchema,
    model: input.llmModel,
    temperature: 0.7,
  });

  // Re-validate explicitly in case provider is mocked or skips schema execution
  const storyboard = scriptStoryboardSchema.parse(rawStoryboard);

  const scriptPath = await deps.store.writeJson(input.runId, 'script.json', storyboard);
  const costKind = input.llmModel?.includes('pro') ? 'gemini_pro_text' : 'gemini_flash_text';
  const estimatedCostUsd = estimateCostUsd(costKind);
  deps.repo.addCost(input.runId, estimatedCostUsd);

  return {
    ...storyboard,
    scriptPath,
    estimatedCostUsd,
  };
}
