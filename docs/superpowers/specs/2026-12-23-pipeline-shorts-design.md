# Pipeline agêntica para YouTube Shorts "E se..." — Design

## 1. Intenção e porquê

Automatizar a pesquisa, criação e publicação de vídeos curtos (Shorts) no YouTube, **3 por dia**, sem exigir trabalho manual de produção — apenas uma aprovação rápida por vídeo no Telegram antes de ir ao ar. O formato é especulativo (*"E se..."*, *"O que aconteceria se..."*, variando a fórmula) em **português do Brasil (pt-BR)**, cobrindo quatro categorias fixas: **finanças**, **tecnologia**, **ciência** e **história**.

---

## 2. Objetivos, não objetivos e anti-objetivos

### Objetivos
- Publicar **3 Shorts por dia**, todos os dias, sem intervenção manual na produção.
- Cada vídeo: visual animado (9:16), narrado, legendado e com trilha sonora.
- Conteúdo embasado em **fatos reais pesquisados na web** (não apenas memória paramétrica do modelo), já que os temas fazem afirmações causais sobre finanças, ciência, tecnologia e história.
- Ponto único de controle humano: **aprovação/reprovação no Telegram** antes da publicação, com capacidade de retrabalho parcial a partir de feedback em texto livre.
- **Custo de geração otimizado** (~US$ 0,21–0,31 por Short no modo padrão), com possibilidade de subir a qualidade pontualmente quando o dono quiser.

### Não objetivos
- Múltiplos aprovadores ou painel web administrativo — apenas o dono do canal, via Telegram.
- Qualidade cinematográfica máxima por padrão — o padrão é *"bom o suficiente para publicar"* ao menor custo viável.

### Anti-objetivos (o que seria falha mesmo funcionando)
- Publicar afirmação factualmente errada ou enganosa sobre um evento histórico, mecanismo financeiro ou científico real.
- O canal ser sinalizado pelo YouTube por **conteúdo reaproveitado / pouco transformativo** (*reused content*) — roteiro, narração, legendas sincronizadas e direção visual precisam ter valor autoral, não texto genérico sobre imagem estática.
- Repetir o mesmo tema ou a mesma fórmula de frase (*"E se..."*) com frequência perceptível.

---

## 3. Restrições e decisões confirmadas

| Dimensão | Decisão | Origem |
|---|---|---|
| Execução e hospedagem | **Aplicação própria hospedada** com agendamento 3x/dia e webhook do Telegram para resposta imediata | Decisão do dono (Opção A) |
| Camada de ferramentas | **Módulos MCP próprios** (`casulo-mcp`) construídos em cima das APIs de pesquisa, mídia, renderização e publicação | Decisão do dono |
| Visual animado padrão | **Imagens Nano Banana 1K** (`gemini-2.5-flash-image`, 9:16) + **animação por código (FFmpeg)** (zoom/pan variado, transições, legendas dinâmicas, trilha) | Decisão do dono |
| Upgrade pontual de qualidade | Suporte opcional a **vídeo IA** (*image-to-video*), imagem de tier superior e voz premium ativável por rodada ou configuração | Decisão do dono |
| Narração padrão | Voz de biblioteca em pt-BR, modelo barato, **sem clonagem** | Decisão do dono |
| Pesquisa de fatos | Obrigatória na web antes de escrever o roteiro; números, datas e fatos devem vir das fontes retornadas | Decisão do dono |
| Setup inicial | Criação do canal no YouTube, credenciais da YouTube Data API v3 e bot do Telegram via BotFather fazem parte do escopo guiado da implementação | Decisão do dono |
| Arquitetura escolhida | **Container único em TypeScript + MCP próprio + FFmpeg + SQLite** | Decisão do dono (Abordagem 1) |
| Contas de API no v1 | **Google Gemini API** (padrão) + **Groq** (Whisper gratuito para timestamps) + **fal.ai** (vídeo IA sob demanda); voz premium como interface plugável | Decisão do dono |
| Publicação ao aprovar | **Publicação imediata** ao clicar em Aprovar no Telegram | Decisão do dono |
| Comportamento ao descartar | **Gera substituto automático** na hora para manter a meta de 3 Shorts/dia | Decisão do dono |

