import {loadResultTokens,showResultToken} from '/walker-result-tokens.mjs';

const list = document.getElementById('closed-manual-trades');
const status = document.getElementById('closed-manual-status');
const more = document.getElementById('closed-manual-more');
const money = new Intl.NumberFormat('pt-BR', {
 style: 'currency', currency: 'USD', signDisplay: 'exceptZero',
});
const date = new Intl.DateTimeFormat('pt-BR', {
 dateStyle: 'short', timeStyle: 'short', timeZone: 'America/New_York',
});
let cursor = null;
let loading = false;

function renderTrades(trades) {
 const metadata = loadResultTokens(trades);
 const rows = trades.map(trade => {
  const row = document.createElement('li');
  const name = document.createElement('div');
  name.className = 'trade-name';
  const result = document.createElement('div');
  result.className = 'trade-value';
  const value = document.createElement('strong');
  const sign = Math.sign(Math.round(trade.pnlUsd * 100));
  value.className = sign > 0 ? 'positive' : sign < 0 ? 'negative' : '';
  value.textContent = (sign > 0 ? 'Lucro' : sign < 0 ? 'Prejuízo' : 'Resultado') + ' · ' +
   money.format(sign ? trade.pnlUsd : 0);
  const time = document.createElement('time');
  time.dateTime = new Date(trade.exitAt).toISOString();
  time.textContent = date.format(trade.exitAt);
  result.append(value, time);
  row.append(name, result);
  const token = Promise.resolve(metadata.get(trade.mint)).then(details => {
   if (details?.image || !/^[1-9A-HJ-NP-Za-km-z]{28,40}pump$/.test(trade.mint)) return details;
   return {...details, image: 'https://images.pump.fun/coin-image/' + trade.mint + '?variant=400x400'};
  });
  showResultToken(name, trade, token);
  return row;
 });
 list.append(...rows);
}

async function loadResults() {
 if (loading) return;
 loading = true;
 more.disabled = true;
 status.textContent = 'Carregando resultados…';
 try {
  const url = new URL('/api/walker/resultados', location.origin);
  if (cursor) url.searchParams.set('cursor', cursor);
  const response = await fetch(url, {cache: 'no-store', signal: AbortSignal.timeout(8000)});
  if (!response.ok) throw Error('Histórico indisponível');
  const data = await response.json();
  renderTrades(data.trades);
  cursor = data.nextCursor;
  status.textContent = list.children.length ? '' : 'Nenhuma venda de compra manual registrada.';
  more.textContent = 'Carregar anteriores';
  more.hidden = !cursor;
 } catch {
  status.textContent = 'Não foi possível carregar os resultados.';
  more.textContent = 'Tentar novamente';
  more.hidden = false;
 } finally {
  loading = false;
  more.disabled = false;
 }
}

more.addEventListener('click', loadResults);
void loadResults();
