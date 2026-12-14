function validDevWallet(address) {
 if (!validResearchAddress(address)) return false;
 const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
 let numericAddress = 0n;
 for (const character of address) {
  numericAddress = numericAddress * 58n + BigInt(alphabet.indexOf(character));
 }
 const leadingZeroBytes = address.match(/^1*/)[0].length;
 const valueBytes = numericAddress === 0n ? 0 : Math.ceil(numericAddress.toString(16).length / 2);
 return leadingZeroBytes + valueBytes === 32;
}

function summarizeDevWallet(data, recentLaunches) {
 const record = data.record;
 const launches = record?.launches;
 if (!Number.isInteger(launches) || launches < 0) throw new Error('Contagem inválida');

 const graduations = record.graduations;
 const recentlyMeasured = data.last_90_days?.launches_measured;
 const inactive = data.last_90_days?.dead_next_day;
 const exitSample = record.own_coins?.coins;
 const exitShare = record.own_coins?.out_within_10s_share;
 const measuredActivity = recentLaunches.filter(launch => typeof launch.dead_next_day === 'boolean');
 const inactiveLaunches = measuredActivity.filter(launch => launch.dead_next_day).length;
 const priceRetentions = recentLaunches
  .filter(({peak_mult_24h, close_mult_24h}) => Number.isFinite(peak_mult_24h) && peak_mult_24h > 0
   && Number.isFinite(close_mult_24h) && close_mult_24h >= 0)
  .map(({peak_mult_24h, close_mult_24h}) => Math.min(1, close_mult_24h / peak_mult_24h));
 const validGraduations = Number.isInteger(graduations) && graduations >= 0 && graduations <= launches;
 const validActivity = Number.isInteger(recentlyMeasured) && recentlyMeasured > 0
  && Number.isInteger(inactive) && inactive >= 0 && inactive <= recentlyMeasured;
 const validExits = Number.isInteger(exitSample) && exitSample > 0
  && Number.isFinite(exitShare) && exitShare >= 0 && exitShare <= 1;
 const averageRetention = priceRetentions.length
  ? priceRetentions.reduce((sum, retention) => sum + retention, 0) / priceRetentions.length
  : null;
 const criteria = [
  {weight: 20, value: launches > 0 && validGraduations ? graduations / launches : null},
  {weight: 20, value: measuredActivity.length ? 1 - inactiveLaunches / measuredActivity.length : null},
  {weight: 40, value: averageRetention},
  {weight: 20, value: validExits ? 1 - exitShare : null},
 ];
 const measuredCriteria = criteria.filter(({value}) => value !== null);
 const totalWeight = measuredCriteria.reduce((sum, {weight}) => sum + weight, 0);
 const points = measuredCriteria.reduce((sum, {weight, value}) => sum + weight * value, 0);
 const score = launches > 0 && totalWeight > 0 ? Math.round(100 * points / totalWeight) : null;

 return {
  launches,
  score,
  scoreCoverage: {measured: measuredCriteria.length, total: criteria.length},
  graduations: validGraduations ? graduations : null,
  activity: validActivity ? {measured: recentlyMeasured, inactive} : null,
  launchActivity: measuredActivity.length ? {measured: measuredActivity.length, inactive: inactiveLaunches} : null,
  price: priceRetentions.length ? {
   measured: priceRetentions.length,
   steepDrops: priceRetentions.filter(retention => retention <= 0.2).length,
  } : null,
  earlyExits: validExits ? {measured: exitSample, share: exitShare} : null,
 };
}

async function serveDevWallet(request, url) {
 if (!request.headers.get('oai-authenticated-user-id')) {
  return researchResponse({erro: 'Entre com sua conta do ChatGPT.'}, 401);
 }
 if (request.method !== 'GET') return researchResponse({erro: 'Método não permitido.'}, 405);
 const address = url.searchParams.get('carteira')?.trim();
 if (!validDevWallet(address)) return researchResponse({erro: 'Informe um endereço válido da Solana.'}, 400);

 const {status, data} = await readDevWalletHistory(address);
 if (status === 404) return researchResponse({erro: 'Não foi possível consultar a carteira agora. Tente novamente.'}, 502);
 return researchResponse(data, status);
}

