import {loadResultTokens,showResultToken} from '/walker-result-tokens.mjs';
import {entryAlertText} from '/walker-entry-alert.mjs';

const money = new Intl.NumberFormat('pt-BR', {style: 'currency', currency: 'USD'});
const signedMoney = new Intl.NumberFormat('pt-BR', {style: 'currency', currency: 'USD', signDisplay: 'exceptZero'});
const percent = new Intl.NumberFormat('pt-BR', {style: 'percent', maximumFractionDigits: 2, signDisplay: 'exceptZero'});
const clock = new Intl.DateTimeFormat('pt-BR', {hour: '2-digit', minute: '2-digit', timeZone: 'America/New_York'});
const quoteClock = new Intl.DateTimeFormat('pt-BR', {hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'America/New_York'});

function add(parent, tag, label, className) {
 const node = document.createElement(tag);
 if (label != null) node.textContent = label;
 if (className) node.className = className;
 parent.append(node);
 return node;
}
const trend = value => value > 0 ? 'positive' : value < 0 ? 'negative' : '';

export function currentPositionValue(trade) {
 if (!trade.quoteStale && Number.isFinite(trade.marketValueUsd) && Number.isFinite(trade.unrealizedPnlUsd)) {
  return {amount: trade.marketValueUsd, pnl: trade.unrealizedPnlUsd, estimated: false};
 }
 if (Number.isFinite(trade.indicativeMarketValueUsd) && Number.isFinite(trade.indicativeUnrealizedPnlUsd)) {
  return {amount: trade.indicativeMarketValueUsd, pnl: trade.indicativeUnrealizedPnlUsd, estimated: true};
 }
 return null;
}

export function activeSimulatorPositions(trades) {
 return trades.filter(trade => trade?.state === 'open');
}

function renderResults(list, visible, onClose) {
 const metadata = loadResultTokens(visible);
 const previous = new Map(Array.from(list.children, row => [row.dataset.positionId, row]));
 const wanted = new Set();
 for (const [index, trade] of visible.entries()) {
  let row = previous.get(trade.id);
  const initialEntryUsd = trade.initialEntryUsd;
  const showClose = trade.state === 'open' && Boolean(onClose);
  const content = JSON.stringify([trade.mint, trade.name, trade.symbol, trade.sourceWallet, trade.state, trade.reserve, trade.sizeUsd, initialEntryUsd, trade.entryMarketCapUsd, showClose]);
  if (row?.dataset.content !== content) {
   const expanded = row?.querySelector('.trade-origin')?.open ?? false;
   const replacement = document.createElement('li');
   replacement.dataset.positionId = trade.id;
   replacement.dataset.content = content;
   const name = add(replacement, 'div', null, 'trade-name');
   const origin = add(name, 'details', null, 'trade-origin');
   origin.open = expanded;
   const wallet = trade.sourceWallet;
   add(origin, 'summary', wallet ? 'Carteira ' + wallet.slice(0, 6) + '…' + wallet.slice(-4) : 'Carteira não registrada');
   if (wallet) add(origin, 'code', wallet);
   if (trade.mint) {
    add(origin, 'span', 'Contrato da moeda');
    add(origin, 'code', trade.mint);
   }
   const detail = add(replacement, 'div', null, 'trade-value');
   const hasInitialEntry = Number.isFinite(initialEntryUsd);
   const appliedUsd = hasInitialEntry ? initialEntryUsd : trade.sizeUsd;
   add(detail, 'span', hasInitialEntry ? 'Entrada simulada' : 'Valor aplicado', 'trade-symbol');
   add(detail, 'strong', Number.isFinite(appliedUsd) ? money.format(appliedUsd) : '—');
   if (hasInitialEntry && Number.isFinite(trade.entryMarketCapUsd)) {
    add(detail, 'span', 'Capitalização na entrada · ' + money.format(trade.entryMarketCapUsd), 'trade-symbol');
   }
   if (hasInitialEntry && Number.isFinite(trade.sizeUsd) && Math.abs(trade.sizeUsd - initialEntryUsd) >= 0.01) {
    add(detail, 'span', 'Capital na posição · ' + money.format(trade.sizeUsd), 'trade-symbol');
   }
   add(detail, 'span', '', 'trade-symbol trade-current-value');
   add(detail, 'span', '', 'trade-symbol trade-result');
   add(detail, 'span', '', 'trade-symbol trade-stop');
   if (showClose) {
    const label = trade.reserve ? 'Encerrar reserva' : 'Encerrar posição';
    const button = add(detail, 'button', label, 'trade-close');
    const tokenName = trade.name || trade.symbol || trade.mint;
    if (tokenName) button.setAttribute('aria-label', label + ' de ' + tokenName);
    button.type = 'button';
    button.dataset.positionId = trade.id;
   }
   row?.replaceWith(replacement);
   row = replacement;
  }
  showResultToken(row.firstElementChild, trade, metadata.get(trade.mint));
  const value = currentPositionValue(trade);
  const result = row.querySelector('.trade-result');
  const closed = trade.state === 'closed';
  const pnl = closed ? trade.pnlUsd : value?.pnl;
  const amount = closed && Number.isFinite(pnl) && Number.isFinite(trade.sizeUsd) ? trade.sizeUsd + pnl : value?.amount;
  const current = row.querySelector('.trade-current-value');
  const currentLabel = closed ? 'Valor na saída' : value?.estimated ? 'Valor atual estimado' : 'Valor atual';
  current.textContent = currentLabel + ' · ' + (Number.isFinite(amount) ? money.format(amount) : 'indisponível');
  const rate = Number.isFinite(pnl) && trade.sizeUsd > 0 ? ' · ' + percent.format(pnl / trade.sizeUsd) : '';
  const label = pnl > 0 ? 'Lucro' : pnl < 0 ? 'Prejuízo' : 'Resultado';
  result.textContent = Number.isFinite(pnl)
   ? label + (value?.estimated ? ' estimado' : '') + ' · ' + money.format(Math.abs(pnl)) + rate
   : 'Resultado parcial · falta ' + (trade.valuationMissing ?? 'cotação ou preço de entrada');
  result.className = ['trade-symbol', 'trade-result', trend(pnl)].filter(Boolean).join(' ');
  const stop = row.querySelector('.trade-stop');
  stop.textContent = closed && trade.exitReason === 'Stop-loss'
   ? 'Stop-loss · ' + clock.format(trade.exitAt) + ' · Preço: ' + String(trade.exitPrice)
   : trade.stopAwaitingQuote ? 'Stop aguardando cotação' : '';
  stop.hidden = !stop.textContent;
  const button = row.querySelector('.trade-close');
  if (button) {
   button.disabled = trade.quoteStale || !Number.isFinite(trade.marketValueUsd);
   button.title = button.disabled ? 'Aguardando cotação válida para encerrar' : '';
   button.onclick = () => onClose(trade, button);
  }
  wanted.add(row);
  if (list.children[index] !== row) list.insertBefore(row, list.children[index] ?? null);
 }
 for (const row of Array.from(list.children)) {
  if (!wanted.has(row)) row.remove();
 }
}

