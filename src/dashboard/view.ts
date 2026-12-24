export function renderDashboardHtml(): string {
  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Efeito Borboleta • Painel Casulo</title>
  <style>
    :root {
      --bg: #0b0f17;
      --surface: #121826;
      --surface-2: #182133;
      --border: #243047;
      --text: #e6edf7;
      --muted: #8fa1bf;
      --accent: #38bdf8;
      --accent-2: #a78bfa;
      --green: #34d399;
      --amber: #fbbf24;
      --red: #f87171;
      --blue: #60a5fa;
      --radius: 12px;
      --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      --sans: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: var(--sans);
      background: var(--bg);
      color: var(--text);
      line-height: 1.45;
    }
    .wrap {
      max-width: 1320px;
      margin: 0 auto;
      padding: 24px 20px 48px;
    }
    header {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 16px;
      margin-bottom: 20px;
      padding-bottom: 18px;
      border-bottom: 1px solid var(--border);
    }
    .brand h1 {
      margin: 0;
      font-size: 1.35rem;
      letter-spacing: -0.02em;
      display: flex;
      align-items: center;
      gap: 10px;
    }
    .brand p {
      margin: 4px 0 0;
      font-size: 0.85rem;
      color: var(--muted);
    }
    .badges {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      align-items: center;
    }
    .pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 5px 11px;
      border-radius: 999px;
      font-size: 0.78rem;
      font-weight: 600;
      background: var(--surface);
      border: 1px solid var(--border);
      color: var(--text);
    }
    .pill.ok { border-color: rgba(52, 211, 153, 0.35); color: var(--green); }
    .pill.warn { border-color: rgba(251, 191, 36, 0.35); color: var(--amber); }
    .controls {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      margin-bottom: 20px;
    }
    .segmented {
      display: inline-flex;
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 3px;
      gap: 2px;
    }
    .segmented button {
      border: 0;
      background: transparent;
      color: var(--muted);
      font-size: 0.82rem;
      font-weight: 600;
      padding: 7px 12px;
      border-radius: 7px;
      cursor: pointer;
    }
    .segmented button.active {
      background: var(--surface-2);
      color: var(--text);
      box-shadow: inset 0 0 0 1px rgba(56, 189, 248, 0.35);
    }
    .filter-group {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      align-items: center;
    }
    select, input[type="search"], button.btn {
      background: var(--surface);
      border: 1px solid var(--border);
      color: var(--text);
      border-radius: 8px;
      padding: 7px 11px;
      font-size: 0.84rem;
      font-family: inherit;
    }
    button.btn {
      cursor: pointer;
      font-weight: 600;
    }
    button.btn:hover { border-color: var(--accent); }
    .grid-kpi {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(190px, 1fr));
      gap: 12px;
      margin-bottom: 14px;
    }
    .card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 16px;
    }
    .kpi-label {
      font-size: 0.76rem;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--muted);
      margin-bottom: 6px;
    }
    .kpi-value {
      font-size: 1.55rem;
      font-weight: 700;
      letter-spacing: -0.02em;
    }
    .kpi-sub {
      margin-top: 4px;
      font-size: 0.78rem;
      color: var(--muted);
      font-family: var(--mono);
    }
    .grid-2 {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 14px;
      margin-bottom: 14px;
    }
    @media (max-width: 920px) {
      .grid-2 { grid-template-columns: 1fr; }
    }
    .card h2 {
      margin: 0 0 14px;
      font-size: 0.96rem;
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
    }
    .card h2 span.hint {
      font-size: 0.76rem;
      font-weight: 500;
      color: var(--muted);
    }
    .bar-list {
      display: flex;
      flex-direction: column;
      gap: 11px;
    }
    .bar-row-head {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      gap: 8px;
      font-size: 0.84rem;
      margin-bottom: 4px;
    }
    .bar-name {
      font-weight: 600;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .bar-meta {
      font-size: 0.76rem;
      color: var(--muted);
      font-family: var(--mono);
      white-space: nowrap;
    }
    .bar-track {
      height: 8px;
      background: var(--surface-2);
      border-radius: 999px;
      overflow: hidden;
    }
    .bar-fill {
      height: 100%;
      border-radius: 999px;
      background: linear-gradient(90deg, var(--accent), var(--accent-2));
    }
    .bar-fill.tool {
      background: linear-gradient(90deg, var(--green), var(--accent));
    }
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 0.84rem;
    }
    th {
      text-align: left;
      font-size: 0.74rem;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--muted);
      padding: 8px 10px;
      border-bottom: 1px solid var(--border);
    }
    td {
      padding: 10px;
      border-bottom: 1px solid rgba(36, 48, 71, 0.55);
      vertical-align: top;
    }
    .num {
      text-align: right;
      font-family: var(--mono);
      white-space: nowrap;
    }
    .status-tag {
      display: inline-block;
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 0.72rem;
      font-weight: 700;
      letter-spacing: 0.02em;
    }
    .st-PUBLISHED, .st-UPLOADED_PRIVATE { background: rgba(52, 211, 153, 0.14); color: var(--green); }
    .st-AWAITING_APPROVAL { background: rgba(251, 191, 36, 0.15); color: var(--amber); }
    .st-DISCARDED { background: rgba(143, 161, 191, 0.16); color: var(--muted); }
    .st-FAILED { background: rgba(248, 113, 113, 0.15); color: var(--red); }
    .st-OTHER { background: rgba(96, 165, 250, 0.15); color: var(--blue); }
    tr.video-row { cursor: pointer; }
    tr.video-row:hover td { background: rgba(56, 189, 248, 0.05); }
    tr.detail-row td {
      background: var(--surface-2);
      padding: 12px 16px;
    }
    .breakdown-chips {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
    }
    .chip {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 6px 10px;
      font-size: 0.78rem;
    }
    .chip strong { display: block; color: var(--text); }
    .chip span { color: var(--muted); font-family: var(--mono); font-size: 0.74rem; }
    .err-box {
      margin-top: 8px;
      padding: 8px 10px;
      border-radius: 8px;
      background: rgba(248, 113, 113, 0.1);
      border: 1px solid rgba(248, 113, 113, 0.3);
      color: #fecaca;
      font-size: 0.78rem;
      font-family: var(--mono);
      word-break: break-word;
    }
    a.yt-link {
      color: var(--accent);
      text-decoration: none;
      font-weight: 600;
      font-size: 0.78rem;
    }
    a.yt-link:hover { text-decoration: underline; }
    .empty {
      color: var(--muted);
      font-size: 0.85rem;
      padding: 16px 0;
      text-align: center;
    }
    .table-head-bar {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 10px;
      margin-bottom: 12px;
    }
    .table-wrap { overflow-x: auto; }
    .chart-box svg { width: 100%; height: 210px; display: block; }
    .c-green { color: var(--green); }
    .c-amber { color: var(--amber); }
    .c-red { color: var(--red); }
    .c-accent { color: var(--accent); }
    .c-purple { color: var(--accent-2); }
    .notice {
      margin-bottom: 14px;
      padding: 11px 14px;
      border-radius: 10px;
      font-size: 0.84rem;
      background: rgba(251, 191, 36, 0.1);
      border: 1px solid rgba(251, 191, 36, 0.35);
      color: #fde68a;
    }
    .notice code {
      font-family: var(--mono);
      background: rgba(11, 15, 23, 0.5);
      padding: 2px 6px;
      border-radius: 5px;
      color: var(--text);
    }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <div class="brand">
        <h1>Efeito Borboleta • Painel Casulo</h1>
        <p id="subtitle">Carregando métricas do pipeline...</p>
      </div>
      <div class="badges">
        <span class="pill" id="badge-scheduler">Agendador: —</span>
        <span class="pill" id="badge-fx">USD/BRL: —</span>
        <span class="pill" id="badge-fal">fal.ai: —</span>
      </div>
    </header>

    <div class="controls">
      <div class="segmented" id="period-tabs" role="tablist">
        <button data-days="1">24h</button>
        <button data-days="7">7 dias</button>
        <button data-days="30">30 dias</button>
        <button data-days="all" class="active">Tudo</button>
      </div>
      <div class="filter-group">
        <select id="filter-category" aria-label="Filtrar categoria">
          <option value="">Todas categorias</option>
          <option value="financas">Finanças</option>
          <option value="tecnologia">Tecnologia</option>
          <option value="ciencia">Ciência</option>
          <option value="historia">História</option>
        </select>
        <select id="filter-status" aria-label="Filtrar status">
          <option value="">Todos status</option>
          <option value="PUBLISHED_ALL">Publicados</option>
          <option value="AWAITING_APPROVAL">Pendentes</option>
          <option value="DISCARDED">Descartados</option>
          <option value="FAILED">Falhas</option>
          <option value="IN_PROGRESS">Em andamento</option>
        </select>
        <button class="btn" id="btn-sync-yt" type="button">↻ Sync YouTube</button>
        <button class="btn" id="btn-refresh" type="button">↻ Atualizar</button>
      </div>
    </div>

    <div class="notice" id="yt-banner" style="display:none;"></div>
    <section class="grid-kpi" id="kpi-volumes"></section>
    <section class="grid-kpi" id="kpi-audience"></section>
    <section class="grid-kpi" id="kpi-finance"></section>

    <section class="grid-2">
      <div class="card">
        <h2>Evolução diária <span class="hint">custo em R$ e vídeos gerados</span></h2>
        <div class="chart-box" id="daily-chart"></div>
      </div>
      <div class="card">
        <h2>Por categoria <span class="hint">volume e custo</span></h2>
        <div class="table-wrap" id="category-table"></div>
      </div>
    </section>

    <section class="grid-2">
      <div class="card">
        <h2>Custos por etapa <span class="hint">etapas do pipeline</span></h2>
        <div class="bar-list" id="stage-bars"></div>
      </div>
      <div class="card">
        <h2>Custos por ferramenta / modelo <span class="hint">APIs e provedores</span></h2>
        <div class="bar-list" id="tool-bars"></div>
      </div>
    </section>

    <section class="card">
      <div class="table-head-bar">
        <h2 style="margin:0;">Custos por vídeo <span class="hint" id="video-count-hint">clique na linha para detalhar</span></h2>
        <input id="video-search" type="search" placeholder="Buscar por tema ou ID..." aria-label="Buscar vídeo" />
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Data</th>
              <th>Categoria</th>
              <th>Tema / ID</th>
              <th>Status</th>
              <th class="num">Views / Likes</th>
              <th class="num">Ajustes</th>
              <th class="num">Custo (R$)</th>
              <th class="num">Custo (US$)</th>
            </tr>
          </thead>
          <tbody id="videos-tbody"></tbody>
        </table>
      </div>
    </section>
  </div>

  <script>
    const state = {
      days: 'all',
      category: '',
      status: '',
      search: '',
      expanded: new Set(),
      data: null,
    };

    const CATEGORY_LABELS = {
      financas: 'Finanças',
      tecnologia: 'Tecnologia',
      ciencia: 'Ciência',
      historia: 'História',
    };

    const STATUS_LABELS = {
      PUBLISHED: 'Publicado',
      UPLOADED_PRIVATE: 'Privado (YT)',
      AWAITING_APPROVAL: 'Pendente',
      DISCARDED: 'Descartado',
      FAILED: 'Falha',
      PENDING: 'Na fila',
      RESEARCHING: 'Pesquisando',
      SCRIPTING: 'Roteirizando',
      PRODUCING: 'Produzindo',
      REVISING: 'Revisando',
      APPROVED: 'Aprovado',
      PUBLISHING: 'Publicando',
    };

    function esc(value) {
      return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
    }

    function fmtUsd(usd) {
      const n = Number(usd || 0);
      return '$' + n.toFixed(4);
    }

    function fmtBrl(usd, rate) {
      const n = Number(usd || 0) * Number(rate || 5.65);
      return 'R$ ' + n.toFixed(2).replace('.', ',');
    }

    function fmtPct(pct) {
      if (pct === null || pct === undefined || !Number.isFinite(Number(pct))) return '—';
      return Number(pct).toFixed(1).replace('.', ',') + '%';
    }

    function fmtInt(n) {
      if (n === null || n === undefined || !Number.isFinite(Number(n))) return '—';
      return Math.round(Number(n)).toLocaleString('pt-BR');
    }

    function fmtDecimal(n) {
      if (n === null || n === undefined || !Number.isFinite(Number(n))) return '—';
      return Number(n).toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
    }

    function fmtDateShort(iso) {
      if (!iso) return '—';
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return String(iso).slice(0, 10);
      return d.toLocaleString('pt-BR', {
        day: '2-digit',
        month: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      });
    }

    function statusClass(status) {
      if (status === 'PUBLISHED' || status === 'UPLOADED_PRIVATE' || status === 'AWAITING_APPROVAL' || status === 'DISCARDED' || status === 'FAILED') {
        return 'st-' + status;
      }
      return 'st-OTHER';
    }

    function isSafeHttps(url) {
      return typeof url === 'string' && url.trim().toLowerCase().startsWith('https://');
    }

    function renderKpis(data) {
      const s = data.summary;
      const rate = data.pricing.usdToBrl;

      const volCards = [
        { label: 'Vídeos gerados', value: s.totalRuns, sub: s.inProgress > 0 ? s.inProgress + ' em andamento' : 'total no período', cls: '' },
        { label: 'Publicados', value: s.published, sub: s.uploadedPrivate > 0 ? s.uploadedPrivate + ' como privado' : 'no YouTube', cls: 'c-green' },
        { label: 'Descartados', value: s.discarded, sub: 'rejeitados no Telegram', cls: '' },
        { label: 'Com ajustes', value: s.withRevisions, sub: s.totalRevisions + ' revisão(ões) aplicada(s)', cls: 'c-accent' },
        { label: 'Pendentes / Falhas', value: s.pendingApproval + ' / ' + s.failed, sub: 'taxa de falha: ' + fmtPct(s.failureRatePct), cls: s.failed > 0 ? 'c-amber' : '' },
      ];

      document.getElementById('kpi-volumes').innerHTML = volCards.map(c =>
        '<div class="card">' +
          '<div class="kpi-label">' + esc(c.label) + '</div>' +
          '<div class="kpi-value ' + esc(c.cls) + '">' + esc(c.value) + '</div>' +
          '<div class="kpi-sub">' + esc(c.sub) + '</div>' +
        '</div>'
      ).join('');

      const ytSync = data.youtubeSync || {};
      const bannerEl = document.getElementById('yt-banner');
      if (ytSync.needsReauth || ytSync.error) {
        bannerEl.style.display = 'block';
        bannerEl.innerHTML =
          '<strong>YouTube Views:</strong> ' + esc(ytSync.error || 'Reautorize o YouTube para sincronizar visualizações.') +
          (ytSync.needsReauth ? ' <code>npm run auth:youtube</code>' : '');
      } else {
        bannerEl.style.display = 'none';
      }

      const audCards = [
        {
          label: 'Visualizações totais',
          value: fmtInt(s.totalViews),
          sub: s.avgViewsPerPublished === null ? 'nenhum publicado' : fmtDecimal(s.avgViewsPerPublished) + ' views / publicado',
          cls: 'c-purple',
        },
        {
          label: 'Curtidas / Comentários',
          value: fmtInt(s.totalLikes) + ' / ' + fmtInt(s.totalComments),
          sub: 'interações nos Shorts publicados',
          cls: 'c-green',
        },
        {
          label: 'Taxa de engajamento',
          value: fmtPct(s.engagementRatePct),
          sub: '(curtidas + comentários) / views',
          cls: '',
        },
        {
          label: 'Custo / 1.000 views',
          value: s.costPer1kViewsUsd === null ? '—' : fmtBrl(s.costPer1kViewsUsd, rate),
          sub: s.costPer1kViewsUsd === null ? 'aguardando visualizações' : fmtUsd(s.costPer1kViewsUsd) + ' / 1k views',
          cls: 'c-accent',
        },
        {
          label: 'Último sync YouTube',
          value: ytSync.syncedAt ? fmtDateShort(ytSync.syncedAt) : '—',
          sub: ytSync.needsReauth ? 'requer reautorização' : (ytSync.syncedCount || 0) + ' vídeo(s) sincronizado(s)',
          cls: ytSync.needsReauth ? 'c-amber' : '',
        },
      ];

      document.getElementById('kpi-audience').innerHTML = audCards.map(c =>
        '<div class="card">' +
          '<div class="kpi-label">' + esc(c.label) + '</div>' +
          '<div class="kpi-value ' + esc(c.cls) + '">' + esc(c.value) + '</div>' +
          '<div class="kpi-sub">' + esc(c.sub) + '</div>' +
        '</div>'
      ).join('');

      const finCards = [
        { label: 'Custo total', value: fmtBrl(s.totalCostUsd, rate), sub: fmtUsd(s.totalCostUsd), cls: 'c-accent' },
        { label: 'Média por vídeo', value: fmtBrl(s.avgCostPerRunUsd, rate), sub: fmtUsd(s.avgCostPerRunUsd) + ' / vídeo', cls: '' },
        {
          label: 'Efetivo / publicado',
          value: s.effectiveCostPerPublishedUsd === null ? '—' : fmtBrl(s.effectiveCostPerPublishedUsd, rate),
          sub: s.effectiveCostPerPublishedUsd === null ? 'nenhum publicado' : fmtUsd(s.effectiveCostPerPublishedUsd) + ' (incl. descartes)',
          cls: 'c-green',
        },
        {
          label: 'Custo desperdiçado',
          value: fmtBrl(s.wastedCostUsd, rate),
          sub: fmtUsd(s.wastedCostUsd) + ' • ' + fmtPct(s.wastedCostPct) + ' do total (descartados + falhas)',
          cls: s.wastedCostUsd > 0 ? 'c-red' : '',
        },
        {
          label: 'Taxa de aprovação',
          value: fmtPct(s.approvalRatePct),
          sub: (s.published + s.discarded) + ' vídeo(s) decidido(s)',
          cls: '',
        },
      ];

      document.getElementById('kpi-finance').innerHTML = finCards.map(c =>
        '<div class="card">' +
          '<div class="kpi-label">' + esc(c.label) + '</div>' +
          '<div class="kpi-value ' + esc(c.cls) + '">' + esc(c.value) + '</div>' +
          '<div class="kpi-sub">' + esc(c.sub) + '</div>' +
        '</div>'
      ).join('');
    }

    function renderDailyChart(data) {
      const container = document.getElementById('daily-chart');
      const series = data.dailySeries || [];
      const rate = data.pricing.usdToBrl;
      if (!series.length) {
        container.innerHTML = '<div class="empty">Sem dados diários neste filtro.</div>';
        return;
      }

      const W = 580;
      const H = 200;
      const padL = 46;
      const padR = 14;
      const padT = 22;
      const padB = 34;
      const innerW = W - padL - padR;
      const innerH = H - padT - padB;
      const maxBrl = Math.max(0.01, ...series.map(d => d.costUsd * rate));
      const step = innerW / series.length;
      const barW = Math.max(2, Math.min(44, step * 0.68));
      const labelStride = Math.max(1, Math.ceil(series.length / 10));
      const showCountLabels = step >= 26;

      const gridLines = [0, 0.5, 1].map(frac => {
        const y = padT + innerH * (1 - frac);
        const val = 'R$' + (maxBrl * frac).toFixed(2).replace('.', ',');
        return (
          '<line x1="' + padL + '" y1="' + y.toFixed(1) + '" x2="' + (W - padR) + '" y2="' + y.toFixed(1) + '" stroke="#243047" stroke-dasharray="3 3" />' +
          '<text x="' + (padL - 6) + '" y="' + (y + 4).toFixed(1) + '" fill="#8fa1bf" font-size="10" text-anchor="end">' + esc(val) + '</text>'
        );
      }).join('');

      const bars = series.map((d, idx) => {
        const brl = d.costUsd * rate;
        const h = Math.max(2, (brl / maxBrl) * innerH);
        const x = padL + idx * step + (step - barW) / 2;
        const y = padT + innerH - h;
        const shortDate = d.date.slice(8, 10) + '/' + d.date.slice(5, 7);
        const tip = d.date + ': ' + fmtBrl(d.costUsd, rate) + ' (' + fmtUsd(d.costUsd) + ') • ' + d.generated + ' gerado(s), ' + d.published + ' publicado(s)';
        const showDateTick = idx === 0 || idx === series.length - 1 || idx % labelStride === 0;
        return (
          '<g>' +
            '<title>' + esc(tip) + '</title>' +
            '<rect x="' + x.toFixed(1) + '" y="' + y.toFixed(1) + '" width="' + barW.toFixed(1) + '" height="' + h.toFixed(1) + '" rx="3" fill="url(#barGrad)" />' +
            (showCountLabels
              ? '<text x="' + (x + barW / 2).toFixed(1) + '" y="' + Math.max(12, y - 5).toFixed(1) + '" fill="#e6edf7" font-size="10" text-anchor="middle">' + esc(d.generated + 'v') + '</text>'
              : '') +
            (showDateTick
              ? '<text x="' + (x + barW / 2).toFixed(1) + '" y="' + (H - 12) + '" fill="#8fa1bf" font-size="10" text-anchor="middle">' + esc(shortDate) + '</text>'
              : '') +
          '</g>'
        );
      }).join('');

      container.innerHTML =
        '<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Evolução diária de custos">' +
          '<defs><linearGradient id="barGrad" x1="0" y1="0" x2="0" y2="1">' +
            '<stop offset="0%" stop-color="#38bdf8" />' +
            '<stop offset="100%" stop-color="#6366f1" />' +
          '</linearGradient></defs>' +
          gridLines +
          bars +
        '</svg>';
    }

    function renderCategoryTable(data) {
      const rate = data.pricing.usdToBrl;
      const rows = data.byCategory || [];
      document.getElementById('category-table').innerHTML =
        '<table><thead><tr>' +
          '<th>Categoria</th><th class="num">Gerados</th><th class="num">Pub.</th><th class="num">Desc.</th><th class="num">Falhas</th><th class="num">Views</th><th class="num">Custo (R$)</th>' +
        '</tr></thead><tbody>' +
        rows.map(r =>
          '<tr>' +
            '<td><strong>' + esc(CATEGORY_LABELS[r.category] || r.category) + '</strong></td>' +
            '<td class="num">' + esc(r.generated) + '</td>' +
            '<td class="num c-green">' + esc(r.published) + '</td>' +
            '<td class="num">' + esc(r.discarded) + '</td>' +
            '<td class="num ' + (r.failed > 0 ? 'c-red' : '') + '">' + esc(r.failed) + '</td>' +
            '<td class="num c-purple">' + esc(fmtInt(r.views || 0)) + '</td>' +
            '<td class="num"><strong>' + esc(fmtBrl(r.costUsd, rate)) + '</strong><div style="font-size:0.72rem;color:var(--muted);">' + esc(fmtUsd(r.costUsd)) + '</div></td>' +
          '</tr>'
        ).join('') +
        '</tbody></table>';
    }

    function renderBars(containerId, items, rate, isTool) {
      const el = document.getElementById(containerId);
      if (!items || !items.length) {
        el.innerHTML = '<div class="empty">Nenhum evento de custo registrado neste filtro.</div>';
        return;
      }
      const maxCost = Math.max(0.0001, ...items.map(i => i.costUsd));
      el.innerHTML = items.map(item => {
        const width = item.costUsd > 0 ? Math.max(2, (item.costUsd / maxCost) * 100) : 1;
        const name = isTool ? (item.label + ' • ' + item.model) : item.label;
        const meta = fmtBrl(item.costUsd, rate) + ' (' + fmtUsd(item.costUsd) + ') • ' + fmtPct(item.sharePct) + ' • ' + item.calls + 'x';
        return (
          '<div>' +
            '<div class="bar-row-head">' +
              '<span class="bar-name" title="' + esc(name) + '">' + esc(name) + '</span>' +
              '<span class="bar-meta">' + esc(meta) + '</span>' +
            '</div>' +
            '<div class="bar-track"><div class="bar-fill ' + (isTool ? 'tool' : '') + '" style="width:' + width.toFixed(1) + '%"></div></div>' +
          '</div>'
        );
      }).join('');
    }

    function renderVideosTable(data) {
      const tbody = document.getElementById('videos-tbody');
      const rate = data.pricing.usdToBrl;
      const q = state.search.trim().toLowerCase();
      const videos = (data.videos || []).filter(v => {
        if (!q) return true;
        return (
          v.id.toLowerCase().includes(q) ||
          (v.topic || '').toLowerCase().includes(q) ||
          v.category.toLowerCase().includes(q)
        );
      });

      document.getElementById('video-count-hint').textContent =
        videos.length + ' vídeo(s) — clique na linha para detalhar etapas/ferramentas';

      if (!videos.length) {
        tbody.innerHTML = '<tr><td colspan="8" class="empty">Nenhum vídeo encontrado para os filtros aplicados.</td></tr>';
        return;
      }

      const html = [];
      for (const v of videos) {
        const isOpen = state.expanded.has(v.id);
        const arrow = isOpen ? '▾' : '▸';
        const ytHtml = isSafeHttps(v.youtubeUrl)
          ? ' <a class="yt-link" href="' + esc(v.youtubeUrl) + '" target="_blank" rel="noopener noreferrer" onclick="event.stopPropagation()">YouTube ↗</a>'
          : '';
        const viewsCell = v.viewCount !== null && v.viewCount !== undefined
          ? '<strong>' + esc(fmtInt(v.viewCount)) + '</strong><div style="font-size:0.72rem;color:var(--muted);">♥ ' + esc(fmtInt(v.likeCount || 0)) + ' • 💬 ' + esc(fmtInt(v.commentCount || 0)) + '</div>'
          : '<span style="color:var(--muted);">—</span>';
        html.push(
          '<tr class="video-row" data-id="' + esc(v.id) + '" tabindex="0" role="button" aria-expanded="' + (isOpen ? 'true' : 'false') + '">' +
            '<td style="white-space:nowrap;">' + esc(arrow) + ' ' + esc(fmtDateShort(v.createdAt)) + '</td>' +
            '<td>' + esc(CATEGORY_LABELS[v.category] || v.category) + '</td>' +
            '<td><strong>' + esc(v.topic || '(sem tema)') + '</strong>' + ytHtml + '<div style="font-size:0.75rem;color:var(--muted);font-family:var(--mono);">#' + esc(v.id) + ' • v' + esc(v.version) + '</div></td>' +
            '<td><span class="status-tag ' + esc(statusClass(v.status)) + '">' + esc(STATUS_LABELS[v.status] || v.status) + '</span></td>' +
            '<td class="num">' + viewsCell + '</td>' +
            '<td class="num">' + esc(v.revisionCount) + '</td>' +
            '<td class="num"><strong>' + esc(fmtBrl(v.costUsd, rate)) + '</strong></td>' +
            '<td class="num">' + esc(fmtUsd(v.costUsd)) + '</td>' +
          '</tr>'
        );

        if (isOpen) {
          const chips = (v.breakdown && v.breakdown.length)
            ? '<div class="breakdown-chips">' + v.breakdown.map(b =>
                '<div class="chip">' +
                  '<strong>' + esc(b.stageLabel) + ' (' + esc(b.calls) + 'x)' + (b.isEstimated ? ' · estimado' : '') + '</strong>' +
                  '<span>' + esc(b.toolLabel) + ' • ' + esc(b.model) + ' — ' + esc(fmtBrl(b.costUsd, rate)) + ' (' + esc(fmtUsd(b.costUsd)) + ')</span>' +
                '</div>'
              ).join('') + '</div>'
            : '<div style="color:var(--muted);font-size:0.8rem;">Sem eventos de custo detalhados para esta execução.</div>';

          const errHtml = v.lastError
            ? '<div class="err-box">Último erro: ' + esc(v.lastError) + '</div>'
            : '';

          html.push(
            '<tr class="detail-row"><td colspan="8">' + chips + errHtml + '</td></tr>'
          );
        }
      }
      tbody.innerHTML = html.join('');
    }

    function renderAll() {
      const data = state.data;
      if (!data) return;

      const schedEl = document.getElementById('badge-scheduler');
      schedEl.textContent = 'Agendador: ' + (data.scheduler.paused ? 'Pausado' : 'Ativo');
      schedEl.className = 'pill ' + (data.scheduler.paused ? 'warn' : 'ok');

      document.getElementById('badge-fx').textContent =
        'USD/BRL: R$ ' + Number(data.pricing.usdToBrl).toFixed(4).replace('.', ',') + ' (' + data.pricing.fxSource + ')';

      const clipUsd = data.pricing.activeFalClipUsd != null ? data.pricing.activeFalClipUsd : data.pricing.activeFalClip5sUsd;
      const clipDur = data.pricing.activeFalDurationSec != null ? data.pricing.activeFalDurationSec : 5;
      const clipResPart = data.pricing.activeFalResolution ? data.pricing.activeFalResolution + ' • ' : '';
      const clipMaxPart = data.pricing.maxHybridAiScenes != null ? ' • máx ' + data.pricing.maxHybridAiScenes + '/vídeo' : '';
      document.getElementById('badge-fal').textContent =
        'Vídeo IA: ' + data.pricing.activeFalModel + ' (' + clipResPart + clipDur + 's' + clipMaxPart + ' • ~' + fmtBrl(clipUsd, data.pricing.usdToBrl) + ' / ' + fmtUsd(clipUsd) + ')';

      document.getElementById('subtitle').textContent =
        'Horários: ' + data.scheduler.cronSchedules.join(', ') + ' (' + data.scheduler.timezone + ') • Preços atualizados em ' + fmtDateShort(data.pricing.updatedAt);

      renderKpis(data);
      renderDailyChart(data);
      renderCategoryTable(data);
      renderBars('stage-bars', data.byStage, data.pricing.usdToBrl, false);
      renderBars('tool-bars', data.byTool, data.pricing.usdToBrl, true);
      renderVideosTable(data);
    }

    let activeLoadController = null;
    let loadSeq = 0;

    async function loadDashboard() {
      if (activeLoadController) {
        activeLoadController.abort();
      }
      const controller = new AbortController();
      activeLoadController = controller;
      const mySeq = ++loadSeq;

      const params = new URLSearchParams();
      params.set('days', state.days);
      if (state.category) params.set('category', state.category);
      if (state.status) params.set('status', state.status);

      const res = await fetch('/api/dashboard?' + params.toString(), {
        cache: 'no-store',
        signal: controller.signal,
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const payload = await res.json();
      if (mySeq !== loadSeq) return;
      state.data = payload;
      renderAll();
    }

    function reportLoadError(err) {
      if (err && err.name === 'AbortError') return;
      document.getElementById('subtitle').textContent =
        'Erro ao carregar dados: ' + (err && err.message ? err.message : String(err));
    }

    document.getElementById('period-tabs').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-days]');
      if (!btn) return;
      state.days = btn.dataset.days;
      document.querySelectorAll('#period-tabs button').forEach(b => b.classList.toggle('active', b === btn));
      loadDashboard().catch(reportLoadError);
    });

    document.getElementById('filter-category').addEventListener('change', (e) => {
      state.category = e.target.value;
      loadDashboard().catch(reportLoadError);
    });

    document.getElementById('filter-status').addEventListener('change', (e) => {
      state.status = e.target.value;
      loadDashboard().catch(reportLoadError);
    });

    document.getElementById('btn-refresh').addEventListener('click', () => {
      loadDashboard().catch(reportLoadError);
    });

    document.getElementById('btn-sync-yt').addEventListener('click', async () => {
      const btn = document.getElementById('btn-sync-yt');
      const bannerEl = document.getElementById('yt-banner');
      btn.disabled = true;
      btn.textContent = '⏳ Sincronizando...';
      try {
        const res = await fetch('/api/dashboard/sync-youtube', { method: 'POST', cache: 'no-store' });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        await loadDashboard();
      } catch (err) {
        bannerEl.style.display = 'block';
        bannerEl.innerHTML = '<strong>YouTube Views:</strong> Erro ao sincronizar (' + esc(err && err.message ? err.message : String(err)) + ').';
      } finally {
        btn.disabled = false;
        btn.textContent = '↻ Sync YouTube';
      }
    });

    document.getElementById('video-search').addEventListener('input', (e) => {
      state.search = e.target.value;
      renderVideosTable(state.data || { videos: [], pricing: { usdToBrl: 5.65 } });
    });

    function toggleVideoRow(row) {
      const id = row.dataset.id;
      if (state.expanded.has(id)) state.expanded.delete(id);
      else state.expanded.add(id);
      renderVideosTable(state.data);
    }

    document.getElementById('videos-tbody').addEventListener('click', (e) => {
      const row = e.target.closest('tr.video-row');
      if (!row) return;
      toggleVideoRow(row);
    });

    document.getElementById('videos-tbody').addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const row = e.target.closest('tr.video-row');
      if (!row) return;
      e.preventDefault();
      toggleVideoRow(row);
    });

    loadDashboard().catch(reportLoadError);
  </script>
</body>
</html>`;
}
