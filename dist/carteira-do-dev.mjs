const element = id => document.getElementById('dev-wallet-' + id);
const form = element('form');
const input = element('address');
const example = element('example');
const retry = element('retry');
const status = element('status');
const result = element('result');
const possibleAddress = /^[A-Za-z0-9]{32,64}$/;
const number = new Intl.NumberFormat('pt-BR');
const usd = new Intl.NumberFormat('pt-BR', {style: 'currency', currency: 'USD', maximumFractionDigits: 0});
const percentage = new Intl.NumberFormat('pt-BR', {style: 'percent', maximumFractionDigits: 1});
const date = new Intl.DateTimeFormat('pt-BR', {
 dateStyle: 'short', timeStyle: 'short', timeZone: 'America/New_York',
});
let queuedSearch;
let activeSearch;

function formatDate(value) {
 const timestamp = typeof value === 'string' ? Date.parse(value) : NaN;
 return Number.isFinite(timestamp) ? date.format(timestamp) : null;
}

function tokenLabel(name, symbol) {
 return name && symbol && name.toLowerCase() !== symbol.toLowerCase() ? name + ' (' + symbol + ')' : name || symbol;
}

function updateSource(item, url, label) {
 item.hidden = !url;
 if (!url) return;
 item.href = url;
 item.textContent = label;
}

function listItems(items) {
 return items.map(text => {
  const item = document.createElement('li');
  item.textContent = text;
  return item;
 });
}

function showHistory(data, noHistory) {
 const metrics = element('metrics');
 const recent = element('recent');
 const coverage = element('coverage');
 const unavailable = data.history === 'indisponivel';
 const available = data.history === 'disponivel' && !noHistory;
 element('history').hidden = !data.creatorSource;
 metrics.hidden = !available;
 recent.hidden = true;
 coverage.textContent = '';
 element('history-status').textContent = unavailable
  ? 'Não foi possível consultar o histórico na PumpData.'
  : data.history === 'sem-historico' ? 'A PumpData não encontrou um histórico para esta carteira.'
  : noHistory ? 'A PumpData registrou zero lançamentos desta carteira na Pump.fun.' : '';
 retry.hidden = !unavailable;
 if (!available) return;

 const rows = [];
 const add = (label, value) => {
  if (value == null) return;
  const row = document.createElement('div');
  const term = document.createElement('dt');
  const detail = document.createElement('dd');
  term.textContent = label;
  detail.textContent = value;
  row.append(term, detail);
  rows.push(row);
 };
 add('Total de lançamentos', number.format(data.launches));
 if (data.graduations !== null) add('Migraram para um pool', number.format(data.graduations));
 if (data.launchesLastWeek !== null) add('Nos últimos 7 dias', number.format(data.launchesLastWeek));
 if (data.bestPeakUsd > 0) add('Maior valor de mercado no 1º dia', usd.format(data.bestPeakUsd));
 add('Último lançamento', formatDate(data.lastLaunch));
 metrics.replaceChildren(...rows);
 const launches = (data.recent ?? []).map(launch => {
  const dateLabel = formatDate(launch.created);
  const outcome = launch.graduated === true ? 'Migrou para um pool'
   : launch.graduated === false ? 'Sem migração registrada' : null;
  return [launch.name || 'Lançamento sem nome no índice', dateLabel, outcome].filter(Boolean).join(' · ');
 });
 element('launches').replaceChildren(...listItems(launches));
 recent.hidden = launches.length === 0;
 const updated = formatDate(data.asOf);
 coverage.textContent = updated ? 'Histórico indexado em ' + updated + ' · Nova York' : '';
}

