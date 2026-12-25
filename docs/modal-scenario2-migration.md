# Guia de Migração — Modal.com (Cenário 2: Imagens + Recorte + Gancho IA)

Este documento registra o benchmark real executado em **2026-12-24** no **Modal** (`modal.com`) e o plano técnico completo para implantar a geração visual 100% serverless no Casulo.

- **Gatilho de ativação:** quando acabarem os créditos atuais do **Google (Gemini API)** e do **`fal.ai`**.
- **Script de benchmark reutilizável:** [`docs/experiments/modal-scenario2-test.py`](./experiments/modal-scenario2-test.py).
- **Amostras locais do benchmark (gitignored):** `data/benchmarks/modal-scenario2/` (`compare-side-by-side.mp4`, `compare-frames-strip.png`, `scenes-grid-6.png`, `scene-1-wan-from-flux.mp4`, `scene-1-cutout.png`).

---

## 1. Resumo Executivo e Custos Reais Medidos

Medição feita no padrão atual do canal (**2 Shorts/dia = 60 vídeos/mês**, **6 cenas `768×1344`**, **1 gancho IA de ~3,4s**, câmbio de referência **R$ 5,65/USD**), já com pesos cacheados no Volume persistente `casulo-hf-cache`:

| Etapa | Modelo (Licença comercial) | GPU Modal usada | Tempo real medido (warm) | Custo bruto / vídeo | Custo bruto / mês (60 vídeos) |
|---|---|---|---:|---:|---:|
| **Estágio 1 — 6 imagens** | `black-forest-labs/FLUX.2-klein-4B` (**Apache 2.0**) | `NVIDIA A10` (`$0.000337/s` c/ 2 vCPU + 16 GB RAM) | **~27,0s** *(load 8,72s + 6 imgs `[3.67, 2.93, 2.93, 2.92, 2.91, 2.91]s`)* | ~$0.009 | ~$0.55 |
| **Estágio 1 — 6 recortes 2.5D** | `ZhengPeng7/BiRefNet` (**MIT**) | Mesma `NVIDIA A10` do Estágio 1 | **~5,8s** *(load 1,32s + 6 recortes `[0.80, 0.43, 0.44, 0.37, 0.42, 0.33]s`)* | ~$0.002 | ~$0.12 |
| **Total Estágio 1 (com overhead boot/idle ~15s)** | `FLUX.2-klein-4B` + `BiRefNet` | `NVIDIA A10` (fallback `["L4", "A10G", "L40S"]`) | **32,8s ativos** (~48s faturados) | **`$0.011–0.016`** *(R$ 0,06–0,09)* | **`~$1,00/mês`** *(R$ 5,65)* |
| **Estágio 2 — 1 gancho IA** | `Wan-AI/Wan2.2-TI2V-5B-Diffusers` (**Apache 2.0**) | `NVIDIA L40S` (`$0.000676/s` c/ 4 vCPU + 32 GB RAM) | **179,9s ativos** *(load 8,08s + inferência 171,06s; `704×1248`, 81 frames @ 24fps, 30 steps)* | **`$0.122–0.132`** *(R$ 0,69–0,74)* | **`~$7,90/mês`** *(R$ 44,60)* |
| **Armazenamento persistente** | Volume `casulo-hf-cache` (~25 GB) | Modal Volume | — | — | **`~$1,50/mês`** *(R$ 8,50)* |
| **TOTAL MODAL (Cenário 2)** | — | — | **~3m33s por vídeo** | **`~$0.14` bruto** *(R$ 0,79)* | **`~$10,40/mês` bruto** *(R$ 58,80)* |

### Impacto financeiro total do Casulo (60 Shorts/mês, incluindo Gemini texto/TTS + Groq Whisper = `$0.029`/vídeo → ~R$ 10/mês)

| Cenário | Custo mensal no Modal | Custo total do Casulo / mês | Custo real / vídeo |
|---|---:|---:|---:|
| **Atual (Gemini img + fal.ai vídeo/recorte)** | — | **~R$ 140/mês** | **R$ 2,33** |
| **Modal Cenário 2 — com plano Starter (US$ 30/mês grátis)** | **R$ 0** *(usa ~35% da cota)* | **~R$ 10/mês** | **R$ 0,16** |
| **Modal Cenário 2 — sem contar crédito grátis (bruto)** | ~R$ 59/mês | **~R$ 69/mês** | **R$ 1,15** |

