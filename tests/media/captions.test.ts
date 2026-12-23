import { describe, expect, it } from 'vitest';
import { generateAssSubtitles, escapeAssText } from '../../src/media/captions.js';

describe('ASS captions generator', () => {
  it('groups words into 2-4 word chunks with active-word highlight and 9:16 safe margins', () => {
    const ass = generateAssSubtitles([
      { word: 'E', startSec: 0.0, endSec: 0.2 },
      { word: 'se', startSec: 0.2, endSec: 0.4 },
      { word: 'a', startSec: 0.4, endSec: 0.5 },
      { word: 'ação', startSec: 0.5, endSec: 0.9 },
      { word: 'caísse', startSec: 0.9, endSec: 1.4 },
    ]);
    expect(ass).toContain('PlayResX: 1080');
    expect(ass).toContain('PlayResY: 1920');
    expect(ass).toContain(',80,120,380,1');
    expect(ass).toContain('{\\c&H0000FFFF&}');
    expect(ass).toContain('ação');
    expect(ass).toContain('caísse');
    expect(ass).toMatch(/Dialogue: 0,0:00:00\.00,0:00:00\.20/);

    const dialogues = ass
      .split('\n')
      .filter((line) => line.startsWith('Dialogue: '));
    expect(dialogues).toHaveLength(5);
    // Chunk 1 should avoid a dangling 1-word final chunk: [3 words, 2 words]
    expect(dialogues[0]).toContain('{\\c&H0000FFFF&}E{\\c&H00FFFFFF&} se a');
    expect(dialogues[3]).toContain('{\\c&H0000FFFF&}ação{\\c&H00FFFFFF&} caísse');
    expect(dialogues[4]).toContain('ação {\\c&H0000FFFF&}caísse{\\c&H00FFFFFF&}');
  });

  it('escapes ASS control braces and backslashes while preserving pt-BR diacritics', () => {
    expect(escapeAssText('R$ {100}\\mil — ação & história!')).toBe(
      'R$ \\{100\\}\\\\mil — ação & história!',
    );
  });

  it('handles empty input and centisecond rollover cleanly', () => {
    const empty = generateAssSubtitles([]);
    expect(empty).toContain('PlayResX: 1080');
    expect(empty).toContain('PlayResY: 1920');
    expect(empty).not.toContain('Dialogue:');

    const rollover = generateAssSubtitles([
      { word: 'olá', startSec: 0.996, endSec: 59.999 },
      { word: 'mundo', startSec: 60.0, endSec: 61.5 },
    ]);
    expect(rollover).toMatch(/Dialogue: 0,0:00:01\.00,0:01:00\.00/);
    expect(rollover).toMatch(/Dialogue: 0,0:01:00\.00,0:01:01\.50/);
  });
});
