const devMeteoraMarkets = [
 {name: 'Meteora DLMM', api: 'https://dlmm.datapi.meteora.ag', route: 'dlmm'},
 {name: 'Meteora DAMM v2', api: 'https://damm-v2.datapi.meteora.ag', route: 'dammv2'},
];
const devGeckoBase = 'https://api.geckoterminal.com/api/v2';
const devGeckoApi = devGeckoBase + '/networks/solana';
const devMarketHour = 3600;
const devMarketDay = 24 * devMarketHour;
const devUsdc = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const devSol = 'So11111111111111111111111111111111111111112';
const devVenueNames = [
 ['meteora', 'Meteora'], ['raydium', 'Raydium'], ['orca', 'Orca'], ['pumpswap', 'PumpSwap'],
 ['pump-fun', 'Pump.fun'], ['pumpfun', 'Pump.fun'], ['lifinity', 'Lifinity'],
];

function devMarketVenue(id) {
 const key = candidateLabel(id).toLowerCase();
 return devVenueNames.find(([prefix]) => key === prefix || key.startsWith(prefix + '-'))?.[1] || key;
}

function devMarketNumber(value) {
 if ((typeof value !== 'number' && typeof value !== 'string') || String(value).trim() === '') return null;
 const number = Number(value);
 return Number.isFinite(number) && number >= 0 ? number : null;
}

function devMarketDate(value) {
 const milliseconds = typeof value === 'number' ? value : Date.parse(value);
 return Number.isFinite(milliseconds) && milliseconds > 0 && milliseconds <= Date.now() ? milliseconds : null;
}

function devMarketRows(rows) {
 if (!Array.isArray(rows)) throw new Error('Resposta de mercados inválida');
 return rows;
}

async function readMeteoraDevMarkets(source, mint) {
 const query = new URLSearchParams({query: mint, page: '1', page_size: '20'});
 const data = await devLookupJson(source.api + '/pools?' + query, 4500);
 return devMarketRows(data?.data ?? (data === null ? [] : undefined)).flatMap(pool => {
  const x = pool?.token_x?.address;
  const y = pool?.token_y?.address;
  if (!validDevWallet(pool?.address) || (x !== mint && y !== mint) || pool.is_blacklisted === true) return [];
  const token = x === mint ? pool.token_x : pool.token_y;
  return [{
   address: pool.address, venue: 'Meteora', pair: candidateLabel(pool.name),
   tokenName: candidateLabel(token.name), tokenSymbol: candidateLabel(token.symbol),
   url: 'https://app.meteora.ag/' + source.route + '/' + pool.address,
   createdAt: devMarketDate(pool.created_at), liquidity: devMarketNumber(pool.tvl),
   volume24h: devMarketNumber(pool.volume?.['24h']),
   nativeCandles: x === mint && y === devUsdc ? source.api : null,
   candleSide: x === mint && (y === devUsdc || y === devSol) ? 'base'
    : y === mint && (x === devUsdc || x === devSol) ? 'quote' : null,
  }];
 });
}

async function readDexScreenerDevMarkets(mint) {
 const data = await devLookupJson('https://api.dexscreener.com/token-pairs/v1/solana/' + mint, 4500);
 return devMarketRows(data ?? []).flatMap(pool => {
  const base = pool?.baseToken?.address;
  const quote = pool?.quoteToken?.address;
  const venue = devMarketVenue(pool?.dexId);
  if (pool?.chainId !== 'solana' || !venue || !validDevWallet(pool.pairAddress) || (base !== mint && quote !== mint)) return [];
  const token = base === mint ? pool.baseToken : pool.quoteToken;
  return [{
   address: pool.pairAddress, venue,
   tokenName: candidateLabel(token.name), tokenSymbol: candidateLabel(token.symbol),
   pair: [pool.baseToken?.symbol, pool.quoteToken?.symbol].map(candidateLabel).filter(Boolean).join(' / '),
   url: 'https://dexscreener.com/solana/' + pool.pairAddress,
   createdAt: devMarketDate(pool.pairCreatedAt), liquidity: devMarketNumber(pool.liquidity?.usd),
   volume24h: devMarketNumber(pool.volume?.h24),
   candleSide: base === mint && (quote === devUsdc || quote === devSol) ? 'base'
    : quote === mint && (base === devUsdc || base === devSol) ? 'quote' : null,
  }];
 });
}

