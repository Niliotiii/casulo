# Design: Animação 2.5D no FFmpeg + Aprovação em 2 Estágios no Telegram

**Data:** 2026-12-24  
**Projeto:** Casulo (*Efeito Borboleta*)  
**Ordem de execução:** Parte 1 (Animação 2.5D no FFmpeg) → Parte 2 (Aprovação em 2 estágios no Telegram)

---

## Intenção e Porquê

Com `MAX_HYBRID_AI_SCENES=1`, 5 a 6 cenas de cada Short são renderizadas pelo FFmpeg. Hoje essas cenas usam apenas Ken Burns linear (`zoompan`) e transições `xfade=fade`, o que cria contraste brusco com o gancho animado por IA. Além disso, o pipeline ainda gera o clipe de vídeo IA na v1 antes da aprovação humana — desperdiçando créditos fal.ai em Shorts descartados ou roteiros revisados.

Ao combinar **Animação 2.5D real** (Parte 1) com **Aprovação em 2 estágios** (Parte 2), o preview barato do Estágio 1 já chega com qualidade publicável (~R$ 0,03 extras de recorte) e o vídeo IA só é pago quando o dono clicar explicitamente em **"✨ Animar gancho IA"**.

---

## Objetivos

1. Elevar o visual das cenas estáticas no FFmpeg com **easing suave**, **micro-impacto de entrada**, **cut-in rítmico**, **transições dinâmicas variadas** e **paralaxe 2.5D em 2 camadas** (personagem recortado vs. fundo com bokeh/velocidade diferente).
2. Manter **fallback automático e silencioso** para 2.5D de camada única sempre que o recorte de fundo não for adequado (paisagens/cenas cheias), `FAL_API_KEY` não estiver configurada ou a API falhar.
3. Economizar 100% do gasto de vídeo IA em rascunhos/descartes adiando a animação IA para um botão explícito no Telegram (**Estágio 1: Preview 2.5D → Estágio 2 opcional: Gancho IA + nova conferência**).
4. Reaproveitar a imagem `scene-1.png` já gerada ao animar o gancho no Estágio 2 (sem regerar nem pagar outra imagem).

## Não-objetivos & Anti-objetivos

- **Não-objetivo:** instalar bibliotecas nativas pesadas (`sharp`, `canvas`, Python/`rembg`) no container Docker. Tudo roda com Node.js + FFmpeg `5.1.9` já instalado + HTTP para `fal-ai/birefnet/v2`.
- **Anti-objetivo:** recortes ruins (halo grosseiro, sujeito cortado ou tela inteira recortada) degradando o vídeo — por isso a guarda de proporção de máscara (8%–62%) e o bokeh suave no fundo são obrigatórios.
- **Anti-objetivo:** duplo clique no botão do Telegram disparando duas chamadas pagas simultâneas na fal.ai — protegido por transição atômica `AWAITING_APPROVAL → REVISING`.

---

## Abordagens Consideradas

| Feature | Opções consideradas | Escolha | Por quê |
|---|---|---|---|
| **Animação 2.5D** | **A)** 2.5D puro em FFmpeg (`$0`) vs. **B)** Paralaxe 2 camadas via `fal-ai/birefnet/v2` (`~$0.001`/cena) + FFmpeg dinâmico com fallback para A | **B** | Entregará separação real de profundidade 2.5D por ~R$ 0,03/vídeo, mantendo fallback automático para A em paisagens ou erro de API. |
| **Estágio 2 Telegram** | **2A)** Animar gancho e reenviar prévia para conferir vs. **2B)** Animar gancho e publicar direto em 1 clique | **2A** | Evita publicar no YouTube um clipe IA com artefato/deformação sem olhar antes. |

---

## Arquitetura & Design Técnico

### Parte 1 — Animação 2.5D no FFmpeg + Paralaxe BiRefNet

1. **Provider de recorte (`src/providers/fal-cutout.ts`):**
   - Chama `https://fal.run/fal-ai/birefnet/v2` (com fallback/retry padrão via `withRetry`) enviando `image_url` (data URI PNG), `model: 'General Use (Light)'`, `refine_foreground: true`, `output_format: 'png'`.
   - Salva o recorte em `data/runs/<runId>/scenes/scene-<N>-fg.png` (novo helper `store.getSceneForegroundPath`).
   - Mede a cobertura alfa via FFmpeg (`alphaextract,scale=64:114,format=gray` → raw stdout, ~25 ms, zero dependências):
     - Se `coverage < 0.08` ou `coverage > 0.62`, descarta o recorte (`fs.rmSync`) e cai automaticamente no 2.5D de camada única.
   - Registra custo real em `cost_events` (`stage: 'recorte_25d'`, `tool: 'fal_cutout'`, `model: 'fal-ai/birefnet/v2'`, `amountUsd: 0.0015`).
   - Flag configurável `ENABLE_25D_PARALLAX` (default `true`, desativa só o recorte mantendo todo o FFmpeg 2.5D dinâmico).