---

## 4. Abordagens consideradas

### Abordagem 1 — Container único em TypeScript + MCP próprio + FFmpeg + SQLite *(Escolhida)*
Um único serviço Node.js/TypeScript em container Docker (VPS barata ~US$ 5/mês, Railway ou Fly.io) reunindo: servidor MCP próprio, orquestrador com cron 3x/dia, webhook do Telegram, SQLite para histórico/estado e renderização em FFmpeg.
- **Por que venceu:** menor custo operacional (~512 MB RAM), deploy simples, resposta instantânea no Telegram, render rápido (~5–10s) e isolamento do render atrás da ferramenta MCP `render_short`, permitindo trocar o motor de vídeo no futuro sem mexer no restante do pipeline.
- **Trade-off aceito:** o visual fica dentro do que filtros FFmpeg + legendas `.ass` permitem (sem grafismos interativos em React).

### Abordagem 2 — Mesmo container único + Remotion (React/Chromium) *(Descartada por ora)*
Mesma arquitetura, mas usando Remotion no lugar de FFmpeg puro para grafismos/números animados em tela.
- **Por que não agora:** exige container maior (1–2 GB RAM + Chromium headless), render mais lento e manutenção de camada React extra. Como `render_short` fica atrás de uma ferramenta MCP, pode ser adotado depois como evolução incremental.

### Abordagem 3 — Serverless Cloudflare (Workers + Workflows + D1/R2) + Container sob demanda *(Descartada)*
Agendamento, webhook e máquina de estados em Workers/Workflows, subindo container apenas para renderizar.
- **Por que não:** mais peças distribuídas e setup inicial mais complexo do que o volume de 3 vídeos/dia justifica.

### Alternativa avaliada e descartada — NotebookLM / Gemini Notebook
Avaliada para redução de custo, mas descartada porque o *Video Overview (Short)* gratuito não possui API pública (a API oficial exige licença Google Cloud Business/Enterprise), gera vídeo como caixa-preta (impedindo retrabalho parcial de roteiro/voz/trilha no Telegram) e produz estética de apresentação padronizada de ~60s (em conflito com o anti-objetivo de conteúdo formulaico e a duração-alvo de 25–35s).

---

## 5. Arquitetura da solução

```mermaid
flowchart TD
    CRON["Cron 3x/dia<br/>(America/Sao_Paulo)"] --> ORCH["Orquestrador de Pipeline<br/>(Node.js / TypeScript)"]
    TG["Bot Telegram<br/>(Webhook HTTPS / Polling dev)"] <--> ORCH
    ORCH <--> DB["SQLite<br/>(runs, revisões, histórico, config)"]
    ORCH <--> FS["Disco Local<br/>(data/runs/&lt;run_id&gt;/ + assets/music/)"]
    ORCH <-->|"MCP Client (stdio)"| MCP["Servidor MCP Próprio<br/>(casulo-mcp)"]
    EXT["Agentes Externos<br/>(opcional via MCP HTTP/stdio)"] -.-> MCP

    MCP --> T1["pick_topic"]
    MCP --> T2["research_topic<br/>(Gemini + Google Search)"]
    MCP --> T3["write_script_and_storyboard<br/>(Gemini Flash)"]
    MCP --> T4["generate_narration<br/>(Gemini TTS + Whisper timestamps)"]
    MCP --> T5["generate_scene_visual<br/>(Nano Banana 1K / Vídeo IA opcional)"]
    MCP --> T6["render_short<br/>(FFmpeg + legendas .ass + trilha)"]
    MCP --> T7["submit_for_approval<br/>(envia prévia ao Telegram)"]
    MCP --> T8["publish_youtube_short<br/>(YouTube Data API v3)"]
```

### 5.1 Componentes principais

