import fs from 'node:fs';
import { z } from 'zod';
import {
  CATEGORIES,
  PIXEL_ACTIONS,
  PIXEL_EXPRESSIONS,
  PIXEL_SCENE_THEMES,
  VISUAL_STYLES,
  type ResearchDossier,
  type ScriptStoryboard,
  type VisualStyle,
} from '../../types.js';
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
  targetDurationSec: z.number().min(25).max(75).optional(),
  visualStyle: z.enum(VISUAL_STYLES).optional(),
});

export type WriteScriptInput = z.infer<typeof writeScriptInputSchema>;

export const scenePlanSchema = z.object({
  index: z.number().int().positive(),
  durationSec: z.number().positive(),
  visualPrompt: z.string().min(1),
  cameraMotion: z.enum(['zoom_in', 'zoom_out', 'pan_left', 'pan_right', 'diagonal_drift']),
  overlayEmphasis: z.string().optional(),
  narrationExcerpt: z.string().optional(),
  animateWithAi: z.boolean().optional(),
  motionPrompt: z.string().optional(),
  pixelScene: z.enum(PIXEL_SCENE_THEMES).optional(),
  pixelExpression: z.enum(PIXEL_EXPRESSIONS).optional(),
  pixelAction: z.enum(PIXEL_ACTIONS).optional(),
});

export const scriptStoryboardSchema = z.object({
  titleCard: z.string().min(1).max(60).optional(),
  characterSheet: z.string().min(1).max(240).optional(),
  visualStyle: z.enum(VISUAL_STYLES).optional(),
  narrationText: z.string().min(1),
  estimatedSeconds: z.number().positive(),
  scenes: z.array(scenePlanSchema).min(5).max(18),
  musicMood: z.enum(['suspense', 'science', 'finance', 'history', 'neutral']),
  factCheckNotes: z.array(z.string()).optional(),
});

// Lean schema sent to Gemini structured outputs to stay well under Gemini's FSM state limit;
// strict enum & array bounds validation happens locally via scriptStoryboardSchema.parse().
const llmScenePlanSchema = z.object({
  index: z.number().int().positive(),
  durationSec: z.number().positive(),
  visualPrompt: z.string().min(1),
  cameraMotion: z.enum(['zoom_in', 'zoom_out', 'pan_left', 'pan_right', 'diagonal_drift']),
  overlayEmphasis: z.string().optional(),
  narrationExcerpt: z.string().optional(),
  animateWithAi: z.boolean().optional(),
  motionPrompt: z.string().optional(),
  pixelScene: z.string().optional(),
  pixelExpression: z.string().optional(),
  pixelAction: z.string().optional(),
});

const llmScriptStoryboardSchema = z.object({
  titleCard: z.string().min(1).optional(),
  characterSheet: z.string().min(1).optional(),
  visualStyle: z.string().optional(),
  narrationText: z.string().min(1),
  estimatedSeconds: z.number().positive(),
  scenes: z.array(llmScenePlanSchema),
  musicMood: z.enum(['suspense', 'science', 'finance', 'history', 'neutral']),
  factCheckNotes: z.array(z.string()).optional(),
});

const PIXEL_SCENE_SET = new Set<string>(PIXEL_SCENE_THEMES);
const PIXEL_EXPRESSION_SET = new Set<string>(PIXEL_EXPRESSIONS);
const PIXEL_ACTION_SET = new Set<string>(PIXEL_ACTIONS);
const VISUAL_STYLE_SET = new Set<string>(VISUAL_STYLES);