async function readDevWalletHistory(address, includeDetails = false) {
 try {
  const response = await fetch('https://pumpdata.fun/free/deployer/' + address, {
   headers: {Accept: 'application/json'},
   signal: AbortSignal.timeout(12000),
   redirect: 'error',
  });
  if (response.status === 429 || response.status === 402) {
   return {status: 429, data: {erro: 'A fonte atingiu o limite de consultas. Tente novamente mais tarde.'}};
  }
  if (response.status === 404) return {status: 404, data: {erro: 'Histórico indisponível na PumpData.'}};
  if (!response.ok) throw new Error('Consulta indisponível');
  const data = await response.json();
  if (data.address !== address) throw new Error('Carteira divergente');
  const recentLaunches = Array.isArray(data.recent_launches)
   ? data.recent_launches.filter(launch => launch && typeof launch === 'object') : [];
  return {status: 200, data: {
   ...summarizeDevWallet(data, recentLaunches),
   ...(includeDetails ? await describeDevHistory(data, recentLaunches) : {}),
   asOf: response.headers.get('X-Data-As-Of'),
  }};
 } catch {
  return {status: 502, data: {erro: 'Não foi possível consultar a carteira agora. Tente novamente.'}};
 }
}

const devLookupOptions = {
 headers: {Accept: 'application/json'},
 redirect: 'error',
};

const knownDevTokens = new Map();

async function devLookupJson(url, timeout = 9000) {
 const response = await fetch(url, {...devLookupOptions, signal: AbortSignal.timeout(timeout)});
 if (response.status === 404) return null;
 if (!response.ok) throw new Error('Fonte indisponível');
 return response.json();
}

function candidateLabel(value) {
 return typeof value === 'string' ? value.trim().slice(0, 100) : '';
}

async function findDevToken(query) {
 const term = query.toLowerCase();
 const known = [...knownDevTokens].find(([, token]) => token.name.toLowerCase() === term || token.symbol.toLowerCase() === term);
 if (known) return {mint: known[0], ...known[1]};

 const params = new URLSearchParams({q: query});
 const searches = await Promise.allSettled([
  devLookupJson('https://api.dexscreener.com/latest/dex/search?' + params, 4500)
   .then(data => Array.isArray(data?.pairs) ? data.pairs : []),
  searchGeckoDevTokenPairs(query),
 ]);
 if (searches.every(source => source.status === 'rejected')) throw new Error('Busca indisponível');
 const pairs = searches.flatMap(source => source.status === 'fulfilled' ? source.value : []);
 const matches = new Map();
 for (const pair of pairs) {
  if (pair?.chainId !== 'solana' || !validDevWallet(pair.baseToken?.address)) continue;
  const {address} = pair.baseToken;
  const name = candidateLabel(pair.baseToken.name);
  const symbol = candidateLabel(pair.baseToken.symbol);
  const exact = name.toLowerCase() === term || symbol.toLowerCase() === term;
  if (!exact && !name.toLowerCase().includes(term) && !symbol.toLowerCase().includes(term)) continue;
  const liquidity = Number(pair.liquidity?.usd);
  const rank = Number.isFinite(liquidity) ? liquidity : 0;
  if (!matches.has(address) || matches.get(address).rank < rank) {
   matches.set(address, {mint: address, name, symbol, rank, exact});
  }
 }
 const ranked = [...matches.values()].sort((a, b) => Number(b.exact) - Number(a.exact) || b.rank - a.rank || a.mint.localeCompare(b.mint));
 if (!ranked.length) return null;
 const {mint, name, symbol, exact} = ranked[0];
 return {mint, name, symbol, multipleMatches: ranked.some((candidate, index) => index > 0 && candidate.exact === exact)};
}

async function describeDevHistory(data, recentLaunches) {
 const newest = recentLaunches.filter(item => validDevWallet(item.mint)).slice(0, 10);
 const names = new Map();
 if (newest.length) {
  try {
   const response = await fetch('https://tokens.carbium.io/tokens/batch', {
    method: 'POST',
    headers: {Accept: 'application/json', 'Content-Type': 'application/json'},
    body: JSON.stringify({mints: newest.map(item => item.mint)}),
    redirect: 'error',
    signal: AbortSignal.timeout(4000),
   });
   if (response.ok) {
    const {items} = await response.json();
    for (const row of Array.isArray(items) ? items : []) {
     const name = candidateLabel(row.name) || candidateLabel(row.symbol);
     if (name && !validDevWallet(name)) names.set(row.mint, name);
    }
   }
  } catch {
   // A failed name lookup still leaves the recorded launch dates and outcomes.
  }
 }
 return {
  launchesLastWeek: Number.isSafeInteger(data.last_7_days?.launches) ? data.last_7_days.launches : null,
  bestPeakUsd: Number.isFinite(data.record.best_peak_usd) ? data.record.best_peak_usd : null,
  lastLaunch: data.record.last_launch,
  doubled: Number.isSafeInteger(data.last_90_days?.doubled) ? data.last_90_days.doubled : null,
  tenfold: Number.isSafeInteger(data.last_90_days?.ten_x) ? data.last_90_days.ten_x : null,
  recent: newest.map(item => ({
   name: names.get(item.mint) || candidateLabel(item.name) || null,
   created: item.created,
   graduated: typeof item.graduated === 'boolean' ? item.graduated : null,
   live: item.live === true,
  })),
 };
}

