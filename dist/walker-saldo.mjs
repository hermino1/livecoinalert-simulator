import {mountPaperAutomatic,mountServerPaperAutomatic,paperPurchaseSize,purchasePercentages,defaultPurchasePercentage} from '/walker-paper-automatic.mjs';
import {showBalance} from '/walker-balance.mjs';
import {activeSimulatorPositions,currentPositionValue,requestBuyPosition,requestClosePosition} from '/walker-posicoes.mjs';
import {startEntryAlertForm} from '/walker-entry-alert.mjs';
import {buyGuestPosition,guestPaths,readGuestPortfolio,sellGuestPosition} from '/walker-guest.mjs';

const by = id => document.getElementById(id);
const list = by('mobile-trades');
const feed = by('mobile-positions-status');
const feedback = by('mobile-trade-feedback');
const balanceStatus = by('balance-status');
const manualMode = by('mobile-mode-manual');
const automaticMode = by('mobile-mode-automatic');
const automaticSize = by('mobile-auto-size');
const modeStatus = by('mobile-mode-status');
const money = new Intl.NumberFormat('pt-BR',{style:'currency',currency:'USD'});
const changePercent = new Intl.NumberFormat('pt-BR',{style:'percent',signDisplay:'exceptZero',maximumFractionDigits:2});
const rows = new Map();
const buyRequests = new Map();
const guestMode = new URLSearchParams(location.search).get('modo')==='visita';
let coins = [];
let positions = [];
let signals = new Map();
let signalsReady = null;
let positionsReady = false;
let availableUsd = 0;
let pending = null;
let lastTradeResult = null;
let refreshing = false;
let watchRefreshing = false;
let revision = 0;
let nextWatchRead = 0;
let purchaseExpiry;

function hasSignal(coin) {
 const signal = signals.get(coin.mint);
 return Boolean(signal && signal.pair === coin.pair && signal.expiresAt > Date.now());
}

function canSell(position) {
 return !position.quoteStale && Number.isFinite(position.marketValueUsd);
}

function buySize(percent) {
 return paperPurchaseSize(availableUsd,percent);
}

function makeRow() {
 const row = document.createElement('li');
 const name = document.createElement('div');
 name.className = 'trade-name';
 const title = document.createElement('strong');
 const note = document.createElement('span');
 note.className = 'trade-symbol';
 const outcome = document.createElement('span');
 outcome.className = 'mobile-trade-outcome';
 outcome.setAttribute('role','status');
 name.append(title,note,outcome);
 const movement = document.createElement('div');
 movement.className = 'mobile-coin-movement';
 const change = document.createElement('strong');
 const basis = document.createElement('span');
 movement.append(change,basis);
 const actions = document.createElement('div');
 actions.className = 'mobile-position-actions';
 const percentage = document.createElement('select');
 for (const value of purchasePercentages) percentage.add(new Option(value+'%',String(value)));
 percentage.value = defaultPurchasePercentage;
 percentage.addEventListener('change',render);
 const button = document.createElement('button');
 button.type = 'button';
 actions.append(percentage,button);
 row.append(name,movement,actions);
 return {row,title,note,outcome,change,basis,percentage,button};
}

function showMovement(change,basis,coin,position) {
 const valuation = position && positionsReady ? currentPositionValue(position) : null;
 const rate = position ? (valuation && position.sizeUsd>0 ? valuation.pnl/position.sizeUsd : null) : coin.change;
 const available = Number.isFinite(rate);
 change.className = rate>0 ? 'positive' : rate<0 ? 'negative' : '';
 change.textContent = available ? changePercent.format(rate) : '—';
 basis.textContent = !available ? 'Sem cotação' : position ? (valuation?.estimated ? 'Desde a compra · estimado' : 'Desde a compra') : 'Desde o radar';
}

