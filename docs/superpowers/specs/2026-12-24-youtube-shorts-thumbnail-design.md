# Miniatura Automática para YouTube Shorts — Design

**Data:** 2026-12-24
**Escopo:** Mudança pequena (3 arquivos de código + testes).

## Intenção e porquê

Definir automaticamente uma miniatura chamativa e consistente em cada Short publicado no YouTube, evitando que o YouTube escolha um frame aleatório sem o título.

## Objetivos

- Extrair via FFmpeg um frame JPEG (< 2 MB) em `t = 0.5s` do próprio `output-vN.mp4` renderizado (onde já aparecem a Cena 1 ilustrada e o TitleCard no topo), com fallback para `scene-1.png` se a extração falhar.
- Aguardar o processamento do vídeo no YouTube (`processingDetails.processingStatus === 'succeeded'`, timeout 60s) antes de enviar a capa via `youtube.thumbnails.set`.
- Nunca falhar a publicação se `thumbnails.set` falhar (ex.: canal sem verificação por telefone retornando `403`): registrar o aviso em log e retornar `thumbnailApplied: false` + `thumbnailWarning` no resultado da tool.
- Custo adicional de IA: **$0,00**.

## Não objetivos

- Não gerar arte separada via Nano Banana para miniatura nesta etapa.
- Não exigir novos escopos OAuth (`youtube.upload` + `youtube.readonly` já cobrem `thumbnails.set` e `videos.list`).

## Abordagens consideradas

1. **Extrair frame inicial (~0,5s) com TitleCard do próprio vídeo (escolhida):** zero custo extra, instantâneo e fiel ao Short.
2. **Gerar arte dedicada com Nano Banana (`+$0.039`/Short):** descartada pelo custo e latência extras.

## Decisões de implementação

- `extractVideoThumbnail(videoPath, outputJpegPath, timestampSec = 0.5)` em `src/media/ffmpeg.ts`: extrai JPEG (`-q:v 2`), reencodando em `-q:v 6` se ultrapassar 2 MB.
- `YouTubePublisher.waitForVideoProcessed(videoId, opts)` e `YouTubePublisher.setThumbnail(videoId, thumbnailPath)` em `src/providers/youtube.ts`.
- Integração best-effort em `publishYoutubeShort` (`src/mcp/tools/publish-youtube.ts`) logo após `uploadShort` concluir, antes de marcar o run como finalizado.
