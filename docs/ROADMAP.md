# Roadmap e Medidas Futuras — Casulo (*Efeito Borboleta*)

Este documento registra otimizações e evoluções planejadas para ativação futura, com gatilho claro e dados já validados em benchmark.

---

## 1. Migrar geração visual para Modal.com — Cenário 2 *(recomendado)*

- **Gatilho de ativação:** quando acabarem os créditos atuais do **Google (Gemini API)** e do **`fal.ai`**.
- **O que migra para o Modal (100% modelos comerciais Apache 2.0 / MIT, sem gate):**
  - **Estágio 1 (`GPU A10 / L4`):** 6 imagens `768×1344` com `black-forest-labs/FLUX.2-klein-4B` (Apache 2.0) + 6 recortes RGBA com `ZhengPeng7/BiRefNet` (MIT).
  - **Estágio 2 (`GPU L40S`):** 1 gancho IA `704×1248` (`81 frames @ 24fps = 3,38s`, 30 steps) com `Wan-AI/Wan2.2-TI2V-5B-Diffusers` (Apache 2.0).
- **Resultados reais medidos em benchmark (2026-12-24, cache aquecido no Volume):**
  - **Estágio 1 completo (6 imagens + 6 recortes):** **32,8s** na `NVIDIA A10` → **`~$0.011–0.016`** (**R$ 0,06–0,09/vídeo** bruto).
  - **Estágio 2 (1 gancho IA):** **179,9s** na `NVIDIA L40S` → **`~$0.122–0.132`** (**R$ 0,69–0,74/vídeo** bruto).
  - **Consumo mensal no Modal (60 Shorts/mês + ~25 GB Volume):** **`~$10,40/mês` bruto** (~R$ 59/mês) — **R$ 0/mês** dentro dos **US$ 30/mês gratuitos** do plano Modal Starter (~35% da cota).
- **Impacto financeiro total no Casulo (60 Shorts/mês, incluindo Gemini texto/TTS + Groq = ~R$ 10/mês):**
  - **Hoje (Gemini img + fal.ai vídeo/recorte):** ~R$ 140/mês (`R$ 2,33/vídeo`).
  - **Com Modal Starter (crédito grátis):** **~R$ 10/mês** (**`R$ 0,16/vídeo`**, **-93%**).
  - **Sem crédito grátis (custo bruto):** **~R$ 69/mês** (**`R$ 1,15/vídeo`**, **-51%**).
- **Guia completo de implantação e resultados detalhados:** [`docs/modal-scenario2-migration.md`](./modal-scenario2-migration.md) e script base em [`docs/experiments/modal-scenario2-test.py`](./experiments/modal-scenario2-test.py).

---

## 2. Alternativa rápida (sem Modal): trocar apenas imagens para `FLUX 2 Klein 9B` na `fal.ai`

- **Gatilho de ativação:** se acabarem os créditos do Google antes dos créditos da `fal.ai` e quiser uma troca rápida sem configurar endpoints no Modal.
- **Situação atual:** `gemini-2.5-flash-image` (`$0.039`/imagem → `$0.234` / R$ 1,32 por vídeo de 6 cenas).
- **Alternativa validada em benchmark real (`768×1344`, estilo cartoon 2D hand-drawn):**
  - **Opção principal:** `fal-ai/flux-2/klein/9b` (`$0.006`/MP → `~$0.036` / R$ 0,20 por vídeo de 6 cenas, **-85%**, geração em ~3s, melhor fidelidade ao prompt nos testes comparativos).
  - **Alternativa secundária:** `blackforestlabs/flux-3/klein/text-to-image` (`$0.009`/MP → `~$0.054` / R$ 0,31 por vídeo de 6 cenas, **-77%**, ~5s, ótima anatomia e expressões).
  - **Alternativa mantendo Nano Banana:** Gemini Batch API (`-50%`, `$0.0195`/imagem) com pré-geração noturna assíncrona.
- **Impacto financeiro projetado (2 Shorts/dia = 60 vídeos/mês, câmbio R$ 5,65):**
  - **Estágio 1 (2.5D + BiRefNet, sem vídeo IA):** cai de `~$0.272` (**R$ 1,54/vídeo** → R$ 92/mês) para **`~$0.074` (~R$ 0,42/vídeo → ~R$ 25/mês)**.
  - **Estágio 2 (com gancho IA `H3 Max Turbo` 768P 3,5s):** cai de `~$0.412` (**R$ 2,33/vídeo** → R$ 140/mês) para **`~$0.214` (~R$ 1,21/vídeo → ~R$ 73/mês)**.
- **O que precisará ser feito na implementação:**
  1. Criar `src/providers/fal-image.ts` (endpoint `https://fal.run/fal-ai/flux-2/klein/9b`, `image_size: { width: 768, height: 1344 }`, `output_format: 'png'`).
  2. Adicionar env `IMAGE_PROVIDER=gemini|fal` (e `FAL_IMAGE_MODEL=fal-ai/flux-2/klein/9b`) em `src/config.ts`.
  3. Atualizar `generateSceneVisual` (`src/mcp/tools/generate-scene.ts`) e `estimateImageCostUsd` (`src/utils/cost.ts`) para suportar modelos `fal-ai/flux-*` / `blackforestlabs/flux-*` e registrar eventos com `tool: 'fal_image'`.
- **Referência visual do benchmark já rodado:** `data/benchmarks/cost-comparison/compare-images-pilot.png` e `compare-images-oxygen.png`.

---

## 3. Outras evoluções opcionais (baixa prioridade)

- **YouTube Analytics API (`yt-analytics.readonly`):** retenção média, tempo médio assistido e taxa de *swipe-away* no dashboard (hoje usa apenas YouTube Data API v3: views, likes e comentários).
- **Biblioteca local de B-roll recorrente:** reutilizar no máximo 1 cena conceitual de transição já gerada pelo canal em cenas secundárias.
