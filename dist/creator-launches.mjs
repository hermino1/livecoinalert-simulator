const date = new Intl.DateTimeFormat('pt-BR',{
 dateStyle:'short',timeStyle:'medium',timeZone:'America/New_York',
});
const signature = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;
const recentActivity = 15 * 60_000;
export const launchSeenKey = 'walker:creator-launch-seen';

export function walletBuys(wallets) {
 return wallets.filter(wallet => wallet.grupo === '1' && signature.test(wallet.assinatura ?? ''));
}

export function confirmedLaunches(launches) {
 return launches.filter(launch => launch.creator && !launch.test);
}

export function latestLaunchTime(launches,now=Date.now()) {
 return launches.reduce((latest,{at})=>Number.isFinite(at)&&at<=now?Math.max(at,latest):latest,0);
}

export function walletActivityLabel(boughtAt, launchedAt, now = Date.now()) {
 const recent = time => Number.isFinite(time) && time > now - recentActivity && time <= now;
 const kinds = [];
 if (recent(boughtAt)) kinds.push('Compra');
 if (recent(launchedAt)) kinds.push('Lançamento');
 return kinds.join(' e ');
}

export function renderWalletStar(star, label) {
 if (!star) return;
 star.hidden = !label;
 star.textContent = label ? '★' : '';
 star.title = label;
 star.setAttribute('aria-label',label);
}

function renderWatches(list,watches) {
 if (!list) return;
 if (!watches?.length) {
  const message = document.createElement('li');
  message.textContent = watches ? 'Nenhum alerta de lançamento cadastrado.' : 'Monitoramento indisponível no momento.';
  list.replaceChildren(message);
  return;
 }
 list.replaceChildren(...watches.map(watch => {
  const card = document.createElement('li');
  card.className = 'creator-watch';
  card.dataset.creatorAddress = watch.address;
  const label = document.createElement('strong');
  label.textContent = watch.label || 'Carteira acompanhada';
  const star = document.createElement('span');
  star.className = 'wallet-activity-star';
  star.setAttribute('data-wallet-star','');
  star.setAttribute('role','img');
  star.hidden = true;
  const address = document.createElement('code');
  address.textContent = watch.address;
  const detail = document.createElement('span');
  if (watch.error) detail.textContent = 'Alerta ativo · falha na última consulta';
  else if (watch.checked_at) detail.textContent = 'Alerta ativo · Helius consultado em ' + date.format(watch.checked_at);
  else detail.textContent = 'Alerta ativo · aguardando a primeira consulta ao Helius';
  card.append(label,star,address,detail);
  return card;
 }));
}

export async function readCreatorLaunches(){
 const response = await fetch('/api/walker/lancamentos',{cache:'no-store',signal:AbortSignal.timeout(8000)});
 if (!response.ok) throw Error('Não foi possível carregar os lançamentos.');
 return response.json();
}

export function monitorCreatorLaunches(onLaunches) {
 const watchList = document.getElementById('creator-launch-watches');
 let pending = false;
 async function refresh() {
  if (pending || document.hidden) return;
  pending = true;
  try {
   const {watches = [], launches = []} = await readCreatorLaunches();
   renderWatches(watchList,watches);
   onLaunches(confirmedLaunches(launches));
  } catch {
   renderWatches(watchList,null);
  } finally {
   pending = false;
  }
 }
 void refresh();
 setInterval(refresh,15_000);
 document.addEventListener('visibilitychange',refresh);
 window.addEventListener('pageshow',event=>{ if (event.persisted) refresh(); });
}
