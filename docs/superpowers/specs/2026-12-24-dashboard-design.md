# Painel de Métricas e Custos do Casulo — Design

**Data:** 2026-12-24
**Escopo:** Mudança de porte pequeno-médio (painel web somente-leitura embutido no servidor HTTP existente + rastreamento granular de custos no SQLite).

## Intenção e porquê

Dar ao dono do canal **Efeito Borboleta** um painel web leve, aberto ocasionalmente no computador (`http://localhost:3000`), para acompanhar volumes de produção, taxa de aproveitamento e custos detalhados (em US$ e R$) por vídeo, por etapa do pipeline e por ferramenta/modelo — sem depender de containers extras ou comandos manuais no terminal/SQLite.

## Objetivos

- Consultar contagens de vídeos: **gerados**, **publicados** (incluindo `UPLOADED_PRIVATE`), **descartados**, **com ajustes** (revisados), **pendentes de aprovação** e **com falha**.
- Consultar custos detalhados (em **US$** e **R$** usando a cotação USD/BRL sincronizada diariamente):
  - **Por vídeo** (lista filtrável com detalhamento expansível de etapas/ferramentas e link do YouTube quando publicado).
  - **Por etapa** (`pesquisa`, `roteiro`, `narracao`, `imagens`, `animacao_ia`, `revisao`, `publicacao`).
  - **Por ferramenta e modelo** (Gemini Search, Gemini LLM, Nano Banana / imagem, Gemini TTS, Groq Whisper, fal.ai MiniMax/Kling/LTX etc.).
- Exibir métricas complementares de alto valor operacional:
  - Custo médio por vídeo gerado e **custo efetivo por vídeo publicado** (total gasto ÷ publicados).
  - **Custo desperdiçado** (descartados + falhas, em R$ e % do total).
  - Taxa de aprovação, taxa de falha e total de revisões aplicadas.
  - Quebra por **categoria** (`financas`, `tecnologia`, `ciencia`, `historia`).
  - **Evolução diária** de vídeos e custos no período selecionado.
- Filtrar por período (`Hoje`, `7 dias`, `30 dias`, `Tudo`), categoria e status.
- Preencher automaticamente o histórico dos vídeos já gerados a partir dos artefatos em disco (`data/runs/`), mantendo consistência exata com `runs.estimated_cost_usd`.

## Não objetivos

- Não é painel de controle/edição (aprovar, revisar, descartar e disparar gerações continuam exclusivos do Telegram).
- Não expor publicamente na internet nem implementar gestão multiusuário agora (uso local em `localhost:3000`; estrutura preparada para adicionar autenticação por token/Basic Auth se no futuro for exposto).
- Não adicionar bancos externos nem containers de BI (Grafana/Metabase).

## Anti-objetivos

- Divergência entre o custo total mostrado no painel, o `/custos` do Telegram e a soma das etapas/ferramentas de um vídeo.
- Quebrar endpoints existentes (`/health`, `/telegram/webhook`, `/mcp`) ou aumentar significativamente o tempo de build do Docker.

## Abordagens consideradas

1. **Painel embutido no servidor HTTP atual (escolhida):** rotas `GET /` (redireciona para `/dashboard`), `GET /dashboard` (HTML/CSS/JS moderno embutido, gráficos leves em SVG puro — sem CDN externa obrigatória) e `GET /api/dashboard` (JSON alimentado pelo SQLite). Zero servidor extra, zero build de frontend, container continua leve.
2. **Frontend separado em React + Vite:** compilado no Dockerfile e servido como estático. Descartada por adicionar centenas de dependências e complexidade desnecessária para consulta ocasional.
3. **BI externo (Metabase/Grafana):** descartada por exigir container extra e manutenção desproporcional ao volume (~90 Shorts/mês).

## Arquitetura da solução (decisões do implementador)

### 1. Persistência granular (`cost_events`)
- Nova tabela `cost_events` em `src/db/schema.ts`:
  - `id`, `run_id` (FK `runs.id` com `ON DELETE CASCADE`), `stage`, `tool`, `model`, `amount_usd`, `is_estimated_backfill` (`0` ou `1`), `created_at`.
  - Índices em `run_id`, `stage`, `tool` e `created_at`.
