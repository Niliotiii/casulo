import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { ModalVideoAnimator } from '../../src/providers/modal-video.js';

describe('ModalVideoAnimator', () => {
  it('submits an image-to-video job, polls until completed, and returns MP4 buffer + GPU cost metadata', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'casulo-modal-'));
    try {
      const imgPath = path.join(dir, 'scene.png');
      fs.writeFileSync(imgPath, Buffer.from('fake-png-bytes'));
      const fakeMp4 = Buffer.from('fake-modal-mp4-video');

      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ callId: 'fc-123', status: 'queued' }), { status: 200 }),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ callId: 'fc-123', status: 'running' }), { status: 200 }),
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              callId: 'fc-123',
              status: 'completed',
              result: {
                videoBase64: fakeMp4.toString('base64'),
                model: 'Wan-AI/Wan2.2-TI2V-5B-Diffusers',
                gpuName: 'NVIDIA L40S',
                durationSec: 3.38,
                inferSec: 94.2,
                estimatedCostUsd: 0.0637,
              },
            }),
            { status: 200 },
          ),
        );

      const animator = new ModalVideoAnimator({
        baseUrl: 'https://test--casulo-media-web-api.modal.run/',
        apiToken: 'secret-token-123',
        pollIntervalMs: 1,
        maxWaitMs: 5_000,
        fetchImpl: fetchMock as unknown as typeof fetch,
      });

      const res = await animator.animateImageWithMeta({
        imagePath: imgPath,
        prompt: 'Slow push-in as fuel flows down the transparent tube',
        durationSec: 3.5,
      });

      expect(res.buffer.equals(fakeMp4)).toBe(true);
      expect(res.modelUsed).toBe('Wan-AI/Wan2.2-TI2V-5B-Diffusers');
      expect(res.estimatedCostUsd).toBeCloseTo(0.0637, 5);
      expect(fetchMock).toHaveBeenCalledTimes(3);

      const [submitUrl, submitInit] = fetchMock.mock.calls[0]!;
      expect(submitUrl).toBe('https://test--casulo-media-web-api.modal.run/submit');
      expect((submitInit as RequestInit).headers).toMatchObject({
        Authorization: 'Bearer secret-token-123',
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('throws cleanly when Modal reports a failed job', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'casulo-modal-fail-'));
    try {
      const imgPath = path.join(dir, 'scene.png');
      fs.writeFileSync(imgPath, Buffer.from('fake-png'));

      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(new Response(JSON.stringify({ callId: 'fc-err' }), { status: 200 }))
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ callId: 'fc-err', status: 'failed', error: 'CUDA OOM' }), {
            status: 200,
          }),
        );

      const animator = new ModalVideoAnimator({
        baseUrl: 'https://test--casulo-media-web-api.modal.run',
        apiToken: 'tok',
        pollIntervalMs: 1,
        fetchImpl: fetchMock as unknown as typeof fetch,
      });

      await expect(
        animator.animateImage({ imagePath: imgPath, prompt: 'test' }),
      ).rejects.toThrow(/CUDA OOM/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
