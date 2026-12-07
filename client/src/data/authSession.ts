/**
 * Периодически перепроверяет роль текущего пользователя через GET /auth/me
 * (JWT несёт роль как снимок на момент логина, до 12ч) и обновляет
 * закэшированного пользователя + реактивный стор, если роль поменялась в
 * админке. Нужно, чтобы смена роли (например investor → viewer) применялась
 * сама, без просьбы перезайти — инвестору такое лучше вообще не говорить.
 * Заодно это даёт побочный эффект: authRequired на сервере уже проверяет
 * active при каждом запросе — этот поллинг делает то же самое даже на
 * страницах, которые иначе редко дёргают API, так что отключение учётки
 * (см. admin.md «отключить пользователя») тоже подхватывается быстрее.
 */
import { createStore } from './store';
import { IS_API } from '@/config';
import { api } from '@/api/http';
import { getAuthUser, isAuthed, updateAuthUserRole } from '@/api/auth';
import type { AuthUser } from '@/api/auth';

const POLL_MS = 20_000;

// Видимость Истории для роли viewer — тумблер в админке (app_settings),
// приходит тем же /auth/me, что и роль, так что читаем его в этом же
// тике, без отдельного цикла опроса. null = ещё не пришло (до первого
// тика) — используется как «пока не знаем», см. useHistoryVisibleToViewer.
const historyVisibleStore = createStore<boolean | null>(null);

// Режим "техобслуживания" Торговли (app_settings.trade_maintenance_mode,
// заявка заказчика) — тем же тиком, что и роль/История: админ включает
// тумблер, если на бэкенде/мосте проблема и сайт мог бы показать
// непонятные цифры, сайт вместо данных показывает штатный "Нет
// соединения". null = ещё не пришло, см. useTradeMaintenanceMode.
const historyMaintenanceStore = createStore<boolean | null>(null);
const tradeMaintenanceStore = createStore<boolean | null>(null);

const mobileHistoryEditStore = createStore(true);

const roleStore = createStore<AuthUser['role'] | null>(getAuthUser()?.role ?? null, (set) => {
  if (!IS_API) return;
  const tick = () => {
    if (!isAuthed()) return;
    api<{ user: { role: AuthUser['role'] }; historyVisibleToViewer: boolean; tradeMaintenanceMode: boolean; historyMaintenanceMode?: boolean; mobileHistoryEditVisible?: boolean }>('/auth/me')
      .then(({ user, historyVisibleToViewer, tradeMaintenanceMode, historyMaintenanceMode, mobileHistoryEditVisible }) => {
        updateAuthUserRole(user.role);
        set(user.role);
        historyVisibleStore.set(historyVisibleToViewer);
        tradeMaintenanceStore.set(tradeMaintenanceMode);
        historyMaintenanceStore.set(historyMaintenanceMode === true);
        mobileHistoryEditStore.set(mobileHistoryEditVisible !== false);
      })
      .catch(() => {
        // 401 (роль/деактивация) уже обрабатывается глобально в api/http.ts.
      });
  };
  tick();
  setInterval(tick, POLL_MS);
});

export const useMobileHistoryEditVisible = () => mobileHistoryEditStore.useValue();

export const useLiveRole = () => roleStore.useValue();
// true, пока не пришёл первый ответ /auth/me (не прячем Историю на миг
// загрузки страницы) и в мок-режиме без бэкенда.
export const useHistoryVisibleToViewer = () => historyVisibleStore.useValue() ?? true;
// false, пока не пришёл первый ответ /auth/me и в мок-режиме — по
// умолчанию НЕ показываем заглушку техобслуживания.
export const useTradeMaintenanceMode = () => tradeMaintenanceStore.useValue() ?? false;

export const useHistoryMaintenanceMode = () => historyMaintenanceStore.useValue() ?? false;