1. **Servidor MCP próprio (`casulo-mcp`)**
   - Implementado com o SDK oficial TypeScript do Model Context Protocol (`@modelcontextprotocol/sdk`).
   - Transportes: **`stdio`** (spawnado/conectado pelo orquestrador interno) e, opcionalmente habilitável por variável de ambiente com token bearer, **Streamable HTTP** (`/mcp`) para uso direto por agentes externos (Antigravity, Claude Code, Cursor etc.).
   - Cada etapa de produção é uma ferramenta MCP pura e idempotente que lê/escreve artefatos sob `data/runs/<run_id>/`, possibilitando reexecutar apenas a etapa afetada em uma reprovação. Quando chamadas de forma avulsa por um agente externo, as ferramentas inicializam/atualizam o registro correspondente em `runs` no SQLite.
   - **Guarda de aprovação (*decisão do designer*):** para preservar o Telegram como ponto único de controle humano, `publish_youtube_short` exige que a rodada esteja com status `APPROVED` no SQLite; agentes externos via `/mcp` devem usar `submit_for_approval` para encaminhar o vídeo ao dono no Telegram em vez de publicar diretamente.

2. **Orquestrador e Máquina de Estados**
   - Gerencia o ciclo de vida de cada rodada (`run_id`) no SQLite.
   - Dispara automaticamente 3x/dia via agendador interno (`node-cron`, fuso configurável — proposta padrão: `09:00`, `14:00` e `19:00` `America/Sao_Paulo`).
   - Permite também disparo manual pelo Telegram (ex.: `/gerar` ou `/gerar ciencia`) e controle de overrides globais/pontuais (ex.: `/status`, `/config`, `/pausar`, `/retomar`).

3. **Interface Telegram (Controle Humano Único)**
   - **Segurança:** aceita exclusivamente mensagens e callbacks do `TELEGRAM_OWNER_CHAT_ID` configurado; ignora silenciosamente qualquer outro remetente.
   - Usa **Webhook HTTPS** em produção (com validação de `X-Telegram-Bot-Api-Secret-Token`) e **long polling** em ambiente local de desenvolvimento (`TELEGRAM_MODE=polling`).
   - Suporta **múltiplas rodadas pendentes simultaneamente**: os botões inline carregam `run_id` no `callback_data` e feedbacks em texto podem ser enviados via resposta (*reply*) direta à mensagem do vídeo ou após clicar em `✏️ Reprovar / Ajustar`.

4. **Biblioteca Local de Trilhas (*decisão proposta*)**
   - Pasta `assets/music/<mood>/` (`suspense`, `science`, `finance`, `history`, `neutral`) com faixas *royalty-free* / CC0 (custo zero e sem risco de *Content ID* no YouTube).
   - O projeto inclui manifesto de metadados das faixas (`assets/music/catalog.json`) e instruções/script de setup para popular faixas CC0, evitando depender de API paga de música.

---

## 6. Provedores de IA e estratégia de custo

Escopo fechado para o v1: **Google Gemini API** (core) + **Groq** (Whisper para timestamps) + **fal.ai** (vídeo IA sob demanda). Provedores de voz premium (ElevenLabs/OpenAI) ficam modelados atrás da interface `TtsProvider` para plugar depois sem refatoração.

