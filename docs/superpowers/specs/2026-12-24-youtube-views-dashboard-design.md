# Métricas de Visualizações do YouTube no Painel — Design

**Data:** 2026-12-24
**Escopo:** Mudança pequena (extensão do painel existente e do `YouTubePublisher`).

## Intenção e porquê

Permitir acompanhar no painel (`http://localhost:3000/dashboard`) o retorno real de audiência dos Shorts publicados — visualizações, curtidas, comentários, engajamento e custo por 1.000 visualizações — usando a YouTube Data API v3 já habilitada no projeto.

## Objetivos

- Buscar estatísticas (`viewCount`, `likeCount`, `commentCount`) de todos os vídeos em `published_history` via `youtube.videos.list(part=['statistics'])` em lotes de até 50 IDs (1 unidade de cota por lote).
- Persistir o último snapshot por vídeo na tabela `youtube_video_stats` no SQLite + metadados da última sincronização em `settings['youtube_stats_sync']`.
- Sincronizar automaticamente no boot, a cada 6 horas (`0 */6 * * *`), e sob demanda via botão **↻ Sync YouTube** (`POST /api/dashboard/sync-youtube`).
- Exibir no painel:
  - KPIs de audiência: **Visualizações totais** (e média por Short publicado), **Curtidas / Comentários**, **Taxa de engajamento (%)** e **Custo por 1.000 views** (em R$ e US$).
  - Coluna de **Views** na tabela **Por categoria** e **Views / Likes** na tabela **Custos por vídeo**.
  - Aviso claro caso o token OAuth atual ainda não tenha o escopo `youtube.readonly` (sem quebrar o restante do painel).
- Atualizar `scripts/auth-youtube.ts` para solicitar `youtube.upload` + `youtube.readonly`.

## Não objetivos

- Não habilitar a YouTube Analytics API (`yt-analytics.readonly`) agora (sem retenção média ou tempo assistido nesta fase).
- Não criar histórico temporal de views hora a hora (apenas último snapshot por vídeo + timestamp da sincronização).

## Abordagens consideradas

1. **YouTube Data API v3 (`youtube.readonly`) — escolhida:** mesma API já habilitada, dados quase em tempo real, funciona para vídeos públicos e privados/não-listados, cota gratuita abundante. Exige apenas 1 reautorização via `npm run auth:youtube`.
2. **YouTube Data API v3 + YouTube Analytics API (`yt-analytics.readonly`):** descartada por ora por exigir habilitar segunda API no Google Cloud e ter atraso de 24–48h.

## Decisões de implementação

- `YouTubePublisher.getVideoStatistics(videoIds: string[])`: pagina em lotes de 50 IDs; se retornar 403 por permissão insuficiente, lança erro legível indicando `npm run auth:youtube`.
- `youtube_video_stats` (SQLite): `youtube_video_id TEXT PRIMARY KEY`, `run_id TEXT REFERENCES runs(id) ON DELETE CASCADE`, `view_count INTEGER`, `like_count INTEGER`, `comment_count INTEGER`, `synced_at TEXT`.
- `CasuloRepository.getDashboardMetrics`: junta `published_history` + `youtube_video_stats` respeitando os filtros de período, categoria e status, mantendo proteção contra divisão por zero (`avgViewsPerPublished`, `engagementRatePct`, `costPer1kViewsUsd` retornam `null` quando denominador é 0).