function render() {
 clearTimeout(purchaseExpiry);
 const entries = new Map(coins.map(coin=>[coin.mint,{coin}]));
 for (const position of positions) {
  const entry = entries.get(position.mint) ?? {coin:position};
  if (!entry.position || (entry.position.reserve && !position.reserve)) entry.position = position;
  entries.set(position.mint,entry);
 }
 if (pending && !entries.has(pending.coin.mint)) entries.set(pending.coin.mint,{coin:pending.coin});
 let index = 0;
 for (const [mint,{coin,position}] of entries) {
  const card = rows.get(mint) ?? makeRow();
  rows.set(mint,card);
  const {row,title,note,outcome,change,basis,percentage,button} = card;
  row.classList.toggle('mobile-position-open',Boolean(position));
  const name = coin.name || coin.symbol || mint;
  const size = buySize(Number(percentage.value));
  const action = position ? (position.reserve ? 'Vender reserva' : 'Vender') : 'Comprar';
  const working = pending?.coin.mint === mint;
  title.textContent = name;
  const approved = !position && hasSignal(coin);
  note.textContent = position
   ? (canSell(position) ? 'Posição aberta' : 'Posição aberta · aguardando cotação para vender')
   : !approved ? 'Em observação' : size < 1 ? 'Compra mínima de US$ 1' : 'Compra liberada pelo radar';
  showMovement(change,basis,coin,position);
  const result = lastTradeResult?.mint===mint ? lastTradeResult : null;
  const message = result?.message ?? '';
  if (outcome.textContent!==message) outcome.textContent = message;
  outcome.classList.toggle('negative',Boolean(result?.error));
  percentage.hidden = Boolean(position);
  percentage.disabled = Boolean(pending);
  percentage.setAttribute('aria-label','Porcentagem do saldo fictício disponível para comprar '+name);
  button.className = position ? 'mobile-paper-sell' : 'mobile-paper-buy';
  button.disabled = Boolean(pending) || !positionsReady || !(position ? canSell(position) : approved && size >= 1);
  button.textContent = working ? pending.label : position ? action : action + ' · ' + money.format(size);
  button.setAttribute('aria-label', working ? pending.label : action + ' ' + name +
   (position ? ' no simulador' : ' por ' + money.format(size) + ' no simulador'));
  button.onclick = position ? ()=>sell(position,name) : ()=>buy(coin,name,size);
  if (list.children[index] !== row) list.insertBefore(row,list.children[index] ?? null);
  index++;
 }
 for (const [mint,{row}] of rows) {
  if (entries.has(mint)) continue;
  row.remove();
  rows.delete(mint);
  buyRequests.delete(mint);
 }
 list.hidden = !list.children.length;
 const fallback = lastTradeResult && !rows.has(lastTradeResult.mint) ? lastTradeResult.message : '';
 if (feedback.textContent!==fallback) feedback.textContent = fallback;
 feedback.hidden = !fallback;
 const expiry = Math.min(...[...signals.values()].map(signal=>signal.expiresAt).filter(at=>at>Date.now()));
 if (Number.isFinite(expiry)) purchaseExpiry = setTimeout(render,expiry-Date.now()+1);
}

function show(data) {
 showBalance(data,{stackCurrency:true});
 positions = activeSimulatorPositions(data.trades);
 availableUsd = Math.max(0,Number.isFinite(data.summary.availableUsd) ? data.summary.availableUsd : 0);
 for (const position of positions) buyRequests.delete(position.mint);
 positionsReady = true;
 balanceStatus.hidden = true;
}

async function runTrade(coin,label,success,request) {
 pending = {coin,label};
 revision++;
 lastTradeResult = null;
 render();
 try {
  show(await request());
  lastTradeResult = {mint:coin.mint,message:success};
 } catch (error) {
  lastTradeResult = {mint:coin.mint,message:error.message || 'Não foi possível confirmar a operação simulada.',error:true};
 } finally {
  pending = null;
  render();
 }
}

function buy(coin,name,sizeUsd) {
 if (pending || !positionsReady || sizeUsd<1 || !hasSignal(coin) || positions.some(item=>item.mint===coin.mint)) return;
 const prior = buyRequests.get(coin.mint);
 const order = prior?.sizeUsd===sizeUsd ? prior : {mint:coin.mint,sizeUsd,requestId:crypto.randomUUID()};
 buyRequests.set(coin.mint,order);
 return runTrade(coin,'Comprando…','Compra simulada confirmada.',async()=>{
  const next = await (guestMode ? buyGuestPosition(coin,order) : requestBuyPosition(order));
  if (!Array.isArray(next.trades) || !next.trades.some(trade=>trade.mint===coin.mint && trade.state==='open')) {
   throw Error('Não foi possível confirmar uma posição aberta de '+name+'.');
  }
  buyRequests.delete(coin.mint);
  return next;
 });
}