| Função | Padrão barato (v1 default) | Upgrade pontual no v1 | Custo estimado / Short |
|---|---|---|---|
| Pesquisa web factual | `gemini-2.5-flash` com **Google Search Grounding** | `gemini-2.5-pro` + Search Grounding | ~$0,005–0,035 |
| Roteiro, storyboard, revisão e metadados YT | `gemini-2.5-flash` | `gemini-2.5-pro` | <$0,005 |
| Imagens das cenas (5–7 cenas, 9:16) | **Nano Banana 1K** (`gemini-2.5-flash-image`) | `gemini-3.1-flash-image-preview` | ~$0,20–0,27 (~$0,039/img) |
| Animação de cenas | **Código via FFmpeg** (Ken Burns + transições) | **Vídeo IA (*image-to-video*)** via **fal.ai** (LTX-Video / Wan) sob demanda | $0,00 (padrão) / ~$0,40–1,20 (vídeo IA) |
| Narração (TTS, pt-BR, sem clonagem) | **Gemini TTS** (`gemini-2.5-flash-preview-tts`, voz de biblioteca fixa configurável) | Troca de voz/estilo no Gemini TTS (interface `TtsProvider` pronta para ElevenLabs/OpenAI no futuro) | ~$0,005–0,015 |
| Timestamps de legenda por palavra | **Groq** (`whisper-large-v3-turbo`, tier gratuito / baixíssimo custo) | Fallback proporcional por frase se Groq indisponível | $0,00 |
| Trilha e renderização final | Biblioteca local CC0 + FFmpeg | — | $0,00 |

**Total padrão estimado:** ~**US$ 0,21–0,31 por Short** (~**US$ 19–28/mês** para 90 Shorts/mês), mais hospedagem de ~US$ 5/mês.

---

## 7. Catálogo de ferramentas MCP (`casulo-mcp`)

Cada ferramenta valida entradas/saídas com `zod` e registra tokens/custo estimado no metadado da rodada:

1. **`pick_topic`**
   - **Entrada:** `{ category?: 'financas' | 'tecnologia' | 'ciencia' | 'historia', excludeTopicIds?: string[] }`
   - **Saída:** `{ category, topic, hookFormula, hookExample, angle, rationale }`
   - **Regras:**
     - Se `category` não for informada, escolhe a categoria menos usada nas últimas 8 rodadas (publicadas ou aguardando aprovação) para garantir cobertura equilibrada das 4 categorias na semana.
     - Mantém um catálogo de pelo menos **12 fórmulas de gancho** (*"E se..."*, *"O que aconteceria se..."*, *"Imagine um mundo onde..."*, *"Já parou para pensar no que mudaria se..."*, *"Qual seria o efeito dominó se..."*, *"Quanto tempo a humanidade sobreviveria se..."*, *"O que realmente aconteceria nas primeiras 24h se..."*, etc.) e **proíbe repetir qualquer fórmula usada nas últimas 5 rodadas**.
     - Passa ao modelo os últimos 100 temas já gerados/publicados e executa checagem de duplicidade (normalização + similaridade) antes de confirmar.

2. **`research_topic`**
   - **Entrada:** `{ runId, category, topic, angle }`
   - **Saída:** `{ facts: Array<{ claim, numbersOrDates?, sourceTitle, sourceUrl }>, summary, caveats }`
   - **Regras:** obrigatoriamente executa busca web real (Google Search Grounding). Falha explicitamente (não gera roteiro "de cabeça") se não retornar ao menos 3 fatos verificáveis com fontes. Persiste `data/runs/<runId>/research.json`.

3. **`write_script_and_storyboard`**
   - **Entrada:** `{ runId, researchPath, hookFormula, feedback?, previousScriptPath? }`
   - **Saída:** `{ narrationText, estimatedSeconds, scenes: Array<{ index, durationSec, visualPrompt, cameraMotion, overlayEmphasis? }>, musicMood, factCheckNotes }`
   - **Regras:**
     - Tempo-alvo de **25–35 segundos** (~65–95 palavras em pt-BR, ~155–175 palavras/min).
     - Estrutura narrativa autoral: **Gancho (0–3s) → Premissa factual ancorada na pesquisa (3–12s) → Efeito dominó / consequência surpreendente (12–28s) → Fechamento provocativo (28–35s)**.
     - Todo número, data ou mecanismo real citado deve mapear para um fato em `research.json`.
     - Gera 5–7 cenas com estilo visual consistente entre si (paleta/direção de arte coerente por categoria) e `cameraMotion` variado (`zoom_in`, `zoom_out`, `pan_left`, `pan_right`, `diagonal_drift`).
     - Persiste `data/runs/<runId>/script.json`.