function showRating(data, noHistory) {
 const score = element('score');
 const coverage = element('score-coverage');
 const marketDetail = element('market-score-detail');
 const marketScore = data.marketScore;
 const hasScore = Number.isFinite(data.score);
 const hasMarketScore = Number.isFinite(marketScore?.score);
 score.textContent = !data.creatorSource ? 'Criador não confirmado'
  : hasMarketScore ? number.format(marketScore.score) + ' / 100'
  : data.history === 'indisponivel' ? 'Não calculada'
  : noHistory ? 'Sem histórico para calcular'
  : hasScore ? number.format(data.score) + ' / 100' : 'Sem dados para calcular';
 coverage.hidden = !hasScore || !data.scoreCoverage;
 if (!coverage.hidden) {
  const launches = number.format(data.launches) + (data.launches === 1 ? ' lançamento registrado' : ' lançamentos registrados');
  coverage.textContent = launches + ' · ' + data.scoreCoverage.measured + ' de ' + data.scoreCoverage.total + ' critérios com dados';
 }
 marketDetail.hidden = !hasMarketScore;
 element('market-score-unavailable').hidden = !data.creatorSource || hasScore || hasMarketScore || !data.marketScan?.poolCount;
 if (hasMarketScore) {
  updateSource(element('market-score-source'), marketScore.url, marketScore.venue + ' · ' + marketScore.pair + ' · dados de ' + marketScore.source);
 }
 const messages = [];
 if (hasMarketScore) {
  messages.push('Houve negociação nas 24 horas a partir de ' + formatDate(marketScore.windowStart)
   + ' (Nova York). O preço fechou em ' + percentage.format(marketScore.retention) + ' do pico desse período.');
 }
 if (hasScore && data.graduations != null) {
  messages.push(number.format(data.graduations) + ' de ' + number.format(data.launches)
   + ' lançamentos migraram para um pool.');
 }
 if (hasScore && data.launchActivity) {
  messages.push(number.format(data.launchActivity.inactive) + ' de ' + number.format(data.launchActivity.measured)
   + ' lançamentos com medição ficaram sem negociação no primeiro dia.');
 }
 if (hasScore && data.price) {
  messages.push(number.format(data.price.steepDrops) + ' de ' + number.format(data.price.measured)
   + ' lançamentos recentes fecharam o primeiro dia pelo menos 80% abaixo do pico.');
 }
 if (hasScore && data.earlyExits) {
  messages.push('Saída total da carteira criadora em até 10 segundos em '
   + percentage.format(data.earlyExits.share) + ' de uma amostra de '
   + number.format(data.earlyExits.measured) + ' lançamentos.');
 }
 element('signals').replaceChildren(...listItems(messages));
 element('signals').hidden = messages.length === 0;
 element('method').hidden = !hasScore;
 element('rating').hidden = false;
}

function showMarkets(scan) {
 element('markets').hidden = !scan;
 if (!scan) return;
 const unavailable = scan.sources.filter(source => source.status === 'indisponivel').map(source => source.name);
 const checked = scan.sources.filter(source => source.status !== 'indisponivel').map(source => source.name);
 element('market-summary').textContent = scan.poolCount
  ? number.format(scan.poolCount) + (scan.poolCount === 1 ? ' pool encontrado.' : ' pools encontrados.')
  : checked.length ? 'Nenhum pool encontrado nas fontes que responderam.' : 'As fontes de mercado estão indisponíveis agora.';
 element('market-list').replaceChildren(...scan.markets.map(market => {
  const row = document.createElement('li');
  const link = document.createElement('a');
  link.href = market.url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.textContent = [market.venue, market.pair].filter(Boolean).join(' · ');
  row.append(link);
  const metrics = [];
  if (market.liquidity != null) metrics.push('liquidez ' + usd.format(market.liquidity));
  if (market.volume24h != null) metrics.push('volume de 24 h ' + usd.format(market.volume24h));
  if (metrics.length) {
   const detail = document.createElement('span');
   detail.textContent = ' · ' + metrics.join(' · ');
   row.append(detail);
  }
  return row;
 }));
 const consulted = checked.length ? 'Consulta em ' + formatDate(scan.checkedAt) + ' (Nova York) · ' + checked.join(', ') + '.' : '';
 const failed = unavailable.length ? ' Fontes sem resposta · ' + unavailable.join(', ') + '.' : '';
 element('market-sources').textContent = (consulted + failed).trim();
}

