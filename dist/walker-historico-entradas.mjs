import {entryAlertText,loadEntryAlertSetting} from '/walker-entry-alert.mjs';
import {loadResultTokens} from '/walker-result-tokens.mjs';

const byId = id => document.getElementById(id);
const list = byId('entries');
const status = byId('history-status');
const more = byId('history-more');
const money = new Intl.NumberFormat('pt-BR',{style:'currency',currency:'USD'});
const percent = new Intl.NumberFormat('pt-BR',{style:'percent',signDisplay:'exceptZero',maximumFractionDigits:2});
const holderCount = new Intl.NumberFormat('pt-BR');
const holderChange = new Intl.NumberFormat('pt-BR',{signDisplay:'exceptZero'});
const date = new Intl.DateTimeFormat('pt-BR',{
 dateStyle:'short', timeStyle:'short', timeZone:'America/New_York',
});
const dateText = timestamp => Number.isFinite(timestamp) ? date.format(timestamp) : 'Não registrada';
const capText = cap => Number.isFinite(cap) && cap>0 ? money.format(cap) : 'Não registrado';
let cursor = null;
let pending = false;
let viewingOlderEntries = false;

function metric(group, label, value, tone) {
 const row = document.createElement('div');
 const name = document.createElement('dt');
 const data = document.createElement('dd');
 name.textContent = label;
 data.textContent = value;
 if (tone) data.className = tone;
 row.append(name,data);
 group.append(row);
}

function addHolderMetrics(metrics, snapshots) {
 if (!snapshots) return;
 const {central, simulator} = snapshots;
 const describe = sample => {
  if (!sample) return 'Sem registro';
  if (sample.readAt === null) return 'Coletando';
  return Number.isSafeInteger(sample.count) ? holderCount.format(sample.count) : 'Indisponível';
 };
 metric(metrics,'Holders na entrada da Central',describe(central));
 metric(metrics,'Holders na entrada do simulador',describe(simulator));
 if (!Number.isSafeInteger(central?.count) || !Number.isSafeInteger(simulator?.count)) return;
 const difference = simulator.count - central.count;
 const relative = central.count > 0 ? ` (${percent.format(difference / central.count)})` : '';
 const seconds = Math.round((simulator.eventAt - central.eventAt) / 1000);
 const elapsed = `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
 metric(metrics,'Variação de holders',`${holderChange.format(difference)}${relative} em ${elapsed}`);
}

function card(entry, metadata) {
 const item = document.createElement('li');
 const heading = document.createElement('h2');
 const timing = document.createElement('p');
 const metrics = document.createElement('dl');
 const token = entry.name || entry.symbol || entry.mint;
 const ticker = entry.symbol && entry.symbol!==token ? ` (${entry.symbol})` : '';
 const exit = entry.status==='aberta' ? 'Em aberto' : entry.status==='arquivada' ? 'Arquivada' : `Saída ${dateText(entry.exitAt)}`;
 heading.textContent = `${token}${ticker}`;
 timing.className = 'simulation';
 timing.textContent = `Entrada ${dateText(entry.entryAt)} · ${exit}`;
 metric(metrics,'Market cap na Central',capText(entry.centralCap));
 metric(metrics,'Market cap no simulador',capText(entry.simulatorCap));
 addHolderMetrics(metrics,entry.holderSnapshots);
 metric(metrics,'Maior market cap observado',capText(entry.peakCap));
 const gain = entry.returnFraction;
 const result = Number.isFinite(gain) ? percent.format(gain) : 'Indisponível';
 const label = entry.status==='aberta' ? 'Lucro/prejuízo em aberto' : 'Lucro/prejuízo realizado';
 metric(metrics,label,entry.returnIndicative ? `${result} (estimado)` : result,
  gain>0 ? 'positive' : gain<0 ? 'negative' : '');
 if (entry.mint) metric(metrics,'Contrato (Solana)',entry.mint,'entry-mint');
 item.append(heading,timing,metrics);
 if (metadata) void metadata.then(({pairAddress}) => {
  if (!pairAddress || !item.isConnected) return;
  const link = document.createElement('a');
  link.className = 'entry-market-link';
  link.href = 'https://dexscreener.com/solana/' + pairAddress;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.textContent = 'Abrir no DexScreener';
  link.setAttribute('aria-label',`Abrir ${token}${ticker} no DexScreener (nova aba)`);
  metrics.after(link);
 });
 const alert=entryAlertText(entry.entryAlert);
 if (alert) {
  const note=document.createElement('p');
  note.className='simulation entry-dev-alert';
  note.textContent=alert;
  item.append(note);
 }
 return item;
}

async function load(append=false) {
 if (pending) return;
 pending = true;
 more.disabled = true;
 try {
  const url = new URL('/api/walker/historico-entradas',location.origin);
  if (append && cursor) url.searchParams.set('cursor',cursor);
  const response = await fetch(url,{cache:'no-store',signal:AbortSignal.timeout(10_000)});
  if (response.status===401) throw new Error('Entre no Live Coin Alert para ver o histórico.');
  if (!response.ok) throw new Error('Histórico temporariamente indisponível.');
  const {entries,startsAt,nextCursor} = await response.json();
  const tokens = loadResultTokens(entries);
  const items = entries.map(entry => card(entry,tokens.get(entry.mint)));
  if (append) {
   list.append(...items);
   viewingOlderEntries = true;
  }
  else list.replaceChildren(...items);
  byId('history-start').textContent = `Entradas fictícias desde ${dateText(startsAt)} (Nova York).`;
  status.textContent = list.children.length ? '' : 'Nenhuma nova entrada registrada.';
  cursor = nextCursor;
  more.hidden = !cursor;
 } catch (error) {
  status.textContent = error.message || 'Histórico temporariamente indisponível.';
 } finally {
  more.disabled = false;
  pending = false;
 }
}

more.addEventListener('click',()=>void load(true));
setInterval(()=>{
 if (!document.hidden && !viewingOlderEntries) void load();
},15_000);
void loadEntryAlertSetting().catch(()=>{}).finally(()=>load());