async function readGeckoDevMarkets(mint) {
 const data = await devLookupJson(devGeckoApi + '/tokens/' + mint + '/pools?page=1', 4500);
 return devMarketRows(data?.data ?? (data === null ? [] : undefined)).flatMap(pool => {
  const base = pool?.relationships?.base_token?.data?.id;
  const quote = pool?.relationships?.quote_token?.data?.id;
  const venue = devMarketVenue(pool?.relationships?.dex?.data?.id);
  const item = pool?.attributes;
  if (!validDevWallet(item?.address) || !venue || (base !== 'solana_' + mint && quote !== 'solana_' + mint)) return [];
  return [{
   address: item.address, venue, pair: candidateLabel(item.name),
   url: 'https://www.geckoterminal.com/solana/pools/' + item.address,
   createdAt: devMarketDate(item.pool_created_at), liquidity: devMarketNumber(item.reserve_in_usd),
   volume24h: devMarketNumber(item.volume_usd?.h24),
   candleSide: base === 'solana_' + mint && [devUsdc, devSol].some(address => quote === 'solana_' + address) ? 'base'
    : quote === 'solana_' + mint && [devUsdc, devSol].some(address => base === 'solana_' + address) ? 'quote' : null,
  }];
 });
}

async function searchGeckoDevTokenPairs(query) {
 const params = new URLSearchParams({query, network: 'solana', include: 'base_token,quote_token'});
 const data = await devLookupJson(devGeckoBase + '/search/pools?' + params, 4500);
 const tokens = new Map((Array.isArray(data?.included) ? data.included : []).map(item => [item?.id, item?.attributes]));
 return devMarketRows(data?.data ?? (data === null ? [] : undefined)).flatMap(pool => {
  const base = pool?.relationships?.base_token?.data?.id;
  if (!base?.startsWith('solana_')) return [];
  const token = tokens.get(base);
  const symbol = token?.symbol ?? pool.attributes?.name?.split(' / ')[0];
  return [{
   chainId: 'solana',
   baseToken: {address: base.slice('solana_'.length), name: token?.name, symbol},
   liquidity: {usd: pool.attributes?.reserve_in_usd},
  }];
 });
}

async function scanDevMarkets(mint) {
 const scans = [
  ...devMeteoraMarkets.map(source => ({name: source.name, pending: readMeteoraDevMarkets(source, mint)})),
  {name: 'DEX Screener', pending: readDexScreenerDevMarkets(mint)},
  {name: 'GeckoTerminal', pending: readGeckoDevMarkets(mint)},
 ];
 const settled = await Promise.allSettled(scans.map(scan => scan.pending));
 const pools = new Map();
 const sources = settled.map((entry, index) => {
  const name = scans[index].name;
  if (entry.status === 'rejected') return {name, status: 'indisponivel'};
  for (const pool of entry.value) {
   const previous = pools.get(pool.address);
   if (!previous) {
    pools.set(pool.address, {...pool, sources: [name]});
    continue;
   }
   previous.sources.push(name);
   previous.createdAt ??= pool.createdAt;
   previous.liquidity ??= pool.liquidity;
   previous.volume24h ??= pool.volume24h;
   previous.candleSide ??= pool.candleSide;
   previous.tokenName ||= pool.tokenName;
   previous.tokenSymbol ||= pool.tokenSymbol;
  }
  return {name, status: entry.value.length ? 'encontrou' : 'sem-pools'};
 });
 return {pools: [...pools.values()], sources, checkedAt: new Date().toISOString()};
}

