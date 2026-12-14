import {activeSimulatorPositions,requestClosePosition} from '/walker-posicoes.mjs';

const byId = id => document.getElementById(id);
const list = byId('coins-list');
const operations = byId('operations-list');
const chartPanel = byId('coin-market');
const chart = byId('coin-frame');
const coinsStatus = byId('coins-status');
const closeStatus = byId('coin-close-status');
const validAddress = value => typeof value === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value);
const currency = new Intl.NumberFormat('pt-BR', {style: 'currency', currency: 'USD'});
const priceFormat = new Intl.NumberFormat('pt-BR', {maximumSignificantDigits: 8});
const dateFormat = new Intl.DateTimeFormat('pt-BR', {dateStyle: 'short', timeStyle: 'medium'});
const markets = new Map();
const buttons = new Map();
let coins = new Map();
let selectedMint;
let chartMint;
let refreshing = false;
let closing = false;
let positionRevision = 0;

function formatPrice(price) {
 return Number.isFinite(price) && price > 0 ? priceFormat.format(price) : '—';
}

function formatTime(timestamp) {
 return Number.isFinite(timestamp) && timestamp > 0 ? dateFormat.format(timestamp) : '—';
}

function closePrice(trade) {
 if (Number.isFinite(trade.exitPrice)) return trade.exitPrice;
 // The Walker bridge uses pnl = size * (exit / entry - 1).
 if (trade.entryPrice > 0 && trade.sizeUsd > 0 && Number.isFinite(trade.pnlUsd)) {
  return trade.entryPrice * (1 + trade.pnlUsd / trade.sizeUsd);
 }
 return null;
}

function appendField(details, label, value, result) {
 const group = document.createElement('div');
 const term = document.createElement('dt');
 const description = document.createElement('dd');
 term.textContent = label;
 description.textContent = value;
 if (result > 0) description.className = 'positive';
 if (result < 0) description.className = 'negative';
 group.append(term, description);
 details.append(group);
}

function renderOperations(coin, focusedPosition = document.activeElement?.dataset.positionId) {
 byId('coin-operations').hidden = !coin;
 if (!coin) {
  operations.replaceChildren();
  return;
 }
 const label = coin.name === coin.symbol ? coin.name : coin.name + ' (' + coin.symbol + ')';
 byId('operations-title').textContent = 'Em aberto · ' + label;
 operations.replaceChildren(...coin.trades.map(trade => {
  const item = document.createElement('li');
  const title = document.createElement('h3');
  const details = document.createElement('dl');
  const closed = trade.state === 'closed';
  const pnl = closed ? trade.pnlUsd : trade.quoteStale ? null : trade.unrealizedPnlUsd;
  const reserve = trade.reserve || trade.id.startsWith('reserve:');
  title.textContent = (closed ? 'Encerrada' : 'Em aberto') + (reserve ? ' · Reserva' : '');
  appendField(details, 'Entrada', formatTime(trade.entryAt));
  const cap = trade.entryMarketCapUsd;
  appendField(details, 'Market cap de entrada', Number.isFinite(cap) && cap > 0
   ? currency.format(cap) + (trade.entryMarketCapEstimated ? ' (estimado)' : '')
   : 'Não registrado');
  if (Number.isFinite(trade.initialEntryUsd)) appendField(details, 'Entrada simulada', currency.format(trade.initialEntryUsd));
  appendField(details, 'Valor da posição', Number.isFinite(trade.sizeUsd) ? currency.format(trade.sizeUsd) : '—');
  appendField(details, 'Saída', closed ? formatTime(trade.exitAt) : 'Em aberto');
  appendField(details, 'Preço de saída', closed ? formatPrice(closePrice(trade)) : '—');
  appendField(details, closed ? 'Resultado realizado' : 'Resultado em aberto', Number.isFinite(pnl) ? currency.format(pnl) : '—', pnl);
  item.append(title, details);
  if (!closed) {
   const footer = document.createElement('div');
   footer.className = 'operation-actions';
   if (trade.quoteStale) {
    const quoteStatus = document.createElement('span');
    quoteStatus.className = 'trade-symbol';
    quoteStatus.textContent = 'Aguardando cotação atualizada.';
    footer.append(quoteStatus);
   }
   const button = document.createElement('button');
   button.type = 'button';
   button.className = 'cash-button';
   button.textContent = 'Cash';
   const closeLabel = reserve ? 'Fechar reserva' : 'Fechar posição';
   button.title = closeLabel;
   button.setAttribute('aria-label', 'Cash · ' + closeLabel + ' de ' + coin.name);
   button.dataset.positionId = trade.id;
   button.disabled = closing || Boolean(trade.quoteStale);
   button.addEventListener('click', () => void closePosition(trade, coin, reserve));
   footer.append(button);
   item.append(footer);
  }
  return item;
 }));
 const focusedButton = [...operations.querySelectorAll('button')].find(button => button.dataset.positionId === focusedPosition);
 focusedButton?.focus({preventScroll: true});
}

