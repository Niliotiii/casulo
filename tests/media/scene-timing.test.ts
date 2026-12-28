import { describe, expect, it } from 'vitest';
import { alignSceneDurationsToCaptions } from '../../src/media/scene-timing.js';
import type { CaptionWord, ScenePlan } from '../../src/types.js';

function makeWords(sentence: string, startSec: number, stepSec = 0.35): CaptionWord[] {
  return sentence.split(/\s+/).map((word, idx) => ({
    word,
    startSec: Number((startSec + idx * stepSec).toFixed(3)),
    endSec: Number((startSec + (idx + 1) * stepSec).toFixed(3)),
  }));
}

function makeScene(index: number, narrationExcerpt?: string, durationSec = 6): ScenePlan {
  return {
    index,
    durationSec,
    visualPrompt: `Scene ${index}`,
    cameraMotion: 'zoom_in',
    ...(narrationExcerpt ? { narrationExcerpt } : {}),
  };
}

describe('alignSceneDurationsToCaptions', () => {
  it('aligns uneven scene lengths to exact Whisper word timestamps including spoken Portuguese contractions', () => {
    const words: CaptionWord[] = [
      ...makeWords('Como eles fizeram pra transformar o céu em armadilha?', 0.2, 0.4), // 0.2 .. 3.8 (long intro ~8s)
      ...makeWords('Você entra num avião e nunca repara nisso.', 4.0, 0.5), // 4.0 .. 8.0
      ...makeWords('Em 2 de maio de 1952 o jato Comet estreou.', 8.5, 0.4), // 8.5 .. 12.5
      ...makeWords('Em janeiro de 1954 o Voo 781 da BAOAC caiu no mar.', 13.0, 0.4), // 13.0 .. 17.8
      ...makeWords('Cantos vivos concentram a tensão e rasgam o metal.', 18.2, 0.45), // 18.2 .. 22.25
      ...makeWords('Por isso as janelas viraram ovais.', 22.8, 0.5), // 22.8 .. 25.8
    ];

    const scenes: ScenePlan[] = [
      makeScene(1, 'Como eles fizeram para transformar o céu em armadilha?'),
      makeScene(2, 'Em 2 de maio de 1952, o jato Comet estreou.'),
      makeScene(3, 'Em janeiro de 1954, o Voo 781 da BOAC caiu no mar.'),
      makeScene(4, 'Cantos vivos concentram a tensão e rasgam o metal.'),
      makeScene(5, 'Por isso as janelas viraram ovais.'),
    ];

    const durations = alignSceneDurationsToCaptions(scenes, { durationSec: 26.0, words });
    expect(durations).toHaveLength(5);
    const total = durations.reduce((a, b) => a + b, 0);
    expect(total).toBeCloseTo(26.0, 2);

    // Scene 1 should stretch to ~8.5s instead of fixed ~5.2s
    expect(durations[0]).toBeGreaterThan(8.0);
    expect(durations[0]).toBeLessThan(9.0);
    // Scene 2 starts at 8.5s and ends at 13.0s -> ~4.5s
    expect(durations[1]).toBeCloseTo(4.5, 1);
    // Scene 3 starts at 13.0s and ends at 18.2s -> ~5.2s
    expect(durations[2]).toBeCloseTo(5.2, 1);
    // Scene 4 starts at 18.2s and ends at 22.8s -> ~4.6s
    expect(durations[3]).toBeCloseTo(4.6, 1);
    // Scene 5 starts at 22.8s and ends at 26.0s -> ~3.2s
    expect(durations[4]).toBeCloseTo(3.2, 1);
  });

  it('falls back cleanly to proportional scene weights when narrationExcerpt is absent', () => {
    const words = makeWords('Um roteiro antigo sem excerpts salvos.', 0.2, 0.5);
    const scenes = [makeScene(1, undefined, 4), makeScene(2, undefined, 8), makeScene(3, undefined, 4)];

    const durations = alignSceneDurationsToCaptions(scenes, { durationSec: 16, words });
    expect(durations).toEqual([4, 8, 4]);
  });

  it('interpolates unmatched middle scenes smoothly between matched anchors', () => {
    const words: CaptionWord[] = [
      ...makeWords('Começo da história sobre foguetes.', 0.2, 0.4),
      ...makeWords('Trecho com transcrição completamente diferente.', 4.0, 0.5),
      ...makeWords('E no final o foguete pousou em pé.', 10.0, 0.5),
    ];

    const scenes: ScenePlan[] = [
      makeScene(1, 'Começo da história sobre foguetes.', 5),
      makeScene(2, 'Texto que não aparece no áudio', 5),
      makeScene(3, 'E no final o foguete pousou em pé.', 5),
    ];

    const durations = alignSceneDurationsToCaptions(scenes, { durationSec: 15, words });
    expect(durations[0]).toBeCloseTo(5, 1);
    expect(durations[1]).toBeCloseTo(5, 1);
    expect(durations[2]).toBeCloseTo(5, 1);
  });
});
