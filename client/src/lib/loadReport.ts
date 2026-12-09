type Entries = Pick<Performance, 'getEntriesByType'>;
type Page = Pick<Location, 'origin' | 'host' | 'pathname'>;
export function buildLoadReport(perf: Entries, page: Page, userAgent: string, standalone: boolean): string {
  const round = (n: number | undefined) => typeof n === 'number' && Number.isFinite(n) ? Math.round(n) : null;
  const nav = perf.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
  const marks = Object.fromEntries(perf.getEntriesByType('mark').filter(e => e.name.startsWith('terminal:')).map(e => [e.name, round(e.startTime)]));
  const files = (perf.getEntriesByType('resource') as PerformanceResourceTiming[]).flatMap(e => {
    try {
      const url = new URL(e.name, page.origin);
      if (url.origin !== page.origin || !(url.pathname.startsWith('/mobile/') || url.pathname.startsWith('/api/'))) return [];
      return [{path: url.pathname.replace(/\d{5,}/g, ':id'), ms: round(e.duration), bytes: round(e.transferSize)}];
    } catch { return []; }
  }).sort((a, b) => (b.ms ?? 0) - (a.ms ?? 0)).slice(0, 15);
  return JSON.stringify({
    page: page.host + page.pathname, browser: userAgent, standalone,
    html: nav ? {dnsMs:round(nav.domainLookupEnd-nav.domainLookupStart),tlsMs:nav.secureConnectionStart ? round(nav.connectEnd-nav.secureConnectionStart) : null,firstByteMs:round(nav.responseStart-nav.startTime),downloadMs:round(nav.responseEnd-nav.responseStart)} : null,
    marks, slowestRequests: files,
  }, null, 2);
}
