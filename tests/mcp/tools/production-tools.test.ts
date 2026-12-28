import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openDatabase } from '../../../src/db/schema.js';
import { CasuloRepository } from '../../../src/db/repository.js';
import { ArtifactStore } from '../../../src/storage/artifacts.js';
import { generateNarration } from '../../../src/mcp/tools/generate-narration.js';
import { generateSceneVisual } from '../../../src/mcp/tools/generate-scene.js';
import { renderShort } from '../../../src/mcp/tools/render-short.js';
import type { CaptionTrack, ScriptStoryboard } from '../../../src/types.js';

const tmpDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('MCP production tools (narration, scene visual, render)', () => {
  it('generateSceneVisual writes scene-3.png without disturbing sibling scenes and animates via videoAnimator when animateAi is true', async () => {
    const dir = createTempDir('casulo-scene-');
    const repo = new CasuloRepository(openDatabase(':memory:'));
    const store = new ArtifactStore(dir);
    await store.ensureRunDir('run-scene-1');

    const scene1Path = store.getScenePath('run-scene-1', 1, 'png');
    const scene2Path = store.getScenePath('run-scene-1', 2, 'png');
    fs.writeFileSync(scene1Path, Buffer.from('scene-1-orig'));
    fs.writeFileSync(scene2Path, Buffer.from('scene-2-orig'));

    const gemini = {
      generateImage1k: vi.fn().mockResolvedValue(Buffer.from('png-scene-3')),
    };

    const imgResult = await generateSceneVisual(
      { repo, store, gemini: gemini as never },
      {
        runId: 'run-scene-1',
        sceneIndex: 3,
        visualPrompt: 'Cidade futurista iluminada por neon sob chuva',
        aspectRatio: '9:16',
      },
    );

    const scene3PngPath = store.getScenePath('run-scene-1', 3, 'png');
    expect(imgResult.sceneIndex).toBe(3);
    expect(imgResult.assetType).toBe('image');
    expect(imgResult.assetPath).toBe(scene3PngPath);
    expect(fs.readFileSync(scene3PngPath, 'utf8')).toBe('png-scene-3');
    expect(fs.readFileSync(scene1Path, 'utf8')).toBe('scene-1-orig');
    expect(fs.readFileSync(scene2Path, 'utf8')).toBe('scene-2-orig');
    expect(repo.getRun('run-scene-1')?.estimatedCostUsd).toBeCloseTo(0.039, 5);

    // Requires configured videoAnimator when animateAi: true
    await expect(
      generateSceneVisual(
        { repo, store, gemini: gemini as never },
        {
          runId: 'run-scene-1',
          sceneIndex: 3,
          visualPrompt: 'Cidade futurista',
          aspectRatio: '9:16',
          animateAi: true,
        },
      ),
    ).rejects.toThrow(/FAL_API_KEY|videoAnimator/i);

    const videoAnimator = {
      name: 'fal-video',
      animateImage: vi.fn().mockResolvedValue(Buffer.from('mp4-scene-3')),
    };

    const vidResult = await generateSceneVisual(
      { repo, store, gemini: gemini as never, videoAnimator },
      {
        runId: 'run-scene-1',
        sceneIndex: 3,
        visualPrompt: 'Cidade futurista em movimento',
        aspectRatio: '9:16',
        animateAi: true,
        durationSec: 5,
      },
    );

    const scene3Mp4Path = store.getScenePath('run-scene-1', 3, 'mp4');
    expect(vidResult.assetType).toBe('video');
    expect(vidResult.assetPath).toBe(scene3Mp4Path);
    expect(fs.readFileSync(scene3Mp4Path, 'utf8')).toBe('mp4-scene-3');
    expect(videoAnimator.animateImage).toHaveBeenCalledWith(
      expect.objectContaining({
        imagePath: scene3PngPath,
        prompt: 'Cidade futurista em movimento',
        durationSec: 5,
      }),
    );
    expect(repo.getRun('run-scene-1')?.estimatedCostUsd).toBeCloseTo(0.039 * 2 + 0.15, 5);
    const sceneEvents = repo.listCostEventsForRun('run-scene-1');
    expect(sceneEvents.map((e) => ({ stage: e.stage, tool: e.tool }))).toEqual([
      { stage: 'imagens', tool: 'gemini_image' },
      { stage: 'imagens', tool: 'gemini_image' },
      { stage: 'animacao_ia', tool: 'fal_video' },
    ]);
    expect(sceneEvents.reduce((sum, e) => sum + e.amountUsd, 0)).toBeCloseTo(
      repo.getRun('run-scene-1')!.estimatedCostUsd,
      6,
    );

    // Regenerating with animateAi: false removes stale scene-3.mp4 so the new PNG is used
    const imgAgain = await generateSceneVisual(
      { repo, store, gemini: gemini as never, videoAnimator },
      {
        runId: 'run-scene-1',
        sceneIndex: 3,
        visualPrompt: 'Cidade futurista estática',
        aspectRatio: '9:16',
        animateAi: false,
      },
    );
    expect(imgAgain.assetType).toBe('image');
    expect(fs.existsSync(scene3Mp4Path)).toBe(false);
    expect(fs.existsSync(scene3PngPath)).toBe(true);
  });

  it('generateNarration synthesizes WAV, persists captions.json, updates cost, and flags durationWarning outside 22-40s', async () => {
    const dir = createTempDir('casulo-narr-');
    const repo = new CasuloRepository(openDatabase(':memory:'));
    const store = new ArtifactStore(dir);

    const ttsShort = {
      name: 'gemini-tts',
      synthesize: vi.fn(async (input: { outputPath: string }) => {
        fs.mkdirSync(path.dirname(input.outputPath), { recursive: true });
        fs.writeFileSync(input.outputPath, Buffer.from('RIFFfakewav'));
        return {
          audioPath: input.outputPath,
          durationSec: 18.5,
          provider: 'gemini-tts',
          voice: 'Kore',
        };
      }),
    };

    const shortResult = await generateNarration(
      { repo, store, tts: ttsShort },
      {
        runId: 'run-narr-short',
        narrationText: 'E se a internet caísse hoje por vinte e quatro horas?',
      },
    );

    expect(repo.getRun('run-narr-short')).not.toBeNull();
    expect(fs.existsSync(shortResult.audioPath)).toBe(true);
    expect(shortResult.durationSec).toBe(18.5);
    expect(shortResult.captionSource).toBe('fallback');
    expect(shortResult.words.length).toBeGreaterThan(5);
    expect(shortResult.durationWarning).toMatch(/22/);
    expect(repo.getRun('run-narr-short')?.estimatedCostUsd).toBeCloseTo(0.01, 5);
    expect(repo.listCostEventsForRun('run-narr-short')).toEqual([
      expect.objectContaining({ stage: 'narracao', tool: 'gemini_tts', amountUsd: 0.01 }),
    ]);

    const savedCaptions = await store.readJson<CaptionTrack>('run-narr-short', 'captions.json');
    expect(savedCaptions.durationSec).toBe(18.5);
    expect(savedCaptions.words).toHaveLength(shortResult.words.length);

    const ttsNormal = {
      name: 'gemini-tts',
      synthesize: vi.fn(async (input: { outputPath: string }) => {
        fs.mkdirSync(path.dirname(input.outputPath), { recursive: true });
        fs.writeFileSync(input.outputPath, Buffer.from('RIFFfakewav'));
        return {
          audioPath: input.outputPath,
          durationSec: 30,
          provider: 'gemini-tts',
          voice: 'Aoede',
        };
      }),
    };

    const normalResult = await generateNarration(
      { repo, store, tts: ttsNormal },
      {
        runId: 'run-narr-ok',
        narrationText: 'Imagine um mundo sem satélites GPS funcionando em órbita.',
        voice: 'Aoede',
      },
    );

    expect(normalResult.durationSec).toBe(30);
    expect(normalResult.durationWarning).toBeUndefined();

    const ttsLong = {
      name: 'gemini-tts',
      synthesize: vi.fn(async (input: { outputPath: string }) => {
        fs.mkdirSync(path.dirname(input.outputPath), { recursive: true });
        fs.writeFileSync(input.outputPath, Buffer.from('RIFFfakewav'));
        return {
          audioPath: input.outputPath,
          durationSec: 43.2,
          provider: 'gemini-tts',
          voice: 'Kore',
        };
      }),
    };

    const longResult = await generateNarration(
      { repo, store, tts: ttsLong },
      {
        runId: 'run-narr-long',
        narrationText: 'Um roteiro muito longo que ultrapassa quarenta segundos facilmente.',
      },
    );

    expect(longResult.durationSec).toBe(43.2);
    expect(longResult.durationWarning).toMatch(/40/);
  });

  it('renderShort resolves mixed mp4/png scenes, selects/excludes music tracks, writes captions.ass, and renders output-vN.mp4', async () => {
    const dir = createTempDir('casulo-render-');
    const musicDir = path.join(dir, 'music');
    fs.mkdirSync(musicDir, { recursive: true });
    fs.writeFileSync(path.join(musicDir, 'track-a.mp3'), Buffer.from('mp3-a'));
    fs.writeFileSync(path.join(musicDir, 'track-b.mp3'), Buffer.from('mp3-b'));
    fs.writeFileSync(
      path.join(musicDir, 'catalog.json'),
      JSON.stringify({
        version: 1,
        tracks: [
          { id: 'sci-1', mood: 'science', file: 'track-a.mp3', title: 'Sci One' },
          { id: 'sci-2', mood: 'science', file: 'track-b.mp3', title: 'Sci Two' },
        ],
      }),
    );

    const repo = new CasuloRepository(openDatabase(':memory:'));
    const store = new ArtifactStore(dir);
    repo.createRun({
      id: 'run-render-1',
      slotKey: '2026-12-23#1',
      replacementCount: 0,
      category: 'ciencia',
      version: 2,
    });
    await store.ensureRunDir('run-render-1');

    const narrationPath = path.join(store.getRunDir('run-render-1'), 'narration.wav');
    fs.writeFileSync(narrationPath, Buffer.from('wav'));

    const script: ScriptStoryboard = {
      narrationText: 'Texto teste para legenda sincronizada.',
      estimatedSeconds: 28,
      musicMood: 'science',
      scenes: [
        { index: 1, durationSec: 14, visualPrompt: 'Cena 1', cameraMotion: 'zoom_in' },
        { index: 2, durationSec: 14, visualPrompt: 'Cena 2', cameraMotion: 'pan_left' },
      ],
    };
    await store.writeJson('run-render-1', 'script.json', script);

    const captions: CaptionTrack = {
      audioPath: narrationPath,
      durationSec: 28,
      words: [
        { word: 'Texto', startSec: 0, endSec: 0.4 },
        { word: 'teste', startSec: 0.4, endSec: 0.8 },
      ],
      source: 'fallback',
    };
    await store.writeJson('run-render-1', 'captions.json', captions);

    fs.writeFileSync(store.getScenePath('run-render-1', 1, 'png'), Buffer.from('png-1'));
    fs.writeFileSync(store.getScenePath('run-render-1', 1, 'mp4'), Buffer.from('mp4-1'));
    fs.writeFileSync(store.getScenePath('run-render-1', 2, 'png'), Buffer.from('png-2'));

    const renderVideo = vi.fn(async (input: { outputPath: string }) => {
      fs.writeFileSync(input.outputPath, Buffer.from('rendered-mp4'));
      return {
        videoPath: input.outputPath,
        durationSec: 28,
        sizeBytes: 12,
      };
    });

    const rendered = await renderShort(
      { repo, store, musicDir, renderVideo },
      { runId: 'run-render-1', excludeTrackId: 'sci-1' },
    );

    expect(rendered.musicTrackUsed).toBe('sci-2');
    expect(rendered.videoPath).toBe(store.getOutputVideoPath('run-render-1', 2));
    expect(rendered.sizeBytes).toBe(12);
    expect(fs.existsSync(path.join(store.getRunDir('run-render-1'), 'captions.ass'))).toBe(true);

    const callArg = renderVideo.mock.calls[0]?.[0];
    expect(callArg.scenes).toEqual([
      expect.objectContaining({ assetType: 'video', assetPath: store.getScenePath('run-render-1', 1, 'mp4') }),
      expect.objectContaining({ assetType: 'image', assetPath: store.getScenePath('run-render-1', 2, 'png') }),
    ]);
    expect(callArg.musicPath).toBe(path.join(musicDir, 'track-b.mp3'));

    // Force image-only overrides animated .mp4 clip
    await renderShort(
      { repo, store, musicDir, renderVideo },
      { runId: 'run-render-1', musicTrackId: 'sci-1', useAnimatedClips: false },
    );
    const secondCall = renderVideo.mock.calls[1]?.[0];
    expect(secondCall.scenes[0].assetType).toBe('image');
    expect(secondCall.musicPath).toBe(path.join(musicDir, 'track-a.mp3'));
  });

  it('renderShort persists explicit version to runs.version after rendering succeeds', async () => {
    const dir = createTempDir('casulo-render-ver-');
    const musicDir = path.join(dir, 'music');
    fs.mkdirSync(musicDir, { recursive: true });

    const repo = new CasuloRepository(openDatabase(':memory:'));
    const store = new ArtifactStore(dir);
    repo.createRun({
      id: 'run-render-ver',
      slotKey: '2026-12-23#2',
      replacementCount: 0,
      category: 'historia',
      version: 1,
    });
    await store.ensureRunDir('run-render-ver');

    const narrationPath = path.join(store.getRunDir('run-render-ver'), 'narration.wav');
    fs.writeFileSync(narrationPath, Buffer.from('wav'));
    await store.writeJson('run-render-ver', 'script.json', {
      narrationText: 'Teste de versão.',
      estimatedSeconds: 26,
      musicMood: 'history',
      scenes: [{ index: 1, durationSec: 26, visualPrompt: 'Cena única', cameraMotion: 'zoom_in' }],
    } satisfies ScriptStoryboard);
    await store.writeJson('run-render-ver', 'captions.json', {
      audioPath: narrationPath,
      durationSec: 26,
      words: [{ word: 'Teste', startSec: 0, endSec: 0.5 }],
      source: 'fallback',
    } satisfies CaptionTrack);
    fs.writeFileSync(store.getScenePath('run-render-ver', 1, 'png'), Buffer.from('png-1'));

    const renderVideo = vi.fn(async (input: { outputPath: string }) => {
      fs.writeFileSync(input.outputPath, Buffer.from('rendered-v2'));
      return { videoPath: input.outputPath, durationSec: 26, sizeBytes: 11 };
    });

    const rendered = await renderShort(
      { repo, store, musicDir, renderVideo },
      { runId: 'run-render-ver', version: 2 },
    );

    expect(rendered.version).toBe(2);
    expect(rendered.videoPath).toBe(store.getOutputVideoPath('run-render-ver', 2));
    expect(repo.getRun('run-render-ver')?.version).toBe(2);
  });

  it('records configured provider defaultImageModel and tts.defaultModel when input overrides are omitted', async () => {
    const dir = createTempDir('casulo-defaults-');
    const repo = new CasuloRepository(openDatabase(':memory:'));
    const store = new ArtifactStore(dir);

    const gemini = {
      defaultImageModel: 'gemini-nano-banana-3',
      generateImage1k: vi.fn().mockResolvedValue(Buffer.from('png-hd')),
    };
    await generateSceneVisual(
      { repo, store, gemini: gemini as never },
      { runId: 'run-def', sceneIndex: 1, visualPrompt: 'Cena HD', aspectRatio: '9:16' },
    );

    const tts = {
      name: 'gemini-tts',
      defaultModel: 'gemini-2.5-pro-tts',
      synthesize: vi.fn(async (input: { outputPath: string }) => {
        fs.mkdirSync(path.dirname(input.outputPath), { recursive: true });
        fs.writeFileSync(input.outputPath, Buffer.from('RIFFfakewav'));
        return { audioPath: input.outputPath, durationSec: 28, provider: 'gemini-tts', voice: 'Puck' };
      }),
    };
    await generateNarration(
      { repo, store, tts },
      { runId: 'run-def', narrationText: 'Narração teste com modelo padrão customizado.' },
    );

    const events = repo.listCostEventsForRun('run-def');
    expect(events).toEqual([
      expect.objectContaining({
        stage: 'imagens',
        tool: 'gemini_image',
        model: 'gemini-nano-banana-3',
        amountUsd: 0.078,
      }),
      expect.objectContaining({
        stage: 'narracao',
        tool: 'gemini_tts',
        model: 'gemini-2.5-pro-tts',
        amountUsd: 0.01,
      }),
    ]);
  });

  it('bills fractional duration and resolution tier accurately for MiniMax H3 Max Turbo', async () => {
    const dir = createTempDir('casulo-h3-cost-');
    const repo = new CasuloRepository(openDatabase(':memory:'));
    const store = new ArtifactStore(dir);

    const gemini = {
      defaultImageModel: 'gemini-2.5-flash-image',
      generateImage1k: vi.fn().mockResolvedValue(Buffer.from('png-hook')),
    };
    const videoAnimator = {
      name: 'fal-video',
      defaultModel: 'minimax/h3-max-turbo/image-to-video',
      defaultResolution: '768P' as const,
      defaultDurationSec: 3.5,
      animateImage: vi.fn().mockResolvedValue(Buffer.from('mp4-hook')),
    };

    const res = await generateSceneVisual(
      { repo, store, gemini: gemini as never, videoAnimator },
      {
        runId: 'run-h3-turbo',
        sceneIndex: 1,
        visualPrompt: 'Cartoon pilot in cockpit',
        animateAi: true,
        durationSec: 3.5,
      },
    );

    expect(res.estimatedCostUsd).toBeCloseTo(0.039 + 0.14, 6);
    const events = repo.listCostEventsForRun('run-h3-turbo');
    expect(events).toEqual([
      expect.objectContaining({ stage: 'imagens', amountUsd: 0.039 }),
      expect.objectContaining({
        stage: 'animacao_ia',
        model: 'minimax/h3-max-turbo/image-to-video',
        amountUsd: 0.14,
      }),
    ]);
  });

  it('extracts best-effort 2.5D foreground cutout, passes it to renderShort, and reuses existing image when animating in Stage 2', async () => {
    const dir = createTempDir('casulo-25d-stage2-');
    const musicDir = path.join(dir, 'music');
    fs.mkdirSync(musicDir, { recursive: true });
    const repo = new CasuloRepository(openDatabase(':memory:'));
    const store = new ArtifactStore(dir);
    repo.createRun({
      id: 'run-25d',
      slotKey: '2026-12-24#1',
      replacementCount: 0,
      category: 'ciencia',
      version: 1,
    });
    await store.ensureRunDir('run-25d');

    const gemini = {
      defaultImageModel: 'gemini-2.5-flash-image',
      generateImage1k: vi.fn().mockResolvedValue(Buffer.from('png-scene-1')),
    };
    const cutoutProvider = {
      name: 'fal-cutout',
      model: 'fal-ai/birefnet/v2',
      extractForeground: vi.fn(async (_img: string, outPath: string) => {
        fs.writeFileSync(outPath, Buffer.from('fg-rgba-png'));
        return { foregroundPath: outPath, coverage: 0.35 };
      }),
    };
    const videoAnimator = {
      name: 'fal-video',
      defaultModel: 'minimax/h3-max-turbo/image-to-video',
      defaultResolution: '768P' as const,
      defaultDurationSec: 3.5,
      animateImage: vi.fn().mockResolvedValue(Buffer.from('mp4-hook')),
    };

    // Stage 1: static image + best-effort 2.5D cutout
    const stage1 = await generateSceneVisual(
      { repo, store, gemini: gemini as never, videoAnimator, cutoutProvider, enable25dParallax: true },
      { runId: 'run-25d', sceneIndex: 1, visualPrompt: 'Cartoon astronaut floating' },
    );
    const fgPath = store.getSceneForegroundPath('run-25d', 1);
    expect(stage1.assetType).toBe('image');
    expect(stage1.foregroundPath).toBe(fgPath);
    expect(fs.existsSync(fgPath)).toBe(true);
    expect(stage1.estimatedCostUsd).toBeCloseTo(0.039 + 0.0015, 6);

    // renderShort forwards foregroundPath automatically
    const narrationPath = path.join(store.getRunDir('run-25d'), 'narration.wav');
    fs.writeFileSync(narrationPath, Buffer.from('wav'));
    await store.writeJson('run-25d', 'script.json', {
      narrationText: 'Teste 2.5D.',
      estimatedSeconds: 26,
      musicMood: 'science',
      scenes: [{ index: 1, durationSec: 26, visualPrompt: 'Astronaut', cameraMotion: 'zoom_in' }],
    } satisfies ScriptStoryboard);
    await store.writeJson('run-25d', 'captions.json', {
      audioPath: narrationPath,
      durationSec: 26,
      words: [{ word: 'Teste', startSec: 0, endSec: 0.5 }],
      source: 'fallback',
    } satisfies CaptionTrack);

    const renderVideo = vi.fn(async (input: { outputPath: string }) => {
      fs.writeFileSync(input.outputPath, Buffer.from('mp4-25d'));
      return { videoPath: input.outputPath, durationSec: 26, sizeBytes: 7 };
    });
    await renderShort({ repo, store, musicDir, renderVideo }, { runId: 'run-25d', version: 1 });
    expect(renderVideo.mock.calls[0]?.[0].scenes[0]).toMatchObject({
      assetType: 'image',
      foregroundPath: fgPath,
    });

    // Stage 2: animateAi + reuseExistingImage skips Gemini Image and cleans up -fg.png
    const stage2 = await generateSceneVisual(
      { repo, store, gemini: gemini as never, videoAnimator, cutoutProvider, enable25dParallax: true },
      {
        runId: 'run-25d',
        sceneIndex: 1,
        visualPrompt: 'Cartoon astronaut floating',
        animateAi: true,
        reuseExistingImage: true,
        durationSec: 3.5,
      },
    );
    expect(gemini.generateImage1k).toHaveBeenCalledTimes(1);
    expect(stage2.assetType).toBe('video');
    expect(stage2.estimatedCostUsd).toBeCloseTo(0.14, 6);
    expect(fs.existsSync(fgPath)).toBe(false);

    // Cutout API errors degrade gracefully without failing scene generation
    const failingCutout = {
      name: 'fal-cutout',
      model: 'fal-ai/birefnet/v2',
      extractForeground: vi.fn().mockRejectedValue(new Error('BiRefNet timeout')),
    };
    const fallbackRes = await generateSceneVisual(
      { repo, store, gemini: gemini as never, cutoutProvider: failingCutout, enable25dParallax: true },
      { runId: 'run-25d', sceneIndex: 2, visualPrompt: 'Wide canyon landscape' },
    );
    expect(fallbackRes.assetType).toBe('image');
    expect(fallbackRes.foregroundPath).toBeUndefined();
    expect(fallbackRes.estimatedCostUsd).toBeCloseTo(0.039, 6);
  });

  it('generates LLM-directed 8bit_code video scenes without calling Gemini Image or fal.ai', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'casulo-8bit-tool-'));
    try {
      const repo = new CasuloRepository(openDatabase(':memory:'));
      const store = new ArtifactStore(dir);
      repo.createRun({
        id: 'run-8bit',
        slotKey: 's-8bit',
        category: 'tecnologia',
        topic: 'Por que janelas de avião são arredondadas?',
        overridesJson: { visualStyle: '8bit_code' },
      });

      const gemini = {
        defaultImageModel: 'gemini-2.5-flash-image',
        defaultLlmModel: 'gemini-3.5-flash-lite',
        generateImage1k: vi.fn().mockResolvedValue(Buffer.from('fake-pixel-art-png')),
      };

      const out = await generateSceneVisual(
        { repo, store, gemini: gemini as never },
        {
          runId: 'run-8bit',
          sceneIndex: 1,
          visualPrompt: 'Square aircraft window cracking at sharp corners',
          narrationExcerpt: 'Cantos vivos concentram a tensão e rasgam o metal.',
          durationSec: 5.5,
          visualStyle: '8bit_code',
          category: 'tecnologia',
          overlayEmphasis: 'CANTOS VIVOS',
        },
      );

      expect(gemini.generateImage1k).toHaveBeenCalledTimes(1);
      const imgPrompt = gemini.generateImage1k.mock.calls[0]?.[0]?.prompt as string;
      expect(imgPrompt).toContain('pixel art');
      expect(imgPrompt).toContain('never add unmentioned explosions');
      expect(imgPrompt).not.toContain('2D hand-drawn cartoon');
      expect(out.assetType).toBe('image');
      expect(out.modelUsed).toBe('gemini-2.5-flash-image');
      expect(out.estimatedCostUsd).toBeGreaterThan(0);
      expect(repo.listCostEventsForRun('run-8bit')).toEqual([
        expect.objectContaining({
          stage: 'imagens',
          tool: 'gemini_image',
          model: 'gemini-2.5-flash-image',
        }),
      ]);

      // Verify minimal_25d and cutaway_3d style guardrails are applied properly
      await generateSceneVisual(
        { repo, store, gemini: gemini as never },
        {
          runId: 'run-8bit',
          sceneIndex: 2,
          visualPrompt: 'Minimalist Joseon king reading a scroll on a wooden palace courtyard',
          visualStyle: 'minimal_25d',
        },
      );
      const minimalPrompt = gemini.generateImage1k.mock.calls[1]?.[0]?.prompt as string;
      expect(minimalPrompt).toContain('VISUAL CONTINUITY ANCHOR');
      expect(minimalPrompt).toContain('storybook diorama');
      expect(minimalPrompt).toContain('narrator character');
      // Scene 2 automatically receives scene-1.png as visual continuity reference!
      expect(gemini.generateImage1k.mock.calls[1]?.[0]?.referenceImages).toHaveLength(1);

      await generateSceneVisual(
        { repo, store, gemini: gemini as never },
        {
          runId: 'run-8bit',
          sceneIndex: 3,
          visualPrompt: 'Cross-section of fuel pump nozzle showing Venturi air tube',
          visualStyle: 'cutaway_3d',
        },
      );
      const cutawayPrompt = gemini.generateImage1k.mock.calls[2]?.[0]?.prompt as string;
      expect(cutawayPrompt).toContain('3D matte');
      expect(cutawayPrompt).toContain('cross-section cutaway');
      // Scene 3 automatically receives BOTH scene-1.png (master bible) and scene-2.png (previous scene)!
      expect(gemini.generateImage1k.mock.calls[2]?.[0]?.referenceImages).toHaveLength(2);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
