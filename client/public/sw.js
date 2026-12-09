/* Retire the old app-shell worker. Online account data and immutable HTTP
 * assets do not need a CacheStorage proxy. Do not wait for cache operations:
 * a stalled CacheStorage promise must never hold a script response in Safari.
 */
self.addEventListener('install', () => {
  self.skipWaiting();
});
self.addEventListener('activate', (event) => {
  event.waitUntil(
    self.clients.claim().then(() => self.registration.unregister()),
  );
});
// No fetch handler: every request uses the normal network/HTTP cache path.