async function closePosition(trade, coin, reserve) {
 const position = reserve ? 'a reserva fictícia' : 'a posição fictícia';
 if (closing || trade.quoteStale || !window.confirm('Fechar ' + position + ' de ' + coin.name + '?')) return;
 closing = true;
 positionRevision++;
 closeStatus.textContent = 'Fechando no simulador…';
 renderOperations(coins.get(selectedMint));
 let updatedTrades;
 try {
  const {trades} = await requestClosePosition(trade.id);
  if (!Array.isArray(trades)) throw new Error('Não foi possível confirmar o fechamento.');
  updatedTrades = trades;
 } catch (error) {
  closeStatus.textContent = error.message || 'Não foi possível fechar a posição.';
 } finally {
  closing = false;
 }
 if (!updatedTrades) {
  renderOperations(coins.get(selectedMint), trade.id);
  return;
 }
 updatePositions(updatedTrades);
 closeStatus.textContent = reserve ? 'Reserva fechada no simulador.' : 'Posição fechada no simulador.';
 byId(coins.size ? 'operations-title' : 'coins-status').focus({preventScroll: true});
}

function pairUrl(coin) {
 const operationPair = coin?.trades.find(trade => validAddress(trade.pool))?.pool;
 const pairAddress = operationPair ?? markets.get(coin?.mint)?.pairs[0]?.pairAddress;
 return validAddress(pairAddress) ? new URL('/solana/' + pairAddress, 'https://dexscreener.com') : null;
}

function renderChart() {
 const coin = coins.get(chartMint);
 const url = pairUrl(coin);
 chartPanel.hidden = !url;
 if (!url) {
  chart.removeAttribute('src');
  return;
 }
 const name = markets.get(coin.mint)?.pairs[0]?.baseToken?.name || coin.name;
 byId('market-title').textContent = 'DexScreener · ' + name;
 chart.title = 'Gráfico DexScreener de ' + name;
 url.search = new URLSearchParams({embed: '1', theme: 'dark', chartTheme: 'dark', trades: '0', info: '0'});
 if (chart.src !== url.href) chart.src = url.href;
}

function renderCoins() {
 for (const [mint, item] of buttons) {
  if (!coins.has(mint)) {
   item.remove();
   buttons.delete(mint);
  }
 }
 const orderedItems = [];
 for (const coin of coins.values()) {
  let item = buttons.get(coin.mint);
  if (!item) {
   item = document.createElement('li');
   const button = document.createElement('button');
   button.className = 'coin-button';
   button.type = 'button';
   button.addEventListener('click', () => {
    selectedMint = coin.mint;
    renderCoins();
    renderOperations(coins.get(selectedMint));
   });
   const icon = document.createElement('span');
   icon.className = 'coin-icon';
   icon.setAttribute('aria-hidden', 'true');
   const label = document.createElement('span');
   label.append(document.createElement('strong'), document.createElement('small'));
   label.firstElementChild.className = 'open-position-name';
   button.append(icon, label);
   const actions = document.createElement('div');
   actions.className = 'coin-actions';
   const graph = document.createElement('button');
   graph.type = 'button';
   graph.textContent = 'Gráfico';
   graph.setAttribute('aria-controls', 'coin-market');
   graph.addEventListener('click', () => {
    chartMint = selectedMint = coin.mint;
    renderCoins();
    renderOperations(coins.get(selectedMint));
    renderChart();
    chartPanel.scrollIntoView({block: 'start'});
   });
   const dexLink = document.createElement('a');
   dexLink.textContent = 'Abrir no DexScreener';
   dexLink.target = '_blank';
   dexLink.rel = 'noopener noreferrer';
   actions.append(graph, dexLink);
   item.append(button, actions);
   buttons.set(coin.mint, item);
  }
  const button = item.firstElementChild;
  button.setAttribute('aria-pressed', String(coin.mint === selectedMint));
  const [graph, dexLink] = item.lastElementChild.children;
  const url = pairUrl(coin);
  graph.disabled = !url;
  graph.setAttribute('aria-expanded', String(Boolean(url) && chartMint === coin.mint));
  if (url) {
   dexLink.href = url.href;
   dexLink.removeAttribute('aria-disabled');
  } else {
   dexLink.removeAttribute('href');
   dexLink.setAttribute('aria-disabled', 'true');
  }
  const [icon, label] = button.children;
  const pairs = markets.get(coin.mint)?.pairs ?? [];
  const baseToken = pairs[0]?.baseToken;
  const symbol = baseToken?.symbol || coin.symbol;
  label.children[0].textContent = baseToken?.name || coin.name;
  label.children[1].textContent = symbol;
  const pumpPair = pairs.find(pair => pair.dexId === 'pumpfun' || pair.dexId === 'pumpswap');
  const pumpImage = pumpPair && new URL('/coin-image/' + encodeURIComponent(coin.mint) + '?variant=400x400', 'https://images.pump.fun').href;
  const imageUrl = pairs.find(pair => pair.info?.imageUrl)?.info.imageUrl || pumpImage;
  if (icon.dataset.image !== (imageUrl ?? '')) {
   icon.dataset.image = imageUrl ?? '';
   icon.textContent = symbol.slice(0, 2).toUpperCase();
   if (imageUrl) {
    const image = document.createElement('img');
    image.alt = '';
    image.loading = 'lazy';
    image.referrerPolicy = 'no-referrer';
    image.addEventListener('error', () => {
     if (icon.firstElementChild === image) icon.textContent = symbol.slice(0, 2).toUpperCase();
    }, {once: true});
    image.src = imageUrl;
    icon.replaceChildren(image);
   }
  }
  orderedItems.push(item);
 }
 orderedItems.forEach((item, index) => {
  if (list.children[index] !== item) list.insertBefore(item, list.children[index] ?? null);
 });
}

