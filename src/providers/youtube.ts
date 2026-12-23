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
