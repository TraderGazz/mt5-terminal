// Restore opening legs from persisted broker history after a process restart.
// Only read unedited raw legs: displayed/manual history is not broker evidence.
const BROKER_UTC_OFFSET_MS = 3 * 3600 * 1000;
export async function recoverOpeningDeals(deals, query) {
  const opened = new Set(deals.filter(d => d.entry === 'DEAL_ENTRY_IN').map(d => String(d.position_id)));
  const missing = [...new Set(deals.filter(d => d.entry === 'DEAL_ENTRY_OUT' && d.position_id && !opened.has(String(d.position_id))).map(d => String(d.position_id)))];
  if (!missing.length) return deals;
  const { rows } = await query(`SELECT DISTINCT ON (position_id)
      ticket, position_id, symbol, type, price, time
    FROM deal_legs WHERE position_id = ANY($1::bigint[])
      AND entry = 'in' AND type IN ('buy','sell') AND is_edited = FALSE
    ORDER BY position_id, time, ticket`, [missing]);
  const openings = rows.map(row => ({
    ticket: Number(row.ticket), position_id: Number(row.position_id),
    symbol: row.symbol, type: row.type === 'buy' ? 'DEAL_TYPE_BUY' : 'DEAL_TYPE_SELL',
    entry: 'DEAL_ENTRY_IN', price: Number(row.price),
    time: (new Date(row.time).getTime() + BROKER_UTC_OFFSET_MS) / 1000,
  }));
  return [...deals, ...openings];
}

export function buildPositionsFromDeals(deals, openInfoCache = new Map()) {
  const byPos = new Map();
  const out = [];
  for (const d of deals) {
    const pid = Number(d.position_id) || 0;
    if (!pid) {
      // Балансовые операции (пополнение/снятие) — не привязаны к позиции,
      // но нужны для итогов "Депозит/Прибыль/Баланс" на странице Истории.
      const type = String(d.type || '');
      if (type.includes('BALANCE') || type.includes('DEPOSIT') || type.includes('WITHDRAW') || type.includes('CREDIT')) {
        out.push({
          ticket: d.ticket,
          position_id: 0,
          symbol: '',
          type: d.type,
          volume: 0,
          open_price: 0,
          close_price: 0,
          sl_price: 0,
          tp_price: 0,
          swap: 0,
          commission: 0,
          profit: d.profit,
          open_time: d.time,
          close_time: d.time,
          comment: d.comment,
        });
      }
      continue;
    }
    if (!byPos.has(pid)) byPos.set(pid, []);
    byPos.get(pid).push(d);
  }
  for (const group of byPos.values()) {
    const ins = group.filter((d) => d.entry === 'DEAL_ENTRY_IN');
    const outs = group.filter((d) => d.entry === 'DEAL_ENTRY_OUT');
    if (!outs.length) continue; // ещё открыта
    let openDeal;
    if (ins.length) {
      openDeal = ins.reduce((a, b) => (a.time < b.time ? a : b));
    } else {
      // Открывающая сделка старше окна синка — берём снимок, снятый
      // syncPositions() пока позиция ещё была живой (см. openInfoCache).
      const cached = openInfoCache.get(String(group[0].position_id));
      if (!cached) continue; // ни сделки, ни кэша — правда нечем сшить
      openDeal = {
        symbol: cached.symbol,
        type: cached.type,
        price: cached.open_price,
        time: Math.floor((Date.parse(cached.open_time_iso) + BROKER_UTC_OFFSET_MS) / 1000),
      };
    }
    for (const closeDeal of outs) {
      out.push({
        ticket: closeDeal.ticket,
        position_id: closeDeal.position_id,
        symbol: closeDeal.symbol || openDeal.symbol,
        // Направление ПОЗИЦИИ, не закрывающей сделки: MT5 закрывает buy
        // противоположной (sell) транзакцией и наоборот — closeDeal.type
        // всегда обратный реальному направлению позиции. Подтверждено
        // напрямую сырыми данными EA: позиция с closeDeal.type=SELL имела
        // openDeal.type=BUY, и профит (реальный убыток на падении цены)
        // сходился именно с BUY, а не с тем, что показывал closeDeal.type.
        type: openDeal.type,
        volume: closeDeal.volume,
        open_price: openDeal.price,
        close_price: closeDeal.price,
        sl_price: closeDeal.sl_price,
        tp_price: closeDeal.tp_price,
        swap: closeDeal.swap,
        commission: closeDeal.commission,
        profit: closeDeal.profit,
        open_time: openDeal.time,
        close_time: closeDeal.time,
        comment: closeDeal.comment,
      });
    }
  }
  return out;
}

