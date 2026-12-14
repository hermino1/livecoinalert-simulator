import {servidorCarteiras} from '/carteiras-acompanhadas.mjs';
import {confirmedLaunches,latestLaunchTime,launchSeenKey,readCreatorLaunches} from '/creator-launches.mjs';
import {millionCapLaunches} from '/launch-million-market-caps.mjs';

const millionList = document.getElementById('launch-million-list');
const millionStatus = document.getElementById('launch-million-status');
const alertsList = document.getElementById('launch-alerts-list');
const alertsStatus = document.getElementById('launch-alerts-status');
const walletsList = document.getElementById('launch-wallets-list');
const walletsStatus = document.getElementById('launch-wallets-status');
const syncButton = document.getElementById('launch-wallets-sync');
const syncStatus = document.getElementById('launch-wallets-sync-status');
const researchEndpoint = '/api/walker/pesquisa-diamante';
const date = new Intl.DateTimeFormat('pt-BR',{
 dateStyle:'short',timeStyle:'short',timeZone:'America/New_York',
});
const currency = new Intl.NumberFormat('pt-BR',{
 style:'currency',currency:'USD',maximumFractionDigits:0,
});
const compactCurrency = new Intl.NumberFormat('pt-BR',{
 style:'currency',currency:'USD',notation:'compact',maximumFractionDigits:2,
});
const percent = new Intl.NumberFormat('pt-BR',{
 style:'percent',maximumFractionDigits:2,signDisplay:'exceptZero',
});
let refreshing = false;
let approvalCheck;
let launchStats = {};
const millionByMint = new Map(millionCapLaunches.map(launch=>[launch.mint,launch]));
const millionCounts = new Map();
for (const {creator} of millionCapLaunches) {
 millionCounts.set(creator,(millionCounts.get(creator)??0)+1);
}

function add(parent,tag,text) {
 const node = document.createElement(tag);
 node.textContent = text;
 parent.append(node);
 return node;
}

function addMillionStar(parent,label) {
 const star = add(parent,'span','★');
 star.className = 'launch-million-star';
 star.title = label;
 star.setAttribute('role','img');
 star.setAttribute('aria-label',label);
}

function renderMillionLaunches(watches) {
 const active = new Set(watches.map(({address})=>address));
 const visible = millionCapLaunches.filter(({creator})=>active.has(creator));
 visible.sort((a,b)=>b.observedCapUsd-a.observedCapUsd);
 millionList.replaceChildren(...visible.map(({name,symbol,mint,creator,signature,observedCapUsd,marketSource})=>{
  const row = document.createElement('li');
  addMillionStar(add(row,'strong',name===symbol ? name : `${name} (${symbol})`),'Passou de US$ 1 milhão');
  add(row,'span',`Market cap observado · ${compactCurrency.format(observedCapUsd)}`);
  const token = add(row,'a',mint);
  token.href = 'https://solscan.io/token/'+mint;
  token.className = 'launch-million-mint';
  add(row,'code',creator);
  const links = add(row,'div','');
  links.className = 'launch-million-links';
  add(links,'a','Fonte do market cap').href = marketSource;
  add(links,'a','Criação no Solscan').href = 'https://solscan.io/tx/'+signature;
  return row;
 }));
 const count = visible.length===1 ? '1 lançamento verificado' : `${visible.length} lançamentos verificados`;
 const wallets = new Set(visible.map(({creator})=>creator)).size;
 const walletLabel = wallets===1 ? '1 carteira monitorada' : `${wallets} carteiras monitoradas`;
 millionStatus.textContent = `${count} em ${walletLabel}. Varredura histórica parcial.`;
}

function renderWallets(registered,watches) {
 const byAddress = new Map(registered?.map(({carteira,ativa})=>[
  carteira,{address:carteira,active:ativa},
 ]));
 for (const watch of watches??[]) {
  byAddress.set(watch.address,{...watch,active:true});
 }
 const rows = [];
 let active = 0;
 const sorted = [...byAddress.values()].sort((a,b)=>{
  const first = launchStats[a.address];
  const second = launchStats[b.address];
  return (second?.latestAt??0)-(first?.latestAt??0) || (second?.count??0)-(first?.count??0);
 });
 for (const {address,label,active:enabled,error} of sorted) {
  const row = document.createElement('li');
  if (label) add(row,'strong',label);
  const walletLine = add(row,'div','');
  add(walletLine,'code',address);
  const millionCount = millionCounts.get(address);
  if (enabled&&millionCount) {
   const label = millionCount===1 ? '1 lançamento acima de US$ 1 milhão' : `${millionCount} lançamentos acima de US$ 1 milhão`;
   addMillionStar(walletLine,label);
  }
  const status = error ? 'Falha na última consulta' : enabled ? 'Monitoramento ativo' : 'Pausada no cadastro';
  const statusLine = add(row,'span',status);
  statusLine.className = enabled&&!error ? 'positive' : 'trade-symbol';
  const count = launchStats[address]?.count;
  if (Number.isSafeInteger(count) && count>0) {
   const label = count===1 ? '1 moeda lançada' : `${count} moedas lançadas`;
   const badge = add(statusLine,'span',String(count));
   badge.className = 'launch-wallet-count';
   badge.title = label;
   badge.setAttribute('aria-label',label);
  }
  active += Number(enabled);
  rows.push(row);
 }
 if (registered||watches) walletsList.replaceChildren(...rows);
 if (!registered||!watches) {
  walletsStatus.textContent = 'Não foi possível atualizar a lista completa de carteiras.';
 } else {
  walletsStatus.textContent = rows.length===0 ? 'Nenhuma carteira cadastrada.' :
   `${active} de ${rows.length} carteiras com monitoramento ativo.`;
 }
}