function describeDevMarkets(scan) {
 const markets = new Map();
 const ordered = [...scan.pools].sort((a, b) => (b.liquidity ?? -1) - (a.liquidity ?? -1));
 for (const pool of ordered) {
  if (markets.has(pool.venue)) continue;
  const {venue, pair, url, createdAt, liquidity, volume24h, sources} = pool;
  markets.set(venue, {venue, pair, url, createdAt, liquidity, volume24h, sources});
 }
 const token = ordered.find(pool => pool.tokenName || pool.tokenSymbol);
 return {
  markets: [...markets.values()].slice(0, 8), poolCount: scan.pools.length,
  tokenName: token?.tokenName, tokenSymbol: token?.tokenSymbol, sources: scan.sources, checkedAt: scan.checkedAt,
 };
}

function measureDevMarketDay(rows, start) {
 const byHour = new Map(rows.map(candle => [candle.timestamp, candle]));
 const hours = Array.from({length: 24}, (_, hour) => byHour.get(start + hour * devMarketHour));
 if (hours.some(row => !row || !Number.isFinite(row.high) || row.high <= 0
  || !Number.isFinite(row.close) || row.close <= 0 || !Number.isFinite(row.volume) || row.volume < 0)) return null;
 const volume = hours.reduce((total, row) => total + row.volume, 0);
 if (volume === 0) return null;
 const peak = Math.max(...hours.map(row => row.high));
 return {volume, retention: Math.min(1, hours.at(-1).close / peak)};
}

async function readDevMarketDay(pool) {
 const start = Math.ceil(pool.createdAt / (1000 * devMarketHour)) * devMarketHour;
 const end = start + devMarketDay;
 if (pool.nativeCandles) {
  try {
   const query = new URLSearchParams({timeframe: '1h', start_time: start, end_time: end - 1});
   const data = await devLookupJson(pool.nativeCandles + '/pools/' + pool.address + '/ohlcv?' + query, 3500);
   const stats = measureDevMarketDay(devMarketRows(data?.data ?? []), start);
   if (stats) return {...stats, pool, start, source: 'Meteora'};
  } catch {
   // An independently indexed market can still have candles for the same pool.
  }
 }
 if (!pool.candleSide || start * 1000 < Date.now() - 180 * devMarketDay * 1000) return null;
 const params = new URLSearchParams({
  aggregate: '1', before_timestamp: end, limit: '25', currency: 'usd',
  token: pool.candleSide, include_empty_intervals: 'true',
 });
 const data = await devLookupJson(devGeckoApi + '/pools/' + pool.address + '/ohlcv/hour?' + params, 3500);
 const bars = devMarketRows(data?.data?.attributes?.ohlcv_list ?? []).map(([timestamp, , high, , close, volume]) =>
  ({timestamp, high, close, volume}));
 const stats = measureDevMarketDay(bars, start);
 return stats ? {...stats, pool, start, source: 'GeckoTerminal'} : null;
}

async function scoreDevMarket(scan) {
 const candidates = scan.pools
  .filter(pool => pool.createdAt !== null && (pool.nativeCandles || pool.candleSide)
   && pool.createdAt + (devMarketDay + devMarketHour) * 1000 <= Date.now())
  .sort((a, b) => a.createdAt - b.createdAt);
 if (!candidates.length) return null;
 const firstDay = candidates.filter(pool => pool.createdAt < candidates[0].createdAt + devMarketDay * 1000);
 const selected = firstDay.sort((a, b) => (b.liquidity ?? -1) - (a.liquidity ?? -1)).slice(0, 3);
 const measured = await Promise.allSettled(selected.map(readDevMarketDay));
 const best = measured.flatMap(result => result.status === 'fulfilled' && result.value ? [result.value] : [])
  .sort((a, b) => b.volume - a.volume)[0];
 if (!best) return null;
 return {
  score: Math.round(100 * (20 + 40 * best.retention) / 60),
  retention: best.retention, windowStart: new Date(best.start * 1000).toISOString(),
  venue: best.pool.venue, pair: best.pool.pair, url: best.pool.url, source: best.source,
 };
}
