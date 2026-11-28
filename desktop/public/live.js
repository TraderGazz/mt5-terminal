// Слой подключения реальных данных поверх присланного прототипа. Намеренно
// не трогает app.js/header.js/sidebar.js/native.js/interaction.js — только
// добавляется ПОСЛЕДНИМ скриптом и использует тот же приём "обёртки поверх
// предыдущего слоя" (const prev=fn; fn=function(){prev(); ...}), что и сами
// эти файлы между собой (см. README проекта). Так проще принимать будущие
// обновления дизайна от заказчика без конфликтов.
//
// Контракт с бэкендом — тот же, что у мобильной версии и у прежнего
// React-черновика desktop/ (api/http.ts, auth.ts, ws.ts, rest.ts) — здесь
// просто переписан на обычный JS без сборки.
(() => {
  const API_URL = '/api';
  const TOKEN_KEY = 'mt5pc-token';
  const SUPPORTED_TF = ['M1', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1', 'W1', 'MN'];
  // Та же фиксированная дата, что и период «Год» в мобильной версии
  // (historyFilter.ts YEAR_PERIOD_START) — не «365 дней назад», а начало
  // счёта; серверное понятие periodов=year считает иначе (скользящий год),
  // поэтому передаём дату явно, а не слово 'year'.
  const YEAR_PERIOD_START = new Date(2025, 1, 1).toISOString();

  const getToken = () => { try { return localStorage.getItem(TOKEN_KEY); } catch { return null; } };
  const clearToken = () => {
    try { localStorage.removeItem(TOKEN_KEY); localStorage.removeItem('mt5pc-user'); } catch { /* */ }
  };
  const logout = () => { clearToken(); location.reload(); };

  async function api(path, opts = {}) {
    const url = new URL(`${API_URL}${path}`, location.origin);
    for (const [k, v] of Object.entries(opts.query || {})) if (v !== undefined && v !== '') url.searchParams.set(k, String(v));
    const headers = {};
    const token = getToken();
    if (token) headers.Authorization = `Bearer ${token}`;
    let body;
    if (opts.body !== undefined) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(opts.body); }
    const res = await fetch(url, { method: opts.method || 'GET', headers, body });
    if (res.status === 401) { clearToken(); throw new Error('Не авторизован'); }
    const text = await res.text();
    const data = text ? JSON.parse(text) : null;
    if (!res.ok) throw new Error((data && data.error) || `Ошибка ${res.status}`);
    return data;
  }

  // Реальная торговля (Buy/Sell/закрытие/SL-TP) доступна только роли admin —
  // то же ограничение, что и в мобильной версии (Trade.tsx: canTrade =
  // role==='admin'). У логина заказчика роль другая, и его MT5-счёт сам по
  // себе Read Only — торговать физически не может, даже если бы кнопки
  // работали.
  function canTrade() {
    try {
      const user = JSON.parse(localStorage.getItem('mt5pc-user') || 'null');
      return user?.role === 'admin';
    } catch { return false; }
  }

  // --- WS-клиент: тот же протокол, что в client/desktop api/ws.ts ---------
  class WsClient {
    constructor() {
      this.ws = null;
      this.handlers = new Map();
      this.channels = new Set();
      this.timer = null;
      this.delay = 1000;
    }
    connect() {
      if (this.ws) return;
      const token = getToken();
      if (!token) return;
      const proto = location.protocol === 'https:' ? 'wss' : 'ws';
      let ws;
      try { ws = new WebSocket(`${proto}://${location.host}/ws?token=${encodeURIComponent(token)}&surface=pc`); }
      catch { this.retry(); return; }
      this.ws = ws;
      ws.onopen = () => { this.delay = 1000; if (this.channels.size) this.send({ op: 'subscribe', channels: [...this.channels] }); };
      ws.onmessage = (e) => {
        let m; try { m = JSON.parse(e.data); } catch { return; }
        if (!m.channel) return;
        (this.handlers.get(m.channel) || []).forEach((h) => h(m.data));
      };
      ws.onclose = () => { this.ws = null; this.retry(); };
      ws.onerror = () => { try { ws.close(); } catch { /* */ } };
    }
    retry() {
      if (this.timer) return;
      this.timer = setTimeout(() => { this.timer = null; this.delay = Math.min(this.delay * 1.6, 15000); this.connect(); }, this.delay);
    }
    send(o) { if (this.ws && this.ws.readyState === WebSocket.OPEN) { try { this.ws.send(JSON.stringify(o)); } catch { /* */ } } }
    on(channel, h) {
      let set = this.handlers.get(channel);
      if (!set) { set = new Set(); this.handlers.set(channel, set); }
      set.add(h);
      if (!this.channels.has(channel)) { this.channels.add(channel); this.connect(); this.send({ op: 'subscribe', channels: [channel] }); }
      return () => { set.delete(h); };
    }
  }
  const ws = new WsClient();

  // --- Выход: добавляем явную кнопку в заголовок окна (не трогаем чужую
  // разметку window-controls, просто вставляем перед ней) ------------------
  function mountLogout() {
    const controls = document.querySelector('.window-controls');
    if (!controls) return;
    let btn = controls.querySelector('.live-logout');
    if (!btn) {
      btn = document.createElement('button');
      btn.className = 'live-logout';
      btn.style.cssText = 'font-size:12px;padding:0 10px;';
      controls.prepend(btn);
    }
    const logged = !!getToken();
    btn.textContent = logged ? 'Выйти' : 'Войти';
    btn.title = logged ? 'Выйти из терминала' : 'Войти в торговый счёт';
    btn.onclick = logged ? logout : openAccountDialog;
  }

  // --- Реквизиты счёта: патчим заголовок окна и Навигатор после того, как
  // прототип отрисует свои хардкодные значения ------------------------------
  let accountInfo = null;
  function patchCaption() {
    if (!accountInfo) return;
    const caption = `${accountInfo.login} - ${accountInfo.server} - Hedge - ${accountInfo.company}`;
    document.title = caption;
    const el = document.getElementById('windowCaption');
    if (el) el.textContent = caption;
  }
  function patchNavigator() {
    if (!getToken()) {
      document.querySelectorAll('.tree-account').forEach((b) => b.closest('.tree-branch')?.remove());
      return;
    }
    if (!accountInfo) return;
    const btn = document.querySelector('.tree-account');
    if (!btn) return;
    const label = `${accountInfo.login}: ${accountInfo.holder}`;
    btn.title = label;
    const span = btn.querySelector('span');
    if (span) span.textContent = label;
    // Название сервера-ветки в Навигаторе было захардкожено в прототипе
    // ("AlfaForexRU-Real") — подставляем реальное (заказчик: "Брендинг").
    const serverBranch = btn.closest('.tree-branch');
    const serverLabel = serverBranch?.querySelector(':scope > summary > span');
    if (serverLabel && accountInfo.server) serverLabel.textContent = accountInfo.server;
  }
  if (typeof renderNavigator === 'function') {
    const prevRenderNavigator = renderNavigator;
    renderNavigator = function (...args) { prevRenderNavigator(...args); patchNavigator(); };
  }
  if (typeof switchSymbol === 'function') {
    const prevSwitchSymbol = switchSymbol;
    switchSymbol = function (...args) { prevSwitchSymbol(...args); patchCaption(); };
  }
  if (typeof action === 'function') {
    const prevAction = action;
    action = function (cmd, e) {
      prevAction(cmd, e);
      patchCaption();
      if (typeof cmd === 'string' && cmd.startsWith('tf:')) {
        const tf = cmd.slice(3);
        if (SUPPORTED_TF.includes(tf)) loadCandles(tf);
      }
    };
  }

  function loadAccount() {
    api('/account')
      .then((r) => { accountInfo = r.account; patchCaption(); patchNavigator(); patchTotals(); })
      .catch(() => {});
  }

  // --- Позиции -------------------------------------------------------------
  // Торговля: новые позиции сверху, самые старые внизу.
  const sortNewestFirst = (arr) => arr.sort((a, b) => (b.time ?? 0) - (a.time ?? 0));

  function mapPosition(p) {
    return {
      id: p.id,
      symbol: p.symbol,
      time: p.openTime ? new Date(p.openTime).getTime() : Date.now(),
      type: p.type,
      volume: p.volume,
      open: p.openPrice,
      sl: p.stopLoss || 0,
      tp: p.takeProfit || 0,
      swap: p.swap || 0,
      profit: p.profit,
      current: p.serverValued ? p.currentPrice : undefined,
    };
  }
  function loadPositions() {
    api('/positions')
      .then((r) => terminalAPI.setPositions(sortNewestFirst((r.positions || []).map(p=>mapPosition({...p,serverValued:String(r.source?.mode||'').startsWith('transfer-')})))))
      .catch(() => {});
  }

  // --- История ---------------------------------------------------------------
  function mapHistoryRow(r) {
    return {
      id: r.ticket,
      symbol: r.symbol,
      time: r.openTime ? new Date(r.openTime).getTime() : null,
      type: r.type || r.dealType,
      volume: r.volume,
      open: r.openPrice,
      sl: r.stopLoss || 0,
      tp: r.takeProfit || 0,
      close: r.closePrice,
      closed: r.closeTime ? new Date(r.closeTime).getTime() : null,
      profit: r.profit,
      swap: r.swap || 0,
    };
  }
  function loadHistory() {
    // period:'all' тянет ВСЮ историю (на реальном счёте — тысячи сделок) —
    // та же причина, из-за которой тормозила История в мобильной версии.
    // Показываем только последние 2000 закрытых сделок (как и в мобильной) —
    // таблица прототипа рисует весь список разом, без подгрузки порциями.
    api('/history', { query: { tab: 'positions', from: YEAR_PERIOD_START, sort: 'default' } })
      .then((r) => {
        const rows = (r.rows || [])
          .map(mapHistoryRow)
          .sort((a, b) => (a.closed ?? a.time ?? 0) - (b.closed ?? b.time ?? 0))
          .slice(-2000);
        terminalAPI.setHistory(rows);
      })
      .catch(() => {});
  }

  // --- Итоговая строка под таблицей (Торговля/История) — у прототипа она
  // декоративная (локальный sim.balance/"Пополнение: 100 000.00"), подменяем
  // на реальные цифры: те же, что заказчик видит на сайте (мобильная
  // версия) — официальная выписка + ручные записи, без мусора от EA.
  let historyTotals = null;
  function loadHistoryTotals() {
    api('/history/totals', { query: { from: YEAR_PERIOD_START } })
      .then((r) => { historyTotals = r.totals; patchTotals(); })
      .catch(() => {});
  }
  function patchTotals() {
    const el = document.getElementById('totals');
    if (!el) return;
    if (!getToken()) {
      el.innerHTML = state.tab === 'history'
        ? '•　Прибыль: 0.00　Кредит: 0.00　Пополнение: 0.00　Снятие: 0.00　Баланс: 0.00<span>0.00</span>'
        : '•　Баланс: 0.00　Средства: 0.00　Свободная маржа: 0.00　Маржа: 0.00　Уровень маржи: —<span>0.00</span>';
      return;
    }
    if (state.tab === 'history' && historyTotals) {
      el.innerHTML = `•　Прибыль: ${fmt(historyTotals.profit)}　Кредит: 0.00　Пополнение: ${fmt(historyTotals.deposit)}　Снятие: ${fmt(historyTotals.withdrawal)}　Баланс: ${fmt(historyTotals.balance)}<span>${fmt(historyTotals.profit)}</span>`;
    } else if (state.tab !== 'history' && accountInfo && typeof accountInfo.balance === 'number') {
      const currency = accountInfo.currency || 'EUR';
      // Прибыль внизу — сумма по строкам таблицы (как у заказчика в MT5), а не общий показатель моста.
      const floating = accountInfo.equity - accountInfo.balance;
      const level = typeof accountInfo.marginLevel === 'number' ? `${fmt(accountInfo.marginLevel)}%` : '—';
      el.innerHTML = `•　Баланс: ${fmt(accountInfo.balance)} ${currency}　Средства: ${fmt(accountInfo.equity)}　Свободная маржа: ${fmt(accountInfo.freeMargin)}　Маржа: ${fmt(accountInfo.margin)}　Уровень маржи: ${level}<span>${fmt(floating)}</span>`;
    }
  }
  // Новые позиции — внизу списка: при входе на вкладку и при первой загрузке
  // строк прокручиваем таблицу к низу, чтобы сразу были видны самые свежие.
  let lastTab = null;
  let lastRowCount = 0;
  let historySortSet = false;
  if (typeof table === 'function') {
    const prevTable = table;
    table = function (...args) {
      // По умолчанию история отсортирована по времени (колонка «Время», по возрастанию), как в оригинале.
      if (!historySortSet && state.tab === 'history') {
        historySortSet = true;
        if (!state.sort) state.sort = { index: 7, dir: 1 };
      }
      prevTable(...args);
      patchTotals();
      const sc = document.getElementById('tableScroll');
      const rowCount = document.querySelectorAll('#tableScroll tbody tr').length;
      if (sc && (state.tab !== lastTab || (lastRowCount === 0 && rowCount > 0))) {
        const toBottom = () => { sc.scrollTop = sc.scrollHeight; };
        toBottom();
        setTimeout(toBottom, 300);
        setTimeout(toBottom, 1000);
      }
      lastTab = state.tab;
      lastRowCount = rowCount;
    };
  }

  // --- Свечи -----------------------------------------------------------------
  let candleUnsub = null;
  let candleRequest = 0;
  function candleStatus(message, retry) {
    let panel = document.getElementById('candleStatus');
    if (!panel) {
      panel = document.createElement('div');
      panel.id = 'candleStatus';
      panel.style.cssText = 'position:absolute;inset:0;z-index:20;background:rgba(255,255,255,.96);display:flex;align-items:center;justify-content:center;gap:12px;font:13px Tahoma;color:#333';
      document.getElementById('chart').append(panel);
    }
    panel.replaceChildren();
    panel.style.display = message ? 'flex' : 'none';
    if (!message) return;
    panel.append(document.createTextNode(message));
    if (retry) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = 'Повторить';
      button.onclick = retry;
      panel.append(button);
    }
  }
  let candleHistory = null;
  function historyNotice(message, retry) {
    let panel = document.getElementById('candleHistoryStatus');
    if (!panel) {
      panel = document.createElement('div');
      panel.id = 'candleHistoryStatus';
      panel.style.cssText = 'position:absolute;left:12px;bottom:28px;z-index:21;background:#fff;padding:6px;font:12px Tahoma;color:#333';
      document.getElementById('chart').append(panel);
    }
    panel.replaceChildren();
    panel.style.display = message ? 'block' : 'none';
    if (!message) return;
    panel.append(document.createTextNode(message));
    if (retry) {
      const button = document.createElement('button');
      button.textContent = 'Повторить';
      button.onclick = retry;
      panel.append(button);
    }
  }
  const chartBars = rows => rows.map(c => ({ t: c.time * 1000, o: c.open, h: c.high, l: c.low, c: c.close }));
  function mergeCandleHistory(history, incoming, overwrite = true) {
    const byTime = new Map(history.data.map(b => [b.t, b]));
    for (const bar of incoming) if (overwrite || !byTime.has(bar.t)) byTime.set(bar.t, bar);
    history.data = [...byTime.values()].sort((a, b) => a.t - b.t);
  }
  function showCandleHistory(history) {
    // Keep the viewport on the same bars while new live bars arrive.
    const previousLast = history.displayedLast;
    if (state.offset > 0 && previousLast != null) {
      state.offset += history.data.filter(b => b.t > previousLast).length;
    }
    history.displayedLast = history.data.at(-1)?.t;
    terminalAPI.setBars(history.data);
  }
  async function loadOlderCandles(history) {
    if (history !== candleHistory || history.loading || history.exhausted || history.error || !history.ready) return;
    history.loading = true;
    historyNotice('Загрузка ранней истории…');
    const oldest = history.data[0].t;
    try {
      const r = await api('/candles', { query: {
        symbol: history.symbol, timeframe: history.apiTf, count: 1000,
        to: new Date(oldest - 1).toISOString(),
      } });
      if (history !== candleHistory) return;
      const older = chartBars(r.bars || []).filter(b => b.t < oldest);
      if (!older.length) {
        history.exhausted = true;
        historyNotice('Более ранняя история у брокера не получена', () => {
          history.exhausted = false;
          loadOlderCandles(history);
        });
        return;
      }
      // A historical response must not overwrite a newer WebSocket candle.
      mergeCandleHistory(history, older, false);
      showCandleHistory(history);
      historyNotice('');
    } catch (error) {
      if (history !== candleHistory) return;
      history.error = true;
      console.error('[candles history]', history.apiTf, error);
      historyNotice('Не удалось загрузить раннюю историю', () => {
        history.error = false;
        loadOlderCandles(history);
      });
    } finally {
      history.loading = false;
    }
  }
  const beforeHistoryDraw = draw;
  draw = function (...args) {
    beforeHistoryDraw(...args);
    if (view && view.begin < 60 && candleHistory?.ready) loadOlderCandles(candleHistory);
  };
  function loadCandles(tf) {
    const request = ++candleRequest;
    const history = candleHistory = {
      symbol: state.symbol, apiTf: tf === 'MN' ? 'MN1' : tf,
      data: [], loading: false, exhausted: false, error: false, ready: false,
    };
    state.offset = 0;
    historyNotice('');
    candleStatus('Загрузка графика…');
    if (candleUnsub) { candleUnsub(); candleUnsub = null; }
    api('/candles', { query: { symbol: history.symbol, timeframe: history.apiTf, count: tf === 'M1' ? 1000 : 360 } })
      .then((r) => {
        if (request !== candleRequest) return;
        if (!r.bars || !r.bars.length) throw new Error('Empty candle history');
        // Live updates received during this request take precedence.
        mergeCandleHistory(history, chartBars(r.bars), false);
        candleStatus('');
        showCandleHistory(history);
        if(r.quote&&history.symbol===state.symbol)terminalAPI.setQuote(r.quote.bid,r.quote.ask);
        history.ready = true;
      })
      .catch((error) => {
        if (request !== candleRequest) return;
        console.error('[candles]', history.apiTf, error);
        candleStatus('Не удалось загрузить график ' + tf, () => loadCandles(tf));
      });
    candleUnsub = ws.on(`candle:${history.apiTf}`, (d) => {
      if (request !== candleRequest || (d?.symbol && d.symbol !== history.symbol)) return;
      if (!d?.bars?.length) return;
      mergeCandleHistory(history, chartBars(d.bars));
      if (history.ready) showCandleHistory(history);
    });
  }

  // Служебная строка прототипа «Пополнение 100 000» (deposit) — не реальные данные, убираем.
  if (typeof visibleRows === 'function') {
    const prevVisibleRows = visibleRows;
    visibleRows = function (...args) { return prevVisibleRows(...args).filter((p) => p !== deposit); };
  }

  // Линии на графике (координаты — время и цена, переживут смену ТФ и
  // перезагрузку) — сохраняем в localStorage по символу, как объекты в MT5.
  const linesKey = () => `mt5-lines-${state.symbol}`;
  function saveLines() {
    try { localStorage.setItem(linesKey(), JSON.stringify(state.lines)); } catch { /* */ }
  }
  function loadLines() {
    try {
      const saved = JSON.parse(localStorage.getItem(linesKey()) || '[]');
      if (Array.isArray(saved)) state.lines.splice(0, state.lines.length, ...saved);
    } catch { /* */ }
  }
  // Фракталы Вильямса и Ишимоку — всегда на графике, как в оригинальном MT5.
  const INDICATORS_KEY = 'mt5-indicators';
  const indFlags = () => {
    try { return { fractals: true, ichimoku: true, ...JSON.parse(localStorage.getItem(INDICATORS_KEY) || '{}') }; }
    catch { return { fractals: true, ichimoku: true }; }
  };
  function openIndicatorsDialog() {
    const f = indFlags();
    modal('Индикаторы', `
      <div style="font:12px Tahoma,Arial,sans-serif;color:#000;min-width:260px">
        <p><label><input type="checkbox" data-ind="fractals" ${f.fractals ? 'checked' : ''}> Fractals</label></p>
        <p><label><input type="checkbox" data-ind="ichimoku" ${f.ichimoku ? 'checked' : ''}> Ichimoku Kinko Hyo</label></p>
      </div>`);
  }
  document.addEventListener('change', (e) => {
    const key = e.target.dataset && e.target.dataset.ind;
    if (!key) return;
    localStorage.setItem(INDICATORS_KEY, JSON.stringify({ ...indFlags(), [key]: e.target.checked }));
    draw();
  });

  function drawIndicators(f) {
    if (!view || bars.length < 60) return;
    const { begin, end, pw, ph } = view;
    const X = (g) => view.x(g - begin);
    const Y = (p) => view.y(p);
    const hiR = (a, b) => { let m = -Infinity; for (let i = Math.max(0, a); i <= Math.min(bars.length - 1, b); i++) m = Math.max(m, bars[i].h); return m; };
    const loR = (a, b) => { let m = Infinity; for (let i = Math.max(0, a); i <= Math.min(bars.length - 1, b); i++) m = Math.min(m, bars[i].l); return m; };
    const n = bars.length;
    const tenkan = (p) => (hiR(p - 8, p) + loR(p - 8, p)) / 2;
    const kijun = (p) => (hiR(p - 25, p) + loR(p - 25, p)) / 2;
    const spanB = (p) => (hiR(p - 51, p) + loR(p - 51, p)) / 2;

    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, pw, ph);
    ctx.clip();

    if (f.fractals) {
    // Фракталы: 5 свечей, максимум (или минимум) выше/ниже двух соседей с каждой стороны.
    ctx.fillStyle = '#2b6cb0';
    for (let k = Math.max(2, begin); k < Math.min(n - 2, end); k++) {
      const b = bars[k];
      const up = bars[k - 2].h < b.h && bars[k - 1].h < b.h && bars[k + 1].h < b.h && bars[k + 2].h < b.h;
      const dn = bars[k - 2].l > b.l && bars[k - 1].l > b.l && bars[k + 1].l > b.l && bars[k + 2].l > b.l;
      if (up) { ctx.beginPath(); ctx.moveTo(X(k), Y(b.h) - 9); ctx.lineTo(X(k) - 4, Y(b.h) - 3); ctx.lineTo(X(k) + 4, Y(b.h) - 3); ctx.fill(); }
      if (dn) { ctx.beginPath(); ctx.moveTo(X(k), Y(b.l) + 9); ctx.lineTo(X(k) - 4, Y(b.l) + 3); ctx.lineTo(X(k) + 4, Y(b.l) + 3); ctx.fill(); }
    }

    }
    if (f.ichimoku) {
    // Ишимоку: Тенкан (9), Кийджун (26), Senkou A/B (52, сдвиг +26), Чикоу (сдвиг −26).
    const from = Math.max(begin, 52), to = Math.min(end, n);
    // Облако проецируется на 26 баров вперёд, но свечей дальше последней
    // загруженной у нас нет — проекцию обрезаем реальным концом данных,
    // иначе обращение к несуществующим барам портило отрисовку.
    const cloudTo = Math.min(to + 26, n);
    const line = (color, fn, upTo = to) => {
      ctx.strokeStyle = color; ctx.lineWidth = 1; ctx.beginPath();
      let started = false;
      for (let g = from; g < upTo; g++) {
        const v = fn(g);
        if (v == null) { started = false; continue; }
        if (!started) { ctx.moveTo(X(g), Y(v)); started = true; } else ctx.lineTo(X(g), Y(v));
      }
      ctx.stroke();
    };
    line('#e53935', (g) => tenkan(g));
    line('#1e88e5', (g) => kijun(g));
    line('#43a047', (g) => (g + 26 < n ? bars[g + 26].c : null));
    // Облако: между Senkou A (тенкан+кийджун)/2 и Senkou B, сдвинутыми на +26 вперёд.
    const sA = (g) => { const p = g - 26; return p >= 52 && p < n ? (tenkan(p) + kijun(p)) / 2 : null; };
    const sB = (g) => { const p = g - 26; return p >= 52 && p < n ? spanB(p) : null; };
    ctx.fillStyle = 'rgba(67,160,71,0.12)';
    ctx.beginPath();
    let open = false;
    for (let g = from; g < cloudTo; g++) {
      const a = sA(g), bb = sB(g);
      if (a == null || bb == null) { open = false; continue; }
      if (!open) { ctx.moveTo(X(g), Y(a)); open = true; } else ctx.lineTo(X(g), Y(a));
    }
    for (let g = cloudTo - 1; g >= from; g--) {
      const bb = sB(g);
      if (bb != null) ctx.lineTo(X(g), Y(bb));
    }
    ctx.closePath();
    ctx.fill();
    line('#f9a825', (g) => sA(g), cloudTo);
    line('#8e24aa', (g) => sB(g), cloudTo);
    }
    ctx.restore();
  }

  let saveTimer = null;
  if (typeof draw === 'function') {
    const prevDraw = draw;
    draw = function (...args) {
      prevDraw(...args);
      try { const f = indFlags(); if (f.fractals || f.ichimoku) drawIndicators(f); } catch { /* индикатор не должен ломать график */ }
      clearTimeout(saveTimer);
      saveTimer = setTimeout(saveLines, 300);
    };
  }

  // Название сервера на экране входа (до авторизации — токена ещё нет,
  // обычный /api/account не подходит, см. account.js public-branding).
  // Заявка заказчика: "Брендинг" — захардкоженный "AlfaForexRU-Real" не
  // обновлялся при смене брокера.
  let publicBranding = null;
  function loadPublicBranding() {
    return api('/account/public-branding').then((r) => { publicBranding = r; }).catch(() => {});
  }

  // Окно счёта по клику на счёт в Навигаторе: без входа — форма логина
  // (сервер подставлен), после входа — реквизиты и статус подключения.
  function showLoginForm() {
    const serverName = publicBranding?.server || 'AlfaForexRU-Real';
    modal('Подключение', `
      <div style="font:12px Tahoma,Arial,sans-serif;width:380px;color:#000">
        <div style="display:flex;gap:12px;align-items:center;margin-bottom:14px">
          <img src="mt5-logo.png" alt="" style="width:40px;height:40px">
          <div>Авторизация позволяет получить доступ к торговому счету.</div>
        </div>
        <table style="width:100%;font:12px Tahoma,Arial,sans-serif;border-collapse:collapse">
          <tr><td style="width:70px;padding:3px 0">Логин:</td><td><input id="mt5Login" autocomplete="username" style="width:100%;box-sizing:border-box;height:22px"></td></tr>
          <tr><td style="padding:3px 0">Пароль:</td><td><input id="mt5Pass" type="password" autocomplete="current-password" style="width:100%;box-sizing:border-box;height:22px"></td></tr>
          <tr><td></td><td style="padding:4px 0"><label><input type="checkbox"> Сохранить пароль</label></td></tr>
          <tr><td style="padding:3px 0">Сервер:</td><td><input value="${serverName}" disabled style="width:100%;box-sizing:border-box;height:22px"></td></tr>
        </table>
        <p id="mt5LoginErr" style="color:#c00;min-height:16px;margin:6px 0"></p>
        <div style="text-align:right;margin-top:8px">
          <button type="button" id="mt5LoginBtn" style="min-width:80px;height:24px">ОК</button>
          <button value="cancel" style="min-width:80px;height:24px;margin-left:6px">Отмена</button>
        </div>
      </div>`);
  }
  async function doLogin() {
    const login = document.getElementById('mt5Login')?.value.trim() || '';
    const password = document.getElementById('mt5Pass')?.value || '';
    const err = document.getElementById('mt5LoginErr');
    if (err) err.textContent = '';
    try {
      const res = await fetch(`${API_URL}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ login, password }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.token) throw new Error(data?.error || 'Неверный логин или пароль');
      localStorage.setItem(TOKEN_KEY, data.token);
      localStorage.setItem('mt5pc-user', JSON.stringify(data.user));
      location.reload();
    } catch (e) {
      if (err) err.textContent = e.message || 'Нет связи с сервером';
    }
  }
  document.addEventListener('click', (e) => { if (e.target.id === 'mt5LoginBtn') doLogin(); });

  // Реквизиты счёта (как в оригинальном MT5 при клике на счёт, когда уже
  // авторизован) — Email/Телефон у нас нигде не хранятся, оставляем пустыми,
  // как и в реальном кабинете заказчика (поля там тоже пустые).
  function showAccountInfo() {
    const a = accountInfo || {};
    const esc = (s) => String(s ?? '').replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]));
    // Как и в мобильной версии (data/account.ts): «Подключен» в БД почти
    // всегда пусто (брокер не присылает), поэтому подставляем тот же текст,
    // что мобильная берёт из мок-константы по умолчанию.
    const accessServer = a.accessServer || 'RFD Access Server 1';
    const font = 'font:13px Segoe UI,Tahoma,Arial,sans-serif';
    const row = (label, value, opts = {}) => `
      <div style="display:flex;justify-content:space-between;align-items:center;padding:11px 0;border-bottom:1px solid #e4e4e4">
        <span style="color:#1a1a1a">${label}</span>
        <span style="color:#1a1a1a">${esc(value)}${opts.chevron ? ' <span style=\'color:#8a8a8a\'>&rsaquo;</span>' : ''}</span>
      </div>`;
    modal('Счет', `
      <div style="${font};width:360px;color:#000;background:#fff">
        <div style="text-align:center;padding:4px 0 16px">
          <img src="account-icon.png" alt="" style="width:56px;height:56px;border-radius:12px;margin-bottom:10px">
          <div style="font-size:15px;font-weight:600">${esc(a.holder)}</div>
          <div style="color:#8a8a8a;margin-top:2px">${esc(a.login)} - ${esc(a.server)}</div>
          ${typeof a.balance === 'number' ? `<div style="color:#8a8a8a;margin-top:1px">${fmt(a.balance)} ${esc(a.currency || 'RUB')}</div>` : ''}
          <div style="margin-top:10px;display:flex;gap:6px;justify-content:center"><span style="border:1px solid #2e9e4f;color:#2e9e4f;border-radius:12px;padding:3px 0;width:64px;text-align:center;font-size:12px">Real</span><span style="border:1px solid #b0b0b0;color:#8a8a8a;border-radius:12px;padding:3px 0;width:64px;text-align:center;font-size:12px">Hedge</span></div>
        </div>
        <div>
          ${row('Компания', a.company, { chevron: true })}
          ${row('Имя', a.holder)}
          ${row('Email', '')}
          ${row('Телефон', '')}
          ${row('Логин', a.login)}
          ${row('Сервер', a.server)}
          ${row('Подключено', accessServer)}
        </div>
        <div style="padding:14px 0 4px">
          <a href="#" id="mt5OtherDevice" style="display:block;padding:7px 0;color:#1a73e8;text-decoration:none">Подключить на другом устройстве &rsaquo;</a>
          <a href="#" id="mt5DeleteAcc" style="display:block;padding:7px 0;color:#d93025;text-decoration:none">Удалить счет &rsaquo;</a>
        </div>
      </div>`);
  }

  function openAccountDialog() {
    if (getToken()) showAccountInfo();
    else showLoginForm();
  }

  // Правый клик по уже нарисованной линии — «Удалить»/«Свойства» вместо
  // общего меню графика (в оригинале так и работает удаление объектов).
  function hitLine(x, y) {
    if (typeof state === 'undefined' || typeof point !== 'function') return -1;
    return state.lines.findIndex((l) => {
      const a = point(l.t1, l.p1);
      const b = point(l.t2, l.p2);
      if (l.type === 'horizontal') return Math.abs(y - a.y) < 6;
      if (l.type === 'vertical') return Math.abs(x - a.x) < 6;
      if (l.type === 'fibonacci') {
        const left = Math.min(a.x, b.x) - 6;
        const right = typeof view !== 'undefined' && view ? view.pw : Math.max(a.x, b.x);
        return x >= left && x <= right && [0, .236, .382, .5, .618, 1, 1.618, 2.618, 4.236].some((r) => Math.abs(y - (a.y + (b.y - a.y) * r)) < 6);
      }
      const dist = Math.abs((b.y - a.y) * x - (b.x - a.x) * y + b.x * a.y - b.y * a.x) / Math.max(1, Math.hypot(b.y - a.y, b.x - a.x));
      const extended = l.type === 'trend' && l.ray && typeof view !== 'undefined' && view;
      const xMin = extended ? 0 : Math.min(a.x, b.x) - 6;
      const xMax = extended ? view.pw : Math.max(a.x, b.x) + 6;
      return dist < 6 && x >= xMin && x <= xMax;
    });
  }
  if (typeof canvas !== 'undefined') {
    const prevContextMenu = canvas.oncontextmenu;
    canvas.oncontextmenu = (e) => {
      const r = canvas.getBoundingClientRect();
      const hit = hitLine(e.clientX - r.left, e.clientY - r.top);
      if (hit >= 0) {
        e.preventDefault();
        state.selectedLine = hit;
        draw();
        popup([['Свойства', 'edit-line'], ['Удалить', 'delete-line']], e.clientX, e.clientY);
        return;
      }
      if (prevContextMenu) prevContextMenu(e);
    };
  }
  // Реальное открытие сделки (Buy/Sell по рынку, с SL/TP) — та же проверка
  // объёма/уровней, что и в прототипе, но вместо локального push в массив —
  // настоящий ордер брокеру. Не-admin получает ту же надпись в #hint, что
  // мобильная показывает вместо кнопки.
  if (typeof trade === 'function') {
    trade = function (type, volume = +document.getElementById('volume').value, sl = 0, tp = 0) {
      const hint = document.getElementById('hint');
      if (!canTrade()) { if (hint) hint.textContent = 'Торговля доступна только администратору'; return false; }
      if (!Number.isFinite(volume) || volume < 0.01 || volume > 100) { if (hint) hint.textContent = 'Допустимый объем: 0.01–100'; return false; }
      const open = type === 'buy' ? state.ask : state.bid;
      if ((sl && (type === 'buy' ? sl >= open : sl <= open)) || (tp && (type === 'buy' ? tp <= open : tp >= open))) {
        if (hint) hint.textContent = 'Проверьте уровни Stop Loss / Take Profit';
        return false;
      }
      if (hint) hint.textContent = 'Отправка ордера...';
      api('/trading/open', { method: 'POST', body: { type, volume, stopLoss: sl || undefined, takeProfit: tp || undefined, clientRequestId:crypto.randomUUID() } })
        .then((r) => {
          if (hint) hint.textContent = `Сделка открыта: тикет #${r.order ?? r.deal ?? '—'}`;
          loadPositions();
          const dialog = document.getElementById('dialog');
          if (dialog?.open) dialog.close();
          state.tab = 'trade';
          location.hash = 'trade';
          table();
        })
        .catch((err) => { if (hint) hint.textContent = err.message || 'Не удалось открыть сделку'; });
      return false; // диалог закроется из .then() после реального подтверждения, не раньше
    };
  }

  // Реальное закрытие позиции — то же самое ограничение по роли.
  if (typeof closePosition === 'function') {
    closePosition = function (id) {
      const hint = document.getElementById('hint');
      if (!canTrade()) { if (hint) hint.textContent = 'Торговля доступна только администратору'; return; }
      api('/trading/close', { method: 'POST', body: { ticket: id } })
        .then(() => { if (hint) hint.textContent = `Позиция #${id} закрыта`; loadPositions(); loadAccount(); loadHistory(); loadHistoryTotals(); })
        .catch((err) => { if (hint) hint.textContent = err.message || 'Не удалось закрыть позицию'; });
    };
  }

  const prevLineAction = action;
  action = function (cmd, e) {
    if (cmd === 'delete-line') {
      if (state.selectedLine >= 0) { state.lines.splice(state.selectedLine, 1); state.selectedLine = -1; draw(); }
      return;
    }
    if (cmd === 'edit-line') {
      if (state.selectedLine >= 0 && typeof editObject === 'function') editObject(state.selectedLine);
      return;
    }
    // Перехватываем «Изменить позицию» ДО прототипа: его версия правит
    // SL/TP только локально в объекте позиции, без реального ордера.
    if (cmd === 'position:modify') {
      const p = (typeof positions !== 'undefined' ? positions : []).find((pp) => pp.id === sim.selected);
      if (!p) { if (typeof audit === 'function') audit('Выберите открытую позицию'); return; }
      modal(`Изменить позицию #${p.id}`, `<label>Stop Loss <input id="modifySL" type="number" min="0" step=".00001" value="${p.sl}"></label><label>Take Profit <input id="modifyTP" type="number" min="0" step=".00001" value="${p.tp}"></label><p id="modifyErr" style="color:#c00;min-height:16px;margin:4px 0"></p><button type="button" id="savePosition">Изменить</button>`);
      document.getElementById('savePosition').onclick = () => {
        const errEl = document.getElementById('modifyErr');
        if (!canTrade()) { if (errEl) errEl.textContent = 'Доступно только администратору'; return; }
        const sl = +document.getElementById('modifySL').value;
        const tp = +document.getElementById('modifyTP').value;
        api(`/trading/position/${p.id}/modify`, { method: 'POST', body: { stopLoss: sl || undefined, takeProfit: tp || undefined } })
          .then(() => { document.getElementById('dialog').close(); loadPositions(); })
          .catch((err) => { if (errEl) errEl.textContent = err.message || 'Не удалось изменить позицию'; });
      };
      return;
    }
    prevLineAction(cmd, e);
  };

  // «Активы» в прототипе был декоративным (демо-баланс 100 000 EUR,
  // фейковая прибыль по demo-котировкам) — заказчик указал на бессмысленные
  // цифры. Подменяем реальными данными счёта после того, как прототип
  // отрисует страницу.
  if (typeof renderTerminalPage === 'function') {
    const prevRenderTerminalPage = renderTerminalPage;
    renderTerminalPage = function () {
      prevRenderTerminalPage();
      if (typeof terminalUI === 'undefined' || terminalUI.active !== 'Активы') return;
      if (!accountInfo || typeof accountInfo.balance !== 'number') return;
      const currency = accountInfo.currency || 'RUB';
      const floating = accountInfo.equity - accountInfo.balance;
      const level = typeof accountInfo.marginLevel === 'number' ? `${fmt(accountInfo.marginLevel)}%` : '—';
      const rows = (typeof positions !== 'undefined' ? positions : [])
        .map((p) => `<div class="terminal-grid-row"><span>${p.symbol}</span><span>${(p.type === 'sell' ? '-' : '') + p.volume}</span><span>${(p.open ?? 0).toFixed(5)}</span><span>${fmt(p.profit ?? 0)}</span></div>`)
        .join('') || '<div class="terminal-empty">Нет открытых позиций</div>';
      const el = document.querySelector('#extraTerminal');
      if (!el) return;
      // Заказчик попросил тот же набор итогов, что и внизу «Торговли» (patchTotals).
      el.innerHTML = `<div class="terminal-grid assets-grid"><div class="terminal-grid-head"><span>Актив</span><span>Объем</span><span>Цена</span><span>Прибыль</span></div>${rows}</div><div class="assets-summary">Баланс: ${fmt(accountInfo.balance)} ${currency}　 Средства: ${fmt(accountInfo.equity)}　 Свободная маржа: ${fmt(accountInfo.freeMargin)}　 Маржа: ${fmt(accountInfo.margin)}　 Уровень маржи: ${level}　 Прибыль: ${fmt(floating)}</div>`;
      // Заказчик: вкладка должна сразу открываться внизу (видны итоги и последние позиции).
      el.scrollTop = el.scrollHeight;
    };
  }

  // Перекрестие (Cross) в прототипе рисовало только пунктирные линии, без
  // цены/времени у курсора и без протяжки-измерения (бары/пункты/%), как в
  // оригинале MT5. Добавляем поверх уже нарисованного кадра.
  const SYMBOL_DIGITS = { EURUSDrfd: 5, USDRUBrfd: 3 };
  let measureStart = null;
  if (typeof canvas !== 'undefined') {
    const prevMeasureDown = canvas.onpointerdown;
    canvas.onpointerdown = (e) => {
      if (state.tool === 'cross' && typeof coord === 'function') {
        const r = canvas.getBoundingClientRect();
        const x = e.clientX - r.left;
        const y = e.clientY - r.top;
        measureStart = { x, y, ...coord(x, y) };
        canvas.setPointerCapture(e.pointerId);
        draw();
        return;
      }
      measureStart = null;
      prevMeasureDown(e);
    };
    const prevMeasureUp = canvas.onpointerup;
    canvas.onpointerup = (e) => {
      if (measureStart) { measureStart = null; draw(); return; }
      prevMeasureUp(e);
    };
  }
  if (typeof draw === 'function') {
    const prevCrossDraw = draw;
    draw = function (...args) {
      prevCrossDraw(...args);
      if (!view || typeof coord !== 'function') return;
      const { pw, ph } = view;
      const digits = SYMBOL_DIGITS[state.symbol] ?? 5;
      if (mouse && state.cross) {
        const c = coord(mouse.x, mouse.y);
        ctx.font = '11px Tahoma';
        ctx.fillStyle = '#ffeb3b';
        ctx.fillRect(pw, mouse.y - 7, 55, 14);
        ctx.fillStyle = '#000';
        ctx.fillText(c.p.toFixed(digits), pw + 3, mouse.y + 3);
        const d = new Date(c.t);
        const label = `${String(d.getUTCDate()).padStart(2, '0')}.${String(d.getUTCMonth() + 1).padStart(2, '0')} ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
        const tw = ctx.measureText(label).width;
        ctx.fillStyle = '#ffeb3b';
        ctx.fillRect(mouse.x - tw / 2 - 4, ph, tw + 8, 14);
        ctx.fillStyle = '#000';
        ctx.fillText(label, mouse.x - tw / 2, ph + 10);
      }
      if (measureStart && mouse) {
        const c2 = coord(mouse.x, mouse.y);
        ctx.strokeStyle = '#2b6cb0';
        ctx.setLineDash([4, 2]);
        ctx.beginPath();
        ctx.moveTo(measureStart.x, measureStart.y);
        ctx.lineTo(mouse.x, mouse.y);
        ctx.stroke();
        ctx.setLineDash([]);
        const period = periods[state.tf] * 60000;
        const bars = Math.max(1, Math.round(Math.abs(c2.t - measureStart.t) / period));
        const diff = c2.p - measureStart.p;
        const points = Math.round(Math.abs(diff) * 10 ** digits);
        const percent = (diff / measureStart.p) * 100;
        const sign = diff >= 0 ? '+' : '-';
        const text = `${c2.p.toFixed(digits)}: ${bars} bar${bars === 1 ? '' : 's'}, ${sign}${points} points, ${sign}${Math.abs(percent).toFixed(2)}%`;
        ctx.font = '11px Tahoma';
        const tw2 = ctx.measureText(text).width;
        const boxX = Math.min(measureStart.x, mouse.x);
        const boxY = Math.min(measureStart.y, mouse.y) - 16;
        ctx.fillStyle = 'rgba(0,0,0,0.75)';
        ctx.fillRect(boxX, boxY, tw2 + 8, 14);
        ctx.fillStyle = '#fff';
        ctx.fillText(text, boxX + 4, boxY + 10);
      }
    };
  }

  function init() {
    loadLines();
    draw();
    table();
    terminalAPI.setDemoRunning(false);
    mountLogout();
    loadPublicBranding();
    document.querySelectorAll('.demo-status').forEach((e) => e.remove());
    document.addEventListener('click', (e) => {
      if (!e.target.closest) return;
      if (e.target.closest('.tree-account')) { openAccountDialog(); return; }
      const summary = e.target.closest('summary');
      if (summary && summary.textContent.trim() === 'Счета' && !getToken()) openAccountDialog();
      if (summary && summary.textContent.trim() === 'Индикаторы') openIndicatorsDialog();
      if (e.target.id === 'mt5OtherDevice' || e.target.id === 'mt5DeleteAcc') e.preventDefault();
    });
    if (!getToken()) {
      const cap = document.getElementById('windowCaption');
      if (cap) cap.textContent = 'MetaTrader 5 — Торговый терминал';
      document.title = 'MetaTrader 5';
      patchNavigator();
    }
    document.querySelectorAll('.terminal-emblem').forEach((e) => e.style.setProperty('background', 'transparent url(mt5-logo.png) center/20px 20px no-repeat', 'important'));
    startData();
  }

  let dataStarted = false;
  function startData() {
    if (dataStarted || !getToken()) return;
    dataStarted = true;
    loadAccount();
    // WS-пуш 'account' — это сырой bridge.account() (только живые цифры:
    // баланс/маржа/...), холдер/компания там нет — их добавляет только
    // REST /api/account (добор из БД). Мёржим поверх уже загруженных
    // реквизитов, а не заменяем целиком — иначе после первого WS-тика
    // ФИО/компания превращались бы в undefined.
    ws.on('account', (d) => { accountInfo = { ...accountInfo, ...d }; patchCaption(); patchNavigator(); patchTotals(); if (typeof renderTerminalPage === 'function') renderTerminalPage(); });
    loadPositions();
    ws.on("positions", (d) => terminalAPI.setPositions(sortNewestFirst((d || []).map(mapPosition))));
    loadHistory();
    loadHistoryTotals();
    // Мост шлёт котировки по ВСЕМ инструментам в один канал 'quote' — без
    // фильтра по символу сюда прилетала, например, цена золота или рубля и
    // ломала график активного EURUSD (ровно так и было до этой правки).
    ws.on('quote', (q) => {
      if (q && q.symbol === state.symbol && typeof q.bid === 'number' && typeof q.ask === 'number') {
        terminalAPI.setQuote(q.bid, q.ask);
      }
    });
    loadCandles(typeof state !== 'undefined' && SUPPORTED_TF.includes(state.tf) ? state.tf : 'H4');
    ws.connect();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