function sell(position,name) {
 if (pending || !positionsReady || !canSell(position) ||
     !window.confirm('Vender '+name+' no simulador?')) return;
 void runTrade(position,'Vendendo…','Venda simulada de '+name+' confirmada.',async()=>{
  const next = await (guestMode ? sellGuestPosition(position) : requestClosePosition(position.id));
  if (!Array.isArray(next.trades) || next.trades.some(trade=>trade.id===position.id && trade.state==='open')) {
   throw Error('Não foi possível confirmar a venda de '+name+'.');
  }
  return next;
 });
}

async function read(path,timeout=8000) {
 const response = await fetch(path,{cache:'no-store',signal:AbortSignal.timeout(timeout)});
 if (path==='/api/sniper/sim' && response.status===401) location.replace('/simulador?modo=visita');
 if (!response.ok) throw Error('Falha de leitura');
 return response.json();
}

function readPortfolio() {
 return guestMode ? readGuestPortfolio() : read('/api/sniper/sim');
}

async function refreshWatch() {
 if (watchRefreshing || Date.now()<nextWatchRead) return;
 watchRefreshing = true;
 nextWatchRead = Date.now()+30_000;
 try {
  const watch = await read(guestMode ? guestPaths.radar : '/api/walker/pump-observacao',13_000);
  if (!Array.isArray(watch?.coins)) throw Error('Lista inválida');
  coins = watch.coins;
  feed.hidden = true;
 } catch {
  coins = [];
  feed.textContent = 'Não foi possível atualizar as moedas do radar.';
  feed.hidden = false;
  nextWatchRead = 0;
 } finally {
  watchRefreshing = false;
  render();
  paperAutomatic?.run();
 }
}

async function refresh() {
 if (document.hidden) return;
 void refreshWatch();
 if (refreshing || pending) return;
 refreshing = true;
 const started = revision;
 try {
  const [trades,purchase] = await Promise.allSettled([
   readPortfolio(),
   read(guestMode ? guestPaths.signals : '/api/walker/sinais-de-compra',5500),
  ]);
  if (started!==revision) return;
  if (trades.status==='fulfilled' && Array.isArray(trades.value?.trades)) show(trades.value);
  else {
   positionsReady = false;
   balanceStatus.textContent = 'Não foi possível atualizar o simulador.';
   balanceStatus.hidden = false;
  }
  signalsReady = purchase.status === 'fulfilled' && Array.isArray(purchase.value?.signals);
  signals = new Map(signalsReady
   ? purchase.value.signals.filter(signal=>signal?.mint && Number.isFinite(signal.expiresAt)).map(signal=>[signal.mint,signal])
   : []);
  render();
  void paperAutomatic?.run();
 } finally {
  refreshing = false;
 }
}

function startGuestSharing() {
 const field = by('guest-share-url');
 const status = by('guest-share-status');
 field.value = new URL('/simulador?modo=visita',location.origin).href;
 by('guest-share').hidden = false;
 by('guest-share-copy').addEventListener('click',async()=>{
  try {
   await navigator.clipboard.writeText(field.value);
   status.textContent = 'Link copiado.';
  } catch {
   field.focus();
   field.select();
   status.textContent = 'Selecione e copie o link.';
  }
 });
}

if (guestMode) {
 document.body.classList.add('walker-guest');
 by('pilot-available-row').querySelector('span').textContent = 'Disponível para simular';
 startGuestSharing();
} else {
 startEntryAlertForm(refresh);
}
const automaticControls = {manualMode,automaticMode,automaticSize,modeStatus};
const paperAutomatic = guestMode ? mountPaperAutomatic({
 ...automaticControls,
 storageKey:'walker:visita:modo:v1',
 manualStatus:'Modo de visita · saldo deste navegador.',
 getState:()=>({pending,positionsReady,positions,availableUsd,signalsReady}),
 getSignals:()=>coins.filter(hasSignal).map(coin=>({...coin,expiresAt:signals.get(coin.mint).expiresAt})),
 async refreshPortfolio() {
  const started = revision;
  const data = await readPortfolio();
  if (started !== revision || !Array.isArray(data?.trades)) return false;
  show(data);
  render();
  return true;
 },
 buy:(coin,size)=>buy(coin,coin.name || coin.symbol || coin.mint,size),
}) : mountServerPaperAutomatic(automaticControls);
window.addEventListener('pageshow',event=>{
 if (event.persisted) void refresh();
});
void refresh();
setInterval(refresh,5000);
document.addEventListener('visibilitychange',()=>{
 if (!document.hidden) {
  nextWatchRead = 0;
  void refresh();
 }
});
