import { describe, expect, it, vi } from 'vitest';
import type { GeminiProvider } from '../../src/providers/gemini.js';
import type { ScriptStoryboard } from '../../src/types.js';
import { planRevision } from '../../src/orchestrator/revision-planner.js';

function makeSampleScript(): ScriptStoryboard {
  return {
    narrationText:
      'E se a internet caísse por 24 horas no mundo inteiro? Em segundos, bancos parariam e o caos logístico começaria.',
    estimatedSeconds: 30,
    musicMood: 'suspense',
    scenes: [
      { index: 1, durationSec: 6, visualPrompt: 'Globo terrestre com linhas digitais apagando', cameraMotion: 'zoom_in' },
      { index: 2, durationSec: 6, visualPrompt: 'Data center escuro com luzes vermelhas', cameraMotion: 'pan_left' },
      { index: 3, durationSec: 6, visualPrompt: 'Bolsa de valores vazia com telas apagadas', cameraMotion: 'zoom_out' },
      { index: 4, durationSec: 6, visualPrompt: 'Avenida congestionada com semáforos offline', cameraMotion: 'pan_right' },
      { index: 5, durationSec: 6, visualPrompt: 'Pessoa olhando celular sem sinal à noite', cameraMotion: 'diagonal_drift' },
    ],
  };
}

describe('planRevision', () => {
  it('maps "troca a trilha" to render_only with changeMusicTrack: true', async () => {
    const generateStructuredJson = vi.fn().mockResolvedValue({
      target: 'render_only',
      changeMusicTrack: true,
      rationale: 'Apenas a trilha sonora deve ser substituída.',
    });
    const gemini = { generateStructuredJson } as unknown as GeminiProvider;

    const plan = await planRevision(gemini, {
      feedback: 'troca a trilha',
      script: makeSampleScript(),
    });

    expect(plan).toEqual({
      target: 'render_only',
      changeMusicTrack: true,
      rationale: 'Apenas a trilha sonora deve ser substituída.',
    });
    expect(generateStructuredJson).toHaveBeenCalledTimes(1);
    const callArg = generateStructuredJson.mock.calls[0]?.[0] as { prompt: string };
    expect(callArg.prompt).toContain('troca a trilha');
    expect(callArg.prompt).toContain('render_only');
    expect(callArg.prompt).toContain('Cena 3');
  });

  it('maps "muda a cena 3 para algo mais dramático" to scenes_only with sceneIndices: [3]', async () => {
    const generateStructuredJson = vi.fn().mockResolvedValue({
      target: 'scenes_only',
      sceneIndices: [3],
      instructions: 'Deixar a cena 3 mais dramática com iluminação escura e contraste alto.',
    });
    const gemini = { generateStructuredJson } as unknown as GeminiProvider;

    const plan = await planRevision(gemini, {
      feedback: 'muda a cena 3 para algo mais dramático',
      script: makeSampleScript(),
    });

    expect(plan).toEqual({
      target: 'scenes_only',
      sceneIndices: [3],
      instructions: 'Deixar a cena 3 mais dramática com iluminação escura e contraste alto.',
    });
  });

  it('deduplicates and sorts sceneIndices and preserves supported overrides', async () => {
    const generateStructuredJson = vi.fn().mockResolvedValue({
      target: 'scenes_only',
      sceneIndices: [4, 2, 4],
      overrides: {
        animateAi: true,
        imageModel: 'gemini-3-pro-image-preview',
        voice: 'Charon',
      },
    });
    const gemini = { generateStructuredJson } as unknown as GeminiProvider;

    const plan = await planRevision(gemini, {
      feedback: 'anima as cenas 2 e 4 com modelo melhor e voz Charon',
      script: makeSampleScript(),
    });

    expect(plan.target).toBe('scenes_only');
    expect(plan.sceneIndices).toEqual([2, 4]);
    expect(plan.overrides).toEqual({
      animateAi: true,
      imageModel: 'gemini-3-pro-image-preview',
      voice: 'Charon',
    });
  });

  it('rejects invalid revision targets and out-of-range scene indices', async () => {
    const badTargetGemini = {
      generateStructuredJson: vi.fn().mockResolvedValue({ target: 'unknown_action' }),
    } as unknown as GeminiProvider;

    await expect(
      planRevision(badTargetGemini, { feedback: 'faz algo', script: makeSampleScript() }),
    ).rejects.toThrow();

    const badSceneGemini = {
      generateStructuredJson: vi.fn().mockResolvedValue({
        target: 'scenes_only',
        sceneIndices: [9],
      }),
    } as unknown as GeminiProvider;

    await expect(
      planRevision(badSceneGemini, { feedback: 'muda a cena 9', script: makeSampleScript() }),
    ).rejects.toThrow(/cena|scene/i);
  });
});
