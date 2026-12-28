import { z } from 'zod';
import {
  CATEGORIES,
  type Category,
  type VisualStyle,
  type VisualStyleMode,
} from '../../types.js';
import type { CasuloRepository } from '../../db/repository.js';
import type { GeminiProvider } from '../../providers/gemini.js';

export type HookFormat = 'speculative' | 'how';

export const SPECULATIVE_HOOK_FORMULAS = [
  'E se...',
  'O que aconteceria se...',
  'Imagine um mundo onde...',
  'Já parou para pensar no que mudaria se...',
  'Qual seria o efeito dominó se...',
  'Quanto tempo a humanidade sobreviveria se...',
  'O que realmente aconteceria nas primeiras 24h se...',
  'Como a história teria mudado se...',
  'Por que bastaria uma única decisão para que...',
  'E se descobrissem amanhã que...',
  'Qual seria o preço real se...',
  'O que aconteceria com o seu bolso se...',
  'Até onde chegaria o colapso se...',
  'O que ninguém percebe sobre o que aconteceria se...',
] as const;

export const HOW_HOOK_FORMULAS = [
  'Como...',
  'Como realmente foi...',
  'Como funciona na prática...',
  'Como a humanidade conseguiu...',
  'Como eles fizeram para...',
  'Como um truque simples permitiu...',
  'O segredo de como...',
  'Como realmente funciona por dentro...',
  'Por que...',
  'Por que quase ninguém sabe como...',
  'O detalhe oculto de por que...',
] as const;

export const HOOK_FORMULAS = [
  ...SPECULATIVE_HOOK_FORMULAS,
  ...HOW_HOOK_FORMULAS,
] as const;

const HOW_HOOK_SET = new Set<string>(HOW_HOOK_FORMULAS);
const SPECULATIVE_HOOK_SET = new Set<string>(SPECULATIVE_HOOK_FORMULAS);

export function inferHookFormat(hookFormula: string): HookFormat {
  const trimmed = hookFormula.trim();
  if (HOW_HOOK_SET.has(trimmed)) {
    return 'how';
  }
  if (SPECULATIVE_HOOK_SET.has(trimmed)) {
    return 'speculative';
  }
  const normalized = normalizeTopic(trimmed);
  if (
    /^(como|por que)\b/.test(normalized) &&
    !/\b(teria|seria|fosse|aconteceria|mudaria|bastaria)\b/.test(normalized)
  ) {
    return 'how';
  }
  if (
    /\bsegredo de como\b|\bdetalhe oculto\b|\bcomo funciona\b|\bcomo foi\b|\bcomo foram\b/.test(
      normalized,
    )
  ) {
    return 'how';
  }
  return 'speculative';
}

export function detectCustomTopicFormat(customTopic: string): HookFormat | undefined {
  const normalized = normalizeTopic(customTopic);
  if (!normalized) {
    return undefined;
  }
  if (
    /\be se\b|\bo que aconteceria\b|\bimagine um mundo\b|\bteria mudado\b|\bnao tivesse\b/.test(
      normalized,
    )
  ) {
    return 'speculative';
  }
  if (
    /^(como|por que|porque)\b/.test(normalized) ||
    /\bcomo\s+(foram|foi|funciona|funcionam|surgiu|surgiram|nasceu|nasceram|fizeram|fazem|construiram|fabricam|criaram|conseguiram|e feit[oa]|sao feit[oa]s)\b/.test(
      normalized,
    )
  ) {
    return 'how';
  }
  return undefined;
}

export function selectVisualStyleForContent(params: {
  mode: VisualStyleMode;
  recentStyles: VisualStyle[];
  category: Category;
  hookFormula: string;
  explicitStyle?: VisualStyle;
}): VisualStyle {
  if (params.explicitStyle) {
    return params.explicitStyle;
  }
  if (params.mode !== 'auto') {
    return params.mode;
  }

  const isHow = inferHookFormat(params.hookFormula) === 'how';
  let affinityOrder: VisualStyle[];
  if (params.category === 'tecnologia' || (params.category === 'ciencia' && isHow)) {
    affinityOrder = ['cutaway_3d', '8bit_code', 'minimal_25d', '2d_cartoon'];
  } else if (params.category === 'historia') {
    affinityOrder = ['minimal_25d', '2d_cartoon', 'cutaway_3d', '8bit_code'];
  } else if (params.category === 'financas') {
    affinityOrder = ['minimal_25d', '2d_cartoon', '8bit_code', 'cutaway_3d'];
  } else {
    affinityOrder = ['2d_cartoon', 'cutaway_3d', '8bit_code', 'minimal_25d'];
  }

  const recent = params.recentStyles;
  const lastStyle = recent[0];
  const window = recent.slice(0, 8);
  const counts = new Map<VisualStyle, number>();
  for (const style of affinityOrder) {
    counts.set(style, 0);
  }
  for (const s of window) {
    counts.set(s, (counts.get(s) ?? 0) + 1);
  }

  // Prefer styles that differ from the immediately preceding video; pick least-used in window,
  // breaking ties by content affinity so all 4 styles rotate evenly while fitting the topic.
  const candidates =
    lastStyle !== undefined ? affinityOrder.filter((s) => s !== lastStyle) : affinityOrder;
  let best = candidates[0] ?? affinityOrder[0]!;
  let bestCount = counts.get(best) ?? 0;
  for (const candidate of candidates.slice(1)) {
    const c = counts.get(candidate) ?? 0;
    if (c < bestCount) {
      best = candidate;
      bestCount = c;
    }
  }
  return best;
}

