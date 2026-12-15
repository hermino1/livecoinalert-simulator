import {servidorCarteiras} from '/carteiras-acompanhadas.mjs';
import {confirmedLaunches,latestLaunchTime,launchSeenKey,readCreatorLaunches,walletBuys} from '/creator-launches.mjs';
import {loadResultTokens,showResultToken} from '/walker-result-tokens.mjs';
import {currentPositionValue} from '/walker-posicoes.mjs';
import {entryAlertText,loadEntryAlertSetting} from '/walker-entry-alert.mjs';

const devWalletsLink = document.getElementById('dev-wallets-link');
const star = document.getElementById('dev-wallets-star');
const newCreatorLaunch = document.getElementById('new-creator-launch');
const homeLaunches = document.getElementById('home-dev-launches-list');
const homeLaunchesStatus = document.getElementById('home-dev-launches-status');
const pumpCoins = document.getElementById('home-pump-watch-coins');
const pumpStatus = document.getElementById('home-pump-watch-status');
const pumpBubbleStatus = document.getElementById('home-pump-bubblemaps-status');
const pumpCashFeedback = document.getElementById('home-pump-cash-feedback');
const homePositions = document.getElementById('home-positions');
const homePositionsStatus = document.getElementById('home-positions-status');
const pumpActions = new Map();
let purchaseSignals = new Map();
let signalExpiryTimer;
const seenKey = 'walker:dev-wallet-activity-seen';
const currency = new Intl.NumberFormat('pt-BR',{style:'currency',currency:'USD',maximumFractionDigits:0});
const percent = new Intl.NumberFormat('pt-BR',{style:'percent',signDisplay:'exceptZero',maximumFractionDigits:2});
const concentration = new Intl.NumberFormat('pt-BR',{style:'percent',maximumFractionDigits:2});
const positionMoney = new Intl.NumberFormat('pt-BR',{style:'currency',currency:'USD'});
const signedPositionMoney = new Intl.NumberFormat('pt-BR',{style:'currency',currency:'USD',signDisplay:'exceptZero'});
const entryTime = new Intl.DateTimeFormat('pt-BR',{dateStyle:'short',timeStyle:'medium'});
let latestActivity = 0;
let seenAt = Date.now() - 15 * 60_000;
let latestCreatorLaunch = 0;
let creatorLaunchSeenAt = seenAt;
let lastHomeLaunches;
let activityPending = false;
let pumpPending = false;
let pumpPositions = [];
let cashBusy = true;
let sellPosition;
try {
 const saved = Number(localStorage.getItem(seenKey));
 if (saved > 0 && saved <= Date.now()) seenAt = saved;
 const savedLaunch = Number(localStorage.getItem(launchSeenKey));
 if (savedLaunch > 0 && savedLaunch <= Date.now()) creatorLaunchSeenAt = savedLaunch;
} catch {}

function updateStar() {
 star.hidden = latestActivity <= seenAt;
 newCreatorLaunch.hidden = latestCreatorLaunch <= creatorLaunchSeenAt;
}

function renderLaunchMetrics(details,{entryUsd,entryAt,currentUsd,currentAt} = {}) {
 const now = Date.now();
 const hasEntry = Number.isFinite(entryUsd) && entryUsd > 0;
 const hasCurrent = Number.isFinite(currentUsd) && currentUsd > 0 &&
  currentAt <= now && currentAt > now - 3 * 60_000;
 const change = hasEntry && hasCurrent ? currentUsd / entryUsd - 1 : null;
 details.replaceChildren();
 addMetric(details,'Market cap de entrada',hasEntry ? currency.format(entryUsd) : 'Sem registro');
 if (hasEntry && Number.isFinite(entryAt)) {
  details.lastElementChild.title = 'Cotação registrada em ' + entryTime.format(entryAt);
 }
 addMetric(details,'Market cap atual',hasCurrent ? currency.format(currentUsd) : 'Sem cotação');
 addMetric(details,'Variação desde a entrada',change === null ? '—' : percent.format(change),
  change > 0 ? 'positive' : change < 0 ? 'negative' : '');
}