- `CasuloRepository.recordCostEvent(...)` grava o evento em `cost_events` e incrementa `runs.estimated_cost_usd` atomicamente na mesma transação.
- Todos os emissores de custo passam a usar `recordCostEvent`:
  - `research-topic.ts` → `pesquisa` / `gemini_search`
  - `write-script.ts` → `roteiro` / `gemini_llm`
  - `generate-narration.ts` → `narracao` / `gemini_tts` (+ registro `$0` de `groq_whisper` quando usado)
  - `generate-scene.ts` → `imagens` / `gemini_image` e, quando anima em IA, `animacao_ia` / `fal_video`
  - `pipeline.ts` (planejamento de revisão) → `revisao` / `gemini_llm`
  - `publish-youtube.ts` (metadados YouTube) → `publicacao` / `gemini_llm`
- **Backfill idempotente no boot** (`src/db/cost-backfill.ts`): para runs antigos com `estimated_cost_usd > 0` e sem eventos em `cost_events`, estima a quebra usando os artefatos em disco (`research.json`, `script.json`, `narration.wav`, `scenes/scene-*.png`, `scenes/scene-*.mp4`, `published_history`), marca com `is_estimated_backfill = 1` e garante que a soma bata com `runs.estimated_cost_usd` (eventual resíduo entra em `legado`).

### 2. API de consulta (`GET /api/dashboard`)
- Query params opcionais: `days` (`1`, `7`, `30`, `all`), `category`, `status`.
- Retorna JSON contendo:
  - `pricing`: `{ usdToBrl, fxSource, updatedAt, activeFalModel, activeFalClip5sUsd }`
  - `scheduler`: `{ paused, cronSchedules, timezone }`
  - `summary`: contadores (`totalRuns`, `published`, `uploadedPrivate`, `discarded`, `withRevisions`, `totalRevisions`, `pendingApproval`, `failed`, `inProgress`, `approvalRatePct`, `failureRatePct`, `totalCostUsd`, `avgCostPerRunUsd`, `effectiveCostPerPublishedUsd`, `wastedCostUsd`, `wastedCostPct`)
  - `byStage`: array ordenado por custo desc (`stage`, `label`, `costUsd`, `sharePct`, `calls`, `avgCostUsd`)
  - `byTool`: array ordenado por custo desc (`tool`, `model`, `label`, `costUsd`, `sharePct`, `calls`, `avgCostUsd`)
  - `byCategory`: array das 4 categorias (`category`, `generated`, `published`, `discarded`, `failed`, `costUsd`)
  - `dailySeries`: série diária ordenada por data (`date`, `generated`, `published`, `discarded`, `costUsd`)
  - `videos`: lista de runs filtrados com `{ id, createdAt, category, topic, status, version, revisionCount, costUsd, youtubeUrl, lastError, breakdown: Array<{ stage, tool, model, costUsd, calls, isEstimated }> }`

### 3. Interface do painel (`GET /dashboard`)
- Página única responsiva (tema escuro limpo, tipografia legível, sem dependências externas obrigatórias — funciona 100% offline/local).
- Cabeçalho com nome do canal (**Efeito Borboleta — Casulo**), badge de status do agendador, cotação USD/BRL vigente, filtros (`Hoje` / `7d` / `30d` / `Tudo`, categoria, status) e botão atualizar.
- Grade de KPIs (gerados, publicados, descartados, com ajustes, custo total R$/US$, custo efetivo por publicado, taxa de aprovação, custo desperdiçado).
- Blocos visuais lado a lado:
  - **Evolução diária** (gráfico SVG de barras/custo em R$ + vídeos).
  - **Custos por etapa** (barras horizontais proporcionais com R$, US$, % e chamadas).
  - **Custos por ferramenta / modelo** (barras horizontais com R$, US$, % e chamadas).
  - **Desempenho por categoria** (tabela compacta das 4 categorias).
- **Tabela de vídeos (custos por vídeo):** busca rápida por tema/ID, status colorido, nº de ajustes, custo em R$ e US$, link para YouTube e linha expansível mostrando a quebra de custo daquele vídeo por etapa/ferramenta (indicando quando for estimativa de backfill).

## O que fica a cargo de quem implementar

- Paleta visual exata, rótulos em pt-BR das etapas/ferramentas e layout responsivo.
- Testes automatizados de unidade e integração cobrindo `cost_events`, backfill, consultas agregadas no repositório e endpoints `/api/dashboard` + `/dashboard`.
