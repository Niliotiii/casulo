import fs from 'node:fs';
import path from 'node:path';

function assertContained(baseDir: string, resolvedPath: string, errorLabel: string): string {
  const rel = path.relative(baseDir, resolvedPath);
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new Error(errorLabel);
  }
  return resolvedPath;
}

export class ArtifactStore {
  constructor(private readonly dataDir: string) {}

  resolvePathInsideDataDir(targetPath: string): string {
    if (!targetPath || targetPath.includes('\0')) {
      throw new Error(`Invalid path: "${targetPath}"`);
    }
    const root = path.resolve(this.dataDir);
    const resolved = path.resolve(root, targetPath);
    return assertContained(root, resolved, `Path escapes dataDir: "${targetPath}"`);
  }

  getRunDir(runId: string): string {
    if (
      !runId ||
      runId.includes('\0') ||
      runId === '.' ||
      runId === '..' ||
      runId.includes('/') ||
      runId.includes('\\')
    ) {
      throw new Error(`Invalid runId: "${runId}"`);
    }
    const runsRoot = path.resolve(this.dataDir, 'runs');
    const resolved = path.resolve(runsRoot, runId);
    return assertContained(runsRoot, resolved, `runId escapes runs directory: "${runId}"`);
  }

  async ensureRunDir(runId: string): Promise<string> {
    const runDir = this.getRunDir(runId);
    await fs.promises.mkdir(path.join(runDir, 'scenes'), { recursive: true });
    return runDir;
  }

  getScenePath(runId: string, sceneIndex: number, ext: 'png' | 'mp4'): string {
    return path.join(this.getRunDir(runId), 'scenes', `scene-${sceneIndex}.${ext}`);
  }

  getSceneForegroundPath(runId: string, sceneIndex: number): string {
    return path.join(this.getRunDir(runId), 'scenes', `scene-${sceneIndex}-fg.png`);
  }

  getOutputVideoPath(runId: string, version: number): string {
    return path.join(this.getRunDir(runId), `output-v${version}.mp4`);
  }

  async clearScenesDir(runId: string): Promise<void> {
    const scenesDir = path.join(this.getRunDir(runId), 'scenes');
    await fs.promises.rm(scenesDir, { recursive: true, force: true });
    await fs.promises.mkdir(scenesDir, { recursive: true });
  }

  async removeOrphanSceneFiles(runId: string, validSceneIndices: readonly number[]): Promise<void> {
    const scenesDir = path.join(this.getRunDir(runId), 'scenes');
    let entries: string[];
    try {
      entries = await fs.promises.readdir(scenesDir);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return;
      }
      throw err;
    }
    const valid = new Set(validSceneIndices);
    for (const entry of entries) {
      const match = /^scene-(\d+)(?:-fg)?\.(png|mp4)$/i.exec(entry);
      if (!match) {
        continue;
      }
      const idx = Number(match[1]);
      if (!valid.has(idx)) {
        await fs.promises.rm(path.join(scenesDir, entry), { force: true });
      }
    }
  }

  async writeJson<T>(runId: string, filename: string, data: T): Promise<string> {
    const runDir = await this.ensureRunDir(runId);
    const filePath = assertContained(
      runDir,
      path.resolve(runDir, filename),
      `Filename escapes run directory: "${filename}"`,
    );
    await fs.promises.writeFile(filePath, JSON.stringify(data, null, 2), 'utf8');
    return filePath;
  }

  async readJson<T>(runId: string, filename: string): Promise<T> {
    const runDir = this.getRunDir(runId);
    const filePath = assertContained(
      runDir,
      path.resolve(runDir, filename),
      `Filename escapes run directory: "${filename}"`,
    );
    const raw = await fs.promises.readFile(filePath, 'utf8');
    return JSON.parse(raw) as T;
  }

  exists(filePath: string): boolean {
    return fs.existsSync(filePath);
  }

  async cleanupExpiredRuns(runIds: string[]): Promise<number> {
    let removed = 0;
    for (const runId of runIds) {
      const runDir = this.getRunDir(runId);
      if (!fs.existsSync(runDir)) {
        continue;
      }
      await fs.promises.rm(runDir, { recursive: true, force: true });
      removed += 1;
    }
    return removed;
  }
}
