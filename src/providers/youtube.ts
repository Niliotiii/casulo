import fs from 'node:fs';
import { google, type youtube_v3 } from 'googleapis';
import { withRetry } from '../utils/retry.js';

export type YouTubePrivacyStatus = 'public' | 'private' | 'unlisted';

export interface YouTubeUploadInput {
  videoPath: string;
  title: string;
  description: string;
  tags: string[];
  privacyStatus: YouTubePrivacyStatus;
  categoryId?: string;
  madeForKids?: boolean;
}

export interface YouTubeUploadResult {
  videoId: string;
  url: string;
  studioUrl: string;
  actualPrivacyStatus: string;
  publishedAt: string;
}

export interface YouTubeOAuthCredentials {
  clientId?: string;
  clientSecret?: string;
  refreshToken?: string;
}

export interface YouTubeVideoStats {
  videoId: string;
  viewCount: number;
  likeCount: number;
  commentCount: number;
}

function isYoutubeClient(value: unknown): value is youtube_v3.Youtube {
  return Boolean(value && typeof value === 'object' && 'videos' in value);
}

export class YouTubePublisher {
  private readonly client: youtube_v3.Youtube | null;

  constructor(clientOrCredentials?: youtube_v3.Youtube | YouTubeOAuthCredentials) {
    if (isYoutubeClient(clientOrCredentials)) {
      this.client = clientOrCredentials;
      return;
    }

    const creds = clientOrCredentials;
    if (creds?.clientId && creds.clientSecret && creds.refreshToken) {
      const oauth2 = new google.auth.OAuth2(creds.clientId, creds.clientSecret);
      oauth2.setCredentials({ refresh_token: creds.refreshToken });
      this.client = google.youtube({ version: 'v3', auth: oauth2 });
      return;
    }

    this.client = null;
  }

  isConfigured(): boolean {
    return this.client !== null;
  }

  async getVideoStatistics(videoIds: string[]): Promise<YouTubeVideoStats[]> {
    if (!this.client) {
      throw new Error(
        'YouTube OAuth credentials (YOUTUBE_CLIENT_ID, YOUTUBE_CLIENT_SECRET, YOUTUBE_REFRESH_TOKEN) are required to fetch statistics',
      );
    }

    const uniqueIds = [...new Set(videoIds.map((id) => id.trim()).filter(Boolean))];
    if (uniqueIds.length === 0) {
      return [];
    }

    const parseSafeCount = (raw: string | null | undefined): number => {
      const parsed = Number(raw ?? 0);
      return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0;
    };

    const results: YouTubeVideoStats[] = [];
    const BATCH_SIZE = 50;

    for (let i = 0; i < uniqueIds.length; i += BATCH_SIZE) {
      const batch = uniqueIds.slice(i, i + BATCH_SIZE);
      let response;
      try {
        response = await withRetry(() =>
          this.client!.videos.list({
            part: ['statistics'],
            id: batch,
          }),
        );
      } catch (err) {
        const rec = (err && typeof err === 'object' ? err : {}) as Record<string, unknown>;
        const status = Number(
          rec.status ??
            rec.statusCode ??
            rec.code ??
            (rec.response as Record<string, unknown> | undefined)?.status,
        );
        const msg = err instanceof Error ? err.message : String(err);
        if (
          status === 403 &&
          /insufficient|permission|scope/i.test(msg)
        ) {
          throw Object.assign(
            new Error(
              'YouTube API 403 (insufficient permission): reautorize com youtube.readonly executando "npm run auth:youtube".',
            ),
            { code: 403, cause: err },
          );
        }
        throw err;
      }

      for (const item of response.data.items ?? []) {
        if (!item.id) {
          continue;
        }
        const stats = item.statistics;
        results.push({
          videoId: item.id,
          viewCount: parseSafeCount(stats?.viewCount),
          likeCount: parseSafeCount(stats?.likeCount),
          commentCount: parseSafeCount(stats?.commentCount),
        });
      }
    }

    return results;
  }

