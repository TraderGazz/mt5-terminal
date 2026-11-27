// Retry truncated intraday responses in smaller ranges, sequentially.
// Never fabricate candles or silently accept an incomplete half-range.
export async function fetchCandleRange(fetchRange, from, to, {timeframe, count}, depth = 0) {
  try {
    return await fetchRange(from, to);
  } catch (error) {
    if (!['M1', 'M5'].includes(timeframe) || !/terminated|unexpected end of json/i.test(error.message)
        || depth >= 8 || to - from <= 15 * 60_000) throw error;
    const mid = new Date(Math.floor((from.getTime() + to.getTime()) / 2));
    const opts = {timeframe, count};
    const recent = await fetchCandleRange(fetchRange, mid, to, opts, depth + 1);
    const rows = r => Array.isArray(r) ? r : r.data || r.bars || r.rates || [];
    let combined = rows(recent);
    if (combined.length < count) {
      const older = await fetchCandleRange(fetchRange, from, mid, opts, depth + 1);
      combined = [...rows(older), ...combined];
    }
    const unique = [...new Map(combined.map(row => [row.time, row])).values()]
      .sort((a, b) => typeof a.time === 'number' && typeof b.time === 'number'
        ? a.time - b.time : String(a.time).localeCompare(String(b.time))).slice(-count);
    return {data: unique};
  }
}
