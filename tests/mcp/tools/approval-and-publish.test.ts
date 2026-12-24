import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openDatabase } from '../../../src/db/schema.js';
import { CasuloRepository } from '../../../src/db/repository.js';
import { ArtifactStore } from '../../../src/storage/artifacts.js';
import { submitForApproval } from '../../../src/mcp/tools/submit-approval.js';
import { publishYoutubeShort } from '../../../src/mcp/tools/publish-youtube.js';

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

describe('submit_for_approval & publish_youtube_short guards', () => {
  it('refuses to publish when run status is not APPROVED', async () => {
    const dir = createTempDir('casulo-pub-');
    const repo = new CasuloRepository(openDatabase(':memory:'));
    const store = new ArtifactStore(dir);
    repo.createRun({ id: 'r1', slotKey: 's1', replacementCount: 0, category: 'historia' });
    repo.updateRun('r1', { status: 'AWAITING_APPROVAL' });

    await expect(
      publishYoutubeShort({ repo, store, youtube: {} as never, gemini: {} as never }, { runId: 'r1' }),
    ).rejects.toThrow(/APPROVED/);

    await expect(
      publishYoutubeShort({ repo, store, youtube: {} as never, gemini: {} as never }, { runId: 'missing-run' }),
    ).rejects.toThrow(/APPROVED/);
  });

  it('initializes ad-hoc run if absent, requires output_vN.mp4, and notifies owner in submitForApproval', async () => {
    const dir = createTempDir('casulo-sub-');
    const repo = new CasuloRepository(openDatabase(':memory:'));
    const store = new ArtifactStore(dir);

    const notifier = vi.fn().mockResolvedValue({
      telegramMessageId: 101,
      telegramVideoMessageId: 102,
    });

    await expect(
      submitForApproval({ repo, store, notifyOwner: notifier }, { runId: 'adhoc-sub' }),
    ).rejects.toThrow(/output-v1\.mp4|video/i);
    expect(notifier).not.toHaveBeenCalled();

    await store.ensureRunDir('adhoc-sub');
    fs.writeFileSync(store.getOutputVideoPath('adhoc-sub', 1), Buffer.from('mp4-bytes'));
    const res = await submitForApproval({ repo, store, notifyOwner: notifier }, { runId: 'adhoc-sub' });
    expect(res.status).toBe('AWAITING_APPROVAL');
    expect(res.telegramMessageId).toBe(101);
    expect(res.telegramVideoMessageId).toBe(102);

    const run = repo.getRun('adhoc-sub');
    expect(run?.status).toBe('AWAITING_APPROVAL');
    expect(run?.telegramMessageId).toBe(101);
    expect(run?.telegramVideoMessageId).toBe(102);
  });

  it('submits to Telegram notifier, approves, publishes, and handles UPLOADED_PRIVATE fallback + published_history', async () => {
    const dir = createTempDir('casulo-pub2-');
    const db = openDatabase(':memory:');
    const repo = new CasuloRepository(db);
    const store = new ArtifactStore(dir);
    repo.createRun({
      id: 'r2',
      slotKey: 's2',
      replacementCount: 0,
      category: 'tecnologia',
      topic: 'Internet',
      hookFormula: 'E se...',
    });
    await store.ensureRunDir('r2');
    fs.writeFileSync(store.getOutputVideoPath('r2', 1), Buffer.from('mp4'));
    await store.writeJson('r2', 'script.json', {
      narrationText: 'Roteiro teste',
      scenes: [],
      musicMood: 'science',
      estimatedSeconds: 30,
      factCheckNotes: [],
    });
    await store.writeJson('r2', 'research.json', {
      topic: 'Internet',
      facts: [{ claim: 'Fato A', sourceTitle: 'RFC', sourceUrl: 'https://ietf.org' }],
      summary: 'Resumo',
      caveats: [],
    });

    const notifier = vi.fn().mockResolvedValue({ telegramMessageId: 444 });
    const sub = await submitForApproval({ repo, store, notifyOwner: notifier }, { runId: 'r2' });
    expect(sub.status).toBe('AWAITING_APPROVAL');
    expect(repo.getRun('r2')?.telegramMessageId).toBe(444);

    repo.updateRun('r2', { status: 'APPROVED' });
    const youtube = {
      uploadShort: vi.fn().mockResolvedValue({
        videoId: 'vid1',
        url: 'https://youtube.com/shorts/vid1',
        studioUrl: 'https://studio.youtube.com/video/vid1/edit',
        actualPrivacyStatus: 'private',
        publishedAt: '2026-12-23T18:00:00.000Z',
      }),
    };
    const gemini = {
      generateStructuredJson: vi.fn().mockResolvedValue({
        title: 'E se a internet caísse hoje? #Shorts',
        description: 'Resumo curto.',
        hashtags: ['#Shorts', '#tecnologia', '#curiosidades'],
      }),
    };

    const pub = await publishYoutubeShort(
      { repo, store, youtube: youtube as never, gemini: gemini as never },
      { runId: 'r2' },
    );
    expect(pub.actualPrivacyStatus).toBe('private');
    expect(pub.studioUrl).toBe('https://studio.youtube.com/video/vid1/edit');
    expect(repo.getRun('r2')?.status).toBe('UPLOADED_PRIVATE');
    expect(repo.listCostEventsForRun('r2')).toEqual([
      expect.objectContaining({ stage: 'publicacao', tool: 'gemini_llm' }),
    ]);

    const historyRow = db
      .prepare('SELECT * FROM published_history WHERE run_id = ?')
      .get('r2') as { youtube_video_id: string; topic: string; category: string } | undefined;
    expect(historyRow).toMatchObject({
      youtube_video_id: 'vid1',
      topic: 'Internet',
      category: 'tecnologia',
    });
  });

  it('sets PUBLISHED when public upload succeeds and clamps long generated titles to <= 70 chars', async () => {
    const dir = createTempDir('casulo-pub3-');
    const repo = new CasuloRepository(openDatabase(':memory:'));
    const store = new ArtifactStore(dir);
    repo.createRun({
      id: 'r3',
      slotKey: 's3',
      replacementCount: 0,
      category: 'financas',
      topic: 'Dólar em 1971',
      hookFormula: 'Imagine um mundo onde...',
      status: 'APPROVED',
    });
    await store.ensureRunDir('r3');
    fs.writeFileSync(store.getOutputVideoPath('r3', 1), Buffer.from('mp4'));

    const youtube = {
      uploadShort: vi.fn().mockResolvedValue({
        videoId: 'vid3',
        url: 'https://youtube.com/shorts/vid3',
        studioUrl: 'https://studio.youtube.com/video/vid3/edit',
        actualPrivacyStatus: 'public',
        publishedAt: '2026-12-23T19:00:00.000Z',
      }),
    };
    const gemini = {
      generateStructuredJson: vi.fn().mockResolvedValue({
        title: 'Este título é propositalmente muito longo para ultrapassar setenta caracteres com folga total',
        description: 'Explicação financeira.',
        hashtags: ['#financas', '#economia'],
      }),
    };

    const pub = await publishYoutubeShort(
      { repo, store, youtube: youtube as never, gemini: gemini as never },
      { runId: 'r3' },
    );

    expect(pub.title.length).toBeLessThanOrEqual(70);
    expect(pub.actualPrivacyStatus).toBe('public');
    expect(repo.getRun('r3')?.status).toBe('PUBLISHED');
    expect(youtube.uploadShort).toHaveBeenCalledWith(
      expect.objectContaining({
        privacyStatus: 'public',
        tags: expect.arrayContaining(['Shorts', 'financas', 'economia']),
      }),
    );
  });

  it('uses explicit metadata without invoking Gemini and marks FAILED on upload error', async () => {
    const dir = createTempDir('casulo-pub4-');
    const repo = new CasuloRepository(openDatabase(':memory:'));
    const store = new ArtifactStore(dir);
    repo.createRun({
      id: 'r4',
      slotKey: 's4',
      replacementCount: 0,
      category: 'ciencia',
      topic: 'Buracos negros',
      status: 'APPROVED',
    });
    await store.ensureRunDir('r4');
    fs.writeFileSync(store.getOutputVideoPath('r4', 1), Buffer.from('mp4'));

    const gemini = { generateStructuredJson: vi.fn() };
    const youtube = {
      uploadShort: vi
        .fn()
        .mockResolvedValueOnce({
          videoId: 'vid4',
          url: 'https://youtube.com/shorts/vid4',
          studioUrl: 'https://studio.youtube.com/video/vid4/edit',
          actualPrivacyStatus: 'unlisted',
          publishedAt: '2026-12-23T20:00:00.000Z',
        })
        .mockRejectedValueOnce(new Error('YouTube quota exceeded')),
    };

    const pub = await publishYoutubeShort(
      { repo, store, youtube: youtube as never, gemini: gemini as never },
      {
        runId: 'r4',
        title: 'Buracos Negros #Shorts',
        description: 'Resumo direto com fontes.',
        hashtags: ['#ciencia', '#astronomia'],
        privacyStatus: 'unlisted',
      },
    );

    expect(gemini.generateStructuredJson).not.toHaveBeenCalled();
    expect(pub.title).toBe('Buracos Negros #Shorts');
    expect(pub.actualPrivacyStatus).toBe('unlisted');
    expect(repo.getRun('r4')?.status).toBe('PUBLISHED');

    repo.updateRun('r4', { status: 'APPROVED' });
    await expect(
      publishYoutubeShort(
        { repo, store, youtube: youtube as never, gemini: gemini as never },
        {
          runId: 'r4',
          title: 'Tentativa 2',
          description: 'Desc',
          hashtags: ['#Shorts'],
        },
      ),
    ).rejects.toThrow(/quota exceeded/i);
    expect(repo.getRun('r4')?.status).toBe('FAILED');
    expect(repo.getRun('r4')?.lastError).toMatch(/quota exceeded/i);
  });

  it('extracts and applies thumbnail after video processing and degrades gracefully on 403', async () => {
    const dir = createTempDir('casulo-pub-thumb-');
    const repo = new CasuloRepository(openDatabase(':memory:'));
    const store = new ArtifactStore(dir);
    repo.createRun({
      id: 'r_thumb_ok',
      slotKey: 's_ok',
      replacementCount: 0,
      category: 'ciencia',
      topic: 'Miniatura OK',
      status: 'APPROVED',
    });
    await store.ensureRunDir('r_thumb_ok');
    fs.writeFileSync(store.getOutputVideoPath('r_thumb_ok', 1), Buffer.from('mp4'));

    const extractThumb = vi.fn(async (_videoPath: string, outPath: string) => {
      fs.writeFileSync(outPath, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
      return outPath;
    });
    const youtubeOk = {
      uploadShort: vi.fn().mockResolvedValue({
        videoId: 'vid_ok',
        url: 'https://youtube.com/shorts/vid_ok',
        studioUrl: 'https://studio.youtube.com/video/vid_ok/edit',
        actualPrivacyStatus: 'public',
        publishedAt: '2026-12-24T14:00:00.000Z',
      }),
      waitForVideoProcessed: vi.fn().mockResolvedValue(true),
      setThumbnail: vi.fn().mockResolvedValue(undefined),
    };

    const resOk = await publishYoutubeShort(
      {
        repo,
        store,
        youtube: youtubeOk as never,
        gemini: {} as never,
        extractThumbnail: extractThumb,
      },
      {
        runId: 'r_thumb_ok',
        title: 'Miniatura OK #Shorts',
        description: 'Desc',
        hashtags: ['#Shorts'],
      },
    );

    expect(extractThumb).toHaveBeenCalledTimes(1);
    expect(youtubeOk.waitForVideoProcessed).toHaveBeenCalledWith('vid_ok');
    expect(youtubeOk.setThumbnail).toHaveBeenCalledWith(
      'vid_ok',
      path.join(store.getRunDir('r_thumb_ok'), 'thumbnail.jpg'),
    );
    expect(resOk.thumbnailApplied).toBe(true);
    expect(resOk.thumbnailWarning).toBeUndefined();

    // Fallback to scene-1.png when FFmpeg fails + graceful 403 error handling
    repo.createRun({
      id: 'r_thumb_403',
      slotKey: 's_403',
      replacementCount: 0,
      category: 'historia',
      topic: 'Miniatura 403',
      status: 'APPROVED',
    });
    await store.ensureRunDir('r_thumb_403');
    fs.writeFileSync(store.getOutputVideoPath('r_thumb_403', 1), Buffer.from('mp4'));
    fs.writeFileSync(store.getScenePath('r_thumb_403', 1, 'png'), Buffer.from('fake-png'));

    const youtube403 = {
      uploadShort: vi.fn().mockResolvedValue({
        videoId: 'vid_403',
        url: 'https://youtube.com/shorts/vid_403',
        studioUrl: 'https://studio.youtube.com/video/vid_403/edit',
        actualPrivacyStatus: 'public',
        publishedAt: '2026-12-24T14:05:00.000Z',
      }),
      waitForVideoProcessed: vi.fn().mockResolvedValue(true),
      setThumbnail: vi.fn().mockRejectedValue(new Error('403 The authenticated user does not have permissions to upload custom thumbnails')),
    };

    const res403 = await publishYoutubeShort(
      {
        repo,
        store,
        youtube: youtube403 as never,
        gemini: {} as never,
        extractThumbnail: vi.fn().mockRejectedValue(new Error('ffmpeg fail')),
      },
      {
        runId: 'r_thumb_403',
        title: 'Miniatura 403 #Shorts',
        description: 'Desc',
        hashtags: ['#Shorts'],
      },
    );

    expect(youtube403.setThumbnail).toHaveBeenCalledWith(
      'vid_403',
      store.getScenePath('r_thumb_403', 1, 'png'),
    );
    expect(res403.thumbnailApplied).toBe(false);
    expect(res403.thumbnailWarning).toMatch(/403|thumbnail/i);
    expect(repo.getRun('r_thumb_403')?.status).toBe('PUBLISHED');
    expect(repo.getPublishedByRunId('r_thumb_403')?.youtubeVideoId).toBe('vid_403');

    // Skips oversized (>2MB) scene-1.png fallback when JPEG re-compression also fails
    repo.createRun({
      id: 'r_thumb_big',
      slotKey: 's_big',
      replacementCount: 0,
      category: 'financas',
      topic: 'PNG gigante',
      status: 'APPROVED',
    });
    await store.ensureRunDir('r_thumb_big');
    fs.writeFileSync(store.getOutputVideoPath('r_thumb_big', 1), Buffer.from('mp4'));
    fs.writeFileSync(store.getScenePath('r_thumb_big', 1, 'png'), Buffer.alloc(2_100_000, 1));

    const youtubeBig = {
      uploadShort: vi.fn().mockResolvedValue({
        videoId: 'vid_big',
        url: 'https://youtube.com/shorts/vid_big',
        studioUrl: 'https://studio.youtube.com/video/vid_big/edit',
        actualPrivacyStatus: 'public',
        publishedAt: '2026-12-24T14:06:00.000Z',
      }),
      waitForVideoProcessed: vi.fn().mockResolvedValue(true),
      setThumbnail: vi.fn(),
    };
    const resBig = await publishYoutubeShort(
      {
        repo,
        store,
        youtube: youtubeBig as never,
        gemini: {} as never,
        extractThumbnail: vi.fn().mockRejectedValue(new Error('ffmpeg fail')),
      },
      { runId: 'r_thumb_big', title: 'Big #Shorts', description: 'D', hashtags: ['#Shorts'] },
    );
    expect(youtubeBig.setThumbnail).not.toHaveBeenCalled();
    expect(resBig.thumbnailApplied).toBe(false);
    expect(resBig.thumbnailWarning).toMatch(/2 MB|miniatura/i);
    expect(repo.getRun('r_thumb_big')?.status).toBe('PUBLISHED');

    // Skips setThumbnail when waitForVideoProcessed returns false
    repo.createRun({
      id: 'r_thumb_timeout',
      slotKey: 's_to',
      replacementCount: 0,
      category: 'tecnologia',
      topic: 'Timeout',
      status: 'APPROVED',
    });
    await store.ensureRunDir('r_thumb_timeout');
    fs.writeFileSync(store.getOutputVideoPath('r_thumb_timeout', 1), Buffer.from('mp4'));

    const youtubeTimeout = {
      uploadShort: vi.fn().mockResolvedValue({
        videoId: 'vid_to',
        url: 'https://youtube.com/shorts/vid_to',
        studioUrl: 'https://studio.youtube.com/video/vid_to/edit',
        actualPrivacyStatus: 'public',
        publishedAt: '2026-12-24T14:07:00.000Z',
      }),
      waitForVideoProcessed: vi.fn().mockResolvedValue(false),
      setThumbnail: vi.fn(),
    };
    const resTo = await publishYoutubeShort(
      {
        repo,
        store,
        youtube: youtubeTimeout as never,
        gemini: {} as never,
        extractThumbnail: extractThumb,
      },
      { runId: 'r_thumb_timeout', title: 'TO #Shorts', description: 'D', hashtags: ['#Shorts'] },
    );
    expect(youtubeTimeout.setThumbnail).not.toHaveBeenCalled();
    expect(resTo.thumbnailApplied).toBe(false);
    expect(resTo.thumbnailWarning).toBeTruthy();
    expect(repo.getPublishedByRunId('r_thumb_timeout')?.youtubeVideoId).toBe('vid_to');
  });
});
