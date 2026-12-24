# Plano de Implementação: Animação 2.5D no FFmpeg + Aprovação em 2 Estágios

**Spec:** `docs/superpowers/specs/2026-12-24-25d-animation-and-two-stage-approval-design.md`

## Tarefas

1. **Tipos, Custos, Storage e Config**
   - `src/types.ts`: adicionar `recorte_25d` a `CostStage` e `fal_cutout` a `CostTool`.
   - `src/db/repository.ts`: adicionar labels em `STAGE_LABELS` e `TOOL_LABELS`.
   - `src/utils/cost.ts`: adicionar `fal_cutout_25d: 0.0015` em `COST_TABLE_USD`.
   - `src/storage/artifacts.ts`: adicionar `getSceneForegroundPath(runId, sceneIndex)` e incluir `-fg.png` em `removeOrphanSceneFiles`.
   - `src/config.ts` & `.env.example`: adicionar `ENABLE_25D_PARALLAX` (default `true`) e `DEFER_AI_VIDEO_TO_APPROVAL` (default `true`).

2. **Provider BiRefNet v2 + Medição de Máscara Alfa (`src/providers/fal-cutout.ts`)**
   - Implementar `FalCutoutProvider` (`fal-ai/birefnet/v2`) com `withRetry` e `extractForeground(imagePath, outputPath)`.
   - Implementar `measureAlphaCoverage(pngPath)` via FFmpeg (`alphaextract,scale=64:114,format=gray`), validando faixa `[0.08, 0.62]` (descarta se fora da faixa e retorna `null`).
   - Testes em `tests/providers/fal-cutout.test.ts`.

3. **Motor FFmpeg 2.5D (`src/media/ffmpeg.ts`)**
   - Estender `RenderSceneInput` com `foregroundPath?: string`.
   - Camada única evoluída: easing cúbico, micro-impacto de entrada e cut-in rítmico (+12% zoom) em cenas longas (`>= 4.2s`).
   - Paralaxe 2.5D em 2 camadas: fundo com leve `gblur` + `eq` em movimento lento + recorte RGBA em primeiro plano com escala `1.07x–1.15x`, entrada *pop-in*, movimento diferencial e flutuação senoidal (*breathing*), compostos com `overlay`.
   - Transições dinâmicas variadas (`slideleft`, `smoothup`, `smoothleft`, `wipeleft`, `fade`) sincronizadas com *whoosh* SFX.
   - Compatibilidade garantida com FFmpeg 5.1.9 (Docker) e FFmpeg 8.1 (macOS).
   - Testes em `tests/media/ffmpeg.test.ts`.

4. **Tools MCP (`src/mcp/tools/generate-scene.ts`, `src/mcp/tools/render-short.ts`, `src/mcp/server.ts`, `src/index.ts`)**
   - `generateSceneVisual`: adicionar `reuseExistingImage?: boolean` e geração *best-effort* de `scene-N-fg.png` para cenas estáticas (`!animateAi`) quando `cutoutProvider` e `enable25dParallax` estiverem ativos (limpando `-fg.png` obsoleto em regenerações/animações).
   - `renderShort`: detectar `scene-N-fg.png` e passar `foregroundPath` para `renderShortVideo`.
   - Wiring de `FalCutoutProvider` e flags em `src/index.ts` e `src/mcp/server.ts`.

5. **Aprovação em 2 Estágios no Orquestrador e Telegram (`src/orchestrator/pipeline.ts`, `src/telegram/bot.ts`)**
   - `PipelineOrchestrator`: respeitar `DEFER_AI_VIDEO_TO_APPROVAL` em `executeNewRun`/`reviseRun` (adiar fal.ai vídeo na v1) e implementar `animateHookAndResubmit(runId)` (transição atômica `AWAITING_APPROVAL → REVISING`, reuso de `scene-N.png`, animação da cena âncora, incremento de versão, render e reenvio da prévia).
   - `src/telegram/bot.ts`: botões de Estágio 1 (`✅ Publicar (2.5D)` + `✨ Animar gancho IA (+R$ ...)`) vs Estágio 2 (`✅ Aprovar e Publicar`), callback `animate_hook:<runId>`, e exibir status 2.5D/2-estágios em `/config`.
   - Testes em `tests/mcp/tools/production-tools.test.ts`, `tests/orchestrator/pipeline.test.ts`, `tests/telegram/bot.test.ts`.

6. **Teste Visual Real no Docker + Verificação Final**
   - Rodar render 2.5D real em um Short publicado (`run_28d2905c` ou `run_e10e575f`) dentro do Docker com FFmpeg 5.1.9 + BiRefNet real e inspecionar os frames.
   - Rodar `npm test && npx tsc --noEmit && npm run build`, atualizar `.env`, recriar Docker e verificar `/health`, `/api/dashboard` e logs.
