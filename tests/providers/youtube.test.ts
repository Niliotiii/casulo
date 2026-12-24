import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { YouTubePublisher } from '../../src/providers/youtube.js';

describe('YouTubePublisher', () => {
  it('returns public url when YouTube preserves privacyStatus=public', async () => {
    const videoFile = path.join(os.tmpdir(), `yt-ok-${Date.now()}.mp4`);
    fs.writeFileSync(videoFile, Buffer.from('fake-mp4'));
    const fakeClient = {
      videos: {
        insert: vi.fn().mockResolvedValue({
          data: { id: 'abc123', status: { privacyStatus: 'public' } },
        }),
      },
    };
    const pub = new YouTubePublisher(fakeClient as never);
    const res = await pub.uploadShort({
      videoPath: videoFile,
      title: 'E se a internet parasse? #Shorts',
      description: 'Fontes: ...',
      tags: ['Shorts', 'tecnologia'],
      privacyStatus: 'public',
    });
    expect(res.videoId).toBe('abc123');
    expect(res.actualPrivacyStatus).toBe('public');
    expect(res.url).toBe('https://youtube.com/shorts/abc123');
    fs.unlinkSync(videoFile);
  });

  it('flags privacy downgrade to private with YouTube Studio handoff link', async () => {
    const videoFile = path.join(os.tmpdir(), `yt-priv-${Date.now()}.mp4`);
    fs.writeFileSync(videoFile, Buffer.from('fake-mp4'));
    const fakeClient = {
      videos: {
        insert: vi.fn().mockResolvedValue({
          data: { id: 'xyz789', status: { privacyStatus: 'private' } },
        }),
      },
    };
    const pub = new YouTubePublisher(fakeClient as never);
    const res = await pub.uploadShort({
      videoPath: videoFile,
      title: 'Teste #Shorts',
      description: 'Desc',
      tags: ['Shorts'],
      privacyStatus: 'public',
    });
    expect(res.actualPrivacyStatus).toBe('private');
    expect(res.studioUrl).toBe('https://studio.youtube.com/video/xyz789/edit');
    fs.unlinkSync(videoFile);
  });

  it('waits until video processingDetails.processingStatus succeeds and uploads JPEG thumbnail', async () => {
    const thumbFile = path.join(os.tmpdir(), `yt-thumb-${Date.now()}.jpg`);
    fs.writeFileSync(thumbFile, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    try {
      const listMock = vi
        .fn()
        .mockResolvedValueOnce({
          data: { items: [{ id: 'vid_1', processingDetails: { processingStatus: 'processing' } }] },
        })
        .mockResolvedValueOnce({
          data: { items: [{ id: 'vid_1', processingDetails: { processingStatus: 'succeeded' } }] },
        });
      const setThumbMock = vi.fn().mockResolvedValue({ data: { items: [{}] } });

      const pub = new YouTubePublisher({
        videos: { insert: vi.fn(), list: listMock },
        thumbnails: { set: setThumbMock },
      } as never);

      const processed = await pub.waitForVideoProcessed('vid_1', {
        timeoutMs: 1000,
        pollIntervalMs: 10,
      });
      expect(processed).toBe(true);
      expect(listMock).toHaveBeenCalledTimes(2);

      await pub.setThumbnail('vid_1', thumbFile);
      expect(setThumbMock).toHaveBeenCalledTimes(1);
      expect(setThumbMock).toHaveBeenCalledWith(
        expect.objectContaining({
          videoId: 'vid_1',
          media: expect.objectContaining({ mimeType: 'image/jpeg' }),
        }),
      );
    } finally {
      fs.unlinkSync(thumbFile);
    }
  });

  it('returns false when video processing fails, terminates, or times out, and handles PNG/missing thumbnails', async () => {
    const failedClient = {
      videos: {
        insert: vi.fn(),
        list: vi.fn().mockResolvedValue({
          data: { items: [{ id: 'vid_fail', processingDetails: { processingStatus: 'failed' } }] },
        }),
      },
    };
    const pubFail = new YouTubePublisher(failedClient as never);
    expect(
      await pubFail.waitForVideoProcessed('vid_fail', { timeoutMs: 200, pollIntervalMs: 10 }),
    ).toBe(false);

    const terminatedClient = {
      videos: {
        insert: vi.fn(),
        list: vi.fn().mockResolvedValue({
          data: { items: [{ id: 'vid_term', processingDetails: { processingStatus: 'terminated' } }] },
        }),
      },
    };
    expect(
      await new YouTubePublisher(terminatedClient as never).waitForVideoProcessed('vid_term', {
        timeoutMs: 200,
        pollIntervalMs: 10,
      }),
    ).toBe(false);

    const timeoutList = vi.fn().mockResolvedValue({
      data: { items: [{ id: 'vid_slow', processingDetails: { processingStatus: 'processing' } }] },
    });
    const setThumbMock = vi.fn().mockResolvedValue({ data: { items: [{}] } });
    const pubSlow = new YouTubePublisher({
      videos: { insert: vi.fn(), list: timeoutList },
      thumbnails: { set: setThumbMock },
    } as never);
    expect(
      await pubSlow.waitForVideoProcessed('vid_slow', { timeoutMs: 35, pollIntervalMs: 15 }),
    ).toBe(false);
    expect(timeoutList.mock.calls.length).toBeGreaterThanOrEqual(2);

    const pngFile = path.join(os.tmpdir(), `yt-thumb-${Date.now()}.png`);
    fs.writeFileSync(pngFile, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    try {
      await pubSlow.setThumbnail('vid_slow', pngFile);
      expect(setThumbMock).toHaveBeenCalledWith(
        expect.objectContaining({
          videoId: 'vid_slow',
          media: expect.objectContaining({ mimeType: 'image/png' }),
        }),
      );
      await expect(pubSlow.setThumbnail('vid_slow', `${pngFile}.missing`)).rejects.toThrow(
        /not found/i,
      );
    } finally {
      fs.unlinkSync(pngFile);
    }
  });
});