function homeTokenHeading(trade, metadata, fallbackImage) {
 const heading = document.createElement('div');
 heading.className = 'home-token-heading';
 const token = document.createElement('div');
 heading.append(token);
 showResultToken(token,trade,metadata,fallbackImage);
 if (typeof trade.mint === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(trade.mint)) {
  const link = document.createElement('a');
  link.className = 'home-token-dex-link';
  link.href = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(trade.pair ?? '')
   ? 'https://dexscreener.com/solana/' + trade.pair
   : 'https://dexscreener.com/search?' + new URLSearchParams({q:trade.mint});
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.textContent = 'Dex Screener';
  link.setAttribute('aria-label','Dex Screener — ' + (trade.name || trade.symbol || trade.mint));
  heading.append(link);
 }
 return heading;
}

function renderHomeLaunches(launches) {
 const recent = launches.slice(0,6);
 const metadata = loadResultTokens(recent);
 const existing = new Map(Array.from(homeLaunches.children,row=>[row.dataset.launchMint,row]));
 const rows = recent.map(launch=>{
  const {mint,name,platform} = launch;
  const oldRow = existing.get(mint);
  const fallbackImage = platform === 'Pump.fun'
   ? 'https://images.pump.fun/coin-image/' + encodeURIComponent(mint) + '?variant=400x400'
   : undefined;
  if (oldRow?.dataset.launchName === (name ?? '') && oldRow.dataset.launchPlatform === platform) {
   showResultToken(oldRow.firstElementChild.firstElementChild,launch,metadata.get(mint),fallbackImage);
   renderLaunchMetrics(oldRow.lastElementChild,launch.marketCap);
   return oldRow;
  }
  const row = document.createElement('li');
  row.dataset.launchMint = mint;
  row.dataset.launchName = name ?? '';
  row.dataset.launchPlatform = platform;
  const token = homeTokenHeading(launch,metadata.get(mint),fallbackImage);
  token.classList.add('home-dev-launch-token');
  const badge = document.createElement('span');
  badge.className = 'home-dev-launch-badge';
  badge.title = 'Lançamento confirmado de uma carteira de dev monitorada';
  const blueStar = document.createElement('span');
  blueStar.setAttribute('aria-hidden','true');
  blueStar.textContent = '★';
  badge.append(blueStar,'Dev');
  const details = document.createElement('dl');
  details.className = 'home-dev-launch-metrics';
  row.append(token,badge,details);
  renderLaunchMetrics(details,launch.marketCap);
  return row;
 });
 if (rows.length !== homeLaunches.children.length || rows.some((row,index)=>row !== homeLaunches.children[index])) {
  homeLaunches.replaceChildren(...rows);
 }
 homeLaunchesStatus.textContent = rows.length ? '' : 'Nenhum lançamento confirmado.';
}

async function refreshActivity() {
 if (activityPending || document.hidden) return;
 activityPending = true;
 try {
  const [wallets, launches] = await Promise.allSettled([
   servidorCarteiras.read(AbortSignal.timeout(8000)),readCreatorLaunches(),
  ]);
  const registered = wallets.value?.carteiras ?? [];
  const releases = launches.value?.launches ?? [];
  const buys = walletBuys(registered);
  const launched = confirmedLaunches(releases);
  if (launches.status === 'fulfilled') {
   lastHomeLaunches = launched;
   renderHomeLaunches(launched);
  }
  else {
   if (lastHomeLaunches) renderHomeLaunches(lastHomeLaunches);
   homeLaunchesStatus.textContent = 'Não foi possível atualizar os lançamentos.';
  }
  latestCreatorLaunch = Math.max(latestCreatorLaunch,latestLaunchTime(launched));
  for (const time of [...buys.map(wallet => wallet.ocorrido_em), ...launched.map(launch => launch.at)]) {
   if (Number.isFinite(time) && time <= Date.now()) latestActivity = Math.max(latestActivity,time);
  }
  updateStar();
 } finally {
  activityPending = false;
 }
}