function renderLaunches(launches,watches) {
 const labels = new Map(watches.map(({address,label})=>[address,label]));
 const rows = launches.map(({name,mint,platform,creator,at,signature,marketCap})=>{
  const row = document.createElement('li');
  const title = add(row,'strong',name||'Moeda sem nome');
  if (millionByMint.get(mint)?.creator===creator) addMillionStar(title,'Passou de US$ 1 milhão');
  const time = add(row,'time',date.format(at));
  time.dateTime = new Date(at).toISOString();
  add(row,'span',platform).className = 'trade-symbol';
  if (labels.has(creator)) add(row,'span',labels.get(creator));
  add(row,'code',creator);
  const entryCap = marketCap?.entryUsd;
  const currentCap = marketCap?.currentUsd;
  const hasEntry = Number.isFinite(entryCap)&&entryCap>0;
  const hasCurrent = Number.isFinite(currentCap)&&currentCap>0;
  const entry = add(row,'div','Market cap de entrada · ');
  add(entry,'strong',hasEntry ? currency.format(entryCap) : 'Sem registro');
  const current = add(row,'div','Market cap atual · ');
  add(current,'strong',hasCurrent ? currency.format(currentCap) : 'Sem cotação');
  const change = hasEntry&&hasCurrent ? (currentCap-entryCap)/entryCap : null;
  const variation = add(row,'div','Variação desde a entrada · ');
  const changeValue = add(variation,'strong',change===null ? '—' : percent.format(change));
  if (change>0) changeValue.className = 'positive';
  if (change<0) changeValue.className = 'negative';
  if (mint) {
   const marketLink = add(row,'a','Ver no DexScreener');
   marketLink.href = 'https://dexscreener.com/search?q='+encodeURIComponent(mint);
  }
  const link = add(row,'a','Ver transação no Solscan');
  link.href = 'https://solscan.io/tx/'+encodeURIComponent(signature);
  return row;
 });
 alertsList.replaceChildren(...rows);
 alertsStatus.textContent = rows.length===0 ? 'Nenhum lançamento confirmado.' : 'Horários de Nova York.';
 const latest = latestLaunchTime(launches);
 try {
  if (latest > Number(localStorage.getItem(launchSeenKey))) localStorage.setItem(launchSeenKey,String(latest));
 } catch {}
}

async function readApprovedLaunchFinds() {
 const response = await fetch(researchEndpoint,{cache:'no-store',signal:AbortSignal.timeout(8000)});
 if (!response.ok) throw new Error('Não foi possível consultar as carteiras aprovadas.');
 const {approved} = await response.json();
 const distinct = new Map();
 for (const {record} of approved) {
  const {id, category, creatorAddress} = record;
  if (id && creatorAddress && category !== 'moedas-em-ascensao' && !distinct.has(creatorAddress)) {
   distinct.set(creatorAddress, id);
  }
 }
 return distinct;
}

async function refresh() {
 if (refreshing||document.hidden) return;
 refreshing = true;
 try {
  const [wallets,release] = await Promise.allSettled([
   servidorCarteiras.read(AbortSignal.timeout(8000)),readCreatorLaunches(),
  ]);
  if (release.value?.launchStats) launchStats = release.value.launchStats;
  renderWallets(wallets.value?.carteiras,release.value?.watches);
  if (release.status==='fulfilled') {
   renderMillionLaunches(release.value.watches);
   renderLaunches(confirmedLaunches(release.value.launches),release.value.watches);
   if (!syncButton.disabled) {
    approvalCheck ??= readApprovedLaunchFinds().catch(() => {
     approvalCheck = null;
     return null;
    });
    const approved = await approvalCheck;
    if (approved) {
     const monitored = new Set(release.value.watches.map(watch => watch.address));
     syncButton.hidden = ![...approved.keys()].some(address => !monitored.has(address));
    }
   }
  } else {
   alertsStatus.textContent = 'Não foi possível atualizar os lançamentos.';
  }
 } finally {
  refreshing = false;
 }
}

async function syncWallets() {
 syncButton.disabled = true;
 syncStatus.hidden = false;
 syncStatus.textContent = 'Cadastrando as carteiras aprovadas que ainda faltam.';
 let total = 0;
 try {
  const [approved, {watches}] = await Promise.all([readApprovedLaunchFinds(),readCreatorLaunches()]);
  const monitored = new Set(watches.map(watch => watch.address));
  const missing = [...approved].filter(([address]) => !monitored.has(address));
  for (let start = 0; start < missing.length; start += 5) {
   const results = await Promise.allSettled(missing.slice(start,start+5).map(async ([address,id]) => {
    const response = await fetch(researchEndpoint,{
     method:'POST',headers:{'Content-Type':'application/json'},
     body:JSON.stringify({id}),signal:AbortSignal.timeout(15000),
    });
    if (!response.ok) return false;
    const result = await response.json();
    return result.launchWatch === true && result.record?.creatorAddress === address;
   }));
   total += results.filter(result => result.status === 'fulfilled' && result.value).length;
  }
  const remaining = missing.length - total;
  syncButton.hidden = remaining === 0;
  syncStatus.textContent = remaining ? `${total} cadastradas. ${remaining} ainda aguardam cadastro.`
   : total === 1 ? 'Uma carteira foi cadastrada no alerta.' : `${total} carteiras cadastradas no alerta.`;
 } catch (error) {
  syncStatus.textContent = error.message || 'Não foi possível concluir a sincronização.';
 } finally {
  syncButton.disabled = false;
  await refresh();
 }
}

syncButton.addEventListener('click',syncWallets);
void refresh();
setInterval(refresh,15_000);
document.addEventListener('visibilitychange',refresh);
window.addEventListener('pageshow',event=>{ if (event.persisted) refresh(); });
