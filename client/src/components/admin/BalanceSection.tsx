/**
 * Admin → Редактирование баланса (admin.md §10.4): manual edit form with
 * live preview of the Trade page balance block, save confirmation modal.
 *
 * В режиме api правит реальный снимок счёта (GET/PATCH /api/admin/balance) —
 * счёт один общий на весь терминал, без выбора пользователя. В mock-режиме —
 * прежнее локальное состояние для демо (выбор пользователя, лог импортов).
 */
import { motion } from 'framer-motion';
import { useEffect, useMemo, useState, type ChangeEvent } from 'react';
import { ACCOUNT, ADMIN_USERS, type ImportLogEntry } from '@/mocks';
import { formatMoney } from '@/lib/format';
import { IS_API } from '@/config';
import { getAdminBalance, updateAdminBalance, resetAdminBalance, type ApiAdminAccount } from '@/api/admin';
import { AdminButton, AdminCard, AdminInput, AdminModal } from './bits';

interface BalanceForm {
  balance: string;
  equity: string;
  margin: string;
  freeMargin: string;
  marginLevel: string;
}

function parse(v: string): number {
  const n = Number(v.replace(/\s/g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : 0;
}

function PreviewRow({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex items-center justify-between py-[7px]">
      <span className="text-[13px] text-text-secondary">{label}</span>
      <motion.span
        key={`${value}`}
        initial={{ opacity: 0.2 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.3 }}
        className="tnum text-[14px] font-medium text-black"
      >
        {formatMoney(value)}
      </motion.span>
    </div>
  );
}

export default function BalanceSection(props: {
  showToast: (msg: string) => void;
  onBalanceSaved: (entry: ImportLogEntry) => void;
}) {
  if (IS_API) return <RealBalanceSection showToast={props.showToast} />;
  return <MockBalanceSection {...props} />;
}

// ---------- api-режим: реальный снимок счёта ----------

const emptyForm: BalanceForm = { balance: '0', equity: '0', margin: '0', freeMargin: '0', marginLevel: '0' };

const toForm2 = (acc: ApiAdminAccount): BalanceForm => ({
  balance: String(acc.balance),
  equity: String(acc.equity),
  margin: String(acc.margin),
  freeMargin: String(acc.free_margin),
  marginLevel: String(acc.margin_level),
});

function RealBalanceSection({ showToast }: { showToast: (msg: string) => void }) {
  const [form, setForm] = useState<BalanceForm | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  const load = () => {
    getAdminBalance()
      .then((acc) => setForm(toForm2(acc)))
      .catch((err: Error) => setError(err.message || 'Не удалось загрузить счёт'));
  };

  useEffect(load, []);

  const values = useMemo(() => {
    const f = form ?? emptyForm;
    return {
      balance: parse(f.balance),
      equity: parse(f.equity),
      margin: parse(f.margin),
      freeMargin: parse(f.freeMargin),
      marginLevel: parse(f.marginLevel),
    };
  }, [form]);

  const set = (key: keyof BalanceForm) => (e: ChangeEvent<HTMLInputElement>) =>
    setForm((prev) => ({ ...(prev ?? emptyForm), [key]: e.target.value }));

  // «Прибыль» — не отдельное поле счёта (моста нет такого понятия
  // отдельно от Средств), а Средства минус Баланс, ровно как крупная
  // цифра наверху страницы «Торговля» на сайте (заявка заказчика: "было
  // бы неплохо, если сверху была прибыль, а не средства" — сверху в
  // превью до этого дублировались "Средства", раз повыше, раз строкой
  // ниже). Ввод целевой прибыли пересчитывает Средства сам (Средства =
  // Баланс + введённая прибыль), отдельного состояния не заводим — так
  // правка через "Средства" и через "Прибыль" не могут разойтись.
  const setProfit = (e: ChangeEvent<HTMLInputElement>) => {
    const profit = parse(e.target.value);
    setForm((prev) => ({ ...(prev ?? emptyForm), equity: String(values.balance + profit) }));
  };

  // Правка — это СМЕЩЕНИЕ от реального показания моста (как у позиции),
  // не замена навсегда: сервер сам считает разницу между введённым и
  // текущим эффективным значением. После сохранения подтягиваем свежие
  // эффективные цифры обратно в форму.
  const save = () => {
    setConfirmOpen(false);
    setSaving(true);
    updateAdminBalance({
      balance: values.balance,
      equity: values.equity,
      margin: values.margin,
      free_margin: values.freeMargin,
      margin_level: values.marginLevel,
    })
      .then((acc) => { setForm(toForm2(acc)); showToast('Баланс обновлён'); })
      .catch((err: Error) => showToast(err.message || 'Не удалось сохранить'))
      .finally(() => setSaving(false));
  };

  const reset = () => {
    setResetOpen(false);
    setSaving(true);
    resetAdminBalance()
      .then((acc) => { setForm(toForm2(acc)); showToast('Правка сброшена — показания настоящие'); })
      .catch((err: Error) => showToast(err.message || 'Не удалось сбросить'))
      .finally(() => setSaving(false));
  };

  if (error) return <AdminCard className="p-6 text-center text-[14px] text-loss">{error}</AdminCard>;
  if (!form) return <AdminCard className="p-6 text-center text-[14px] text-text-secondary">Загрузка…</AdminCard>;

  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-[28px] font-bold leading-tight text-black md:text-[34px]">
        Редактирование баланса
      </h1>

      <div className="grid gap-4 lg:grid-cols-2">
        <AdminCard title="Ручное изменение баланса">
          <div className="flex flex-col gap-3 p-5">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <AdminInput label="Баланс" suffix="₽" inputMode="decimal" value={form.balance} onChange={set('balance')} />
              <AdminInput label="Средства" suffix="₽" inputMode="decimal" value={form.equity} onChange={set('equity')} />
              <AdminInput
                label="Прибыль"
                suffix="₽"
                inputMode="decimal"
                value={String(values.equity - values.balance)}
                onChange={setProfit}
              />
              <AdminInput label="Маржа" suffix="₽" inputMode="decimal" value={form.margin} onChange={set('margin')} />
              <AdminInput label="Свободная маржа" suffix="₽" inputMode="decimal" value={form.freeMargin} onChange={set('freeMargin')} />
              <AdminInput label="Уровень маржи" suffix="%" inputMode="decimal" value={form.marginLevel} onChange={set('marginLevel')} />
            </div>
            <p className="text-[12px] leading-[16px] text-text-secondary">
              Прибыль — не отдельная цифра счёта, а Средства минус Баланс
              (как наверху страницы «Торговля» на сайте): меняете любое из
              двух полей — Прибыль и Средства пересчитываются друг через друга сами.
            </p>
            <div className="mt-1 flex justify-end gap-2">
              <AdminButton variant="secondary" onClick={() => setResetOpen(true)} disabled={saving}>
                {import.meta.env.VITE_SITE_LOCAL_QUOTES === 'true' ? 'К перенесённым значениям' : 'Сбросить к реальным'}
              </AdminButton>
              <AdminButton onClick={() => setConfirmOpen(true)} disabled={saving}>
                Сохранить
              </AdminButton>
            </div>
          </div>
        </AdminCard>

        <AdminCard title="Как увидит пользователь">
          <div className="p-5">
            <div className="rounded-[10px] bg-bg-secondary p-4">
              <p
                className={`tnum text-[28px] font-semibold tracking-[-0.5px] ${
                  values.equity - values.balance < 0 ? 'text-loss' : 'text-accent'
                }`}
              >
                {formatMoney(values.equity - values.balance)}
              </p>
              <div className="mt-3 divide-y divide-separator/70">
                <PreviewRow label="Баланс" value={values.balance} />
                <PreviewRow label="Средства" value={values.equity} />
                <PreviewRow label="Маржа" value={values.margin} />
                <PreviewRow label="Свободная маржа" value={values.freeMargin} />
                <div className="flex items-center justify-between py-[7px]">
                  <span className="text-[13px] text-text-secondary">Уровень маржи</span>
                  <span className="tnum text-[14px] font-medium text-black">
                    {values.marginLevel.toFixed(2)} %
                  </span>
                </div>
              </div>
            </div>
            <p className="mt-3 text-[12px] leading-[16px] text-text-secondary">
              Правка — это смещение от настоящих показаний моста (как и
              правка отдельной позиции): вводите желаемое число, сервер сам
              считает разницу и запоминает её, дальше показатель продолжает
              жить вместе с рынком/сделками от этой сдвинутой точки, а не
              замирает навсегда. Реальный счёт у брокера не меняется.
            </p>
          </div>
        </AdminCard>
      </div>

      <AdminModal
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        title="Подтверждение"
        footer={
          <>
            <AdminButton variant="secondary" onClick={() => setConfirmOpen(false)}>
              Отмена
            </AdminButton>
            <AdminButton onClick={save}>Сохранить</AdminButton>
          </>
        }
      >
        <p className="text-[14px] leading-[20px] text-black">Сохранить изменения баланса?</p>
      </AdminModal>

      <AdminModal
        open={resetOpen}
        onClose={() => setResetOpen(false)}
        title="Сбросить правку?"
        footer={
          <>
            <AdminButton variant="secondary" onClick={() => setResetOpen(false)}>
              Отмена
            </AdminButton>
            <AdminButton variant="destructive" onClick={reset}>Сбросить</AdminButton>
          </>
        }
      >
        <p className="text-[14px] leading-[20px] text-black">
          {import.meta.env.VITE_SITE_LOCAL_QUOTES === 'true' ? 'Новые правки будут удалены. Счёт вернётся к перенесённой базе с учётом последующих операций и котировок.' : 'Показатели вернутся к настоящим показаниям моста, ручная правка удалится.'}
        </p>
      </AdminModal>
    </div>
  );
}

// ---------- mock-режим: прежнее локальное состояние для демо ----------

const toForm = (): BalanceForm => ({
  balance: String(ACCOUNT.balance),
  equity: String(ACCOUNT.equity),
  margin: String(ACCOUNT.margin),
  freeMargin: String(ACCOUNT.freeMargin),
  marginLevel: String(ACCOUNT.marginLevel),
});

function MockBalanceSection({
  showToast,
  onBalanceSaved,
}: {
  showToast: (msg: string) => void;
  onBalanceSaved: (entry: ImportLogEntry) => void;
}) {
  const traderUsers = ADMIN_USERS.filter((u) => u.role !== 'viewer');
  const [userId, setUserId] = useState(traderUsers[0]?.id ?? 1);
  const [form, setForm] = useState<BalanceForm>(toForm);
  const [reason, setReason] = useState('');
  const [confirmOpen, setConfirmOpen] = useState(false);

  const user = traderUsers.find((u) => u.id === userId) ?? traderUsers[0];

  const values = useMemo(
    () => ({
      balance: parse(form.balance),
      equity: parse(form.equity),
      margin: parse(form.margin),
      freeMargin: parse(form.freeMargin),
      marginLevel: parse(form.marginLevel),
    }),
    [form],
  );

  const set = (key: keyof BalanceForm) => (e: ChangeEvent<HTMLInputElement>) =>
    setForm((prev) => ({ ...prev, [key]: e.target.value }));

  const save = () => {
    setConfirmOpen(false);
    onBalanceSaved({
      id: 1000 + Date.now() % 100000,
      time: Date.now(),
      source: 'manual',
      fileName: null,
      records: 1,
      status: 'ok',
      message: `Ручная правка баланса · счёт ${user?.login ?? ''}${reason.trim() ? ` · ${reason.trim()}` : ''}`,
    });
    showToast('Баланс обновлён');
  };

  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-[28px] font-bold leading-tight text-black md:text-[34px]">
        Редактирование баланса
      </h1>

      <div className="grid gap-4 lg:grid-cols-2">
        {/* Form */}
        <AdminCard title="Ручное изменение баланса">
          <div className="flex flex-col gap-3 p-5">
            <label className="block">
              <span className="mb-1 block text-[13px] text-text-secondary">Пользователь</span>
              <select
                value={userId}
                onChange={(e) => setUserId(Number(e.target.value))}
                className="h-10 w-full rounded-[10px] bg-fill px-3 text-[15px] text-black outline-none focus:ring-2 focus:ring-accent/40"
              >
                {traderUsers.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name} · {u.login}
                  </option>
                ))}
              </select>
            </label>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <AdminInput label="Баланс" suffix="₽" inputMode="decimal" value={form.balance} onChange={set('balance')} />
              <AdminInput label="Средства" suffix="₽" inputMode="decimal" value={form.equity} onChange={set('equity')} />
              <AdminInput label="Маржа" suffix="₽" inputMode="decimal" value={form.margin} onChange={set('margin')} />
              <AdminInput label="Свободная маржа" suffix="₽" inputMode="decimal" value={form.freeMargin} onChange={set('freeMargin')} />
              <AdminInput label="Уровень маржи" suffix="%" inputMode="decimal" value={form.marginLevel} onChange={set('marginLevel')} />
            </div>
            <label className="block">
              <span className="mb-1 block text-[13px] text-text-secondary">Причина изменения</span>
              <textarea
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                rows={2}
                placeholder="Например: корректировка по запросу клиента"
                className="w-full resize-none rounded-[10px] bg-fill px-3 py-2 text-[15px] text-black outline-none placeholder:text-text-secondary focus:ring-2 focus:ring-accent/40"
              />
            </label>
            <AdminButton onClick={() => setConfirmOpen(true)} className="mt-1 self-end">
              Сохранить
            </AdminButton>
          </div>
        </AdminCard>

        {/* Live preview */}
        <AdminCard title="Как увидит пользователь">
          <div className="p-5">
            <div className="rounded-[10px] bg-bg-secondary p-4">
              <p className="text-[13px] text-text-secondary">
                {user?.name} · <span className="tnum">{user?.login}</span>
              </p>
              <p className="tnum mt-1 text-[28px] font-semibold tracking-[-0.5px] text-black">
                {formatMoney(values.equity)}
              </p>
              <div className="mt-3 divide-y divide-separator/70">
                <PreviewRow label="Баланс" value={values.balance} />
                <PreviewRow label="Средства" value={values.equity} />
                <PreviewRow label="Маржа" value={values.margin} />
                <PreviewRow label="Свободная маржа" value={values.freeMargin} />
                <div className="flex items-center justify-between py-[7px]">
                  <span className="text-[13px] text-text-secondary">Уровень маржи</span>
                  <motion.span
                    key={`${values.marginLevel}`}
                    initial={{ opacity: 0.2 }}
                    animate={{ opacity: 1 }}
                    transition={{ duration: 0.3 }}
                    className="tnum text-[14px] font-medium text-black"
                  >
                    {values.marginLevel.toFixed(2)} %
                  </motion.span>
                </div>
              </div>
            </div>
            <p className="mt-3 text-[12px] leading-[16px] text-text-secondary">
              Значения обновляются в превью сразу при вводе. После сохранения
              изменения уйдут в терминал и на сайт АльфаФорекс через автообмен.
            </p>
          </div>
        </AdminCard>
      </div>

      <AdminModal
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        title="Подтверждение"
        footer={
          <>
            <AdminButton variant="secondary" onClick={() => setConfirmOpen(false)}>
              Отмена
            </AdminButton>
            <AdminButton onClick={save}>Сохранить</AdminButton>
          </>
        }
      >
        <p className="text-[14px] leading-[20px] text-black">
          Изменения уйдут в терминал и на сайт АльфаФорекс через автообмен.
          Продолжить?
        </p>
      </AdminModal>
    </div>
  );
}
