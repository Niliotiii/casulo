import crypto from 'node:crypto';
import http from 'node:http';
import dotenv from 'dotenv';
import { google } from 'googleapis';

const PORT = 3333;
const REDIRECT_PATH = '/oauth2callback';
const REDIRECT_URI = `http://localhost:${PORT}${REDIRECT_PATH}`;
const SCOPES = [
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube.readonly',
];

async function main(): Promise<void> {
  dotenv.config();

  const clientId = process.env.YOUTUBE_CLIENT_ID?.trim();
  const clientSecret = process.env.YOUTUBE_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) {
    throw new Error(
      'Defina YOUTUBE_CLIENT_ID e YOUTUBE_CLIENT_SECRET no arquivo .env (ou no ambiente) antes de executar npm run auth:youtube.',
    );
  }

  const oauth2Client = new google.auth.OAuth2(clientId, clientSecret, REDIRECT_URI);
  const state = crypto.randomBytes(16).toString('hex');

  const authUrl = oauth2Client.generateAuthUrl({
    access_type: 'offline',
    prompt: 'consent',
    scope: SCOPES,
    state,
  });

  console.log('\n=== Autorização OAuth2 do YouTube (Casulo) ===\n');
  console.log(`1. Certifique-se de que ${REDIRECT_URI} está cadastrado em "Authorized redirect URIs" no Google Cloud.`);
  console.log('2. Abra esta URL no navegador e autorize o canal do YouTube:\n');
  console.log(authUrl);
  console.log(`\nAguardando callback em ${REDIRECT_URI} ...\n`);

  await new Promise<void>((resolve, reject) => {
    const server = http.createServer((req, res) => {
      void (async () => {
        const url = new URL(req.url ?? '/', `http://localhost:${PORT}`);
        if (url.pathname !== REDIRECT_PATH) {
          res.statusCode = 404;
          res.end('Not found');
          return;
        }

        const errorParam = url.searchParams.get('error');
        if (errorParam) {
          const safeError = errorParam
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;');
          res.statusCode = 400;
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
          res.setHeader('Connection', 'close');
          res.end(`<h1>Autorização recusada</h1><p>${safeError}</p>`);
          server.close();
          server.closeAllConnections();
          reject(new Error(`OAuth error: ${errorParam}`));
          return;
        }

        const returnedState = url.searchParams.get('state');
        if (returnedState !== state) {
          res.statusCode = 400;
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
          res.setHeader('Connection', 'close');
          res.end('<h1>Estado OAuth inválido</h1><p>Tente executar novamente.</p>');
          server.close();
          server.closeAllConnections();
          reject(new Error('OAuth state mismatch'));
          return;
        }

        const code = url.searchParams.get('code');
        if (!code) {
          res.statusCode = 400;
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
          res.setHeader('Connection', 'close');
          res.end('<h1>Código OAuth ausente</h1>');
          server.close();
          server.closeAllConnections();
          reject(new Error('Missing authorization code in callback'));
          return;
        }

        const { tokens } = await oauth2Client.getToken(code);
        res.statusCode = 200;
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('Connection', 'close');
        await new Promise<void>((flushed) => {
          res.end(
            '<h1>Autorização concluída!</h1><p>Você já pode fechar esta aba e copiar as variáveis do terminal para o arquivo <code>.env</code>.</p>',
            () => flushed(),
          );
        });

        console.log('=== Cole estas linhas no seu .env ===\n');
        console.log(`YOUTUBE_CLIENT_ID=${clientId}`);
        console.log(`YOUTUBE_CLIENT_SECRET=${clientSecret}`);
        console.log(`YOUTUBE_REFRESH_TOKEN=${tokens.refresh_token ?? ''}`);
        console.log('');

        if (!tokens.refresh_token) {
          console.warn(
            'AVISO: O Google não retornou refresh_token. Revogue o acesso anterior em https://myaccount.google.com/permissions e execute novamente.',
          );
        }

        server.close(() => {
          resolve();
        });
        server.closeAllConnections();
      })().catch((err) => {
        if (!res.headersSent) {
          res.statusCode = 500;
          res.setHeader('Connection', 'close');
          res.end('Internal error');
        }
        server.close();
        server.closeAllConnections();
        reject(err);
      });
    });

    server.once('error', reject);
    server.listen(PORT);
  });
}

main().catch((err) => {
  console.error('[auth:youtube] erro:', err instanceof Error ? err.message : err);
  process.exit(1);
});
