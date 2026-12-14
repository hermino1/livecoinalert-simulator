const root = '/api/walker/visita';
const ledgerKey = 'walker:visita:carteira:v1';
const bankroll = 1000;
const initial = () => ({cash:bankroll,trades:[]});
const recentQuotes = new Map();
const pendingQuotes = new Map();

export const guestPaths = {radar:root+'/radar',signals:root+'/sinais'};

function ledger() {
 const saved = localStorage.getItem(ledgerKey);
 return saved ? JSON.parse(saved) : initial();
}

function save(data) {
 localStorage.setItem(ledgerKey,JSON.stringify(data));
}

function updateLedger(operation) {
 return navigator.locks ? navigator.locks.request(ledgerKey,operation) : operation();
}

async function quote(body) {
 const response = await fetch(root+'/cotacao',{
  method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(22_000),
 });
 const data = await response.json();
 if (!response.ok) throw Error(data.erro || 'Cotação indisponível.');
 return data;
}

function marketValue(position) {
 const cached = recentQuotes.get(position.id);
 if (cached && Date.now()-cached.at<10_000) return Promise.resolve(cached);
 if (pendingQuotes.has(position.id)) return pendingQuotes.get(position.id);
 const pending = quote({action:'sell',mint:position.mint,units:position.units})
  .then(data=>{
   const result = {value:data.marketValueUsd,at:Date.now()};
   recentQuotes.set(position.id,result);
   return result;
  }).catch(()=>null).finally(()=>pendingQuotes.delete(position.id));
 pendingQuotes.set(position.id,pending);
 return pending;
}

function report(data) {
 const trades = data.trades.map(trade=>{
  if (trade.state==='closed') return trade;
  const quote = recentQuotes.get(trade.id);
  const fresh = quote && Date.now()-quote.at<15_000;
  return {...trade,quoteStale:!fresh,marketValueUsd:fresh ? quote.value : null,
   unrealizedPnlUsd:fresh ? quote.value-trade.sizeUsd : null};
 });
 const positions = trades.filter(trade=>trade.state==='open');
 const realized = trades.reduce((sum,trade)=>sum+(trade.pnlUsd ?? 0),0);
 return {trades,summary:{bankrollUsd:bankroll,availableUsd:data.cash,balanceUsd:bankroll+realized,
  pnlUsd:realized,open:positions.length,withdrawalNetUsd:0}};
}

function commitSale(data,position,amount) {
 position.state = 'closed';
 position.exitAt = Date.now();
 position.pnlUsd = amount-position.sizeUsd;
 data.cash = Math.round((data.cash+amount)*100)/100;
}

export async function readGuestPortfolio() {
 const open = ledger().trades.filter(trade=>trade.state==='open');
 await Promise.all(open.map(marketValue));
 return updateLedger(()=>{
  const data = ledger();
  const stopped = data.trades.filter(trade=>{
   const last = recentQuotes.get(trade.id);
   return trade.state==='open' && last && Date.now()-last.at<10_000 && last.value<=trade.sizeUsd*0.88;
  });
  for (const trade of stopped) commitSale(data,trade,Math.round(recentQuotes.get(trade.id).value*100)/100);
  if (stopped.length) save(data);
  return report(data);
 });
}

export async function buyGuestPosition(coin,order) {
 const {mint,sizeUsd,requestId:id} = order;
 const validate = data => {
  if (data.trades.some(trade=>trade.state==='open' && trade.mint===mint)) throw Error('Já existe uma posição aberta nessa moeda.');
  if (data.cash<sizeUsd) throw Error('Saldo fictício insuficiente.');
 };
 const prior = ledger();
 if (prior.trades.some(trade=>trade.id===id)) return report(prior);
 validate(prior);
 const {units,marketValueUsd} = await quote({action:'buy',mint,cents:Math.round(sizeUsd*100)});
 return updateLedger(()=>{
  const data = ledger();
  if (data.trades.some(trade=>trade.id===id)) return report(data);
  validate(data);
  data.cash = Math.round((data.cash-sizeUsd)*100)/100;
  data.trades.unshift({id,mint,name:coin.name,symbol:coin.symbol,state:'open',sizeUsd,units,entryAt:Date.now()});
  save(data);
  recentQuotes.set(id,{value:marketValueUsd,at:Date.now()});
  return report(data);
 });
}

export async function sellGuestPosition(position) {
 const {marketValueUsd} = await quote({action:'sell',mint:position.mint,units:position.units});
 return updateLedger(()=>{
  const data = ledger();
  const open = data.trades.find(trade=>trade.id===position.id && trade.state==='open');
  if (!open) throw Error('Essa posição já foi encerrada.');
  commitSale(data,open,Math.round(marketValueUsd*100)/100);
  save(data);
  return report(data);
 });
}