devWalletsLink.addEventListener('click',()=>{
 if (star.hidden) return;
 seenAt = latestActivity;
 try { localStorage.setItem(seenKey,String(seenAt)); } catch {}
 updateStar();
});
window.addEventListener('storage',event=>{
 if (event.key===launchSeenKey) {
  const updated = Number(event.newValue);
  if (updated > creatorLaunchSeenAt && updated <= Date.now()) creatorLaunchSeenAt = updated;
  updateStar();
  return;
 }
 if (event.key!==seenKey) return;
 const updated = Number(event.newValue);
 if (updated > seenAt && updated <= Date.now()) seenAt = updated;
 updateStar();
});

function addMetric(list,label,value,className='') {
 const group = document.createElement('div');
 const title = document.createElement('dt');
 const metric = document.createElement('dd');
 title.textContent = label;
 metric.textContent = value;
 metric.className = className;
 group.append(title,metric);
 list.append(group);
}

export function renderHomePositions(positions) {
 if (!homePositions) return;
 if (!positions) {
  homePositionsStatus.textContent = 'Não foi possível atualizar as posições.';
  return;
 }
 const metadata = loadResultTokens(positions);
 homePositions.replaceChildren(...positions.map(position => {
  const row = document.createElement('li');
  const details = document.createElement('div');
  details.append(homeTokenHeading(position,metadata.get(position.mint)));
  const entry = document.createElement('span');
  entry.className = 'trade-symbol';
  entry.textContent = 'Entrada · ' + positionMoney.format(position.initialEntryUsd ?? position.sizeUsd);
  details.append(entry);
  const alert = entryAlertText(position.entryAlert);
  if (alert) {
   const note = document.createElement('span');
   note.className = 'trade-symbol entry-dev-alert';
   note.textContent = alert;
   details.append(note);
  }
  const result = document.createElement('strong');
  const value = currentPositionValue(position);
  const pnl = value?.pnl;
  result.className = 'home-position-pnl';
  result.classList.toggle('positive', pnl > 0);
  result.classList.toggle('negative', pnl < 0);
  result.textContent = Number.isFinite(pnl) ? signedPositionMoney.format(pnl) : '—';
  result.title = Number.isFinite(pnl) ? (value.estimated ? 'Resultado estimado' : 'Resultado em aberto') : 'Aguardando cotação';
  row.append(details,result);
  return row;
 }));
 homePositionsStatus.textContent = positions.length ? '' : 'Nenhuma posição aberta.';
}

export function updatePumpPositions(positions,busy,onClose) {
 pumpPositions = positions;
 cashBusy = busy;
 sellPosition = onClose;
 renderPumpCash();
}

export function placePumpCashFeedback(mint) {
 if (mint) pumpCashFeedback.dataset.mint = mint;
 const actions = pumpActions.get(pumpCashFeedback.dataset.mint);
 const target = actions?.parentElement ?? pumpCoins.parentElement;
 if (pumpCashFeedback.parentElement !== target) target.append(pumpCashFeedback);
}

export function hasPumpPurchaseSignal(mint) {
 return purchaseSignals.get(mint)?.expiresAt > Date.now();
}

function updatePumpPurchaseSignals() {
 clearTimeout(signalExpiryTimer);
 renderPumpCash();
 document.dispatchEvent(new Event('walker-purchase-signals'));
 const nextExpiry = Math.min(...[...purchaseSignals.values()].map(signal=>signal.expiresAt).filter(at=>at>Date.now()));
 if (Number.isFinite(nextExpiry)) signalExpiryTimer = setTimeout(updatePumpPurchaseSignals,nextExpiry-Date.now()+20);
}

const manualSize = document.getElementById('manual-size');
const buyCurrency = new Intl.NumberFormat('pt-BR',{style:'currency',currency:'USD'});
manualSize?.addEventListener('input',renderPumpCash);