function sanitizeStoryboardCandidate(
  raw: z.infer<typeof llmScriptStoryboardSchema>,
  fallbackStyle: VisualStyle,
): Record<string, unknown> {
  const visualStyle =
    raw.visualStyle && VISUAL_STYLE_SET.has(raw.visualStyle)
      ? (raw.visualStyle as VisualStyle)
      : fallbackStyle;

  return {
    ...raw,
    ...(raw.titleCard ? { titleCard: raw.titleCard.trim().slice(0, 60) } : {}),
    ...(raw.characterSheet ? { characterSheet: raw.characterSheet.trim().slice(0, 240) } : {}),
    visualStyle,
    scenes: (raw.scenes ?? []).map((scene) => {
      const next: Record<string, unknown> = { ...scene };
      if (scene.pixelScene && PIXEL_SCENE_SET.has(scene.pixelScene)) {
        next.pixelScene = scene.pixelScene;
      } else {
        delete next.pixelScene;
      }
      if (scene.pixelExpression && PIXEL_EXPRESSION_SET.has(scene.pixelExpression)) {
        next.pixelExpression = scene.pixelExpression;
      } else {
        delete next.pixelExpression;
      }
      if (scene.pixelAction && PIXEL_ACTION_SET.has(scene.pixelAction)) {
        next.pixelAction = scene.pixelAction;
      } else {
        delete next.pixelAction;
      }
      return next;
    }),
  };
}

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
  targetDurationSec: number;
  visualStyle: VisualStyle;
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
  const isLongShort = params.targetDurationSec >= 45;

  const narrativeBeats = isHowFormat
    ? isLongShort
      ? [
          '- Formato narrativo: EXPLICATIVO ("Como foi feito / Como funciona / Por que é assim") — NÃO transforme em hipótese "e se...".',
          '- Estrutura em 5 batidas com RE-HOOKS A CADA ~10 SEGUNDOS (retém até o segundo 60):',
          '  1. Gancho instantâneo (0–3s): entra direto na pergunta/mistério usando a fórmula de gancho, sem saudações.',
          '  2. Escala do desafio ou quebra de mito (3–13s): número/data impressionante do dossiê + 1º RE-HOOK abrindo uma dúvida nova ("Mas o verdadeiro problema não era esse...").',
          '  3. Mecanismo passo a passo — parte 1 (13–28s): como o processo/engenharia começa na prática + 2º RE-HOOK ("Só que aí apareceu um detalhe que ninguém esperava...").',
          '  4. Reviravolta técnica ou solução genial (28–45s): o truque real de ciência/engenharia/economia que resolveu tudo + 3º RE-HOOK ("E o mais louco vem no final...").',
          '  5. Revelação final (45–60s): consequência surpreendente nos dias de hoje ou provocação rápida que gera comentários.',
        ]
      : [
          '- Formato narrativo: EXPLICATIVO ("Como foi feito / Como funciona / Por que é assim") — NÃO transforme em hipótese "e se...".',
          '- Estrutura em 4 batidas rápidas com RE-HOOKS A CADA ~10 SEGUNDOS:',
          '  1. Gancho instantâneo (0–2s): entra direto na pergunta/mistério usando a fórmula de gancho ("Como..."/"Por que..."), sem saudações nem introdução.',
          '  2. Escala do desafio ou quebra de mito (2–10s): fato/número/data impressionante do dossiê + RE-HOOK ("Só que o segredo não era força bruta...").',
          '  3. Mecanismo passo a passo (10–25s): mostra visualmente COMO realmente foi construído ou funciona na prática + RE-HOOK antes da virada.',
          '  4. Virada final (25–35s): detalhe surpreendente de bastidores ou provocação rápida que gera comentários.',
        ]
    : isLongShort
      ? [
          '- Formato narrativo: ESPECULATIVO ("E se...") ancorado em fatos reais.',
          '- Estrutura em 5 batidas com RE-HOOKS A CADA ~10 SEGUNDOS (retém até o segundo 60):',
          '  1. Gancho instantâneo (0–3s): entra direto na ação usando a fórmula de gancho, sem saudações.',
          '  2. Premissa real (3–13s): fato/número/data concreta do dossiê + 1º RE-HOOK ("No começo parece até bom — mas não dura...").',
          '  3. Primeira onda de consequências (13–28s): reação imediata nas primeiras horas/dias + 2º RE-HOOK ("E o que realmente vira o jogo não é o óbvio...").',
          '  4. Escalada crítica (28–45s): efeito dominó ainda mais surpreendente baseado em mecanismos reais + 3º RE-HOOK ("Até que chega o ponto sem volta...").',
          '  5. Virada final (45–60s): fechamento memorável ou provocação rápida que gera comentários.',
        ]
      : [
          '- Formato narrativo: ESPECULATIVO ("E se...") ancorado em fatos reais.',
          '- Estrutura em 4 batidas rápidas com RE-HOOKS A CADA ~10 SEGUNDOS:',
          '  1. Gancho instantâneo (0–2s): entra direto na ação usando a fórmula de gancho, sem saudações nem introdução.',
          '  2. Premissa real (2–10s): fato/número/data concreta do dossiê + RE-HOOK ("E aí o efeito dominó começa...").',
          '  3. Escada de consequências (10–25s): efeito dominó visual passo a passo + RE-HOOK antes do desfecho.',
          '  4. Virada final (25–35s): fechamento memorável ou provocação rápida que gera comentários.',
        ];

  const durationGuidance = isLongShort
    ? [
        '- Duração-alvo da narração: 55 a 62 segundos (~145 a 175 palavras em pt-BR, ritmo dinâmico ~165–180 palavras/min) — otimizado para retenção em Shorts de 1 minuto.',
        '- Storyboard com 12 a 15 cenas curtas e dinâmicas (scenes, numeradas 1..N, durationSec entre 3.2 e 5.2 para cada cena — ritmo ágil de ~4s por corte, sem imagens paradas longas!).',
      ]
    : [
        '- Duração-alvo da narração: 28 a 36 segundos (~75 a 105 palavras em pt-BR, ritmo rápido ~165–185 palavras/min).',
        '- Storyboard com 7 a 9 cenas curtas e bem ritmadas (scenes, numeradas 1..N, durationSec entre 3.2 e 4.8 cada).',
      ];

  let visualDirection: string[];
  switch (params.visualStyle) {
    case '8bit_code':
      visualDirection = [
        '- ESTILO VISUAL FIXO em todo visualPrompt (em inglês para melhor fidelidade do Nano Banana 1K): pixel art 8-bit/16-bit ilustrado por artista indie (estética SNES / GBA / Celeste) — "authentic 16-bit / 8-bit retro pixel art illustration, crisp visible square pixel grid with clean dark pixel outlines, rich limited retro color palette with deliberate pixel shading, expressive pixel-art characters and detailed contextual pixel-art environment (never an empty grey floor or blank void), vertical 9:16 framing".',
        '- CONSISTÊNCIA DE PERSONAGEM: se houver protagonista ou personagem recorrente no roteiro, defina "characterSheet" em inglês (cabelo, expressão e roupa fixa em pixel art) e repita EXATAMENTE essa mesma descrição em cada visualPrompt em que ele aparecer.',
        '- FIDELIDADE RIGOROSA À NARRAÇÃO (CRÍTICO): cada visualPrompt deve ilustrar LITERALMENTE o que está sendo dito no "narrationExcerpt" daquela cena — NUNCA coloque explosões, fogo ou ondas de choque a menos que o trecho falado naquela cena descreva literalmente uma explosão ou incêndio!',
        '- REGRAS RÍGIDAS DE LIMPEZA VISUAL em TODA cena: máximo 1 a 3 focos claros; ZERO texto/letras/números/HUD/barras de UI; ZERO render 3D ou desfoque borrado.',
        '- Marque animateWithAi: true APENAS na cena 1 (gancho inicial) com durationSec: 4.0 e motionPrompt em inglês descrevendo UMA micro-ação curta + movimento suave de câmera. Nas demais cenas, animateWithAi: false.',
      ];
      break;
    case 'minimal_25d':
      visualDirection = [
        '- ESTILO VISUAL FIXO em todo visualPrompt (em inglês, inspirado em "Me Conta, Rall" / Oversimplified / Paper Mario 2.5D): bonecos minimalistas planos 2D com cabeça redonda clara, contorno preto uniforme, olhos de pontinho/traço e boca minimalista super expressiva, vestindo roupas simples de cor sólida, posicionados dentro de cenários 2.5D estilizados (arquitetura/paisagem limpa com contorno escuro e cores foscas quentes) — "stylized 2.5D paper-cutout toon animation frame, minimalist flat 2D character with round pale head, uniform black ink outline, simple dot eyes and expressive minimal mouth, clean solid-colored outfit, standing inside a warm matte storybook 2.5D environment, vertical 9:16 framing".',
        '- CONSISTÊNCIA ABSOLUTA DE PERSONAGEM: defina "characterSheet" em inglês especificando o chapéu/cabelo e a roupa de cor sólida do protagonista minimalista e repita EXATAMENTE o mesmo visual em todas as cenas em que ele aparecer.',
        '- RITMO DE REAÇÃO EXPRESSIVA: alterne planos abertos do cenário (wide establishing shot) → interação em plano médio (medium shot) → close-ups rápidos no rosto minimalista mudando apenas a expressão (olhos arregalados, desconfiado, surpreso, sorrindo) a cada corte de ~3,5s!',
        '- REGRAS RÍGIDAS DE LIMPEZA VISUAL: ZERO texto/letras/números/balões de fala; ZERO rostos humanos realistas; ZERO explosões não narradas.',
        '- Marque animateWithAi: true APENAS na cena 1 (gancho inicial) com durationSec: 4.0 e motionPrompt em inglês descrevendo UMA micro-ação sutil (ex.: personagem arregala os olhos e dá um pequeno pulo) + câmera suave. Nas demais cenas, animateWithAi: false.',
      ];
      break;
    case 'cutaway_3d':
      visualDirection = [
        '- ESTILO VISUAL FIXO em todo visualPrompt (em inglês, inspirado em "Engenho em Camadas" / "Front Animado" / Blender 3D matte cutaway): render 3D matte ultra limpo tipo maquete/engenharia em corte transversal (cutaway / raio-X), iluminação suave de estúdio, fundo técnico limpo sem poluição, peças internas e fluxos de ar/líquido/energia claramente diferenciados por cores fortes (âmbar, ciano, vermelho coral, azul petróleo) — "clean stylized 3D matte engineering explainer render, smooth matte clay-like materials, soft studio daylight, ultra-clean uncluttered technical backdrop, crisp cross-section cutaway exposing internal mechanism with color-coded flow paths, vertical 9:16 framing".',
        '- PROGRESSÃO DE MERGULHO NO MESMO OBJETO (CRÍTICO): mantenha o MESMO objeto/sistema principal ao longo do vídeo — comece pelo objeto inteiro em plano aberto (wide shot) → abra a carcaça em corte transversal (cutaway) → dê macro zoom na peça/câmara interna que gera o fenômeno → mostre o efeito final no mesmo objeto. NUNCA pule para objetos/cenários aleatórios desconexos!',
        '- REGRAS RÍGIDAS DE LIMPEZA VISUAL: 1 objeto técnico central super legível por cena; ZERO texto, ZERO letras, ZERO números, ZERO etiquetas/setas escritas dentro da imagem; ZERO explosões ou fogo não narrados.',
        '- Marque animateWithAi: true APENAS na cena 1 (gancho inicial) com durationSec: 4.0 e motionPrompt em inglês descrevendo UMA única ação mecânica suave (ex.: carcaça desliza revelando o interior + câmera avança suavemente). Nas demais cenas, animateWithAi: false.',
      ];
      break;
    default:
      visualDirection = [
        '- ESTILO VISUAL FIXO em todo visualPrompt (em inglês para melhor fidelidade do Nano Banana 1K): desenho animado 2D feito à mão por um ilustrador humano — "2D hand-drawn cartoon animation frame, clean uniform black ink outlines, flat solid matte cel colors with simple crisp 2-tone shadows, subtle crisp 2D rim light separating subject from background, rich cohesive vibrant daylight palette, clear contextual storytelling environment (never an empty grey floor or blank studio void), uncluttered composition, vertical 9:16 framing".',
        '- CONSISTÊNCIA DE PERSONAGEM: se houver protagonista ou personagem recorrente no roteiro, defina "characterSheet" em inglês (idade, cabelo, expressão típica e roupa fixa — ex.: "curious young man with short messy brown hair, round glasses, teal jacket, dark pants") e repita EXATAMENTE essa mesma descrição em cada visualPrompt em que ele aparecer.',
        '- CENÁRIO SEMPRE CONTEXTUALIZADO: toda cena deve especificar um ambiente concreto e reconhecível com elementos de apoio coerentes com o tema (NUNCA chão cinza vazio, fundo branco liso ou vazio de estúdio), mantendo o fundo limpo sem poluição visual para destacar o sujeito em primeiro plano.',
        '- REGRAS RÍGIDAS ANTI-CARA-DE-IA em TODA cena:',
        '  * Máximo 1 a 3 personagens expressivos ou objetos icônicos em primeiro plano bem claros (NUNCA multidões distantes, mercados lotados ou dezenas de rostos pequenos).',
        '  * ZERO texto, ZERO letras, ZERO números, ZERO placas escritas e ZERO calendários/telas com palavras dentro da imagem (represente ideias visualmente sem escrita).',
        '  * ZERO render 3D, ZERO brilho neon roxo/laranja artificial, ZERO partículas flutuantes, ZERO gradiente airbrushed e ZERO textura granulada.',
        '- Varie os enquadramentos entre cenas (medium shot, expressive close-up, clean wide shot, over-the-shoulder, simple visual gag).',
        '- Marque animateWithAi: true APENAS na cena 1 (gancho inicial de máximo impacto) com durationSec: 4.0 (ou no máximo 2 cenas se houver um clímax visual indispensável), preenchendo motionPrompt em inglês descrevendo UMA ÚNICA micro-ação curta e concreta que caiba em ~3,5s (animando apenas elementos já visíveis no visualPrompt) + UM ÚNICO movimento de câmera suave e contínuo, sem cortes (ex.: "smooth 2D cartoon animation, character widens eyes and leans back slightly as a single sheet of paper lifts off the desk, slow continuous camera push-in"). Nas demais cenas estáticas, deixe animateWithAi: false.',
      ];
      break;
  }

  const titleCardExamples = isHowFormat
    ? '(ex.: "COMO ERGUERAM ISSO?!", "POR QUE SÃO REDONDAS?", "O SEGREDO DAS PIRÂMIDES")'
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
    'Tom, retenção e variação emocional obrigatórios:',
    '- Fale em 2ª PESSOA DIRETA ("Você...") sempre que fizer sentido, colocando o espectador dentro da cena ou do mecanismo ("Você olha para cima...", "Você passa o cartão...", "Você ergue...").',
    '- RE-HOOK A CADA ~10 SEGUNDOS: a cada ~25 palavras, introduza uma micro-virada ou pergunta de curiosidade ("Mas aí veio o choque...", "Só que tinha um detalhe...", "E o pior ainda não chegou...") para impedir que o espectador passe o vídeo.',
    '- VARIAÇÃO DE ENTREGA EMOCIONAL (para voz TTS expressiva): alterne frases muito curtas de impacto (3–5 palavras), pausas com travessão ("—") ou reticências ("..."), perguntas retóricas e ironia leve. Evite parágrafos longos e tom enciclopédico/monótono.',
    ...narrativeBeats,
    '',
    'Direção de arte e ritmo visual obrigatórios (consistente em TODAS as cenas):',
    ...durationGuidance,
    '- SINCRONIA EXATA ÁUDIO ↔ CENA (OBRIGATÓRIO em TODA cena): preencha "narrationExcerpt" com a cópia literal e contígua do trecho de "narrationText" falado durante aquela cena. A Cena 1 DEVE começar pela primeiríssima palavra do narrationText (o gancho inicial), e a soma dos narrationExcerpt de todas as cenas em ordem 1..N deve cobrir 100% do narrationText sem pular a abertura nem deixar buracos. O visualPrompt de cada cena DEVE ilustrar exatamente o seu narrationExcerpt.',
    '- CONTINUIDADE DE MUNDO E CÂMERA (CRÍTICO): mantenha a mesma paleta de cores, o mesmo cenário/mundo e o mesmo objeto ou personagem central entre cenas consecutivas, variando o enquadramento em progressão natural (plano aberto → plano médio → close-up expressivo → corte interno/detalhe) em vez de pular para imagens soltas desconexas.',
    '- MOTION PROMPT EM TODA CENA (OBRIGATÓRIO para vídeo 100% animado): preencha "motionPrompt" em inglês em TODAS as cenas (1..N) descrevendo UMA ÚNICA micro-ação física concreta que dure ~3,5s animando EXCLUSIVAMENTE elementos já presentes no visualPrompt + UM único movimento de câmera suave e contínuo, sem cortes nem objetos inventados.',
    `- titleCard: manchete curtíssima de 2 a 5 palavras em CAIXA ALTA para aparecer no topo nos primeiros 2 segundos ${titleCardExamples}.`,
    ...visualDirection,
    '- cameraMotion deve ser variado entre: zoom_in, zoom_out, pan_left, pan_right, diagonal_drift.',
    '- musicMood deve ser um de: suspense, science, finance, history, neutral.',
    '- factCheckNotes deve listar os dados/fontes do dossiê efetivamente citados.',
    '',
    'Responda EXCLUSIVAMENTE com um objeto JSON válido com estas chaves exatas:',
    '{',
    '  "titleCard": string,',
    '  "characterSheet"?: string,',
    `  "visualStyle": "${params.visualStyle}",`,
    '  "narrationText": string,',
    '  "estimatedSeconds": number,',
    '  "scenes": [',
    '    { "index": number, "durationSec": number, "narrationExcerpt"?: string, "visualPrompt": string, "cameraMotion": "zoom_in"|"zoom_out"|"pan_left"|"pan_right"|"diagonal_drift", "overlayEmphasis"?: string, "animateWithAi": boolean, "motionPrompt"?: string }',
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

  const visualStyle: VisualStyle = input.visualStyle ?? '2d_cartoon';
  const targetDurationSec = input.targetDurationSec ?? 60;

  const prompt = buildScriptPrompt({
    research,
    hookFormula: input.hookFormula,
    feedback: input.feedback,
    previousScriptRaw,
    targetDurationSec,
    visualStyle,
  });

  const rawStoryboard = await deps.gemini.generateStructuredJson({
    prompt,
    schema: llmScriptStoryboardSchema,
    model: input.llmModel,
    temperature: 0.7,
  });

  // Sanitize optional pixel hints and strictly validate bounds/enums locally
  const storyboard: ScriptStoryboard = scriptStoryboardSchema.parse(
    sanitizeStoryboardCandidate(rawStoryboard, visualStyle),
  );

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