function showResult(data) {
 element('token').textContent = tokenLabel(data.name || data.marketScan?.tokenName,
  data.symbol || data.marketScan?.tokenSymbol) || 'Moeda da Solana';
 element('selection').textContent = data.multipleMatches
  ? 'Entre as moedas que mais corresponderam à busca, o Walker analisou a que tem o par com maior liquidez.' : '';
 element('creator').hidden = false;
 element('creator-name').textContent = data.developer || data.creatorWallet || (data.creatorSource ? 'Criador encontrado, sem nome público nas fontes consultadas.'
  : 'Nenhum criador confirmado.');
 updateSource(element('creator-source'), data.creatorSourceUrl, 'Fonte do dev · ' + data.creatorSource);
 updateSource(element('source'), data.historySourceUrl, 'Fonte do histórico · PumpData');
 const noHistory = data.history === 'sem-historico' || (data.history === 'disponivel' && data.launches === 0);
 showHistory(data, noHistory);
 showMarkets(data.marketScan);
 showRating(data, noHistory);
 result.hidden = false;
 status.textContent = data.resolution === 'indisponivel' ? 'A identificação do dev está indisponível agora.'
  : data.history === 'indisponivel' ? 'Dev encontrado. Histórico indisponível no momento.' : 'Busca concluída.';
}

async function lookup(value) {
 clearTimeout(queuedSearch);
 if (activeSearch?.value === value) return;
 activeSearch?.controller.abort();
 if (value.length < 2) {
  status.textContent = 'Digite pelo menos duas letras ou números.';
  return;
 }
 const controller = new AbortController();
 const search = {value, controller};
 activeSearch = search;
 result.hidden = true;
 form.setAttribute('aria-busy', 'true');
 status.textContent = 'Buscando o dev, o histórico e os mercados…';
 try {
  const field = possibleAddress.test(value) ? 'mint' : 'q';
  const query = new URLSearchParams({[field]: value});
  const response = await fetch('/api/walker/dev-da-moeda?' + query, {signal: controller.signal});
  if (activeSearch !== search) return;
  if (response.redirected || response.status === 401) {
   status.textContent = 'Sua sessão precisa ser renovada. Abra novamente o Walker com sua conta do ChatGPT.';
   return;
  }
  const data = await response.json();
  if (activeSearch !== search) return;
  if (!response.ok) {
   status.textContent = data.erro || 'Não foi possível pesquisar a moeda.';
   return;
  }
  showResult(data);
 } catch {
  if (activeSearch === search && !controller.signal.aborted) {
   status.textContent = 'Não foi possível pesquisar a moeda agora. Tente novamente.';
  }
 } finally {
  if (activeSearch === search) {
   activeSearch = undefined;
   form.removeAttribute('aria-busy');
  }
 }
}

input.addEventListener('input', event => {
 clearTimeout(queuedSearch);
 activeSearch?.controller.abort();
 activeSearch = undefined;
 form.removeAttribute('aria-busy');
 result.hidden = true;
 const value = input.value.trim();
 status.textContent = '';
 if (!event.isComposing && value.length >= 2) {
  queuedSearch = setTimeout(() => void lookup(value), 850);
 }
});

form.addEventListener('submit', event => {
 event.preventDefault();
 void lookup(input.value.trim());
});
example.addEventListener('click', () => {
 input.value = 'TRUMP';
 void lookup(input.value);
});
retry.addEventListener('click', () => {
 void lookup(input.value.trim());
});

const initialQuery = new URLSearchParams(window.location.search).get('moeda');
if (initialQuery) {
 input.value = initialQuery.slice(0, 64);
 void lookup(input.value.trim());
}
