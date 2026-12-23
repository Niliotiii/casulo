import { describe, expect, it, vi } from 'vitest';
import { withRetry, isTransientError } from '../../src/utils/retry.js';
import { loadConfig } from '../../src/config.js';
import { estimateCostUsd } from '../../src/utils/cost.js';

describe('retry & config utilities', () => {
  it('retries transient 429/5xx errors up to maxAttempts and succeeds', async () => {
    const fn = vi.fn()
      .mockRejectedValueOnce(Object.assign(new Error('Rate limited'), { status: 429 }))
      .mockRejectedValueOnce(Object.assign(new Error('Server error'), { status: 503 }))
      .mockResolvedValueOnce('ok');

    const result = await withRetry(fn, { maxAttempts: 3, baseDelayMs: 1 });
    expect(result).toBe('ok');
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it('does not retry non-transient 400/401 errors', async () => {
    const fn = vi.fn().mockRejectedValue(Object.assign(new Error('Bad request'), { status: 400 }));
    await expect(withRetry(fn, { maxAttempts: 3, baseDelayMs: 1 })).rejects.toThrow('Bad request');
    expect(fn).toHaveBeenCalledTimes(1);
    expect(isTransientError({ status: 401 })).toBe(false);
  });

  it('loads defaults from env and validates required keys', () => {
    const cfg = loadConfig({
      GEMINI_API_KEY: 'test-gemini',
      TELEGRAM_BOT_TOKEN: 'test-bot',
      TELEGRAM_OWNER_CHAT_ID: '123456',
    });
    expect(cfg.timezone).toBe('America/Sao_Paulo');
    expect(cfg.cronSchedules).toEqual(['0 9 * * *', '0 14 * * *', '0 19 * * *']);
    expect(cfg.maxPendingApprovals).toBe(6);
    expect(cfg.maxAutoReplacementsPerSlot).toBe(2);
    expect(cfg.retentionDays).toBe(7);
  });

  it('estimates nano banana 1k image cost at ~$0.039 per image', () => {
    expect(estimateCostUsd('nano_banana_1k', 6)).toBeCloseTo(0.234, 3);
    expect(estimateCostUsd('nano_banana_1k', 0)).toBe(0);
    expect(estimateCostUsd('groq_whisper', 3)).toBe(0);
  });

  it('treats transient network codes as retryable and rejects missing env vars', () => {
    expect(isTransientError({ code: 'ECONNRESET' })).toBe(true);
    expect(isTransientError({ cause: { code: 'ETIMEDOUT' } })).toBe(true);
    expect(isTransientError(null)).toBe(false);

    expect(() => loadConfig({})).toThrow();

    const custom = loadConfig({
      GEMINI_API_KEY: 'g',
      TELEGRAM_BOT_TOKEN: 't',
      TELEGRAM_OWNER_CHAT_ID: '1',
      CRON_SCHEDULES: '0 8 * * *, 0 20 * * *',
      MCP_HTTP_ENABLED: 'true',
      GROQ_API_KEY: '',
    });
    expect(custom.cronSchedules).toEqual(['0 8 * * *', '0 20 * * *']);
    expect(custom.mcpHttpEnabled).toBe(true);
    expect(custom.groqApiKey).toBeUndefined();
  });
});
