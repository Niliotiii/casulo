import fs from 'node:fs';
import { z } from 'zod';
import { CATEGORIES, type ResearchDossier, type ScriptStoryboard } from '../../types.js';
import type { CasuloRepository } from '../../db/repository.js';
import type { ArtifactStore } from '../../storage/artifacts.js';
import type { GeminiProvider } from '../../providers/gemini.js';
import { estimateCostUsd } from '../../utils/cost.js';
import { detectCustomTopicFormat, inferHookFormat } from './pick-topic.js';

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
  animateWithAi: z.boolean().optional(),
  motionPrompt: z.string().optional(),
});

export const scriptStoryboardSchema = z.object({
  titleCard: z.string().min(1).max(60).optional(),
  characterSheet: z.string().min(1).max(240).optional(),
  narrationText: z.string().min(1),
  estimatedSeconds: z.number().positive(),
  scenes: z.array(scenePlanSchema).min(5).max(10),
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

  const isHowFormat =
    inferHookFormat(params.hookFormula) === 'how' ||
    detectCustomTopicFormat(params.research.topic) === 'how';

  const narrativeBeats = isHowFormat
    ? [
        '- Formato narrativo: EXPLICATIVO ("Como foi feito / Como funciona na prática") — NÃO transforme em hipótese "e se...".',
        '- Estrutura em 4 batidas rápidas:',
        '  1. Gancho instantâneo (0–2s): entra direto na pergunta/mistério usando a fórmula de gancho ("Como..."), sem saudações nem introdução.',
        '  2. Escala do desafio ou quebra de mito (2–10s): fato/número/data impressionante do dossiê que mostra por que aquilo parecia impossível ou desmonta o mito popular.',
        '  3. Mecanismo passo a passo (10–27s): mostra visualmente COMO realmente foi construído ou funciona na prática (etapa → truque de engenharia/ciência/economia → resultado concreto).',
        '  4. Virada final (27–35s): detalhe surpreendente de bastidores ou provocação rápida que gera comentários.',
      ]
    : [
        '- Formato narrativo: ESPECULATIVO ("E se...") ancorado em fatos reais.',
        '- Estrutura em 4 batidas rápidas:',
        '  1. Gancho instantâneo (0–2s): entra direto na ação usando a fórmula de gancho, sem saudações nem introdução.',
        '  2. Premissa real (2–10s): fato/número/data concreta do dossiê de pesquisa que prova por que isso importa.',
        '  3. Escada de consequências (10–27s): efeito dominó visual passo a passo (problema → reação → consequência ainda mais louca).',
        '  4. Virada final (27–35s): fechamento memorável ou provocação rápida que gera comentários.',
      ];

  const titleCardExamples = isHowFormat
    ? '(ex.: "COMO ERGUERAM ISSO?!", "O SEGREDO DAS PIRÂMIDES", "CABOS NO FUNDO DO MAR")'
    : '(ex.: "SEUS BANCOS FECHARAM?!", "UM TIRO A 4 KM?")';

  return [
    'Você é roteirista e diretor de YouTube Shorts virais em Português do Brasil (pt-BR), no estilo dinâmico de canais como Agora Eu Sei Como, MegaBrain e WikiViki Clips.',
    'Escreva um roteiro viciante, visual e hiperconcreto, ancorado EXCLUSIVAMENTE nos fatos verificados abaixo.',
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
    'Tom e narrativa obrigatórios:',
    '- Fale em 2ª PESSOA DIRETA ("Você...") sempre que fizer sentido, colocando o espectador dentro da cena ou do mecanismo ("Você olha para cima...", "Você passa o cartão...", "Você ergue...").',
    '- Frases curtas, rítmicas, faladas e visuais — ZERO tom acadêmico ou enciclopédico. Use contraste surpreendente, analogias simples e visualizações concretas.',
    ...narrativeBeats,
    '',
    'Direção de arte e ritmo visual obrigatórios (consistente em TODAS as cenas):',
    '- Duração-alvo da narração: 28 a 36 segundos (~75 a 105 palavras em pt-BR, ritmo rápido ~165–185 palavras/min).',
    `- titleCard: manchete curtíssima de 2 a 5 palavras em CAIXA ALTA para aparecer no topo nos primeiros 2 segundos ${titleCardExamples}.`,
    '- Storyboard com 6 a 7 cenas bem ritmadas (scenes, numeradas 1..N).',
    '- ESTILO VISUAL FIXO em todo visualPrompt (em inglês para melhor fidelidade do Nano Banana 1K): desenho animado 2D feito à mão por um ilustrador humano — "2D hand-drawn cartoon animation frame, clean uniform black ink outlines, flat solid matte cel colors with simple crisp 2-tone shadows, subtle crisp 2D rim light separating subject from background, rich cohesive vibrant daylight palette, classic TV 2D animated series aesthetic, clear contextual storytelling environment (never an empty grey floor or blank studio void), uncluttered composition, vertical 9:16 framing".',
    '- CONSISTÊNCIA DE PERSONAGEM: se houver protagonista ou personagem recorrente no roteiro, defina "characterSheet" em inglês (idade, cabelo, expressão típica e roupa fixa — ex.: "curious young man with short messy brown hair, round glasses, teal jacket, dark pants") e repita EXATAMENTE essa mesma descrição em cada visualPrompt em que ele aparecer.',
    '- CENÁRIO SEMPRE CONTEXTUALIZADO: toda cena deve especificar um ambiente concreto e reconhecível com elementos de apoio coerentes com o tema (NUNCA chão cinza vazio, fundo branco liso ou vazio de estúdio), mantendo o fundo limpo sem poluição visual para destacar o sujeito em primeiro plano.',
    '- REGRAS RÍGIDAS ANTI-CARA-DE-IA em TODA cena:',
    '  * Máximo 1 a 3 personagens expressivos ou objetos icônicos em primeiro plano bem claros (NUNCA multidões distantes, mercados lotados ou dezenas de rostos pequenos).',
    '  * ZERO texto, ZERO letras, ZERO números, ZERO placas escritas e ZERO calendários/telas com palavras dentro da imagem (represente ideias visualmente sem escrita).',
    '  * ZERO render 3D, ZERO brilho neon roxo/laranja artificial, ZERO partículas flutuantes, ZERO gradiente airbrushed e ZERO textura granulada.',
    '- Varie os enquadramentos entre cenas (medium shot, expressive close-up, clean wide shot, over-the-shoulder, simple visual gag).',
    '- Marque animateWithAi: true APENAS na cena 1 (gancho inicial de máximo impacto) com durationSec: 4.5 (ou no máximo 2 cenas se houver um clímax visual indispensável), preenchendo motionPrompt em inglês descrevendo UMA ÚNICA micro-ação curta e concreta que caiba em ~3,5s (animando apenas elementos já visíveis no visualPrompt) + UM ÚNICO movimento de câmera suave e contínuo, sem cortes (ex.: "smooth 2D cartoon animation, character widens eyes and leans back slightly as a single sheet of paper lifts off the desk, slow continuous camera push-in"). Nas demais cenas estáticas, deixe animateWithAi: false com durationSec entre 3.5 e 4.5.',
    '- cameraMotion deve ser variado entre: zoom_in, zoom_out, pan_left, pan_right, diagonal_drift.',
    '- musicMood deve ser um de: suspense, science, finance, history, neutral.',
    '- factCheckNotes deve listar os dados/fontes do dossiê efetivamente citados.',
    '',
    'Responda EXCLUSIVAMENTE com um objeto JSON válido com estas chaves exatas:',
    '{',
    '  "titleCard": string,',
    '  "characterSheet"?: string,',
    '  "narrationText": string,',
    '  "estimatedSeconds": number,',
    '  "scenes": [',
    '    { "index": number, "durationSec": number, "visualPrompt": string, "cameraMotion": "zoom_in"|"zoom_out"|"pan_left"|"pan_right"|"diagonal_drift", "overlayEmphasis"?: string, "animateWithAi": boolean, "motionPrompt"?: string }',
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
  const resolvedLlmModel = input.llmModel ?? deps.gemini.defaultLlmModel ?? 'gemini-3.5-flash-lite';
  const costKind = resolvedLlmModel.includes('pro') ? 'gemini_pro_text' : 'gemini_flash_text';
  const estimatedCostUsd = estimateCostUsd(costKind);
  deps.repo.recordCostEvent({
    runId: input.runId,
    stage: 'roteiro',
    tool: 'gemini_llm',
    model: resolvedLlmModel,
    amountUsd: estimatedCostUsd,
  });

  return {
    ...storyboard,
    scriptPath,
    estimatedCostUsd,
  };
}
