import { describe, expect, it, vi } from 'vitest';
import { openDatabase } from '../../../src/db/schema.js';
import { CasuloRepository } from '../../../src/db/repository.js';
import {
  HOOK_FORMULAS,
  HOW_HOOK_FORMULAS,
  SPECULATIVE_HOOK_FORMULAS,
  detectCustomTopicFormat,
  inferHookFormat,
  pickTopic,
  selectVisualStyleForContent,
} from '../../../src/mcp/tools/pick-topic.js';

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

  it('balances between speculative ("E se...") and explanatory ("Como...") hooks automatically', async () => {
    expect(HOW_HOOK_FORMULAS.length).toBeGreaterThanOrEqual(6);
    expect(inferHookFormat('Como...')).toBe('how');
    expect(inferHookFormat('O segredo de como...')).toBe('how');
    expect(inferHookFormat('Como a história teria mudado se...')).toBe('speculative');
    expect(inferHookFormat('E se...')).toBe('speculative');
    expect(detectCustomTopicFormat('Como foram construídas as pirâmides do Egito?')).toBe('how');
    expect(detectCustomTopicFormat('E se a Lua desaparecesse?')).toBe('speculative');

    const repo = new CasuloRepository(openDatabase(':memory:'));
    repo.createRun({
      id: 'r_spec_1',
      slotKey: 's_1',
      replacementCount: 0,
      category: 'ciencia',
      topic: 'E se a gravidade mudasse?',
      hookFormula: SPECULATIVE_HOOK_FORMULAS[0],
    });

    const geminiHow = {
      generateStructuredJson: vi.fn().mockResolvedValue({
        topic: 'Como foram construídas as pirâmides do Egito',
        hookExample: 'Como os egípcios conseguiram erguer blocos de 2,5 toneladas sem guindastes?',
        angle: 'Rampas, trenós na areia úmida e logística de trabalhadores',
        rationale: 'Engenharia antiga verificável',
      }),
    };

    const pickedHow = await pickTopic(
      { repo, gemini: geminiHow as never },
      { category: 'historia' },
    );
    expect(HOW_HOOK_FORMULAS).toContain(pickedHow.hookFormula);
    const howPrompt = geminiHow.generateStructuredJson.mock.calls[0]?.[0]?.prompt as string;
    expect(howPrompt).toContain('COMO / EXPLICATIVO');
    expect(howPrompt).toContain('pirâmides do Egito');

    // Now simulate majority "how" runs so next pick balances back to speculative
    repo.createRun({
      id: 'r_how_1',
      slotKey: 's_2',
      replacementCount: 0,
      category: 'historia',
      topic: 'Como foram construídas as pirâmides do Egito',
      hookFormula: HOW_HOOK_FORMULAS[0],
    });
    repo.createRun({
      id: 'r_how_2',
      slotKey: 's_3',
      replacementCount: 0,
      category: 'tecnologia',
      topic: 'Como os cabos submarinos levam internet',
      hookFormula: HOW_HOOK_FORMULAS[1],
    });

    const geminiSpec = {
      generateStructuredJson: vi.fn().mockResolvedValue({
        topic: 'O fim repentino dos satélites GPS',
        hookExample: 'O que aconteceria se todos os satélites GPS parassem hoje?',
        angle: 'Efeito dominó na aviação, bancos e logística',
        rationale: 'Hipótese contrafactual forte',
      }),
    };

    const pickedSpec = await pickTopic(
      { repo, gemini: geminiSpec as never },
      { category: 'tecnologia' },
    );
    expect(SPECULATIVE_HOOK_FORMULAS).toContain(pickedSpec.hookFormula);
    const specPrompt = geminiSpec.generateStructuredJson.mock.calls[0]?.[0]?.prompt as string;
    expect(specPrompt).toContain('E SE / ESPECULATIVO');
  });

  it('detects "Como..." customTopic and frames it as explanatory without forcing "e se"', async () => {
    const repo = new CasuloRepository(openDatabase(':memory:'));
    const gemini = {
      generateStructuredJson: vi.fn().mockResolvedValue({
        category: 'historia',
        topic: 'Como foram construídas as pirâmides do Egito',
        hookExample: 'Como os egípcios construíram as pirâmides há 4.500 anos?',
        angle: 'Transporte de blocos em trenós sobre areia molhada, rampas e logística estatal',
        rationale: 'Tema explicativo solicitado diretamente pelo dono',
      }),
    };

    const picked = await pickTopic(
      { repo, gemini: gemini as never },
      { customTopic: 'como foram construídas as pirâmides do egito' },
    );
    expect(picked.category).toBe('historia');
    expect(HOW_HOOK_FORMULAS).toContain(picked.hookFormula);
    const prompt = gemini.generateStructuredJson.mock.calls[0]?.[0]?.prompt as string;
    expect(prompt).toContain('COMO / EXPLICATIVO');
    expect(prompt).toContain('NÃO force cenário hipotético');
  });

  it('recognizes evergreen "Por que..." topics as explanatory and alternates visual styles by history/content', () => {
    expect(inferHookFormat('Por que...')).toBe('how');
    expect(inferHookFormat('O detalhe oculto de por que...')).toBe('how');
    expect(inferHookFormat('Por que bastaria uma única decisão para que...')).toBe('speculative');
    expect(detectCustomTopicFormat('Por que janelas de avião são arredondadas?')).toBe('how');

    // Empty history: technology + how-it-works leans cutaway_3d; historia leans minimal_25d; ciencia speculative leans 2d_cartoon
    expect(
      selectVisualStyleForContent({
        mode: 'auto',
        recentStyles: [],
        category: 'tecnologia',
        hookFormula: 'Como funciona na prática...',
      }),
    ).toBe('cutaway_3d');
    expect(
      selectVisualStyleForContent({
        mode: 'auto',
        recentStyles: [],
        category: 'historia',
        hookFormula: 'E se...',
      }),
    ).toBe('minimal_25d');
    expect(
      selectVisualStyleForContent({
        mode: 'auto',
        recentStyles: [],
        category: 'ciencia',
        hookFormula: 'E se...',
      }),
    ).toBe('2d_cartoon');

    // Never repeats the immediately preceding style; rotates across all 4 styles
    expect(
      selectVisualStyleForContent({
        mode: 'auto',
        recentStyles: ['minimal_25d', 'minimal_25d'],
        category: 'historia',
        hookFormula: 'E se...',
      }),
    ).toBe('2d_cartoon');

    // Balances counts over 8-video window and respects explicit override
    expect(
      selectVisualStyleForContent({
        mode: 'auto',
        recentStyles: ['cutaway_3d'],
        category: 'tecnologia',
        hookFormula: 'Como...',
      }),
    ).toBe('8bit_code');
    expect(
      selectVisualStyleForContent({
        mode: '2d_cartoon',
        recentStyles: ['2d_cartoon', '2d_cartoon'],
        category: 'tecnologia',
        hookFormula: 'Como...',
        explicitStyle: 'cutaway_3d',
      }),
    ).toBe('cutaway_3d');
  });
});