4. **`generate_narration`**
   - **Entrada:** `{ runId, narrationText, provider?, voice?, speed? }`
   - **Saída:** `{ audioPath, durationSec, words: Array<{ word, startSec, endSec }> }`
   - **Regras:** sintetiza áudio pt-BR limpo (normalizado em LUFS para voz), roda alinhamento de timestamps palavra a palavra, valida se `durationSec` está dentro da janela aceitável (22–40s; avisa/ajusta se estourar) e persiste `narration.wav` + `captions.json`.

5. **`generate_scene_visual`**
   - **Entrada:** `{ runId, sceneIndex, visualPrompt, aspectRatio: '9:16', imageModel?, animateAi?: boolean, videoModel? }`
   - **Saída:** `{ sceneIndex, assetPath, assetType: 'image' | 'video', modelUsed }`
   - **Regras:** gera imagem 1K em 9:16 via Nano Banana (`scenes/scene_0X.png`). Se `animateAi: true`, chama o adaptador de vídeo IA sobre a imagem gerada (`scenes/scene_0X.mp4`). Permite regenerar **uma única cena** sem tocar nas demais.

6. **`render_short`**
   - **Entrada:** `{ runId, musicTrackId?, captionStyle? }`
   - **Saída:** `{ videoPath, durationSec, sizeBytes, musicTrackUsed }`
   - **Regras:**
     - Calcula duração exata de cada cena proporcionalmente ao áudio real (`narration.wav`).
     - Gera arquivo `.ass` com legendas dinâmicas (blocos de 2–4 palavras centralizados na zona segura do Shorts, evitando sobrepor a UI do YouTube na base/direita, com destaque de cor na palavra ativa).
     - Aplica via FFmpeg: movimento Ken Burns suave em 1080×1920 @ 30fps (ou usa o clipe já animado se `assetType === 'video'`), *crossfade* curto entre cenas (0,25s), vinheta/contraste sutil, mixagem da trilha *royalty-free* com *ducking* sob a voz (-18dB) e *fade out* no final.
     - Garante arquivo H.264/AAC otimizado abaixo do limite de 50 MB do Telegram (`output_vN.mp4`).

7. **`submit_for_approval`** *(decisão do designer — viabiliza controle único via Telegram inclusive para agentes externos)*
   - **Entrada:** `{ runId }`
   - **Saída:** `{ telegramMessageId, status: 'AWAITING_APPROVAL' }`
   - **Regras:** valida existência de `output_vN.mp4` e artefatos da rodada, envia o vídeo + resumo + botões inline para o `TELEGRAM_OWNER_CHAT_ID` e atualiza o estado no SQLite para `AWAITING_APPROVAL`.

8. **`publish_youtube_short`**
   - **Entrada:** `{ runId, title?, description?, hashtags?, privacyStatus?: 'public' | 'unlisted' | 'private' }`
   - **Saída:** `{ videoId, url, studioUrl, title, actualPrivacyStatus, publishedAt }`
   - **Regras:**
     - **Guarda de aprovação:** recusa execução se `runs.status !== 'APPROVED'` no SQLite.
     - Publica **imediatamente** assim que aprovado (sem fila de `publishAt`).
     - Se metadados não forem fornecidos, gera título curto chamativo (≤ 70 chars), descrição com resumo + fontes principais e 3–5 hashtags incluindo `#Shorts`.
     - Faz upload via YouTube Data API v3 (`videos.insert`, ~1.600 unidades de quota — a quota gratuita de 10.000/dia comporta até 6 uploads/dia com folga) com `status.privacyStatus = "public"`.
     - **Fallback defensivo de privacidade (*decisão do designer*):** inspeciona `status.privacyStatus` retornado pela API após o upload. Pela política atualizada do YouTube (final de 2026), projetos não verificados não ficam mais travados em `private` por padrão dentro da quota diária; caso ainda assim o YouTube retorne `private` por restrição da conta, grava status `UPLOADED_PRIVATE` e envia no Telegram o link direto do YouTube Studio (`studioUrl`) para publicação em 1 toque.
     - Grava o registro definitivo em `published_history`.

