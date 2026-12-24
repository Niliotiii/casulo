import http from 'node:http';
import vm from 'node:vm';
import { afterEach, describe, expect, it } from 'vitest';
import { createDashboardHandler } from '../../src/dashboard/handler.js';
import { renderDashboardHtml } from '../../src/dashboard/view.js';
import { CasuloRepository } from '../../src/db/repository.js';
import { openDatabase } from '../../src/db/schema.js';
import { createHttpServer } from '../../src/index.js';
import { resetPricingSnapshot, setActivePricingSnapshot } from '../../src/utils/cost.js';

async function startTestServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => Promise<void>,
): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
    void handler(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Failed to bind ephemeral port');
  }
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe('dashboard HTTP handler & embedded HTML view', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    resetPricingSnapshot();
    while (cleanups.length > 0) {
      await cleanups.pop()!();
    }
  });

  it('serves redirect on /, offline HTML on /dashboard, and rejects non-GET with 405', async () => {
    const db = openDatabase(':memory:');
    cleanups.push(() => db.close());
    const repo = new CasuloRepository(db);

    const handler = createDashboardHandler({
      repo,
      config: {
        cronSchedules: ['0 9 * * *', '0 14 * * *', '0 19 * * *'],
        timezone: 'America/Sao_Paulo',
        falVideoModel: 'minimax/h3-max/image-to-video',
      },
      scheduler: { isPaused: () => false },
    });

    const srv = await startTestServer(handler);
    cleanups.push(srv.close);

    const rootRes = await fetch(`${srv.url}/`, { redirect: 'manual' });
    expect(rootRes.status).toBe(302);
    expect(rootRes.headers.get('location')).toBe('/dashboard');

    const htmlRes = await fetch(`${srv.url}/dashboard`);
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers.get('content-type')).toContain('text/html');
    const html = await htmlRes.text();
    expect(html).toContain('Efeito Borboleta');
    expect(html).not.toMatch(/<script[^>]+src=["']https?:/i);
    expect(html).not.toMatch(/<link[^>]+href=["']https?:/i);
    expect(html).toContain('<button data-days="1">24h</button>');
    expect(html).toContain('Math.max(2, Math.min(44');
    expect(html).toContain('labelStride');
    expect(html).toContain('id="kpi-audience"');
    expect(html).toContain('id="btn-sync-yt"');
    expect(html).toContain('<th class="num">Falhas</th><th class="num">Views</th>');
    expect(html).toContain("if (!res.ok) throw new Error('HTTP ' + res.status)");
    expect(html).toContain('AbortController');
    expect(html).toContain('↻ Sync YouTube');
    expect(html).toContain('tabindex="0"');
    expect(html).toContain('fmtDecimal');
    expect(renderDashboardHtml()).toBe(html);

    // Verify entire inline <script> parses cleanly as valid JS
    const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
    expect(scriptMatch).not.toBeNull();
    expect(() => new vm.Script(scriptMatch![1])).not.toThrow();

    // Execute inline esc() and isSafeHttps() helpers directly to verify XSS & URL safety
    const escMatch = html.match(/function esc\(value\)\s*\{[\s\S]*?\n    \}/);
    const httpsMatch = html.match(/function isSafeHttps\(url\)\s*\{[\s\S]*?\n    \}/);
    expect(escMatch).not.toBeNull();
    expect(httpsMatch).not.toBeNull();
    const sandbox: Record<string, unknown> = {};
    vm.runInNewContext(`${escMatch![0]}\n${httpsMatch![0]}`, sandbox);
    const escFn = sandbox.esc as (v: unknown) => string;
    const isSafeHttpsFn = sandbox.isSafeHttps as (v: unknown) => boolean;
    expect(escFn('<script>"alert(\'x\')&"</script>')).toBe(
      '&lt;script&gt;&quot;alert(&#39;x&#39;)&amp;&quot;&lt;/script&gt;',
    );
    expect(isSafeHttpsFn('https://youtube.com/shorts/abc')).toBe(true);
    expect(isSafeHttpsFn('javascript:alert(1)')).toBe(false);
    expect(isSafeHttpsFn('http://insecure.example')).toBe(false);

    const postRes = await fetch(`${srv.url}/api/dashboard`, { method: 'POST' });
    expect(postRes.status).toBe(405);
    expect(postRes.headers.get('allow')).toContain('GET');

    const syncMissingRes = await fetch(`${srv.url}/api/dashboard/sync-youtube`, { method: 'POST' });
    expect(syncMissingRes.status).toBe(503);
  });

  it('exposes youtubeSync status on /api/dashboard and triggers sync via POST /api/dashboard/sync-youtube', async () => {
    const db = openDatabase(':memory:');
    cleanups.push(() => db.close());
    const repo = new CasuloRepository(db);

    let syncedCalls = 0;
    const handler = createDashboardHandler({
      repo,
      config: {
        cronSchedules: ['0 9 * * *'],
        timezone: 'America/Sao_Paulo',
        falVideoModel: 'minimax/h3-max/image-to-video',
      },
      scheduler: { isPaused: () => false },
      syncYouTubeStats: async () => {
        syncedCalls += 1;
        return {
          syncedAt: '2026-12-24T13:30:00.000Z',
          syncedCount: 4,
          needsReauth: false,
          error: null,
        };
      },
    });

    const srv = await startTestServer(handler);
    cleanups.push(srv.close);

    const getRes = await fetch(`${srv.url}/api/dashboard`);
    expect(getRes.status).toBe(200);
    const getBody = (await getRes.json()) as {
      youtubeSync: { syncedAt: string | null; needsReauth: boolean };
      summary: { totalViews: number };
    };
    expect(getBody.youtubeSync).toEqual({
      syncedAt: null,
      syncedCount: 0,
      needsReauth: false,
      error: null,
    });
    expect(getBody.summary.totalViews).toBe(0);

    const getSyncRes = await fetch(`${srv.url}/api/dashboard/sync-youtube`);
    expect(getSyncRes.status).toBe(405);

    const postSyncRes = await fetch(`${srv.url}/api/dashboard/sync-youtube`, { method: 'POST' });
    expect(postSyncRes.status).toBe(200);
    expect(await postSyncRes.json()).toMatchObject({ syncedCount: 4, needsReauth: false });
    expect(syncedCalls).toBe(1);
  });

  it('serves /api/dashboard with pricing, scheduler, metrics, filters, and safe invalid-param handling', async () => {
    const db = openDatabase(':memory:');
    cleanups.push(() => db.close());
    const repo = new CasuloRepository(db);

    setActivePricingSnapshot({
      usdToBrl: 5.75,
      fxSource: 'awesomeapi',
      falModels: {
        'minimax/h3-max/image-to-video': { unitPrice: 0.05, unit: 'seconds' },
      },
      updatedAt: '2026-12-24T06:00:00.000Z',
    });

    repo.createRun({
      id: 'run_1',
      slotKey: 's1',
      status: 'PUBLISHED',
      category: 'ciencia',
      topic: 'E se o Sol esfriasse? <script>bad</script>',
      createdAt: new Date().toISOString(),
    });
    repo.recordCostEvent({
      runId: 'run_1',
      stage: 'animacao_ia',
      tool: 'fal_video',
      model: 'minimax/h3-max/image-to-video',
      amountUsd: 0.25,
    });

    repo.createRun({
      id: 'run_2',
      slotKey: 's2',
      status: 'DISCARDED',
      category: 'financas',
      topic: 'E se bancos fechassem?',
      createdAt: '2025-01-01T10:00:00.000Z',
    });
    repo.recordCostEvent({
      runId: 'run_2',
      stage: 'imagens',
      tool: 'gemini_image',
      model: 'gemini-2.5-flash-image',
      amountUsd: 0.039,
    });

    const handler = createDashboardHandler({
      repo,
      config: {
        cronSchedules: ['0 9 * * *'],
        timezone: 'America/Sao_Paulo',
        falVideoModel: 'minimax/h3-max/image-to-video',
      },
      scheduler: { isPaused: () => true },
    });

    const srv = await startTestServer(handler);
    cleanups.push(srv.close);

    // Full payload
    const allRes = await fetch(`${srv.url}/api/dashboard?days=all`);
    expect(allRes.status).toBe(200);
    const allBody = (await allRes.json()) as {
      pricing: { usdToBrl: number; fxSource: string; activeFalModel: string; activeFalClip5sUsd: number };
      scheduler: { paused: boolean; timezone: string };
      summary: { totalRuns: number; published: number; discarded: number; totalCostUsd: number };
      byStage: Array<{ stage: string }>;
      byTool: Array<{ tool: string }>;
      videos: Array<{ id: string }>;
    };

    expect(allBody.pricing.usdToBrl).toBe(5.75);
    expect(allBody.pricing.fxSource).toBe('awesomeapi');
    expect(allBody.pricing.activeFalClip5sUsd).toBe(0.25);
    expect(allBody.scheduler.paused).toBe(true);
    expect(allBody.summary.totalRuns).toBe(2);
    expect(allBody.summary.published).toBe(1);
    expect(allBody.summary.discarded).toBe(1);
    expect(allBody.summary.totalCostUsd).toBeCloseTo(0.289, 6);
    expect(allBody.byStage).toHaveLength(2);
    expect(allBody.byTool).toHaveLength(2);

    // Filtered payload
    const filteredRes = await fetch(
      `${srv.url}/api/dashboard?days=7&category=ciencia&status=PUBLISHED`,
    );
    expect(filteredRes.status).toBe(200);
    const filteredBody = (await filteredRes.json()) as {
      summary: { totalRuns: number };
      videos: Array<{ id: string }>;
    };
    expect(filteredBody.summary.totalRuns).toBe(1);
    expect(filteredBody.videos.map((v) => v.id)).toEqual(['run_1']);

    // Hostile/invalid params fall back cleanly without 500
    const badParamsRes = await fetch(
      `${srv.url}/api/dashboard?days=abc;DROP%20TABLE&category=invalid&status=HACKED`,
    );
    expect(badParamsRes.status).toBe(200);
    const badBody = (await badParamsRes.json()) as { summary: { totalRuns: number } };
    expect(badBody.summary.totalRuns).toBe(2);
  });

  it('routes /, /dashboard, /api/dashboard alongside /health and 404 in createHttpServer', async () => {
    const db = openDatabase(':memory:');
    cleanups.push(() => db.close());
    const repo = new CasuloRepository(db);

    const dashboardHandler = createDashboardHandler({
      repo,
      config: {
        cronSchedules: ['0 9 * * *'],
        timezone: 'America/Sao_Paulo',
        falVideoModel: 'minimax/h3-max/image-to-video',
      },
      scheduler: { isPaused: () => false },
      syncYouTubeStats: async () => ({
        syncedAt: '2026-12-24T13:35:00.000Z',
        syncedCount: 2,
        needsReauth: false,
        error: null,
      }),
    });

    const server = createHttpServer({
      dashboardHandler,
      getHealth: () => ({ mode: 'polling' }),
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('Failed to bind port');
    }
    const baseUrl = `http://127.0.0.1:${address.port}`;
    cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));

    const healthRes = await fetch(`${baseUrl}/health`);
    expect(healthRes.status).toBe(200);
    expect(await healthRes.json()).toMatchObject({ status: 'ok', mode: 'polling' });

    const rootRes = await fetch(`${baseUrl}/`, { redirect: 'manual' });
    expect(rootRes.status).toBe(302);
    expect(rootRes.headers.get('location')).toBe('/dashboard');

    const dashRes = await fetch(`${baseUrl}/dashboard`);
    expect(dashRes.status).toBe(200);
    expect(await dashRes.text()).toContain('Efeito Borboleta');

    const apiRes = await fetch(`${baseUrl}/api/dashboard`);
    expect(apiRes.status).toBe(200);
    expect(await apiRes.json()).toMatchObject({ summary: { totalRuns: 0 } });

    const apiSlashRes = await fetch(`${baseUrl}/api/dashboard/`);
    expect(apiSlashRes.status).toBe(200);
    expect(await apiSlashRes.json()).toMatchObject({ summary: { totalRuns: 0 } });

    const syncRes = await fetch(`${baseUrl}/api/dashboard/sync-youtube`, { method: 'POST' });
    expect(syncRes.status).toBe(200);
    expect(await syncRes.json()).toMatchObject({ syncedCount: 2, needsReauth: false });

    const unknownRes = await fetch(`${baseUrl}/does-not-exist`);
    expect(unknownRes.status).toBe(404);
  });
});
