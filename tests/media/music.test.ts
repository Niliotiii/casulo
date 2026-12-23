import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadMusicCatalog, pickMusicTrack } from '../../src/media/music.js';

describe('music catalog', () => {
  const tmpDirs: string[] = [];

  afterEach(() => {
    for (const dir of tmpDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeMusicDir(tracks: Array<{ id: string; mood: string; file: string }>): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'casulo-music-'));
    tmpDirs.push(dir);
    fs.writeFileSync(path.join(dir, 'catalog.json'), JSON.stringify({ version: 1, tracks }, null, 2));
    return dir;
  }

  it('loads the repository template catalog covering all 5 moods', () => {
    const catalog = loadMusicCatalog(path.resolve('assets/music'));
    const moods = new Set(catalog.map((t) => t.mood));
    expect(moods).toEqual(new Set(['suspense', 'science', 'finance', 'history', 'neutral']));
    expect(pickMusicTrack(path.resolve('assets/music'), 'suspense')).toBeNull();
  });

  it('skips missing audio files, avoids excludeTrackId when alternatives exist, and falls back gracefully', () => {
    const dir = makeMusicDir([
      { id: 'sus-missing', mood: 'suspense', file: 'missing.mp3' },
      { id: 'sus-1', mood: 'suspense', file: 'sus-1.wav' },
      { id: 'sus-2', mood: 'suspense', file: 'sus-2.wav' },
      { id: 'neu-1', mood: 'neutral', file: 'neu-1.wav' },
    ]);
    fs.writeFileSync(path.join(dir, 'sus-1.wav'), 'fake');
    fs.writeFileSync(path.join(dir, 'sus-2.wav'), 'fake');
    fs.writeFileSync(path.join(dir, 'neu-1.wav'), 'fake');

    const picked = pickMusicTrack(dir, 'suspense', 'sus-1');
    expect(picked?.id).toBe('sus-2');
    expect(picked?.filePath).toBe(path.join(dir, 'sus-2.wav'));

    // Fallback to neutral when requested mood has no existing file
    const fallback = pickMusicTrack(dir, 'history');
    expect(fallback?.id).toBe('neu-1');

    // Only one neutral file exists, so excludeTrackId cannot be avoided
    const onlyNeutral = pickMusicTrack(dir, 'history', 'neu-1');
    expect(onlyNeutral?.id).toBe('neu-1');
  });

  it('returns empty array when catalog.json does not exist', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'casulo-music-empty-'));
    tmpDirs.push(dir);
    expect(loadMusicCatalog(dir)).toEqual([]);
    expect(pickMusicTrack(dir, 'finance')).toBeNull();
  });
});
