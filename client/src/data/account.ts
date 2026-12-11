/** Провайдер счёта. Интерфейс Account — как у @/mocks/account. */
import { IS_API } from '@/config';
import { ACCOUNT, type Account } from '@/mocks/account';
import { wsClient, HTTP_SNAPSHOT_MODE } from '@/api/ws';
import { getAccount as fetchAccount, type ApiAccount } from '@/api/rest';
import { createStore } from './store';
import { startRecoveringFeed } from './recoveringFeed';

export type { Account };

function fromApi(a: ApiAccount): Account {
  return {
    holder: a.holder || ACCOUNT.holder,
    company: a.company || ACCOUNT.company,
    accountId: Number(a.login) || ACCOUNT.accountId,
    server: a.server || ACCOUNT.server,
    accessServer: a.accessServer || ACCOUNT.accessServer,
    currency: (a.currency as Account['currency']) || 'RUB',
    balance: a.balance,
    equity: a.equity,
    margin: a.margin,
    freeMargin: a.freeMargin,
    marginLevel: a.marginLevel,
  };
}

// См. positions.ts readyStore/errorStore — тот же приём: различить «ещё
// грузится» (mock-заглушка ACCOUNT) от «это и есть реальный ответ», и не
// показывать мок как настоящий счёт молча при недоступном backend.
const readyStore = createStore<boolean>(!IS_API);
const errorStore = createStore<boolean>(false);

const store = createStore<Account>(ACCOUNT, (set) => {
  if (!IS_API) return;
  startRecoveringFeed<ApiAccount>({
    fetchSnapshot: fetchAccount,
    subscribe: receive => {
      const stop=wsClient.on('account',data=>receive(data as ApiAccount));
      const health=HTTP_SNAPSHOT_MODE?wsClient.on('status',data=>{
        if((data as {connected:boolean}).connected===false){errorStore.set(true);readyStore.set(true);}
      }):()=>{};
      return ()=>{stop();health();};
    },
    receive: data => set(fromApi(data)),
    setError: failed => errorStore.set(failed),
    ready: () => readyStore.set(true),
  });
});

/** Реактивный счёт. В mock — статический снапшот, в api — из REST + WS. */
export const useAccount = store.useValue;
export const getAccountSnapshot = store.get;
export const useAccountReady = readyStore.useValue;
export const useAccountError = errorStore.useValue;