export const pickTopicInputSchema = z.object({
  category: z.enum(CATEGORIES).optional(),
  customTopic: z.string().trim().min(1).max(400).optional(),
  excludeTopicIds: z.array(z.string().min(1)).optional(),
});

export type PickTopicInput = z.infer<typeof pickTopicInputSchema>;

export interface PickTopicOutput {
  category: Category;
  topic: string;
  hookFormula: string;
  hookExample: string;
  angle: string;
  rationale: string;
}

export interface PickTopicDeps {
  repo: CasuloRepository;
  gemini: GeminiProvider;
  llmModel?: string;
}

const llmTopicCandidateSchema = z.object({
  topic: z.string().min(1),
  hookExample: z.string().min(1),
  angle: z.string().min(1),
  rationale: z.string().min(1),
});

const llmCustomTopicCandidateSchema = z.object({
  category: z.enum(CATEGORIES),
  topic: z.string().min(1),
  hookExample: z.string().min(1),
  angle: z.string().min(1),
  rationale: z.string().min(1),
});

const CATEGORY_LABELS_PT: Record<Category, string> = {
  financas: 'Finanças, economia, dinheiro e crises históricas',
  tecnologia: 'Tecnologia, computação, infraestrutura digital e inovação',
  ciencia: 'Ciência, física, biologia, espaço e fenômenos naturais',
  historia: 'História, civilizações, impérios e eventos que moldaram o mundo',
};

const MAX_DUPLICATE_RETRIES = 2;