---

## 8. Fluxo da rodada, aprovação e retrabalho parcial

### 8.1 Estados de uma rodada (`runs.status`)
`PENDING` → `RESEARCHING` → `SCRIPTING` → `PRODUCING` → `AWAITING_APPROVAL` → (`REVISING` ⇄ `AWAITING_APPROVAL`) → `APPROVED` → `PUBLISHING` → `PUBLISHED` (ou `UPLOADED_PRIVATE` se o YouTube rebaixar a visibilidade)
Estados terminais alternativos: `DISCARDED` (descartado pelo dono) e `FAILED` (com botão de retry no Telegram).

### 8.2 Experiência no Telegram (passo 6)
Ao concluir `render_short`, o bot envia ao dono:
1. O vídeo `.mp4` renderizado.
2. Mensagem resumo contendo:
   - `ID da rodada`, **Categoria**, **Tema** e **Fórmula usada**
   - **Roteiro completo** + duração real
   - **Fontes pesquisadas** (título + link) para checagem rápida de veracidade
   - **Trilha usada**, **modelos utilizados** e **custo estimado da rodada**
   - Botões inline:
     - `✅ Aprovar e Publicar` → marca `APPROVED` e **publica imediatamente** no YouTube.
     - `✏️ Reprovar / Ajustar` → abre fluxo de revisão parcial por texto.
     - `🗑️ Descartar` → marca `DISCARDED` (registrando o tema como rejeitado para não repetir) e **dispara automaticamente uma rodada substituta** para manter a meta de 3 Shorts/dia.

### 8.3 Retrabalho cirúrgico ao reprovar
Quando o dono clica em `✏️ Reprovar / Ajustar` e envia feedback em texto (ou responde diretamente à mensagem do vídeo), um **planejador de revisão (LLM com saída estruturada JSON)** classifica o pedido em um ou mais alvos mínimos:

| Tipo de feedback (exemplos) | Etapas reexecutadas | Etapas reaproveitadas |
|---|---|---|
| *"Troca a trilha"*, *"música muito alta"*, *"legenda pequena"* | `render_short` | Pesquisa, roteiro, narração e todas as cenas |
| *"Muda a cena 3 para algo mais futurista"* | `generate_scene_visual(3)` → `render_short` | Pesquisa, roteiro, narração e cenas 1, 2, 4, 5 |
| *"Anima as cenas com vídeo IA"* / *"sobe a qualidade das imagens"* | `generate_scene_visual(todas ou selecionadas, override)` → `render_short` | Pesquisa, roteiro e narração |
| *"Voz ficou robótica, troca a voz / muda o tom"* | `generate_narration(override)` → `render_short` | Pesquisa, roteiro e cenas |
| *"Roteiro longo demais"*, *"gancho fraco"*, *"corrigir dado X"* | `write_script_and_storyboard` → `generate_narration` → cenas alteradas → `render_short` | Pesquisa (a menos que o pedido exija novos fatos → roda `research_topic` antes) |
| *"Troca o tema todo"* | Reinicia do `pick_topic` | Nenhuma (marca tema anterior como rejeitado para não repetir) |

Cada iteração incrementa `version` (`output_v2.mp4`, `output_v3.mp4`...), registra o pedido em `run_revisions` e reenvia o novo vídeo para aprovação.

---

## 9. Persistência, resiliência e limites de segurança

### 9.1 Banco SQLite (`data/casulo.db`)
- **`runs`**: `id`, `slot_key` (ex.: `2026-12-23#1`, para rastrear substituições do mesmo slot), `replacement_count`, `status`, `category`, `topic`, `hook_formula`, `version`, `telegram_message_id`, `overrides_json`, `estimated_cost_usd`, `last_error`, `created_at`, `updated_at`.
- **`run_revisions`**: `id`, `run_id`, `version`, `feedback_text`, `revision_plan_json`, `created_at`.
- **`published_history`**: `id`, `run_id`, `category`, `topic`, `hook_formula`, `youtube_video_id`, `youtube_url`, `title`, `published_at`.
- **`settings`**: chave/valor para horários do cron, modelos padrão, pausar/retomar agendamentos e limites.

