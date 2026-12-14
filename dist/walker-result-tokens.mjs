const mintPattern = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const imagePattern = /^https:\/\/(?:cdn|dd)\.dexscreener\.com\//i;
const cache = new Map();
const renderedTokens = new WeakMap();

async function fetchMetadata(mints) {
 try {
  const response = await fetch('https://api.dexscreener.com/tokens/v1/solana/' + mints.join(','), {
   signal: AbortSignal.timeout(8000),
   referrerPolicy: 'no-referrer',
  });
  if (!response.ok) return [];
  const pairs = await response.json();
  return Array.isArray(pairs) ? pairs.filter(pair => pair?.chainId === 'solana') : [];
 } catch {
  return [];
 }
}

export function loadResultTokens(trades) {
 const now = Date.now();
 for (const [mint, item] of cache) {
  if (item.expiresAt <= now) cache.delete(mint);
 }
 const missing = [...new Set(trades.map(trade => trade.mint))]
  .filter(mint => mintPattern.test(mint) && !cache.has(mint));
 for (let offset = 0; offset < missing.length; offset += 30) {
  const mints = missing.slice(offset, offset + 30);
  const request = fetchMetadata(mints);
  for (const mint of mints) {
   const item = {expiresAt: now + 60_000};
   item.value = request.then(pairs => {
    const matching = pairs.filter(pair => pair.baseToken?.address === mint || pair.quoteToken?.address === mint);
    const basePairs = matching.filter(pair => pair.baseToken?.address === mint)
     .sort((a, b) => (b.liquidity?.usd ?? 0) - (a.liquidity?.usd ?? 0));
    const basePair = basePairs[0];
    const token = basePair?.baseToken ?? matching[0]?.quoteToken;
    const image = basePairs.find(pair => imagePattern.test(pair.info?.imageUrl))?.info.imageUrl;
    if (token) item.expiresAt = Date.now() + 300_000;
    const pairAddress = basePairs.find(pair => mintPattern.test(pair.pairAddress))?.pairAddress;
    return {name: token?.name, symbol: token?.symbol, image, pairAddress};
   });
   cache.set(mint, item);
  }
 }
 return new Map(trades.map(trade => [trade.mint, cache.get(trade.mint)?.value]));
}

function knownLabel(label, mint) {
 return typeof label === 'string' && label.trim() && !mintPattern.test(label) &&
  !(typeof mint === 'string' && mint.startsWith(label)) ? label : '';
}

export function showResultToken(parent, trade, metadata, fallbackImage) {
 const previous = renderedTokens.get(parent);
 if (previous) {
  if (metadata && previous.request !== metadata) {
   previous.request = metadata;
   void metadata.then(previous.render);
  }
  return;
 }
 const title = document.createElement('strong');
 const ticker = document.createElement('span');
 ticker.className = 'trade-symbol';
 let lastToken = {};
 let previousImage;
 const render = (token = {}) => {
  lastToken = {
   name: token.name ?? lastToken.name,
   symbol: token.symbol ?? lastToken.symbol,
   image: token.image ?? lastToken.image,
  };
  const {name, symbol, image = fallbackImage} = lastToken;
  const label = knownLabel(name, trade.mint) || knownLabel(trade.name, trade.mint);
  const short = knownLabel(symbol, trade.mint) || knownLabel(trade.symbol, trade.mint);
  const nextTitle = label || short || 'Moeda não identificada';
  const nextTicker = short && short !== nextTitle ? short : '';
  if (title.textContent === nextTitle && ticker.textContent === nextTicker && previousImage === image) return;
  title.textContent = nextTitle;
  ticker.textContent = nextTicker;
  previousImage = image;
  if (image) {
   const logo = document.createElement('img');
   logo.className = 'result-token-logo';
   logo.alt = '';
   logo.loading = 'lazy';
   logo.referrerPolicy = 'no-referrer';
   logo.addEventListener('error', () => {
    if (fallbackImage && image !== fallbackImage) {
     logo.addEventListener('error', () => logo.remove(), {once: true});
     logo.src = fallbackImage;
    } else logo.remove();
   }, {once: true});
   logo.src = image;
   title.prepend(logo);
  }
 };
 parent.prepend(title, ticker);
 renderedTokens.set(parent, {request: metadata, render});
 render();
 if (metadata) void metadata.then(token => { if (title.isConnected) render(token); });
}