function renderPumpCash() {
 for (const [mint, actions] of pumpActions) {
  const matches = pumpPositions.filter(trade => trade.mint === mint && typeof trade.id === 'string');
  const buy = actions.firstElementChild;
  const approved = hasPumpPurchaseSignal(mint) && purchaseSignals.get(mint).pair===actions.dataset.pair;
  const indicator = actions.parentElement.querySelector('.home-pump-signal');
  indicator.classList.toggle('approved',approved);
  indicator.textContent = matchLabel(matches.length,approved,cashBusy);
  buy.hidden = matches.length > 0;
  const validSize = manualSize?.validity.valid && Number.isFinite(manualSize.valueAsNumber);
  buy.textContent = validSize ? 'Comprar ' + buyCurrency.format(manualSize.valueAsNumber) : 'Comprar';
  buy.setAttribute('aria-label',buy.textContent + ' de ' + actions.dataset.coinName + ' no simulador');
  buy.disabled = cashBusy || !approved || !validSize;
  const existing = new Map(Array.from(actions.querySelectorAll('[data-position-id]'), button => [button.dataset.positionId, button]));
  for (const [index, trade] of matches.entries()) {
   const button = existing.get(trade.id) ?? document.createElement('button');
   const reserve = trade.reserve || trade.id.startsWith('reserve:');
   const entry = matches.length > 1 && Number.isFinite(trade.entryAt) ? ' · ' + entryTime.format(trade.entryAt) : '';
   button.type = 'button';
   button.dataset.positionId = trade.id;
   button.textContent = (reserve ? 'Cash da reserva' : 'Cash') + entry;
   button.setAttribute('aria-label',button.textContent + ' de ' + actions.dataset.coinName);
   button.disabled = cashBusy || Boolean(trade.quoteStale);
   button.title = trade.quoteStale ? 'Aguardando cotação válida para encerrar' : '';
   button.onclick = () => sellPosition(trade.id,actions.dataset.coinName);
   if (actions.children[index + 1] !== button) actions.insertBefore(button,actions.children[index + 1] ?? null);
   existing.delete(trade.id);
  }
  for (const button of existing.values()) button.remove();
 }
}

function matchLabel(hasPosition,approved,busy) {
 if (hasPosition) return 'Posição já aberta no simulador';
 if (!approved) return 'Em observação · aguardando sinal de compra';
 return busy ? 'Sinal válido · aguardando atualização do simulador' : 'Compra liberada no simulador';
}

function renderPumpCoins(coins) {
 const metadata = loadResultTokens(coins);
 pumpBubbleStatus.hidden = true;
 if (pumpCashFeedback.parentElement !== pumpCoins.parentElement) pumpCoins.after(pumpCashFeedback);
 pumpActions.clear();
 pumpCoins.replaceChildren(...coins.map(coin=>{
  const card = document.createElement('li');
  card.className = 'home-pump-coin';
  card.dataset.pumpMint = coin.mint;
  const title = homeTokenHeading(coin,Promise.resolve(metadata.get(coin.mint)).then(token=>({
   ...token,
   image:token?.image ?? 'https://images.pump.fun/coin-image/' + encodeURIComponent(coin.mint) + '?variant=400x400',
  })));
  const details = document.createElement('dl');
  const actions = document.createElement('div');
  const map = document.createElement('a');
  const mapUrl = new URL('https://v2.bubblemaps.io/map');
  mapUrl.search = new URLSearchParams({address:coin.mint,chain:'solana'});
  map.href = mapUrl.href;
  map.target = '_blank';
  map.rel = 'noopener noreferrer';
  map.className = 'home-pump-map';
  map.textContent = 'Abrir Bubblemaps';
  actions.className = 'home-pump-actions';
  actions.dataset.pair = coin.pair ?? '';
  actions.dataset.coinName = coin.name || coin.symbol || coin.mint;
  const buy = document.createElement('button');
  buy.type = 'button';
  buy.disabled = true;
  buy.dataset.pumpBuy = coin.mint;
  buy.dataset.pumpBuyName = actions.dataset.coinName;
  actions.append(buy);
  pumpActions.set(coin.mint,actions);
  const indicator = document.createElement('p');
  indicator.className = 'home-pump-signal';
  card.append(title,details,indicator,map,actions);
  addMetric(details,'Market cap de entrada', Number.isFinite(coin.entryMarketCap)
   ? currency.format(coin.entryMarketCap) : 'Indisponível');
  const change = coin.change;
  addMetric(details,'Variação desde a entrada', Number.isFinite(change) ? percent.format(change) : 'Indisponível',
   change > 0 ? 'positive' : change < 0 ? 'negative' : '');
  return card;
 }));
 placePumpCashFeedback();
 renderPumpCash();
 pumpStatus.textContent = coins.length ? '' : 'Nenhuma moeda em observação nesta rodada.';
}