### 9.2 Retenção de arquivos
- Artefatos em `data/runs/<run_id>/` são mantidos enquanto a rodada estiver ativa e por **7 dias após `PUBLISHED`/`DISCARDED`** (configurável), sendo removidos por rotina de limpeza para não lotar o disco do container. Os metadados no SQLite permanecem para sempre.

### 9.3 Proteções contra custo descontrolado e falhas
- **Limite de fila pendente (*decisão do designer*):** se houver **≥ 6 rodadas** em `AWAITING_APPROVAL` (ex.: dono ficou 2 dias sem aprovar), o cron **pausa novas gerações** e envia um único aviso no Telegram para evitar queimar API sem supervisão.
- **Limite de substituições automáticas por slot (*decisão do designer*):** ao descartar, o substituto automático herda o mesmo `slot_key` e incrementa `replacement_count`. Até **2 substituições automáticas** por slot/dia (3 tentativas no total); se todas forem descartadas, o bot avisa e aguarda `/gerar` manual para evitar loop de custo.
- **Retries:** até 3 tentativas com *backoff* exponencial para falhas transitórias (HTTP 429/5xx, timeout de rede) por ferramenta MCP.
- **Recuperação idempotente:** se uma rodada entrar em `FAILED`, o bot notifica o dono com o erro e um botão `🔄 Retomar da etapa que falhou`, reutilizando os artefatos já salvos em disco.
- **YouTube OAuth e privacidade:** documentar no guia de setup a configuração da tela de consentimento OAuth (publicar o app para evitar expiração do `refresh_token` a cada 7 dias em modo *Testing*), enviar `status.privacyStatus = "public"` explicitamente e tratar o fallback `UPLOADED_PRIVATE` caso o YouTube restrinja a conta.

---

## 10. Escopo do guia de setup inicial (parte da implementação)

A implementação entregará um guia passo a passo (`docs/setup-guide.md`) cobrindo:
1. Criação do canal no YouTube + projeto no Google Cloud + habilitação da **YouTube Data API v3** + script CLI (`npm run auth:youtube`) para gerar e salvar o `refresh_token` OAuth2.
2. Criação do bot no Telegram via **@BotFather**, descoberta do `TELEGRAM_OWNER_CHAT_ID` e registro do webhook HTTPS.
3. Geração das chaves da **Gemini API** (obrigatória), **Groq** (gratuita para Whisper) e **fal.ai** (opcional, só se ativar vídeo IA).
4. População da pasta `assets/music/` com trilhas CC0/royalty-free.
5. Deploy do container Docker (VPS / Railway / Fly.io) com volume persistente em `/app/data`.

---

## 11. O que fica a cargo de quem implementar

- Horários exatos das 3 publicações diárias (sugestão inicial: 09:00, 14:00 e 19:00 `America/Sao_Paulo`, configurável via `.env`/SQLite).
- Texto exato dos prompts de escolha de tema, pesquisa, roteiro, storyboard, revisão e metadados do YouTube.
- Escolha exata das bibliotecas Node.js (ex.: `grammy` vs `telegraf` para Telegram, `better-sqlite3` vs `drizzle`, `fluent-ffmpeg` vs `execa` chamando `ffmpeg`).
- Parâmetros finos de renderização FFmpeg (curvas de zoom/pan, fonte e estilo exato da legenda `.ass`, níveis de *ducking* de áudio).
- Implementação exata do provedor padrão de vídeo IA opcional (ex.: fal.ai LTX-Video / Wan / Veo) atrás da interface de adaptador `VideoAnimator`.
- Detalhes de logs estruturados, *healthcheck* HTTP e script de limpeza de disco.