> **Observação de custo do Estágio 2:** em `704×1248` com 30 steps, o custo bruto do `Wan2.2-TI2V-5B` (`~$0.12–0.13`) fica próximo ao `fal.ai H3 Max Turbo` (`$0.14`), mas é absorvido pelos US$ 30/mês grátis do Modal. Se um dia o crédito grátis acabar ou quiser baixar o custo bruto ainda mais, testar `20 steps` (~`-33%` de tempo) ou `480×832` + upscale `Real-ESRGAN`/`4x-AnimeSharp` (~`-50%` de tempo).

---

## 2. Descobertas e Aprendizados do Teste Real

1. **Licença comercial (crucial para YouTube monetizado):**
   - `black-forest-labs/FLUX.2-klein-9B` é *gated* no Hugging Face e usa licença **Non-Commercial**.
   - `black-forest-labs/FLUX.2-klein-4B` é **Apache 2.0**, sem gate (não exige `HF_TOKEN`), e entregou excelente consistência de estilo cartoon 2D nas 6 cenas testadas (`scenes-grid-6.png`), em apenas **~2,9s por imagem**.
   - `ZhengPeng7/BiRefNet` (**MIT**) e `Wan-AI/Wan2.2-TI2V-5B-Diffusers` (**Apache 2.0**) também são totalmente liberados para uso comercial e sem gate.
2. **Fallback de GPU obrigatório no Modal:**
   - Solicitar apenas `gpu="L4"` deixou o job sem container alocado por >7 minutos devido à disponibilidade momentânea.
   - Com fallback `gpu=["L4", "A10G", "L40S"]` no Estágio 1 (alocou `NVIDIA A10` em segundos) e `gpu=["L40S", "A100-40GB", "A100-80GB"]` no Estágio 2 (alocou `NVIDIA L40S` em segundos), o agendamento foi imediato.
3. **Qualidade visual e prompt de movimento no `Wan 2.2`:**
   - Na imagem gerada pelo `FLUX.2-klein-4B` (com elementos do prompt já presentes no quadro), o `Wan 2.2` produziu animação 2D muito expressiva e fluida, preservando traço e cores.
   - Na imagem de referência do Gemini (onde o painel frontal não tinha luzes vermelhas visíveis), citar `"red indicator lights"` no `motionPrompt` fez o `Wan 2.2` colorir as pontas dos dedos sobre o painel. **Ação ao implantar:** reforçar nas instruções de `write_script_and_storyboard` que `motionPrompt` deve animar exclusivamente elementos já visíveis no `visualPrompt`.
4. **Pré-requisito de conta no Modal:**
   - O plano **Modal Starter** exige um método de pagamento cadastrado em **Settings → Billing** para liberar funções GPU (`L4`, `A10G`, `L40S`), mesmo dentro dos US$ 30/mês gratuitos. Recomenda-se configurar um *spending limit* no painel do Modal (ex.: US$ 5–10 acima dos créditos grátis).
   - O Volume `casulo-hf-cache` já foi criado e populado durante o teste, então o carregamento dos pesos leva apenas **~8s** em vez de baixar novamente do Hugging Face.
5. **Dependência `diffusers`:**
   - Tanto `Flux2KleinPipeline` quanto `WanImageToVideoPipeline` para `Wan2.2-TI2V-5B-Diffusers` exigem versão recente de `diffusers` (testado com sucesso em `diffusers` instalado do `main` do GitHub + `torch==2.6.0` cu124 + `transformers>=4.49.0`). Ao colocar em produção, **fixar o commit SHA exato do `diffusers` e a revisão dos modelos HF** para evitar quebras silenciosas em rebuilds.

---

## 3. Arquitetura de Implantação no Casulo

A implantação mantém a VPS Contabo exatamente como está (sem precisar de GPU na VPS) e apenas substitui as chamadas de mídia por endpoints HTTP autenticados rodando no Modal via `modal deploy`:

```text
Casulo (VPS Contabo - Node.js/Docker)
  ├── Estágio 1 (lote único por vídeo — reduz cold start de 6x para 1x!)
  │     POST https://<workspace>--casulo-media-stage1-batch.modal.run
  │     Headers: Authorization: Bearer <MODAL_API_TOKEN>
  │     Body: { prompts: string[], width: 768, height: 1344, withCutouts: true }
  │     Retorno: imagens PNG + recortes RGBA + métricas (gpu, durationSec, estimatedCostUsd)
  │
  └── Estágio 2 (sob demanda quando usuário clica "Animar gancho IA")
        POST https://<workspace>--casulo-media-animate-hook.modal.run
        Headers: Authorization: Bearer <MODAL_API_TOKEN>
        Body: { imageBase64, motionPrompt, numFrames: 81, fps: 24, steps: 30 }
        Retorno: vídeo MP4 + métricas (gpu, durationSec, estimatedCostUsd)
```

