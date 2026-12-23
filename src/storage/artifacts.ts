import fs from 'node:fs';
import path from 'node:path';

export class ArtifactStore {
  constructor(private readonly dataDir: string) {}

  getRunDir(runId: string): string {
    return path.join(this.dataDir, 'runs', runId);
  }

  async ensureRunDir(runId: string): Promise<string> {
    const runDir = this.getRunDir(runId);
    await fs.promises.mkdir(path.join(runDir, 'scenes'), { recursive: true });
    return runDir;
  }

  getScenePath(runId: string, sceneIndex: number, ext: 'png' | 'mp4'): string {
    return path.join(this.getRunDir(runId), 'scenes', `scene-${sceneIndex}.${ext}`);
  }

  getOutputVideoPath(runId: string, version: number): string {
    return path.join(this.getRunDir(runId), `output-v${version}.mp4`);
  }

  async writeJson<T>(runId: string, filename: string, data: T): Promise<string> {
    const runDir = await this.ensureRunDir(runId);
    const filePath = path.join(runDir, filename);
    await fs.promises.writeFile(filePath, JSON.stringify(data, null, 2), 'utf8');
    return filePath;
  }

  async readJson<T>(runId: string, filename: string): Promise<T> {
    const filePath = path.join(this.getRunDir(runId), filename);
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
