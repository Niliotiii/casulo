import type { CaptionTrack, ScenePlan } from '../types.js';

const PORTUGUESE_SPOKEN_EQUIV: Record<string, string> = {
  pra: 'para',
  pro: 'para',
  pras: 'para',
  pros: 'para',
  ta: 'esta',
  to: 'estou',
  ce: 'voce',
  vc: 'voce',
  num: 'em',
  numa: 'em',
};

function normalizeToken(raw: string): string {
  const cleaned = raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
  return PORTUGUESE_SPOKEN_EQUIV[cleaned] ?? cleaned;
}

function tokenizeText(text: string): string[] {
  return text
    .split(/[\s—–\-/.,!?;:()"'“”‘’]+/)
    .map(normalizeToken)
    .filter((token) => token.length > 0);
}

function tokensRoughlyMatch(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.length >= 4 && b.length >= 4) {
    // Handles minor Whisper spelling variants like "boac" vs "baoac" or plural endings
    if (a.startsWith(b.slice(0, 4)) || b.startsWith(a.slice(0, 4))) {
      return Math.abs(a.length - b.length) <= 2;
    }
  }
  return false;
}

function fallbackProportionalDurations(scenes: ScenePlan[], totalDurationSec: number): number[] {
  const weights = scenes.map((s) => Math.max(0.1, Number.isFinite(s.durationSec) ? s.durationSec : 1));
  const totalWeight = weights.reduce((acc, w) => acc + w, 0);
  return weights.map((w) => (w / totalWeight) * totalDurationSec);
}

/**
 * Aligns storyboard scene durations to actual Whisper word timestamps using each scene's
 * `narrationExcerpt`. Falls back cleanly to proportional `scene.durationSec` weights when
 * excerpts or word timestamps are unavailable or cannot be matched confidently.
 */
export function alignSceneDurationsToCaptions(
  scenes: ScenePlan[],
  captions: Pick<CaptionTrack, 'durationSec' | 'words'>,
): number[] {
  if (scenes.length === 0) return [];
  const totalDurationSec = Math.max(0.5, captions.durationSec);
  if (scenes.length === 1) return [totalDurationSec];

  const captionTokens = (captions.words ?? [])
    .map((w) => ({
      token: normalizeToken(w.word),
      startSec: w.startSec,
      endSec: w.endSec,
    }))
    .filter((item) => item.token.length > 0);

  const excerptCount = scenes.filter((s) => (s.narrationExcerpt ?? '').trim().length > 0).length;
  if (captionTokens.length < scenes.length || excerptCount < 2) {
    return fallbackProportionalDurations(scenes, totalDurationSec);
  }

  const starts: Array<number | null> = new Array(scenes.length).fill(null);
  starts[0] = 0;

  // Estimate expected proportional start times to gently break ties on repeated common words
  const fallbackDurs = fallbackProportionalDurations(scenes, totalDurationSec);
  const expectedStarts: number[] = [];
  let acc = 0;
  for (let i = 0; i < scenes.length; i += 1) {
    expectedStarts.push(acc);
    acc += fallbackDurs[i]!;
  }

  let cursor = 1;
  let matchedAnchors = 1;

  for (let i = 1; i < scenes.length; i += 1) {
    const excerpt = scenes[i]?.narrationExcerpt?.trim() ?? '';
    const query = tokenizeText(excerpt).slice(0, 8);
    if (query.length === 0 || cursor >= captionTokens.length) {
      continue;
    }

    const remainingScenes = scenes.length - i;
    const maxStartIdx = Math.max(cursor, captionTokens.length - remainingScenes);
    const expectedSec = expectedStarts[i]!;

    let bestIdx = -1;
    let bestScore = -1;
    let bestHits = 0;

    for (let idx = cursor; idx <= maxStartIdx; idx += 1) {
      const lookaheadEnd = Math.min(captionTokens.length, idx + query.length + 4);
      let scan = idx;
      let hits = 0;
      let weightedScore = 0;

      for (let q = 0; q < query.length; q += 1) {
        const qTok = query[q]!;
        let foundAt = -1;
        for (let k = scan; k < Math.min(lookaheadEnd, scan + 4); k += 1) {
          if (tokensRoughlyMatch(qTok, captionTokens[k]!.token)) {
            foundAt = k;
            break;
          }
        }
        if (foundAt !== -1) {
          hits += 1;
          const isLead = q === 0 ? 1.8 : q === 1 ? 1.3 : 1.0;
          const isContentWord = qTok.length >= 4 || /\d/.test(qTok) ? 1.25 : 0.75;
          weightedScore += isLead * isContentWord;
          scan = foundAt + 1;
        }
      }

      if (hits === 0) continue;
      const startMatchBonus = tokensRoughlyMatch(query[0]!, captionTokens[idx]!.token) ? 1.2 : 0;
      const timeDiffRatio = Math.abs(captionTokens[idx]!.startSec - expectedSec) / totalDurationSec;
      const proximityBonus = Math.max(0, 0.45 * (1 - timeDiffRatio));
      const finalScore = weightedScore + startMatchBonus + proximityBonus;

      if (finalScore > bestScore) {
        bestScore = finalScore;
        bestIdx = idx;
        bestHits = hits;
      }
    }

    const minHits = Math.min(2, query.length);
    const hitRatio = bestHits / query.length;
    if (bestIdx !== -1 && bestHits >= minHits && hitRatio >= 0.45) {
      const candidateStart = captionTokens[bestIdx]!.startSec;
      const prevMatched = [...starts.slice(0, i)].reverse().find((s) => s !== null) ?? 0;
      if (candidateStart > prevMatched + 0.5 && candidateStart < totalDurationSec - 0.5) {
        starts[i] = candidateStart;
        cursor = bestIdx + 1;
        matchedAnchors += 1;
      }
    }
  }

  if (matchedAnchors < 2) {
    return fallbackProportionalDurations(scenes, totalDurationSec);
  }

  // Interpolate any unmatched scene start times proportionally between surrounding anchors
  const resolvedStarts: number[] = starts.map((s) => s ?? -1);
  let i = 0;
  while (i < scenes.length) {
    if (resolvedStarts[i]! >= 0) {
      i += 1;
      continue;
    }
    const prevAnchor = i - 1;
    let nextAnchor = i + 1;
    while (nextAnchor < scenes.length && resolvedStarts[nextAnchor]! < 0) {
      nextAnchor += 1;
    }
    const startT = resolvedStarts[prevAnchor]!;
    const endT = nextAnchor < scenes.length ? resolvedStarts[nextAnchor]! : totalDurationSec;
    const spanSec = Math.max(0.5, endT - startT);

    let spanWeight = 0;
    for (let k = prevAnchor; k < nextAnchor; k += 1) {
      spanWeight += Math.max(0.1, scenes[k]!.durationSec);
    }
    let running = startT;
    for (let k = prevAnchor; k < nextAnchor - 1; k += 1) {
      running += (Math.max(0.1, scenes[k]!.durationSec) / spanWeight) * spanSec;
      resolvedStarts[k + 1] = running;
    }
    i = nextAnchor;
  }

  // Convert start times to durations with minimum safety floor and exact total sum
  const minDur = Math.min(1.5, totalDurationSec / (scenes.length * 2));
  const rawDurations: number[] = [];
  for (let idx = 0; idx < scenes.length; idx += 1) {
    const start = resolvedStarts[idx]!;
    const end = idx < scenes.length - 1 ? resolvedStarts[idx + 1]! : totalDurationSec;
    rawDurations.push(Math.max(minDur, end - start));
  }

  const rawSum = rawDurations.reduce((a, b) => a + b, 0);
  const scale = totalDurationSec / rawSum;
  return rawDurations.map((d) => Number((d * scale).toFixed(4)));
}
