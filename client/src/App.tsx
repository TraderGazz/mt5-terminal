import { lazy, Suspense, useEffect } from 'react';
import { BrowserRouter, Navigate, Outlet, Route, Routes } from 'react-router';
import Layout from '@/components/Layout';
import PageLoading from '@/components/PageLoading';
import { IS_API } from '@/config';
import { isAuthed } from '@/api/auth';

import LoginPage from '@/pages/Login';

// Keep the main tabs in the entry graph: Safari must not wait for a new
// dynamic module graph after a tab tap. Charts, exports and admin remain lazy.
import QuotesPage from '@/pages/Quotes';
const ChartPage = lazy(() => import('@/pages/Chart'));
import TradePage from '@/pages/Trade';
const TradeDetailPage = lazy(() => import('@/pages/TradeDetail'));
const TradeEditPage = lazy(() => import('@/pages/TradeEdit'));
import HistoryPage from '@/pages/History';
const HistoryPeriodPage = lazy(() => import('@/pages/HistoryPeriod'));
import SettingsPage from '@/pages/Settings';
const SettingsNewsPage = lazy(() => import('@/pages/SettingsNews'));
const SettingsTradaysPage = lazy(() => import('@/pages/SettingsTradays'));
const SettingsJournalPage = lazy(() => import('@/pages/SettingsJournal'));
const SettingsMailPage = lazy(() => import('@/pages/SettingsMail'));
const SettingsChatPage = lazy(() => import('@/pages/SettingsChat'));
const SettingsCommunityPage = lazy(() => import('@/pages/SettingsCommunity'));
const SettingsMql5Page = lazy(() => import('@/pages/SettingsMql5'));
const SettingsOtpPage = lazy(() => import('@/pages/SettingsOtp'));
const SettingsNewAccountPage = lazy(() => import('@/pages/SettingsNewAccount'));
const SettingsChartsPage = lazy(() => import('@/pages/SettingsCharts'));
const AccountPage = lazy(() => import('@/pages/Account'));
const AdminPage = lazy(() => import('@/pages/Admin'));
const EmbedTradePage = lazy(() => import('@/pages/EmbedTrade'));
const EmbedHistoryPage = lazy(() => import('@/pages/EmbedHistory'));

/** В режиме api закрывает маршруты без JWT. В режиме mock — прозрачна (no-op). */
function RequireAuth() {
  if (IS_API && !isAuthed()) return <Navigate to="/login" replace />;
  return <Outlet />;
}

function RouteReady({ children }: { children: React.ReactNode }) {
  useEffect(() => {
    window.dispatchEvent(new Event('terminal:ready'));
  }, []);
  return children;
}

export default function App() {
  return (
    <BrowserRouter basename="/mobile">
      <Suspense fallback={<PageLoading />}><RouteReady><Routes>
        {/* Tabbed pages with app chrome (NavBar slot + TabBar) */}
        <Route element={<RequireAuth />}>
          <Route element={<Layout />}>
            <Route index element={<QuotesPage />} />
            <Route path="chart" element={<ChartPage />} />
            <Route path="trade" element={<TradePage />} />
            <Route path="trade/:id" element={<TradeDetailPage />} />
            <Route path="history" element={<HistoryPage />} />
            <Route path="history/period" element={<HistoryPeriodPage />} />
            <Route path="settings" element={<SettingsPage />} />
          </Route>
          <Route path="account" element={<AccountPage />} />
          <Route path="settings/news" element={<SettingsNewsPage />} />
          <Route path="settings/tradays" element={<SettingsTradaysPage />} />
          <Route path="settings/journal" element={<SettingsJournalPage />} />
          <Route path="settings/mail" element={<SettingsMailPage />} />
          <Route path="settings/chat" element={<SettingsChatPage />} />
          <Route path="settings/community" element={<SettingsCommunityPage />} />
          <Route path="settings/mql5" element={<SettingsMql5Page />} />
          <Route path="settings/otp" element={<SettingsOtpPage />} />
          <Route path="settings/new-account" element={<SettingsNewAccountPage />} />
          <Route path="settings/charts" element={<SettingsChartsPage />} />
          {/* Chrome-less (свой NavBar с Отмена/Сохранить, без TabBar) — маршрут
              существовал только в коде страницы, но не был подключён сюда,
              из-за чего переход падал в wildcard-редирект на "/" (Котировки). */}
          <Route path="trade/:id/edit" element={<TradeEditPage />} />
        </Route>

        {/* Chrome-less pages: no NavBar / TabBar */}
        <Route path="login" element={<LoginPage />} />
        <Route
          path="admin"
          element={
            <Suspense fallback={<PageLoading />}>
              <AdminPage />
            </Suspense>
          }
        />
        <Route
          path="embed/trade"
          element={
            <Suspense fallback={<PageLoading />}>
              <EmbedTradePage />
            </Suspense>
          }
        />
        <Route
          path="embed/history"
          element={
            <Suspense fallback={<PageLoading />}>
              <EmbedHistoryPage />
            </Suspense>
          }
        />

        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes></RouteReady></Suspense>
    </BrowserRouter>
  );
}