export function renderPositions(list, visible, onClose, {compact = false, showTokens = false} = {}) {
 if (showTokens) return renderResults(list, visible, onClose);
 list.replaceChildren();
 for (const trade of visible) {
  const row = add(list, 'li');
  const name = add(row, 'div', null, 'trade-name');
  const tokenName = trade.name || trade.symbol || trade.mint || 'Token';
  const isOpen = trade.state === 'open';
  add(name, 'strong', tokenName, isOpen ? 'open-position-name' : '');
  if (isOpen) add(name, 'span', 'Posição aberta', 'trade-symbol');
  const alert = entryAlertText(trade.entryAlert);
  if (alert) add(name,'span',alert,'trade-symbol entry-dev-alert');
  if (compact) {
   const waitingForQuote = trade.quoteStale || !Number.isFinite(trade.marketValueUsd);
   if (waitingForQuote) add(name, 'span', 'Aguardando cotação válida', 'trade-symbol');
   const button = add(row, 'button', 'Encerrar posição');
   button.type = 'button';
   button.dataset.positionId = trade.id;
   button.disabled = waitingForQuote;
   button.setAttribute('aria-label', 'Encerrar posição de ' + tokenName);
   button.onclick = () => onClose(trade, button);
   continue;
  }
  if (trade.symbol) add(name, 'span', trade.symbol, 'trade-symbol');
  const detail = add(row, 'div', null, 'trade-value');
  if (isOpen) {
   if (trade.diamond) add(detail, 'span', trade.reserve ? 'Reserva diamante' : 'Candidata a diamante', 'trade-open');
   if (Number.isFinite(trade.marketValueUsd)) {
    const delta = trade.unrealizedPnlUsd;
    add(detail, 'strong', money.format(trade.marketValueUsd) + ' · ' + signedMoney.format(delta), trend(delta));
    add(detail, 'span', (trade.quoteStale ? 'Cotação desatualizada · ' : 'Cotação · ') + quoteClock.format(trade.quoteAt), 'trade-symbol');
   } else add(detail, 'span', 'Aberto · sem cotação', 'trade-open');
   if (onClose) {
    const button = add(detail, 'button', trade.reserve ? 'Encerrar reserva' : 'Encerrar posição');
    button.type = 'button';
    button.dataset.positionId = trade.id;
    button.disabled = !!trade.quoteStale;
    button.onclick = () => onClose(trade, button);
   }
  }
  else {
   const amount = Number.isFinite(trade.pnlUsd) ? signedMoney.format(trade.pnlUsd) : '—';
   const change = Number.isFinite(trade.pnlPct) ? ' · ' + percent.format(trade.pnlPct / 100) : '';
   add(detail, 'strong', amount + change, trend(trade.pnlUsd));
  }
  const timestamp = (isOpen ? trade.entryAt : trade.exitAt) ?? trade.updatedAt;
  if (Number.isFinite(timestamp)) {
   const time = add(detail, 'time', clock.format(timestamp));
   time.dateTime = new Date(timestamp).toISOString();
  }
 }
}

export async function requestClosePosition(id) {
 const response = await fetch('/api/walker/posicoes/encerrar', {
  method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({id}),
  signal: AbortSignal.timeout(8000),
 });
 const next = await response.json();
 if (!response.ok) throw new Error(next.erro || 'Falha ao encerrar a posição.');
 return next;
}

export async function requestBuyPosition(order) {
 const response = await fetch('/api/walker/posicoes/comprar', {
  method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(order),
  signal: AbortSignal.timeout(25_000),
 });
 const next = await response.json();
 if (!response.ok) throw new Error(next.erro || 'Compra simulada indisponível.');
 return next;
}
