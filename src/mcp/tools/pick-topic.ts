import { z } from 'zod';
import { CATEGORIES, type Category } from '../../types.js';
import type { CasuloRepository } from '../../db/repository.js';
import type { GeminiProvider } from '../../providers/gemini.js';

export const HOOK_FORMULAS = [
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

function selectHookFormula(repo: CasuloRepository): string {
  const blockedHooks = new Set(repo.listRecentHooks(5));
  const fullHistory = repo.listRecentHooks(HOOK_FORMULAS.length * 2);
  const available = HOOK_FORMULAS.filter((hook) => !blockedHooks.has(hook));

  const lastUsedIndex = new Map<string, number>();
  fullHistory.forEach((hook, idx) => {
    if (!lastUsedIndex.has(hook)) {
      lastUsedIndex.set(hook, idx);
    }
  });

  // Prefer formulas never used recently; otherwise pick the least recently used outside the last 5.
  let best = available[0] ?? HOOK_FORMULAS[0];
  let bestAge = lastUsedIndex.get(best) ?? Number.POSITIVE_INFINITY;
  for (const candidate of available) {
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
  const excludedList =
    excludedTopics.length > 0
      ? excludedTopics.map((topic) => `- ${topic}`).join('\n')
      : '- (nenhum tema anterior registrado)';

  return [
    'Você é o editor-chefe de um canal brasileiro de YouTube Shorts especulativos baseados em fatos reais.',
    'Todos os campos devem estar em Português do Brasil (pt-BR).',
    '',
    `Categoria obrigatória: ${category} (${CATEGORY_LABELS_PT[category]}).`,
    `Fórmula de gancho obrigatória: "${hookFormula}"`,
    '',
    'Regras:',
    '- Proponha um tema real, concreto, verificável e de alto potencial viral para explorar uma hipótese contrafactual ou cenário especulativo ("e se...").',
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
  const categoryInstruction = explicitCategory
    ? `Categoria obrigatória: ${explicitCategory} (${CATEGORY_LABELS_PT[explicitCategory]}).`
    : [
        'Escolha a categoria mais adequada dentre exatamente estas 4 opções:',
        ...CATEGORIES.map((c) => `- ${c}: ${CATEGORY_LABELS_PT[c]}`),
      ].join('\n');

  return [
    'Você é o editor-chefe de um canal brasileiro de YouTube Shorts especulativos baseados em fatos reais.',
    'O dono do canal pediu um TEMA / CONTEXTO ESPECÍFICO abaixo. Respeite fielmente a ideia solicitada, sem trocar de assunto.',
    'Todos os campos devem estar em Português do Brasil (pt-BR).',
    '',
    `Tema/contexto solicitado pelo dono: "${customTopic}"`,
    categoryInstruction,
    `Fórmula de gancho sugerida: "${hookFormula}"`,
    '',
    'Regras:',
    '- Mantenha o assunto exato pedido pelo dono no campo "topic" (pode refinar levemente para ficar claro e pesquisável na web, preservando todo o contexto pedido).',
    '- No campo "angle", descreva o recorte factual + efeito dominó especulativo que deve guiar a pesquisa web e o roteiro.',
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
  const hookFormula = selectHookFormula(deps.repo);

  if (input.customTopic) {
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
