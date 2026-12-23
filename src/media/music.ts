import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { MusicMood } from '../types.js';

const musicMoodSchema = z.enum(['suspense', 'science', 'finance', 'history', 'neutral']);

const catalogEntrySchema = z.object({
  id: z.string().min(1),
  mood: musicMoodSchema,
  file: z.string().min(1),
  title: z.string().optional(),
  license: z.string().optional(),
  sourceUrl: z.string().optional(),
});

const catalogSchema = z.object({
  version: z.number().int().positive().optional(),
  tracks: z.array(catalogEntrySchema),
});

export interface MusicTrack {
  id: string;
  mood: MusicMood;
  file: string;
  filePath: string;
  title?: string;
  license?: string;
  sourceUrl?: string;
}

function resolveInsideDir(baseDir: string, relativeFile: string): string {
  const root = path.resolve(baseDir);
  const resolved = path.resolve(root, relativeFile);
  const relative = path.relative(root, resolved);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(`Music track path escapes musicDir: ${relativeFile}`);
  }
  return resolved;
}

export function loadMusicCatalog(musicDir: string): MusicTrack[] {
  const catalogPath = path.join(musicDir, 'catalog.json');
  if (!fs.existsSync(catalogPath)) {
    return [];
  }

  const raw = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
  const parsed = catalogSchema.parse(raw);

  return parsed.tracks.map((entry) => ({
    ...entry,
    filePath: resolveInsideDir(musicDir, entry.file),
  }));
}

function isExistingFile(filePath: string): boolean {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

export function pickMusicTrack(
  musicDir: string,
  mood: MusicMood,
  excludeTrackId?: string,
): MusicTrack | null {
  const available = loadMusicCatalog(musicDir).filter((track) => isExistingFile(track.filePath));
  if (available.length === 0) {
    return null;
  }

  const byMood = available.filter((track) => track.mood === mood);
  const byNeutral = available.filter((track) => track.mood === 'neutral');
  const pool = byMood.length > 0 ? byMood : byNeutral.length > 0 ? byNeutral : available;

  const filtered = excludeTrackId ? pool.filter((track) => track.id !== excludeTrackId) : pool;
  const candidates = filtered.length > 0 ? filtered : pool;

  const index = candidates.length === 1 ? 0 : Math.floor(Math.random() * candidates.length);
  return candidates[index] ?? null;
}