> **Decisão arquitetural importante (lote no Estágio 1):** em vez de chamar o endpoint 6 vezes separadas (o que pagaria cold start/load de 10s seis vezes), o Estágio 1 deve aceitar **lote** (`prompts[]`) em uma única chamada HTTP — ou reaproveitar um container quente com `scaledown_window=60` para chamadas individuais (como em revisões cirúrgicas de 1 única cena).

---

## 4. Plano Técnico de Implementação (Checklist)

### Passo 1 — Criar app de produção do Modal (`modal/casulo_media.py`)
1. Basear no [`docs/experiments/modal-scenario2-test.py`](./experiments/modal-scenario2-test.py), fixando versões de `diffusers` (commit SHA) e revisões dos modelos Hugging Face.
2. Trocar `HF_HUB_ENABLE_HF_TRANSFER` por `HF_XET_HIGH_PERFORMANCE=1` (evita aviso de depreciação do `huggingface_hub`).
3. Expor dois endpoints `@modal.fastapi_endpoint(method="POST")` protegidos por `modal.Secret.from_name("casulo-modal-auth")` validando `Authorization: Bearer <MODAL_API_TOKEN>`:
   - `generate_scenes_batch`: gera 1..N imagens `FLUX.2-klein-4B` + opcionalmente recortes `BiRefNet` (retorna `alphaCoverage` já calculado em GPU ou deixa o Casulo validar como hoje).
   - `animate_hook`: roda `Wan2.2-TI2V-5B-Diffusers` (`WanImageToVideoPipeline`) retornando MP4 + duração real de GPU faturada.
4. Criar o secret e publicar:
   ```bash
   uvx --from modal modal secret create casulo-modal-auth MODAL_API_TOKEN="<token-forte-aleatorio>"
   uvx --from modal modal deploy modal/casulo_media.py
   ```

### Passo 2 — Criar providers no Casulo (`src/providers/`)
1. `src/providers/modal-image.ts`: cliente HTTP para `generate_scenes_batch` (suportando geração individual para revisão de cena e em lote para produção inicial).
2. `src/providers/modal-cutout.ts`: implementa `ForegroundCutoutProvider` (`src/providers/fal-cutout.ts`) reaproveitando o recorte retornado no lote do Estágio 1 ou chamando o endpoint em revisões pontuais.
3. `src/providers/modal-video.ts`: implementa `VideoAnimator` (`src/providers/fal-video.ts`) chamando `animate_hook` com timeout generoso (`maxWaitMs >= 420_000` / 7 min, considerando cold start + ~3 min de inferência).

### Passo 3 — Configuração, MCP timeout e Custos
1. **`src/config.ts`:** adicionar variáveis de seleção de provider (permitindo alternar sem reescrever código):
   - `IMAGE_PROVIDER=gemini|fal|modal`
   - `CUTOUT_PROVIDER=fal|modal`
   - `VIDEO_PROVIDER=fal|modal`
   - `MODAL_STAGE1_URL`, `MODAL_STAGE2_URL`, `MODAL_API_TOKEN`
2. **Timeout do cliente MCP (`src/mcp/client.ts`):** verificar/garantir timeout ≥ `420_000ms` para `generate_scene_visual` quando `animateAi=true` (lembrando que o `Wan 2.2` leva ~3 min por clipe; com cold start pode chegar a ~4 min).
3. **`src/utils/cost.ts` e `src/db/repository.ts`:**
   - Registrar custo real retornado pelo Modal (`durationSec * gpuRatePerSec`) com ferramentas `modal_image`, `modal_cutout` e `modal_video` para manter o dashboard de custos preciso.
4. **`src/mcp/tools/write-script.ts`:** adicionar regra curta no prompt para que `motionPrompt` descreva apenas movimentos de elementos presentes na cena estática (evita alucinações de cor/objeto no `Wan 2.2`).

### Passo 4 — Validação antes de virar a chave em produção
1. Rodar `npm test && npx tsc --noEmit && npm run build`.
2. Configurar as novas envs no `/root/casulo/.env` da VPS mantendo `IMAGE_PROVIDER=modal`, `CUTOUT_PROVIDER=modal`, `VIDEO_PROVIDER=modal`.
3. Disparar `/gerar` no Telegram e validar end-to-end:
   - Estágio 1 (6 imagens + 2.5D + legendas + áudio);
   - Botão `✨ Animar gancho IA` (Estágio 2 com `Wan 2.2`);
   - Registro de custos no dashboard e consumo no painel do Modal.
4. Confirmar que o fallback para `fal.ai` / Gemini continua funcional apenas trocando as variáveis `*_PROVIDER` no `.env`.