2. **Motor FFmpeg 2.5D (`src/media/ffmpeg.ts`):**
   - **Camada única evoluída (fallback + cenas de paisagem):**
     - Curvas de `zoompan` com **easing cúbico** (`easeOut` / `smoothstep`) em vez de linear.
     - **Micro-impacto de entrada** nos primeiros `0.25s` (leve pulso de escala `1.04 → 1.00` acoplado à curva).
     - **Cut-in rítmico:** em cenas estáticas longas (`clipDur >= 4.2s`), aplica salto limpo de enquadramento (`+12%` zoom) após ~55% da cena para manter ritmo visual.
   - **Paralaxe 2.5D em 2 camadas (quando `foregroundPath` existe na cena):**
     - **Camada de fundo (`scene-N.png`):** escala 1.18× com leve profundidade de campo (`gblur=sigma=8`, `eq=brightness=-0.04:saturation=0.92`) e movimento de câmera suave.
     - **Camada de frente (`scene-N-fg.png`):** escala maior (`1.07× → 1.15×` para mascarar a silhueta desfocada atrás), entrada *pop-in* suave nos primeiros `0.35s`, movimento lateral/escala em velocidade diferente do fundo (**paralaxe real**) e flutuação sutil (*breathing* senoidal de ±5 px), compostos com `overlay` RGBA antes de `format=yuv420p`.
   - **Transições dinâmicas entre cenas:**
     - Alterna transições limpas de ritmo (`slideleft`, `smoothup`, `smoothleft`, `wipeleft`, `fade`) sincronizadas com o *whoosh* SFX já existente, evitando cortes repetitivos.
     - Mantém `vignette=angle=PI/5` e legendas `ass` idênticos.

3. **Integração no render (`src/mcp/tools/render-short.ts` e `src/mcp/tools/generate-scene.ts`):**
   - `generateSceneVisual` gera `scene-N-fg.png` em modo *best-effort* para cenas estáticas (`!animateAi`) quando `parallaxEnabled` e `cutoutProvider` estão configurados (nunca falha a cena se o BiRefNet der erro).
   - `renderShort` detecta automaticamente `scene-N-fg.png` e passa `foregroundPath` para `renderShortVideo`.

---

### Parte 2 — Aprovação em 2 Estágios no Telegram

1. **Config (`src/config.ts`):**
   - Nova env `DEFER_AI_VIDEO_TO_APPROVAL` (default `true`).
   - Quando `true`, `executeNewRun` gera todas as cenas em **imagem + 2.5D** (sem chamar fal.ai de vídeo).

2. **Reaproveitamento da imagem base (`src/mcp/tools/generate-scene.ts`):**
   - Novo parâmetro opcional `reuseExistingImage?: boolean` (default `false`): quando `true` e `scene-N.png` já existe em disco, pula a chamada ao Gemini Image (economiza `$0.039` e preserva 100% a imagem aprovada!) e chama apenas `videoAnimator.animateImage`.

3. **Nova ação no Orquestrador (`src/orchestrator/pipeline.ts`):**
   - `animateHookAndResubmit(runId)`:
     - Transição atômica `AWAITING_APPROVAL → REVISING`.
     - Seleciona até `maxHybridAiScenes` cenas marcadas `animateWithAi: true` (fallback para Cena 1).
     - Chama `generate_scene_visual` com `{ animateAi: true, reuseExistingImage: true, durationSec: config.falVideoDurationSec }`.
     - Incrementa `version` (`v1 → v2`), chama `render_short`, registra revisão técnica em `revisions`, e chama `submit_for_approval` (reenvia o vídeo animado no Telegram para conferência!).
     - Em caso de falha, chama `handleRunFailure` (mantém `output-v1.mp4` intacto e permite retry).

4. **Botões e prévia no Telegram (`src/telegram/bot.ts`):**
   - **Estágio 1 (`aiClipCount === 0` e `FAL_API_KEY` ativa):**
     - Exibe `Vídeo: Animação 2.5D (paralaxe + SFX)` no resumo.
     - Botões:
       - `✅ Publicar (2.5D)` (`approve:<runId>`)
       - `✨ Animar gancho IA (+R$ 0,79)` (`animate_hook:<runId>`)
       - `✏️ Reprovar / Ajustar` (`revise:<runId>`) | `🗑️ Descartar` (`discard:<runId>`)
   - **Estágio 2 (`aiClipCount > 0`):**
     - Exibe `Vídeo: minimax/h3-max-turbo/image-to-video (1 cena IA + 2.5D)`.
     - Botões: `✅ Aprovar e Publicar` | `✏️ Reprovar / Ajustar` | `🗑️ Descartar`.
   - Callback `animate_hook:<runId>` chama `orchestrator.animateHookAndResubmit(runId)` com feedback imediato (`"Animando gancho com IA..."`).

---

## Verificação Planejada

1. **Testes unitários:** `fal-cutout.test.ts`, `ffmpeg.test.ts` (camada única 2.5D + paralaxe 2 camadas + transições variadas, incluindo render real no Docker com `libass`), `production-tools.test.ts` (`reuseExistingImage`), `pipeline.test.ts` (`DEFER_AI_VIDEO_TO_APPROVAL` + `animateHookAndResubmit`), `bot.test.ts` (botões Estágio 1 vs Estágio 2 + callback `animate_hook`).
2. **Teste visual real:** re-renderizar 1 Short existente (`run_28d2905c` ou `run_e10e575f`) com o novo motor 2.5D + BiRefNet no Docker e gerar MP4 comparativo para inspeção.
3. **Deploy:** `npm test && npx tsc --noEmit && npm run build && docker compose up -d --build` + validação de `/health`, `/api/dashboard` e logs.

---

## Medida Futura Registrada

- **Troca de imagens para `fal-ai/flux-2/klein/9b` quando acabarem os créditos do Google:** documentada em [ROADMAP.md](../../ROADMAP.md) (leva o Estágio 1 para `~R$ 0,42/vídeo` / `~R$ 25/mês` com 2 Shorts/dia).