async function loadMarkets(mints) {
 for (let index = 0; index < mints.length; index += 30) {
  const batch = mints.slice(index, index + 30);
  try {
   const response = await fetch('https://api.dexscreener.com/tokens/v1/solana/' + batch.join(','), {
    signal: AbortSignal.timeout(8500),
    referrerPolicy: 'no-referrer',
   });
   if (!response.ok) throw new Error('Falha na consulta de pares');
   const pairs = await response.json();
   if (!Array.isArray(pairs)) throw new Error('Resposta de pares inválida');
   for (const mint of batch) {
    const matching = pairs.filter(pair => pair.chainId === 'solana' && pair.baseToken?.address === mint && validAddress(pair.pairAddress));
    matching.sort((a, b) => (b.liquidity?.usd ?? 0) - (a.liquidity?.usd ?? 0));
    markets.set(mint, {pairs: matching, at: Date.now()});
   }
  } catch {
   for (const mint of batch) {
    if (!markets.get(mint)?.pairs.length) markets.set(mint, {pairs: [], failed: true, at: Date.now()});
   }
  }
  renderCoins();
  renderChart();
 }
}

function updatePositions(trades) {
 const next = new Map();
 const active = activeSimulatorPositions(trades).sort((a, b) => b.entryAt - a.entryAt);
 for (const trade of active) {
  if (!validAddress(trade.mint) || typeof trade.id !== 'string') continue;
  if (!next.has(trade.mint)) {
   next.set(trade.mint, {mint: trade.mint, name: trade.name || trade.symbol || trade.mint,
    symbol: trade.symbol || trade.mint.slice(0, 6), trades: []});
  }
  next.get(trade.mint).trades.push(trade);
 }
 coins = next;
 if (!coins.has(chartMint)) chartMint = undefined;
 if (!coins.has(selectedMint)) selectedMint = coins.keys().next().value;
 coinsStatus.textContent = coins.size ? '' : 'Nenhuma moeda ativa no simulador.';
 renderCoins();
 renderOperations(coins.get(selectedMint));
 renderChart();
}

async function refresh() {
 if (refreshing || closing || document.hidden) return;
 refreshing = true;
 const revision = positionRevision;
 try {
  const response = await fetch('/api/sniper/sim', {cache: 'no-store', signal: AbortSignal.timeout(8000)});
  if (!response.ok) throw new Error('Falha na leitura do simulador');
  const {trades} = await response.json();
  if (!Array.isArray(trades)) throw new Error('Histórico inválido');
  if (revision !== positionRevision) return;
  updatePositions(trades);
  const due = [...coins.keys()].filter(mint => {
   const market = markets.get(mint);
   return !market || (!market.pairs.length && Date.now() - market.at > 30_000);
  });
  if (due.length) await loadMarkets(due);
 } catch {
  if (revision === positionRevision) coinsStatus.textContent = 'Não foi possível atualizar as posições do Walker.';
 } finally {
  refreshing = false;
 }
}

void refresh();
setInterval(refresh, 5000);
document.addEventListener('visibilitychange', refresh);
