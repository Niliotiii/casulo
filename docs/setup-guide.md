# Guia de Configuração — Casulo (Pipeline de YouTube Shorts)

Este guia passo a passo explica como configurar todas as credenciais, trilhas de áudio, ambiente local e deploy em produção do **Casulo**.

---

## 1. YouTube Data API v3 e OAuth2

1. **Crie ou selecione um canal no YouTube** que receberá os Shorts.
2. Acesse o [Google Cloud Console](https://console.cloud.google.com/) e crie um novo projeto (ex.: `casulo-shorts`).
3. Em **APIs & Services → Library**, ative a **YouTube Data API v3**.
4. Configure a **OAuth consent screen**:
   - Escolha **External** (ou Internal, se usar Workspace).
   - Preencha nome do app, e-mail de suporte e e-mail de contato.
   - Adicione o escopo: `https://www.googleapis.com/auth/youtube.upload`.
   - **IMPORTANTE (Publicar em Produção):** enquanto a tela de consentimento estiver em modo *Testing*, os `refresh_token`s do Google **expiram a cada 7 dias**. Depois de testar, clique em **Publish App** para colocar em produção e evitar reautenticação semanal.
   - Nota sobre auditoria do YouTube: enquanto o app não passar pela verificação oficial da API do YouTube, os uploads podem entrar automaticamente com status `private` (`UPLOADED_PRIVATE`). Quando isso ocorrer, o bot do Telegram enviará o link direto do **YouTube Studio** para publicar com 1 toque.
5. Em **APIs & Services → Credentials → Create Credentials → OAuth client ID**:
   - Tipo: **Web application** (ou Desktop app, mas mantenha a redirect URI abaixo).
   - Adicione em **Authorized redirect URIs**:
     ```
     http://localhost:3333/oauth2callback
     ```
   - Copie `Client ID` e `Client Secret` para o seu `.env`:
     ```env
     YOUTUBE_CLIENT_ID=seu_client_id
     YOUTUBE_CLIENT_SECRET=seu_client_secret
     ```
6. Execute o assistente interativo para gerar o `refresh_token`:
   ```bash
   npm run auth:youtube
   ```
   Abra a URL exibida no terminal, autorize o canal do YouTube e cole as três linhas impressas (`YOUTUBE_CLIENT_ID`, `YOUTUBE_CLIENT_SECRET`, `YOUTUBE_REFRESH_TOKEN`) no `.env`.

---

## 2. Bot do Telegram (`@BotFather`) e Webhook

1. No Telegram, abra uma conversa com **`@BotFather`** e envie `/newbot`.
2. Escolha um nome e um `@username` terminado em `bot`.
3. Copie o token gerado para `TELEGRAM_BOT_TOKEN` no `.env`.
4. **Descubra seu `TELEGRAM_OWNER_CHAT_ID`:**
   - Envie `/start` ou qualquer mensagem para o seu novo bot no Telegram.
   - Acesse no navegador (ou via `curl`):
     ```bash
     curl "https://api.telegram.org/bot<SEU_TELEGRAM_BOT_TOKEN>/getUpdates"
     ```
   - Copie o valor numérico de `result[0].message.chat.id` e coloque em `TELEGRAM_OWNER_CHAT_ID`.
   - Por segurança, o bot ignora silenciosamente qualquer mensagem ou clique que não venha exatamente desse `chat.id`.
5. **Modo `polling` (mais simples para local/VPS):**
   ```env
   TELEGRAM_MODE=polling
   ```
6. **Modo `webhook` (recomendado para Railway / Fly.io / domínio HTTPS):**
   - Gere um segredo aleatório forte para `TELEGRAM_WEBHOOK_SECRET` (ex.: `openssl rand -hex 32`).
   - Defina no `.env`:
     ```env
     TELEGRAM_MODE=webhook
     TELEGRAM_WEBHOOK_URL=https://seu-dominio.com/telegram/webhook
     TELEGRAM_WEBHOOK_SECRET=seu_segredo_aleatorio
     ```
   - Ao subir a aplicação, o Casulo registra automaticamente o webhook com `secret_token`. Se preferir registrar manualmente:
     ```bash
     curl -X POST "https://api.telegram.org/bot<SEU_TELEGRAM_BOT_TOKEN>/setWebhook" \
       -H "Content-Type: application/json" \
       -d '{
         "url": "https://seu-dominio.com/telegram/webhook",
         "secret_token": "<SEU_TELEGRAM_WEBHOOK_SECRET>"
       }'
     ```
   - O endpoint `POST /telegram/webhook` rejeita qualquer requisição sem o header `X-Telegram-Bot-Api-Secret-Token` válido com HTTP `401`.

### Comandos do Bot

| Comando | Ação |
| --- | --- |
| `/gerar [categoria]` | Inicia geração manual (`financas`, `tecnologia`, `ciencia`, `historia`) |
| `/status` | Mostra pendentes, publicados, falhas e estado do agendador |
| `/config` | Lista modelos padrão, horários cron, timezone e limites |
| `/pausar` | Pausa o agendador automático |
| `/retomar` | Retoma o agendador automático |

Para revisar um vídeo específico quando houver vários pendentes, clique em **✏️ Reprovar / Ajustar** ou responda (*Reply*) diretamente à bolha do vídeo ou do resumo.

---

## 3. Chaves de API

### Google Gemini API (Obrigatória)
- Usada para pesquisa com Google Search grounding, roteirização, planejamento de revisão cirúrgica, imagens verticais 9:16 (Nano Banana) e narração TTS.
- Gere sua chave em [Google AI Studio](https://aistudio.google.com/apikey) e configure:
  ```env
  GEMINI_API_KEY=sua_chave_gemini
  ```

### Groq API (Opcional — recomendada, plano gratuito)
- Usada para extrair timestamps palavra por palavra com Whisper (`whisper-large-v3-turbo`) para legendas dinâmicas `.ass`.
- Se omitida, o Casulo usa fallback proporcional automaticamente.
- Gere em [Groq Console](https://console.groq.com/keys):
  ```env
  GROQ_API_KEY=sua_chave_groq
  ```

### fal.ai API (Opcional — sob demanda)
- Usada apenas quando você solicitar animação de cenas em vídeo IA durante uma revisão (ex.: `"anima a cena 1 em vídeo IA"`).
- Gere em [fal.ai Dashboard](https://fal.ai/dashboard/keys):
  ```env
  FAL_API_KEY=sua_chave_fal
  ```

---

## 4. Trilhas de Música CC0 (`assets/music/`)

1. Baixe trilhas instrumentais livres de direitos autorais (CC0 / Pixabay / FreePD / YouTube Audio Library sem atribuição obrigatória) em `.mp3` ou `.wav`.
2. Salve os arquivos dentro de `assets/music/` usando os nomes referenciados em [`assets/music/catalog.json`](../assets/music/catalog.json) (ou adicione novas entradas):
   - `suspense-01.mp3` (mood: `suspense`)
   - `science-01.mp3` (mood: `science`)
   - `finance-01.mp3` (mood: `finance`)
   - `history-01.mp3` (mood: `history`)
   - `neutral-01.mp3` (mood: `neutral`)
3. Atualize os campos `title`, `license` e `sourceUrl` no `catalog.json` para rastrear a origem de cada faixa.
4. O FFmpeg aplica *sidechain ducking* automático na música de fundo enquanto a narração está falando. Se a pasta ainda não tiver arquivos de áudio reais, o render continua funcionando apenas com a narração.

---

## 5. Desenvolvimento Local no macOS

A imagem Docker já vem pronta com `ffmpeg` (incluindo `libass`) e `fonts-dejavu-core` para renderizar acentos em pt-BR corretamente nas legendas `.ass`.

Se você quiser rodar fora do Docker no macOS, o pacote padrão `ffmpeg` do Homebrew pode não incluir `libass`. Instale a versão completa:

```bash
brew install ffmpeg-full
```

(Verifique se o `ffmpeg` do `PATH` tem suporte ao filtro `ass` com `ffmpeg -filters | grep -w ass`.)

Para rodar localmente:

```bash
cp .env.example .env
# preencha as variáveis acima
npm ci
npm run dev
```

---

## 6. Deploy com Docker (VPS / Railway / Fly.io)

O banco SQLite (`casulo.db`) e os artefatos temporários de cada Short ficam em `DATA_DIR` (`/app/data`). Monte **sempre** um volume persistente nesse caminho.

### Opção A: VPS com Docker Compose

```bash
cp .env.example .env
# edite .env com suas chaves
mkdir -p data
docker compose up -d --build
docker compose logs -f
```

Volumes configurados em [`docker-compose.yml`](../docker-compose.yml):
- `./data:/app/data` (SQLite + execuções e vídeos)
- `./assets/music:/app/assets/music:ro` (trilhas CC0)

### Opção B: Railway

1. Crie um projeto a partir do repositório (o Railway detecta o `Dockerfile` automaticamente).
2. Em **Variables**, adicione todas as variáveis do `.env` (com `TELEGRAM_MODE=webhook`, `TELEGRAM_WEBHOOK_URL=https://<sua-url>/telegram/webhook`, `TELEGRAM_WEBHOOK_SECRET`, `DATA_DIR=/app/data`, `MUSIC_DIR=/app/assets/music`).
3. Em **Volumes**, crie um volume persistente montado em `/app/data`.
4. (Opcional) Suba um segundo volume ou inclua suas trilhas CC0 em `assets/music/` no deploy.

### Opção C: Fly.io

1. Inicialize sem sobrescrever o `Dockerfile`:
   ```bash
   fly launch --no-deploy
   ```
2. Crie o volume persistente:
   ```bash
   fly volumes create casulo_data --region gru --size 3
   ```
3. Configure o mount no `fly.toml`:
   ```toml
   [mounts]
     source = "casulo_data"
     destination = "/app/data"
   ```
4. Defina os segredos com `fly secrets set` e publique:
   ```bash
   fly secrets set GEMINI_API_KEY=... TELEGRAM_BOT_TOKEN=... TELEGRAM_OWNER_CHAT_ID=... \
     TELEGRAM_MODE=webhook TELEGRAM_WEBHOOK_URL=https://<app>.fly.dev/telegram/webhook \
     TELEGRAM_WEBHOOK_SECRET=$(openssl rand -hex 32)
   fly deploy
   ```

### Healthcheck e MCP HTTP Opcional

- `GET /health` retorna `200 OK` com status JSON (`mode`, `schedulerPaused`, `pendingApprovals`).
- Para expor o endpoint Streamable HTTP `/mcp` externamente, defina:
  ```env
  MCP_HTTP_ENABLED=true
  MCP_HTTP_TOKEN=um_token_bearer_forte
  ```
  Requisições a `/mcp` sem `Authorization: Bearer <MCP_HTTP_TOKEN>` retornam HTTP `401`.