function normalizeTopic(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenizeTopic(normalized: string): string[] {
  return normalized.split(' ').filter((token) => token.length >= 3);
}

function isDuplicateTopic(candidate: string, existingTopics: string[]): boolean {
  const normCandidate = normalizeTopic(candidate);
  if (!normCandidate) {
    return true;
  }

  const candidateTokens = new Set(tokenizeTopic(normCandidate));

  for (const existing of existingTopics) {
    const normExisting = normalizeTopic(existing);
    if (!normExisting) {
      continue;
    }
    if (normCandidate === normExisting) {
      return true;
    }
    if (
      Math.min(normCandidate.length, normExisting.length) >= 12 &&
      (normCandidate.includes(normExisting) || normExisting.includes(normCandidate))
    ) {
      return true;
    }

    const existingTokens = new Set(tokenizeTopic(normExisting));
    if (candidateTokens.size >= 2 && existingTokens.size >= 2) {
      let intersection = 0;
      for (const token of candidateTokens) {
        if (existingTokens.has(token)) {
          intersection += 1;
        }
      }
      const union = new Set([...candidateTokens, ...existingTokens]).size;
      if (union > 0 && intersection / union >= 0.75) {
        return true;
      }
    }
  }

  return false;
}

function selectBalancedCategory(repo: CasuloRepository): Category {
  const recent = repo.listRecentCategories(8);
  const counts = new Map<Category, number>(CATEGORIES.map((c) => [c, 0]));
  for (const cat of recent) {
    counts.set(cat, (counts.get(cat) ?? 0) + 1);
  }

  let chosen: Category = CATEGORIES[0];
  let lowest = counts.get(chosen) ?? 0;
  for (const cat of CATEGORIES) {
    const count = counts.get(cat) ?? 0;
    if (count < lowest) {
      chosen = cat;
      lowest = count;
    }
  }
  return chosen;
}

function selectBalancedHookFormat(recentHooks: string[]): HookFormat {
  let speculativeCount = 0;
  let howCount = 0;
  for (const hook of recentHooks) {
    if (inferHookFormat(hook) === 'how') {
      howCount += 1;
    } else {
      speculativeCount += 1;
    }
  }

  if (howCount < speculativeCount) {
    return 'how';
  }
  if (speculativeCount < howCount) {
    return 'speculative';
  }
  if (recentHooks.length > 0) {
    return inferHookFormat(recentHooks[0]!) === 'speculative' ? 'how' : 'speculative';
  }
  return 'speculative';
}

function selectHookFormula(repo: CasuloRepository, preferredFormat?: HookFormat): string {
  const recentWindow = repo.listRecentHooks(6);
  const targetFormat = preferredFormat ?? selectBalancedHookFormat(recentWindow);
  const pool: readonly string[] =
    targetFormat === 'how' ? HOW_HOOK_FORMULAS : SPECULATIVE_HOOK_FORMULAS;

  const blockedHooks = new Set(repo.listRecentHooks(5));
  const fullHistory = repo.listRecentHooks(HOOK_FORMULAS.length * 2);
  const available = pool.filter((hook) => !blockedHooks.has(hook));
  const candidates = available.length > 0 ? available : pool;

  const lastUsedIndex = new Map<string, number>();
  fullHistory.forEach((hook, idx) => {
    if (!lastUsedIndex.has(hook)) {
      lastUsedIndex.set(hook, idx);
    }
  });

  // Prefer formulas never used recently; otherwise pick the least recently used outside the last 5.
  let best = candidates[0]!;
  let bestAge = lastUsedIndex.get(best) ?? Number.POSITIVE_INFINITY;
  for (const candidate of candidates) {
    const age = lastUsedIndex.get(candidate) ?? Number.POSITIVE_INFINITY;
    if (age > bestAge) {
      best = candidate;
      bestAge = age;
    }
  }
  return best;
}

function resolveExcludedTopics(repo: CasuloRepository, excludeTopicIds?: string[]): string[] {
  const excluded = new Set<string>(repo.listUsedTopics(100));
  for (const item of excludeTopicIds ?? []) {
    const trimmed = item.trim();
    if (!trimmed) {
      continue;
    }
    excluded.add(trimmed);
    const run = repo.getRun(trimmed);
    if (run?.topic) {
      excluded.add(run.topic);
    }
  }
  return [...excluded];
}

function buildPickTopicPrompt(
  category: Category,
  hookFormula: string,
  excludedTopics: string[],
  attempt: number,
): string {
  const format = inferHookFormat(hookFormula);
  const excludedList =
    excludedTopics.length > 0
      ? excludedTopics.map((topic) => `- ${topic}`).join('\n')
      : '- (nenhum tema anterior registrado)';

  const editorialRole =
    format === 'how'
      ? 'Você é o editor-chefe de um canal brasileiro de YouTube Shorts educacionais e evergreen ("Como funciona / Como foi feito / Por que é assim") baseados em fatos reais.'
      : 'Você é o editor-chefe de um canal brasileiro de YouTube Shorts especulativos ("E se...") baseados em fatos reais.';

  const topicRule =
    format === 'how'
      ? '- Proponha um tema real, concreto, verificável e 100% EVERGREEN (atemporal, não dependente de notícia passageira) explicando COMO algo impressionante foi construído, criado, resolvido ou POR QUE um objeto/fenômeno do dia a dia funciona ou tem esse formato (ex.: "Por que janelas de avião são arredondadas", "Como foram construídas as pirâmides do Egito", "Como os cabos submarinos levam internet entre continentes", "Como o cartão de crédito aprova uma compra em 2 segundos", "Como um relógio resolveu o maior problema da navegação marítima"). Prefira casos reais, experimentos científicos ou histórias de engenharia com reviravolta. Evite transformar em hipótese "e se...".'
      : '- Proponha um tema real, concreto, verificável e atemporal (evergreen) de alto potencial viral para explorar uma hipótese contrafactual ou cenário especulativo ("e se...").';

  const angleRule =
    format === 'how'
      ? '- No campo "angle", descreva o mecanismo real, a engenharia ou o processo passo a passo surpreendente que deve guiar a pesquisa web e o roteiro.'
      : '- No campo "angle", descreva o fato histórico/científico âncora + a cadeia causal do efeito dominó especulativo.';

  return [
    editorialRole,
    'Todos os campos devem estar em Português do Brasil (pt-BR).',
    '',
    `Categoria obrigatória: ${category} (${CATEGORY_LABELS_PT[category]}).`,
    `Formato editorial obrigatório: ${format === 'how' ? 'COMO / EXPLICATIVO (mecanismo, processo real ou bastidores)' : 'E SE / ESPECULATIVO (hipótese contrafactual e efeito dominó)'}.`,
    `Fórmula de gancho obrigatória: "${hookFormula}"`,
    '',
    'Regras:',
    topicRule,
    angleRule,
    '- O campo "hookExample" deve começar ou incorporar naturalmente a fórmula de gancho obrigatória.',
    '- O tema NÃO pode repetir nem ser variação óbvia de nenhum dos temas proibidos abaixo.',
    attempt > 0
      ? `- ATENÇÃO (tentativa ${attempt + 1}): a sugestão anterior era repetida ou muito próxima de temas já usados. Escolha um assunto completamente diferente.`
      : undefined,
    '',
    'Temas proibidos / já utilizados:',
    excludedList,
    '',
    'Responda EXCLUSIVAMENTE em JSON válido com os campos:',
    '{ "topic": string, "hookExample": string, "angle": string, "rationale": string }',
  ]
    .filter((line): line is string => line !== undefined)
    .join('\n');
}

function buildCustomTopicPrompt(
  customTopic: string,
  hookFormula: string,
  explicitCategory?: Category,
): string {
  const format = inferHookFormat(hookFormula);
  const categoryInstruction = explicitCategory
    ? `Categoria obrigatória: ${explicitCategory} (${CATEGORY_LABELS_PT[explicitCategory]}).`
    : [
        'Escolha a categoria mais adequada dentre exatamente estas 4 opções:',
        ...CATEGORIES.map((c) => `- ${c}: ${CATEGORY_LABELS_PT[c]}`),
      ].join('\n');

  const angleInstruction =
    format === 'how'
      ? '- No campo "angle", descreva o mecanismo real, a engenharia, o processo passo a passo e os bastidores verificáveis que devem guiar a pesquisa web e o roteiro (NÃO force cenário hipotético "e se...").'
      : '- No campo "angle", descreva o recorte factual + efeito dominó especulativo que deve guiar a pesquisa web e o roteiro.';

  return [
    'Você é o editor-chefe de um canal brasileiro de YouTube Shorts de curiosidades baseadas em fatos reais (cobrindo tanto hipóteses "E se..." quanto explicações "Como funciona / Como foi feito").',
    'O dono do canal pediu um TEMA / CONTEXTO ESPECÍFICO abaixo. Respeite fielmente a ideia e o formato solicitados, sem trocar de assunto.',
    'Todos os campos devem estar em Português do Brasil (pt-BR).',
    '',
    `Tema/contexto solicitado pelo dono: "${customTopic}"`,
    categoryInstruction,
    `Formato editorial: ${format === 'how' ? 'COMO / EXPLICATIVO (processo real, engenharia ou funcionamento)' : 'E SE / ESPECULATIVO (hipótese contrafactual)'}.`,
    `Fórmula de gancho sugerida: "${hookFormula}"`,
    '',
    'Regras:',
    '- Mantenha o assunto exato pedido pelo dono no campo "topic" (pode refinar levemente para ficar claro e pesquisável na web, preservando todo o contexto pedido).',
    angleInstruction,
    '- No campo "hookExample", escreva uma frase de abertura impactante usando a fórmula sugerida ou incorporando naturalmente a pergunta do dono.',
    '',
    'Responda EXCLUSIVAMENTE em JSON válido com os campos:',
    '{ "category": "financas"|"tecnologia"|"ciencia"|"historia", "topic": string, "hookExample": string, "angle": string, "rationale": string }',
  ].join('\n');
}

export async function pickTopic(
  deps: PickTopicDeps,
  rawInput: PickTopicInput = {},
): Promise<PickTopicOutput> {
  const input = pickTopicInputSchema.parse(rawInput);

  if (input.customTopic) {
    const detectedFormat = detectCustomTopicFormat(input.customTopic);
    const hookFormula = selectHookFormula(deps.repo, detectedFormat);
    const candidate = await deps.gemini.generateStructuredJson({
      prompt: buildCustomTopicPrompt(input.customTopic, hookFormula, input.category),
      schema: llmCustomTopicCandidateSchema,
      model: deps.llmModel,
      temperature: 0.4,
    });
    return {
      category: input.category ?? candidate.category,
      topic: candidate.topic.trim(),
      hookFormula,
      hookExample: candidate.hookExample.trim(),
      angle: candidate.angle.trim(),
      rationale: candidate.rationale.trim(),
    };
  }

  const hookFormula = selectHookFormula(deps.repo);

  const category = input.category ?? selectBalancedCategory(deps.repo);
  const excludedTopics = resolveExcludedTopics(deps.repo, input.excludeTopicIds);

  for (let attempt = 0; attempt <= MAX_DUPLICATE_RETRIES; attempt += 1) {
    const candidate = await deps.gemini.generateStructuredJson({
      prompt: buildPickTopicPrompt(category, hookFormula, excludedTopics, attempt),
      schema: llmTopicCandidateSchema,
      model: deps.llmModel,
      temperature: 0.9,
    });

    if (!isDuplicateTopic(candidate.topic, excludedTopics)) {
      return {
        category,
        topic: candidate.topic.trim(),
        hookFormula,
        hookExample: candidate.hookExample.trim(),
        angle: candidate.angle.trim(),
        rationale: candidate.rationale.trim(),
      };
    }

    excludedTopics.push(candidate.topic);
  }

  throw new Error(
    `Não foi possível gerar um tema inédito para a categoria "${category}" após ${MAX_DUPLICATE_RETRIES + 1} tentativas.`,
  );
}
