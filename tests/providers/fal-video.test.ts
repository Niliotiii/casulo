import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { FalVideoAnimator } from '../../src/providers/fal-video.js';

describe('FalVideoAnimator', () => {
  it('submits image-to-video job, polls until COMPLETED, and downloads MP4 buffer', async () => {
    const tmpImg = path.join(os.tmpdir(), `fal-test-${Date.now()}.png`);
    fs.writeFileSync(tmpImg, Buffer.from('fake-png'));

    const expectedMp4 = Buffer.from('fake-mp4-video');
    const mockFetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            request_id: 'req-123',
            status_url: 'https://queue.fal.run/fal-ai/ltx-video/requests/req-123/status',
            response_url: 'https://queue.fal.run/fal-ai/ltx-video/requests/req-123',
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ status: 'IN_PROGRESS' }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ status: 'COMPLETED' }), { status: 200 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ video: { url: 'https://cdn.fal.ai/out.mp4' } }), {
          status: 200,
        }),
      )
      .mockResolvedValueOnce(new Response(expectedMp4, { status: 200 }));

    try {
      const animator = new FalVideoAnimator('fal-key', {
        pollIntervalMs: 1,
        fetchImpl: mockFetch as unknown as typeof fetch,
      });
      const buf = await animator.animateImage({
        imagePath: tmpImg,
        prompt: 'camera zoom in smoothly',
      });
      expect(buf.equals(expectedMp4)).toBe(true);
      expect(mockFetch).toHaveBeenCalledTimes(5);
      expect(mockFetch.mock.calls[0]?.[0]).toBe(
        'https://queue.fal.run/fal-ai/kling-video/v2.1/standard/image-to-video',
      );
      const sentBody = JSON.parse(String(mockFetch.mock.calls[0]?.[1]?.body));
      expect(sentBody).toMatchObject({
        duration: '5',
        aspect_ratio: '9:16',
      });
    } finally {
      fs.unlinkSync(tmpImg);
    }
  });

  it('sends generate_audio=false, configured resolution, and fractional duration for MiniMax H3 Max Turbo', async () => {
    const tmpImg = path.join(os.tmpdir(), `fal-h3-test-${Date.now()}.png`);
    fs.writeFileSync(tmpImg, Buffer.from('fake-png'));

    const expectedMp4 = Buffer.from('fake-h3-mp4');
    const mockFetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            request_id: 'req-h3',
            status_url: 'https://queue.fal.run/minimax/h3-max-turbo/requests/req-h3/status',
            response_url: 'https://queue.fal.run/minimax/h3-max-turbo/requests/req-h3',
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ status: 'COMPLETED' }), { status: 200 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ video: { url: 'https://cdn.fal.ai/h3.mp4' } }), {
          status: 200,
        }),
      )
      .mockResolvedValueOnce(new Response(expectedMp4, { status: 200 }));

    try {
      const animator = new FalVideoAnimator('fal-key', {
        defaultModel: 'minimax/h3-max-turbo/image-to-video',
        defaultResolution: '768P',
        defaultDurationSec: 3.5,
        pollIntervalMs: 1,
        fetchImpl: mockFetch as unknown as typeof fetch,
      });
      const buf = await animator.animateImage({
        imagePath: tmpImg,
        prompt: 'smooth 2D cartoon animation',
      });
      expect(buf.equals(expectedMp4)).toBe(true);
      expect(mockFetch.mock.calls[0]?.[0]).toBe(
        'https://queue.fal.run/minimax/h3-max-turbo/image-to-video',
      );
      const sentBody = JSON.parse(String(mockFetch.mock.calls[0]?.[1]?.body));
      expect(sentBody).toMatchObject({
        resolution: '768P',
        duration: 3.5,
        generate_audio: false,
      });
    } finally {
      fs.unlinkSync(tmpImg);
    }
  });

  it('sends audio=false, 9:16 aspect ratio, and mapped resolution for HappyWan', async () => {
    const tmpImg = path.join(os.tmpdir(), `fal-wan-test-${Date.now()}.png`);
    fs.writeFileSync(tmpImg, Buffer.from('fake-png'));

    const expectedMp4 = Buffer.from('fake-wan-mp4');
    const mockFetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            request_id: 'req-wan',
            status_url: 'https://queue.fal.run/alibaba/happy-wan/requests/req-wan/status',
            response_url: 'https://queue.fal.run/alibaba/happy-wan/requests/req-wan',
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ status: 'COMPLETED' }), { status: 200 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ video: { url: 'https://cdn.fal.ai/wan.mp4' } }), {
          status: 200,
        }),
      )
      .mockResolvedValueOnce(new Response(expectedMp4, { status: 200 }));

    try {
      const animator = new FalVideoAnimator('fal-key', {
        defaultModel: 'alibaba/happy-wan/image-to-video',
        defaultResolution: '768P',
        defaultDurationSec: 3.5,
        pollIntervalMs: 1,
        fetchImpl: mockFetch as unknown as typeof fetch,
      });
      const buf = await animator.animateImage({
        imagePath: tmpImg,
        prompt: 'smooth 2D cartoon animation',
      });
      expect(buf.equals(expectedMp4)).toBe(true);
      const sentBody = JSON.parse(String(mockFetch.mock.calls[0]?.[1]?.body));
      expect(sentBody).toMatchObject({
        resolution: '720p',
        duration: 4,
        aspect_ratio: '9:16',
        audio: false,
      });
    } finally {
      fs.unlinkSync(tmpImg);
    }
  });

  it('throws clear error when FAL_API_KEY is missing', async () => {
    const animator = new FalVideoAnimator(undefined);
    await expect(
      animator.animateImage({ imagePath: '/tmp/nonexistent.png', prompt: 'test' }),
    ).rejects.toThrow(/FAL_API_KEY/);
  });
});
