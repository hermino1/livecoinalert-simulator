const platformNames = new Map([
 ['solscan.io', 'Solscan'],
 ['pump.fun', 'Pump.fun'],
 ['pumpdata.fun', 'Pumpdata'],
 ['metadao.fi', 'MetaDAO'],
 ['meteora.ag', 'Meteora'],
 ['dexscreener.com', 'DEX Screener'],
 ['gmgn.ai', 'GMGN'],
 ['coinmarketcap.com', 'CoinMarketCap'],
 ['backable.biz', 'Backable'],
 ['geckoterminal.com', 'GeckoTerminal'],
]);

function scanPlatform(url) {
 const domain = [...platformNames.keys()].find(name =>
  url.hostname === name || url.hostname.endsWith('.' + name))
  ?? url.hostname.replace(/^www\./, '');
 const pumpFeed = url.pathname === '/launches/since.json' || url.pathname === '/trending.json'
  || url.pathname.startsWith('/free/launch/') || url.pathname.startsWith('/free/deployer/');
 return domain === 'pumpdata.fun' && pumpFeed ? 'Pump.fun (via Pumpdata)' : platformNames.get(domain) ?? domain;
}

export function createScanSourceList(scan) {
 const groups = new Map();
 for (const [status, links] of [['Consultado', scan.sources], ['Com falha', scan.failedSources]]) {
  for (const link of links) {
   const url = new URL(link);
   if (url.protocol !== 'https:') continue;
   const platform = scanPlatform(url);
   if (!groups.has(platform)) groups.set(platform, new Map());
   const entries = groups.get(platform);
   const previous = entries.get(url.href);
   entries.set(url.href, {
    url,
    status: previous && previous.status !== status ? 'Consultado e com falha' : status,
   });
  }
 }
 if (!groups.size) return null;

 const list = document.createElement('ul');
 list.className = 'scan-source-list';
 for (const [platform, entries] of groups) {
  const item = document.createElement('li');
  const details = document.createElement('details');
  const summary = document.createElement('summary');
  summary.textContent = platform;
  const links = document.createElement('ul');
  links.className = 'scan-source-links';
  const outcomes = new Set();
  for (const {url, status} of entries.values()) {
   outcomes.add(status);
   const entry = document.createElement('li');
   const anchor = document.createElement('a');
   anchor.href = url.href;
   anchor.target = '_blank';
   anchor.rel = 'noopener noreferrer';
   anchor.textContent = url.pathname + url.search + url.hash;
   const note = document.createElement('span');
   note.className = 'diamond-note';
   note.textContent = status;
   entry.append(anchor, note);
   links.append(entry);
  }
  if (outcomes.has('Com falha') || outcomes.has('Consultado e com falha')) {
   const badge = document.createElement('span');
   badge.className = 'diamond-status';
   badge.textContent = outcomes.size === 1 && outcomes.has('Com falha') ? 'Indisponível' : 'Parcial';
   summary.append(' ', badge);
  }
  details.append(summary, links);
  item.append(details);
  list.append(item);
 }
 return list;
}