  async waitForVideoProcessed(
    videoId: string,
    options: { timeoutMs?: number; pollIntervalMs?: number } = {},
  ): Promise<boolean> {
    if (!this.client) {
      throw new Error(
        'YouTube OAuth credentials (YOUTUBE_CLIENT_ID, YOUTUBE_CLIENT_SECRET, YOUTUBE_REFRESH_TOKEN) are required',
      );
    }

    const timeoutMs = options.timeoutMs ?? 60_000;
    const pollIntervalMs = options.pollIntervalMs ?? 3_000;
    const deadline = Date.now() + timeoutMs;

    while (true) {
      const response = await withRetry(() =>
        this.client!.videos.list({
          part: ['processingDetails'],
          id: [videoId],
        }),
      );
      const status = response.data.items?.[0]?.processingDetails?.processingStatus;
      if (status === 'succeeded') {
        return true;
      }
      if (status === 'failed' || status === 'terminated') {
        return false;
      }
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) {
        return false;
      }
      await new Promise((resolve) => setTimeout(resolve, Math.min(pollIntervalMs, remainingMs)));
    }
  }

  async setThumbnail(videoId: string, thumbnailPath: string): Promise<void> {
    if (!this.client) {
      throw new Error(
        'YouTube OAuth credentials (YOUTUBE_CLIENT_ID, YOUTUBE_CLIENT_SECRET, YOUTUBE_REFRESH_TOKEN) are required to set thumbnail',
      );
    }
    if (!fs.existsSync(thumbnailPath)) {
      throw new Error(`Thumbnail file not found: ${thumbnailPath}`);
    }

    const mimeType = thumbnailPath.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg';

    await withRetry(async () => {
      const mediaStream = fs.createReadStream(thumbnailPath);
      let settled = false;
      mediaStream.on('error', (err) => {
        if (!settled) {
          void err;
        }
      });

      try {
        await this.client!.thumbnails.set({
          videoId,
          media: {
            mimeType,
            body: mediaStream,
          },
        });
      } finally {
        settled = true;
        if (!mediaStream.destroyed) {
          mediaStream.destroy();
        }
      }
    });
  }

  async uploadShort(input: YouTubeUploadInput): Promise<YouTubeUploadResult> {
    if (!this.client) {
      throw new Error(
        'YouTube OAuth credentials (YOUTUBE_CLIENT_ID, YOUTUBE_CLIENT_SECRET, YOUTUBE_REFRESH_TOKEN) are required to publish',
      );
    }

    if (!fs.existsSync(input.videoPath)) {
      throw new Error(`Video file not found for YouTube upload: ${input.videoPath}`);
    }

    const response = await withRetry(async () => {
      const mediaStream = fs.createReadStream(input.videoPath);
      let settled = false;
      mediaStream.on('error', (err) => {
        if (!settled) {
          // Real upload failures surface via videos.insert rejection; post-settle errors
          // (e.g. mocked clients that do not consume the stream) are safely ignored.
          void err;
        }
      });

      try {
        return await this.client!.videos.insert({
          part: ['snippet', 'status'],
          requestBody: {
            snippet: {
              title: input.title,
              description: input.description,
              tags: input.tags,
              categoryId: input.categoryId ?? '27',
            },
            status: {
              privacyStatus: input.privacyStatus,
              selfDeclaredMadeForKids: input.madeForKids ?? false,
            },
          },
          media: {
            body: mediaStream,
          },
        });
      } finally {
        settled = true;
        if (!mediaStream.destroyed) {
          mediaStream.destroy();
        }
      }
    });

    const videoId = response.data.id;
    if (!videoId) {
      throw new Error('YouTube upload succeeded without returning a video ID');
    }

    const actualPrivacyStatus = response.data.status?.privacyStatus ?? input.privacyStatus;
    const publishedAt = response.data.snippet?.publishedAt ?? new Date().toISOString();

    return {
      videoId,
      url: `https://youtube.com/shorts/${videoId}`,
      studioUrl: `https://studio.youtube.com/video/${videoId}/edit`,
      actualPrivacyStatus,
      publishedAt,
    };
  }
}
