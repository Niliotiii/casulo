import { describe, expect, it, vi } from 'vitest';
import { openDatabase } from '../../../src/db/schema.js';
import { CasuloRepository } from '../../../src/db/repository.js';
import { HOOK_FORMULAS, pickTopic } from '../../../src/mcp/tools/pick-topic.js';

describe('pick_topic MCP tool', () => {
  it('has at least 12 hook formulas, balances categories, and never repeats last 5 hooks', async () => {
    expect(HOOK_FORMULAS.length).toBeGreaterThanOrEqual(12);
    const repo = new CasuloRepository(openDatabase(':memory:'));
    const recentHooks = HOOK_FORMULAS.slice(0, 5);
    const cats = ['financas', 'tecnologia', 'ciencia', 'financas', 'tecnologia'] as const;
    recentHooks.forEach((h, i) => {
      repo.createRun({
        id: `r_${i}`,
        slotKey: `s_${i}`,
        replacementCount: 0,
        category: cats[i],
        topic: `Tema ${i}`,
        hookFormula: h,
      });
    });

    const gemini = {
      generateStructuredJson: vi.fn().mockResolvedValue({
        topic: 'O colapso da Rota da Seda',
        hookExample: `${HOOK_FORMULAS[5]} a Rota da Seda nunca tivesse existido?`,
        angle: 'Impacto no comércio global e na moeda europeia',
        rationale: 'Forte cadeia causal histórica',
      }),
    };

    const picked = await pickTopic({ repo, gemini: gemini as never }, {});
    expect(picked.category).toBe('historia');
    expect(recentHooks).not.toContain(picked.hookFormula);
    expect(picked.topic).toBe('O colapso da Rota da Seda');
  });

  it('retries up to 2x when LLM returns a duplicate or excluded topic', async () => {
    const repo = new CasuloRepository(openDatabase(':memory:'));
    repo.createRun({
      id: 'r_old',
      slotKey: 's_old',
      replacementCount: 0,
      category: 'financas',
      topic: 'A bolha das tulipas na Holanda',
      hookFormula: HOOK_FORMULAS[0],
    });

    const generateStructuredJson = vi
      .fn()
      .mockResolvedValueOnce({
        topic: 'A Bolha das Tulipas na Holanda!',
        hookExample: `${HOOK_FORMULAS[1]} a bolha das tulipas acontecesse hoje?`,
        angle: 'Especulação',
        rationale: 'Duplicado normalizado',
      })
      .mockResolvedValueOnce({
        topic: 'O crash de 1929',
        hookExample: `${HOOK_FORMULAS[1]} a crise de 1929 durasse só 24h?`,
        angle: 'Regulação financeira',
        rationale: 'Excluído por excludeTopicIds',
      })
      .mockResolvedValueOnce({
        topic: 'O sistema bancário dos Médici',
        hookExample: `${HOOK_FORMULAS[1]} os Médici não tivessem criado a letra de câmbio?`,
        angle: 'Origem do crédito moderno',
        rationale: 'Tema inédito',
      });

    const picked = await pickTopic(
      { repo, gemini: { generateStructuredJson } as never },
      { category: 'financas', excludeTopicIds: ['O crash de 1929'] },
    );

    expect(generateStructuredJson).toHaveBeenCalledTimes(3);
    expect(picked.topic).toBe('O sistema bancário dos Médici');
    expect(picked.category).toBe('financas');
  });

  it('throws when LLM keeps returning duplicate topics after retries', async () => {
    const repo = new CasuloRepository(openDatabase(':memory:'));
    repo.createRun({
      id: 'r_dup',
      slotKey: 's_dup',
      replacementCount: 0,
      category: 'ciencia',
      topic: 'Extinção dos dinossauros',
      hookFormula: HOOK_FORMULAS[0],
    });

    const gemini = {
      generateStructuredJson: vi.fn().mockResolvedValue({
        topic: 'Extincao dos Dinossauros',
        hookExample: `${HOOK_FORMULAS[1]} o asteroide não tivesse caído?`,
        angle: 'Evolução dos mamíferos',
        rationale: 'Sempre duplicado',
      }),
    };

    await expect(
      pickTopic({ repo, gemini: gemini as never }, { category: 'ciencia' }),
    ).rejects.toThrow(/inédito/i);
    expect(gemini.generateStructuredJson).toHaveBeenCalledTimes(3);
  });

  it('frames an explicit customTopic with inferred or explicit category without duplicate rejection', async () => {
    const repo = new CasuloRepository(openDatabase(':memory:'));
    repo.createRun({
      id: 'r_existing',
      slotKey: 's_existing',
      replacementCount: 0,
      category: 'ciencia',
      topic: 'E se a Lua desaparecesse de repente?',
      hookFormula: HOOK_FORMULAS[0],
    });

    const gemini = {
      generateStructuredJson: vi.fn().mockResolvedValue({
        category: 'ciencia',
        topic: 'O desaparecimento súbito da Lua e o colapso das marés',
        hookExample: 'O que aconteceria se a Lua desaparecesse hoje à noite?',
        angle: 'Efeito imediato nas marés, rotação terrestre e clima global',
        rationale: 'Tema solicitado diretamente pelo dono do canal',
      }),
    };

    const picked = await pickTopic(
      { repo, gemini: gemini as never },
      { customTopic: 'E se a Lua desaparecesse de repente?' },
    );
    expect(picked.category).toBe('ciencia');
    expect(picked.topic).toContain('Lua');
    expect(picked.angle).toContain('marés');
    expect(gemini.generateStructuredJson).toHaveBeenCalledTimes(1);

    // Explicit category overrides LLM category
    const pickedExplicit = await pickTopic(
      { repo, gemini: gemini as never },
      { category: 'historia', customTopic: 'E se a biblioteca de Alexandria não tivesse queimado?' },
    );
    expect(pickedExplicit.category).toBe('historia');
  });
});
