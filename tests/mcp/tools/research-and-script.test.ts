import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { openDatabase } from '../../../src/db/schema.js';
import { CasuloRepository } from '../../../src/db/repository.js';
import { ArtifactStore } from '../../../src/storage/artifacts.js';
import { researchTopic } from '../../../src/mcp/tools/research-topic.js';
import { writeScriptAndStoryboard } from '../../../src/mcp/tools/write-script.js';

describe('research_topic & write_script_and_storyboard', () => {
  it('fails explicitly if web research returns fewer than 3 sourced facts', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'casulo-ed-'));
    try {
      const repo = new CasuloRepository(openDatabase(':memory:'));
      const store = new ArtifactStore(dir);
      repo.createRun({ id: 'r1', slotKey: '2026-12-23#1', replacementCount: 0, category: 'ciencia' });
      const gemini = {
        researchWithSearch: vi.fn().mockResolvedValue({
          facts: [
            { claim: 'Fato único', sourceTitle: 'Wiki', sourceUrl: 'https://example.com' },
            { claim: 'Fato sem URL', sourceTitle: 'Sem fonte', sourceUrl: '   ' },
            { claim: 'Outro fato sem URL', sourceTitle: 'Sem fonte', sourceUrl: '' },
          ],
          summary: 'Pouco',
          caveats: [],
        }),
      };
      await expect(
        researchTopic(
          { repo, store, gemini: gemini as never },
          { runId: 'r1', category: 'ciencia', topic: 'T', angle: 'A' },
        ),
      ).rejects.toThrow(/3 fatos/i);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('persists research.json and script.json with 5-7 scenes grounded in research and tracks cost', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'casulo-ed2-'));
    try {
      const repo = new CasuloRepository(openDatabase(':memory:'));
      const store = new ArtifactStore(dir);
      repo.createRun({ id: 'r2', slotKey: '2026-12-23#1', replacementCount: 0, category: 'financas' });
      const dossier = {
        facts: [
          {
            claim: 'Bretton Woods acabou em 1971',
            numbersOrDates: '1971',
            sourceTitle: 'Fed',
            sourceUrl: 'https://fed.gov/1',
          },
          {
            claim: 'Ouro era fixado a US$ 35 por onça',
            numbersOrDates: 'US$ 35',
            sourceTitle: 'IMF',
            sourceUrl: 'https://imf.org/2',
          },
          {
            claim: 'Reservas dos EUA caíram abaixo de 25%',
            numbersOrDates: '25%',
            sourceTitle: 'BIS',
            sourceUrl: 'https://bis.org/3',
          },
        ],
        summary: 'Fim do padrão-ouro.',
        caveats: [],
      };
      const gemini = {
        researchWithSearch: vi.fn().mockResolvedValue(dossier),
        generateStructuredJson: vi.fn().mockResolvedValue({
          narrationText: 'Imagine um mundo onde o dólar nunca tivesse saído do padrão-ouro em 1971...',
          estimatedSeconds: 30,
          scenes: Array.from({ length: 5 }, (_, i) => ({
            index: i + 1,
            durationSec: 6,
            visualPrompt: `Cena ${i + 1} cinematográfica sobre padrão-ouro`,
            cameraMotion: 'zoom_in',
          })),
          musicMood: 'finance',
          factCheckNotes: ['1971 (Fed)', 'US$ 35 (IMF)'],
        }),
      };

      const res = await researchTopic(
        { repo, store, gemini: gemini as never },
        { runId: 'r2', category: 'financas', topic: 'Padrão-ouro', angle: '1971' },
      );
      expect(fs.existsSync(res.researchPath)).toBe(true);
      expect(res.facts).toHaveLength(3);

      const script = await writeScriptAndStoryboard(
        { repo, store, gemini: gemini as never },
        { runId: 'r2', researchPath: res.researchPath, hookFormula: 'Imagine um mundo onde...' },
      );
      expect(script.scenes).toHaveLength(5);
      expect(fs.existsSync(script.scriptPath)).toBe(true);

      const run = repo.getRun('r2');
      expect(run?.estimatedCostUsd).toBeGreaterThan(0);
      const events = repo.listCostEventsForRun('r2');
      expect(events.map((e) => ({ stage: e.stage, tool: e.tool }))).toEqual([
        { stage: 'pesquisa', tool: 'gemini_search' },
        { stage: 'roteiro', tool: 'gemini_llm' },
      ]);
      expect(events.reduce((s, e) => s + e.amountUsd, 0)).toBeCloseTo(run!.estimatedCostUsd, 6);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('uses gemini.defaultLlmModel for cost_events model and pricing when llmModel override is omitted', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'casulo-def-llm-'));
    try {
      const repo = new CasuloRepository(openDatabase(':memory:'));
      const store = new ArtifactStore(dir);
      repo.createRun({ id: 'r-pro', slotKey: '2026-12-24#1', replacementCount: 0, category: 'ciencia' });
      const gemini = {
        defaultLlmModel: 'gemini-2.5-pro',
        researchWithSearch: vi.fn().mockResolvedValue({
          facts: [
            { claim: 'F1', sourceTitle: 'S1', sourceUrl: 'https://a.test/1' },
            { claim: 'F2', sourceTitle: 'S2', sourceUrl: 'https://a.test/2' },
            { claim: 'F3', sourceTitle: 'S3', sourceUrl: 'https://a.test/3' },
          ],
          summary: 'Resumo',
          caveats: [],
        }),
        generateStructuredJson: vi.fn().mockResolvedValue({
          narrationText: 'Roteiro com modelo pro configurado.',
          estimatedSeconds: 30,
          scenes: Array.from({ length: 5 }, (_, i) => ({
            index: i + 1,
            durationSec: 6,
            visualPrompt: `Cena ${i + 1}`,
            cameraMotion: 'zoom_in',
          })),
          musicMood: 'science',
          factCheckNotes: ['F1'],
        }),
      };

      const res = await researchTopic(
        { repo, store, gemini: gemini as never },
        { runId: 'r-pro', category: 'ciencia', topic: 'Pro test' },
      );
      await writeScriptAndStoryboard(
        { repo, store, gemini: gemini as never },
        { runId: 'r-pro', researchPath: res.researchPath, hookFormula: 'E se...' },
      );

      expect(repo.listCostEventsForRun('r-pro')).toEqual([
        expect.objectContaining({ stage: 'pesquisa', model: 'gemini-2.5-pro', amountUsd: 0.02 }),
        expect.objectContaining({ stage: 'roteiro', model: 'gemini-2.5-pro', amountUsd: 0.02 }),
      ]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('creates an ad-hoc run row when called standalone and validates 5-7 scenes + revision feedback', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'casulo-ed3-'));
    try {
      const repo = new CasuloRepository(openDatabase(':memory:'));
      const store = new ArtifactStore(dir);
      const gemini = {
        researchWithSearch: vi.fn().mockResolvedValue({
          facts: [
            { claim: 'Fato 1', sourceTitle: 'S1', sourceUrl: 'https://a.test/1' },
            { claim: 'Fato 2', sourceTitle: 'S2', sourceUrl: 'https://a.test/2' },
            { claim: 'Fato 3', sourceTitle: 'S3', sourceUrl: 'https://a.test/3' },
          ],
          summary: 'Resumo',
          caveats: [],
        }),
        generateStructuredJson: vi
          .fn()
          .mockResolvedValueOnce({
            narrationText: 'Curto demais',
            estimatedSeconds: 20,
            scenes: Array.from({ length: 4 }, (_, i) => ({
              index: i + 1,
              durationSec: 5,
              visualPrompt: `Cena ${i + 1}`,
              cameraMotion: 'zoom_in',
            })),
            musicMood: 'science',
            factCheckNotes: ['Fato 1'],
          })
          .mockResolvedValueOnce({
            narrationText: 'E se a internet tivesse sido desligada por 48 horas em 1995...',
            estimatedSeconds: 32,
            scenes: Array.from({ length: 6 }, (_, i) => ({
              index: i + 1,
              durationSec: 5.3,
              visualPrompt: `Cena revisada ${i + 1}`,
              cameraMotion: 'pan_right',
            })),
            musicMood: 'science',
            factCheckNotes: ['Fato 1', 'Fato 2'],
          }),
      };

      const res = await researchTopic(
        { repo, store, gemini: gemini as never },
        { runId: 'adhoc-1', category: 'tecnologia', topic: 'Internet 1995', angle: 'Infraestrutura' },
      );
      expect(repo.getRun('adhoc-1')).not.toBeNull();

      await expect(
        writeScriptAndStoryboard(
          { repo, store, gemini: gemini as never },
          { runId: 'adhoc-1', researchPath: res.researchPath, hookFormula: 'E se...' },
        ),
      ).rejects.toThrow();

      const prevPath = await store.writeJson('adhoc-1', 'prev-script.json', {
        narrationText: 'Versão anterior',
        estimatedSeconds: 30,
        scenes: [],
        musicMood: 'science',
      });

      const revised = await writeScriptAndStoryboard(
        { repo, store, gemini: gemini as never },
        {
          runId: 'adhoc-1',
          researchPath: res.researchPath,
          hookFormula: 'E se...',
          previousScriptPath: prevPath,
          feedback: 'Deixe mais dramático',
        },
      );
      expect(revised.scenes).toHaveLength(6);
      const lastCallPrompt = gemini.generateStructuredJson.mock.calls[1]?.[0]?.prompt as string;
      expect(lastCallPrompt).toContain('Versão anterior');
      expect(lastCallPrompt).toContain('Deixe mais dramático');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('filters non-http(s) sourceUrl values in researchTopic and rejects paths outside dataDir in writeScriptAndStoryboard', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'casulo-sec-'));
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'casulo-outside-'));
    try {
      const repo = new CasuloRepository(openDatabase(':memory:'));
      const store = new ArtifactStore(dir);
      const gemini = {
        researchWithSearch: vi.fn().mockResolvedValue({
          facts: [
            { claim: 'Fato válido', sourceTitle: 'OK', sourceUrl: 'https://example.com/ok' },
            { claim: 'XSS', sourceTitle: 'Bad', sourceUrl: 'javascript:alert(1)' },
            { claim: 'FTP', sourceTitle: 'Bad', sourceUrl: 'ftp://example.com/file' },
            { claim: 'Data URL', sourceTitle: 'Bad', sourceUrl: 'data:text/html,hi' },
          ],
          summary: 'Resumo',
          caveats: [],
        }),
        generateStructuredJson: vi.fn(),
      };

      await expect(
        researchTopic(
          { repo, store, gemini: gemini as never },
          { runId: 'sec-1', category: 'ciencia', topic: 'Tema', angle: 'Ângulo' },
        ),
      ).rejects.toThrow(/3 fatos/i);

      const outsideResearch = path.join(outsideDir, 'secret.json');
      fs.writeFileSync(
        outsideResearch,
        JSON.stringify({
          topic: 'Secret',
          facts: [{ claim: 'c', sourceUrl: 'https://example.com' }],
          summary: 's',
        }),
      );

      await expect(
        writeScriptAndStoryboard(
          { repo, store, gemini: gemini as never },
          { runId: 'sec-1', researchPath: outsideResearch, hookFormula: 'E se...' },
        ),
      ).rejects.toThrow(/escapes dataDir/i);

      const validResearch = await store.writeJson('sec-1', 'research.json', {
        topic: 'OK',
        facts: [{ claim: 'c', sourceUrl: 'https://example.com' }],
        summary: 's',
      });
      await expect(
        writeScriptAndStoryboard(
          { repo, store, gemini: gemini as never },
          {
            runId: 'sec-1',
            researchPath: validResearch,
            previousScriptPath: path.join(outsideDir, 'secret-prev.json'),
            hookFormula: 'E se...',
          },
        ),
      ).rejects.toThrow(/escapes dataDir/i);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(outsideDir, { recursive: true, force: true });
    }
  });
});
