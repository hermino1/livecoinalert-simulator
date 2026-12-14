export const purchasePercentages = [1,5,10,20,25];
export const defaultPurchasePercentage = '1';

export function paperPurchaseSize(availableUsd,percent) {
 return Math.min(Math.round(availableUsd*percent),Math.floor((availableUsd+1e-9)*100))/100;
}

export function mountServerPaperAutomatic({manualMode,automaticMode,automaticSize,modeStatus}) {
 const endpoint = '/api/walker/automatico-simulado';
 let setting;
 let pending = false;
 let canRead = true;

 function render(message) {
  const ready = Boolean(setting);
  const enabled = setting?.enabled === true;
  manualMode.disabled = automaticMode.disabled = automaticSize.disabled = !ready || pending || !canRead;
  manualMode.setAttribute('aria-pressed',String(ready && !enabled));
  automaticMode.setAttribute('aria-pressed',String(enabled));
  automaticSize.hidden = !enabled;
  if (ready) automaticSize.value = String(setting.percent);
  modeStatus.textContent = message ?? (enabled ? 'Automático ligado no servidor · funciona com a aba fechada.' : '');
 }

 async function sync(change) {
  if (pending || !canRead) return;
  pending = true;
  if (change) render('Salvando modo do simulador…');
  let message;
  try {
   const response = await fetch(endpoint,{
    cache:'no-store',signal:AbortSignal.timeout(8000),
    ...(change && {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(change)}),
   });
   const result = await response.json();
   if (typeof result.enabled === 'boolean' && purchasePercentages.includes(result.percent) &&
       Number.isSafeInteger(result.revision)) setting = result;
   else if (response.ok) throw Error('Configuração do automático indisponível.');
   if (response.status === 403 || response.status === 401) canRead = false;
   if (!response.ok) throw Error(result.erro || 'Configuração do automático indisponível.');
  } catch (error) {
   message = error.message || 'Configuração do automático indisponível.';
  } finally {
   pending = false;
   render(message);
  }
 }

 function save(enabled,percent) {
  if (setting) void sync({enabled,percent,revision:setting.revision});
 }

 for (const value of purchasePercentages) automaticSize.add(new Option(value+'%',String(value)));
 manualMode.addEventListener('click',()=>save(false,setting?.percent));
 automaticMode.addEventListener('click',()=>save(true,setting?.percent));
 automaticSize.addEventListener('change',()=>save(true,Number(automaticSize.value)));
 const refresh = () => { if (!document.hidden) void sync(); };
 document.addEventListener('visibilitychange',refresh);
 window.addEventListener('pageshow',event=>{ if (event.persisted) refresh(); });
 setInterval(refresh,15_000);
 render('Consultando o modo do simulador…');
 void sync();
}

export function mountPaperAutomatic({
 manualMode,automaticMode,automaticSize,modeStatus,storageKey,
 manualStatus='',getState,getSignals,refreshPortfolio,buy,
}) {
 const attempted = new Map();
 let automatic = false;
 let checking = false;
 function status(message) {
  if (modeStatus.textContent !== message) modeStatus.textContent = message;
 }

 function nextOrder() {
  if (!automatic || document.hidden) return;
  const {pending,positionsReady,positions,availableUsd,signalsReady} = getState();
  if (pending) return status('Operação simulada em andamento.');
  if (!positionsReady) return status('Automático aguardando o saldo do simulador.');
  if (positions.length) return status('Automático aguardando o fechamento da posição aberta.');
  const size = paperPurchaseSize(availableUsd,Number(automaticSize.value));
  if (size < 1) return status('O valor da compra automática ficou abaixo de US$ 1.');
  if (signalsReady === false) return status('Sinais do radar indisponíveis. Tentando atualizar.');
  const now = Date.now();
  for (const [mint,expiry] of attempted) {
   if (expiry <= now) attempted.delete(mint);
  }
  const coin = getSignals().find(item=>item.expiresAt > now && !attempted.has(item.mint));
  if (!coin) return status('Automático ligado nesta aba. Aguardando um sinal de compra do radar.');
  status('Automático ligado. Conferindo a compra simulada.');
  return {coin,size};
 }

 async function run() {
  if (checking || !nextOrder()) return;
  checking = true;
  const placeOrder = async () => {
   if (!await refreshPortfolio()) return;
   const order = nextOrder();
   if (!order) return;
   const {coin,size} = order;
   attempted.set(coin.mint,coin.expiresAt);
   await buy(coin,size);
   nextOrder();
  };
  try {
   if (navigator.locks) {
    await navigator.locks.request(storageKey + ':compra',{ifAvailable:true},lock=>lock ? placeOrder() : undefined);
   } else await placeOrder();
  } catch {
   if (automatic) status('Não foi possível conferir o saldo para a compra automática. Tentando atualizar.');
  } finally {
   checking = false;
  }
 }

 function renderMode() {
  manualMode.setAttribute('aria-pressed',String(!automatic));
  automaticMode.setAttribute('aria-pressed',String(automatic));
  automaticSize.hidden = !automatic;
  if (automatic) nextOrder();
  else status(manualStatus);
 }

 function restore() {
  try {
   const saved = JSON.parse(localStorage.getItem(storageKey));
   automatic = saved?.automatic === true;
   const validPercent = purchasePercentages.includes(saved?.percent) && (saved.percent !== 10 || saved.percentVersion === 2);
   automaticSize.value = validPercent ? String(saved.percent) : defaultPurchasePercentage;
  } catch {
   // The current choice still works if storage is unavailable.
  }
  renderMode();
 }

 function apply(enabled) {
  automatic = enabled;
  try {
   localStorage.setItem(storageKey,JSON.stringify({automatic,percent:Number(automaticSize.value),percentVersion:2}));
  } catch {
   // The current choice still works while the page is open.
  }
  renderMode();
  void run();
 }

 for (const value of purchasePercentages) automaticSize.add(new Option(value+'%',String(value)));
 automaticSize.value = defaultPurchasePercentage;
 restore();
 manualMode.disabled = false;
 automaticMode.disabled = false;
 manualMode.addEventListener('click',()=>apply(false));
 automaticMode.addEventListener('click',()=>apply(true));
 automaticSize.addEventListener('change',()=>apply(automatic));
 window.addEventListener('storage',event=>{
  if (event.key !== storageKey) return;
  restore();
  void run();
 });
 window.addEventListener('pageshow',event=>{
  if (event.persisted) restore();
 });
 return {run};
}
