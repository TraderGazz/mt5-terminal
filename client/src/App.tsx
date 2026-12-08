import { lazy, Suspense, useEffect } from 'react';
import { BrowserRouter, Navigate, Outlet, Route, Routes } from 'react-router';
import Layout from '@/components/Layout';
import PageLoading from '@/components/PageLoading';
import { IS_API } from '@/config';
import { isAuthed } from '@/api/auth';
import QuotesPage from '@/pages/Quotes';
import ChartPage from '@/pages/Chart';
import TradePage from '@/pages/Trade';
import TradeDetailPage from '@/pages/TradeDetail';
import TradeEditPage from '@/pages/TradeEdit';
import HistoryPage from '@/pages/History';
import HistoryPeriodPage from '@/pages/HistoryPeriod';
import SettingsPage from '@/pages/Settings';
import SettingsNewsPage from '@/pages/SettingsNews';
import SettingsTradaysPage from '@/pages/SettingsTradays';
import SettingsJournalPage from '@/pages/SettingsJournal';
import SettingsMailPage from '@/pages/SettingsMail';
import SettingsChatPage from '@/pages/SettingsChat';
import SettingsCommunityPage from '@/pages/SettingsCommunity';
import SettingsMql5Page from '@/pages/SettingsMql5';
import SettingsOtpPage from '@/pages/SettingsOtp';
import SettingsNewAccountPage from '@/pages/SettingsNewAccount';
import SettingsChartsPage from '@/pages/SettingsCharts';
import LoginPage from '@/pages/Login';
import AccountPage from '@/pages/Account';

// Вынесены из основного бандла в отдельные чанки (заявка заказчика:
// "приложение еле грузится"): админку и embed-страницы открывают только
// Иван/заказчик через noVNC/бэкофис соответственно — обычный клиент сайта
// (мобильный терминал) их код вообще никогда не выполняет, но раньше всё
// равно скачивал его при первой загрузке, т.к. все страницы были в одном
// файле. Полная оптимизация (code-splitting остального, виртуализация
// длинных списков и т.д.) запланирована отдельным проходом позже — это
// только самый дешёвый и безопасный шаг прямо сейчас, без риска что-то
// сломать в основном мобильном UI.
const AdminPage = lazy(() => import('@/pages/Admin'));
const EmbedTradePage = lazy(() => import('@/pages/EmbedTrade'));
const EmbedHistoryPage = lazy(() => import('@/pages/EmbedHistory'));

/** В режиме api закрывает маршруты без JWT. В режиме mock — прозрачна (no-op). */
function RequireAuth() {
  if (IS_API && !isAuthed()) return <Navigate to="/login" replace />;
  return <Outlet />;
}

export default function App() {
  useEffect(() => { window.dispatchEvent(new Event('terminal:ready')); }, []);
  return (
    <BrowserRouter basename="/mobile">
      <Routes>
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
      </Routes>
    </BrowserRouter>
  );
}