function renderPumpMaps({state,maps}) {
 const message = state==='not-configured' ? 'Leitura do Bubblemaps aguarda a chave da API.'
  : state==='unavailable' ? 'Leitura do Bubblemaps indisponível.' : '';
 pumpBubbleStatus.textContent = message;
 pumpBubbleStatus.hidden = !message;
 if (state!=='configured') return;
 for (const card of pumpCoins.children) {
  const summary = maps?.[card.dataset.pumpMint];
  if (summary?.status !== 'available') {
   const status = document.createElement('p');
   status.className = 'simulation';
   status.textContent = summary?.status==='unavailable' ? 'Dados do mapa indisponíveis.' : 'Aguardando dados do mapa.';
   card.querySelector('.home-pump-map').after(status);
   continue;
  }
  const details = card.querySelector('dl');
  if (Number.isFinite(summary.top10Share)) {
   addMetric(details,'Concentração ajustada nas 10 maiores carteiras',concentration.format(summary.top10Share));
  }
  if (Number.isFinite(summary.clusterShare)) {
   addMetric(details,'Maior grupo de carteiras ligadas',concentration.format(summary.clusterShare));
  }
 }
}

async function refreshPumpWatch() {
 if (pumpPending || document.hidden) return;
 pumpPending = true;
 try {
  const [response,signalResponse] = await Promise.all([
   fetch('/api/walker/pump-observacao',{cache:'no-store',signal:AbortSignal.timeout(13_000)}),
   fetch('/api/walker/sinais-de-compra',{cache:'no-store',signal:AbortSignal.timeout(3500)}).catch(()=>null),
  ]);
  if (!response.ok) throw Error('Observação indisponível');
  const {coins} = await response.json();
  const data = signalResponse?.ok ? await signalResponse.json().catch(()=>null) : null;
  const byMint = new Map(Array.isArray(data?.signals) ? data.signals.map(signal=>[signal?.mint,signal]) : []);
  purchaseSignals = new Map(coins.flatMap(({mint,pair})=>{
   const signal = byMint.get(mint);
   return signal?.pair===pair && Number.isFinite(signal?.expiresAt) && signal.expiresAt>Date.now() ? [[mint,signal]] : [];
  }));
  renderPumpCoins(coins);
  updatePumpPurchaseSignals();
  if (!coins.length) return;
  void renderPumpEntryAlerts(coins);
  renderPumpMaps(await readPumpBubbleMaps(coins));
 } catch {
  purchaseSignals.clear();
  updatePumpPurchaseSignals();
  pumpStatus.textContent = 'Atualização das moedas indisponível.';
 } finally {
  pumpPending = false;
 }
}

async function renderPumpEntryAlerts(coins) {
 try {
  await loadEntryAlertSetting();
  const query=new URLSearchParams({mints:coins.map(coin=>coin.mint).join(',')});
  const response=await fetch('/api/walker/alertas-entrada?'+query,{cache:'no-store',signal:AbortSignal.timeout(3500)});
  if (!response.ok) return;
  const {alerts}=await response.json();
  for (const card of pumpCoins.children) {
   card.querySelector('.entry-dev-alert')?.remove();
   const message=entryAlertText(alerts[card.dataset.pumpMint]);
   if (!message) continue;
   const note=document.createElement('p');
   note.className='simulation entry-dev-alert';
   note.textContent=message;
   card.querySelector('dl').after(note);
  }
 } catch {}
}

async function readPumpBubbleMaps(coins) {
 try {
  const query = new URLSearchParams({mints:coins.map(coin=>coin.mint).join(',')});
  const response = await fetch('/api/walker/pump-bubblemaps?'+query,{cache:'no-store',signal:AbortSignal.timeout(3000)});
  if (response.ok) return await response.json();
 } catch {}
 return {state:'unavailable'};
}

function refreshHome() {
 void refreshActivity();
 void refreshPumpWatch();
}
refreshHome();
setInterval(refreshActivity, 15_000);
setInterval(refreshPumpWatch, 30_000);
document.addEventListener('visibilitychange',refreshHome);
window.addEventListener('pageshow',event=>{ if (event.persisted) refreshHome(); });
