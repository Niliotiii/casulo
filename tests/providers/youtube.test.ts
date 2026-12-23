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
});