async function resolveDevToken(mint) {
 const known = knownDevTokens.get(mint);
 if (known) return {...known, resolution: 'identificado', creatorSource: 'Solscan'};
 const settled = await Promise.allSettled([
  devLookupJson('https://pumpdata.fun/free/launch/' + mint),
  devLookupJson('https://api.rugcheck.xyz/v1/tokens/' + mint + '/report'),
 ]);
 const [launch, report] = settled.map(result => result.status === 'fulfilled' && result.value?.mint === mint ? result.value : null);
 const pumpCreator = launch?.deployer?.address;
 const marketCreator = report?.creator;
 const wallet = [pumpCreator, marketCreator].find(candidate => validDevWallet(candidate)
  && candidate !== mint && candidate !== '11111111111111111111111111111111') ?? null;
 const name = candidateLabel(report?.tokenMeta?.name);
 const symbol = candidateLabel(report?.tokenMeta?.symbol);
 if (!wallet) {
  const temporary = settled.some(result => result.status === 'rejected');
  return {
   name, symbol, wallet,
   resolution: temporary ? 'indisponivel' : 'sem-criador',
  };
 }
 const label = candidateLabel(report?.knownAccounts?.[wallet]?.name);
 const developer = label && !validDevWallet(label) && !['creator', 'deployer', 'token creator'].includes(label.toLowerCase()) ? label : null;
 return {name, symbol, wallet, developer, resolution: 'identificado', creatorSource: wallet === pumpCreator ? 'PumpData' : 'RugCheck'};
}

async function serveDevToken(request, url) {
 if (!request.headers.get('oai-authenticated-user-id')) {
  return researchResponse({erro: 'Entre com sua conta do ChatGPT.'}, 401);
 }
 if (request.method !== 'GET') return researchResponse({erro: 'Método não permitido.'}, 405);
 let mint = url.searchParams.get('mint')?.trim();
 let selected;
 if (mint === undefined) {
  const query = url.searchParams.get('q')?.trim().replace(/^\$/, '');
  if (!query || query.length < 2 || query.length > 64) {
   return researchResponse({erro: 'Digite o nome, símbolo ou endereço do token na Solana.'}, 400);
  }
  try {
   selected = await findDevToken(query);
   if (!selected) return researchResponse({erro: 'Nenhuma moeda da Solana encontrada com esse nome.'}, 404);
   mint = selected.mint;
  } catch {
   return researchResponse({erro: 'A busca por nome está indisponível. Tente novamente em instantes.'}, 502);
  }
 }
 if (!validDevWallet(mint)) return researchResponse({erro: 'Informe um endereço válido de token da Solana.'}, 400);

 const marketLookup = scanDevMarkets(mint);
 const {wallet, ...result} = await resolveDevToken(mint);
 const token = {
  ...result,
  name: result.name || selected?.name,
  symbol: result.symbol || selected?.symbol,
  multipleMatches: selected?.multipleMatches === true,
  creatorWallet: wallet,
  creatorSourceUrl: result.creatorSource === 'PumpData' ? 'https://pumpdata.fun/check/' + mint
   : result.creatorSource === 'RugCheck' ? 'https://rugcheck.xyz/tokens/' + mint
   : result.creatorSource === 'Solscan' ? 'https://solscan.io/token/' + mint : null,
 };
 if (!wallet) return researchResponse({...token, marketScan: describeDevMarkets(await marketLookup)});
 const [{status, data}, scan] = await Promise.all([readDevWalletHistory(wallet, true), marketLookup]);
 const history = status === 200 ? 'disponivel' : status === 404 ? 'sem-historico' : 'indisponivel';
 const marketScore = Number.isFinite(data.score) ? null : await scoreDevMarket(scan);
 return researchResponse({...token, history, historySourceUrl: 'https://pumpdata.fun/wallet/' + wallet,
  marketScan: describeDevMarkets(scan), marketScore,
  ...(status === 200 ? data : {score: null})});
}
