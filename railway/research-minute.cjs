'use strict';

const {createHash, randomUUID, timingSafeEqual} = require('node:crypto');
const {existsSync, mkdirSync} = require('node:fs');
const {createServer} = require('node:http');
const {dirname} = require('node:path');
const {DatabaseSync} = require('node:sqlite');

const minute = 60_000;
const day = 86_400_000;
const quoteBatchSize = 20;
const discoveryChecksPerRound = 2;
const pumpWatchSource = 'Pump.fun em observação';
const discoverySources = ['Pump.fun', 'Dexscreener', 'MetaDAO', 'Backable', 'GMGN', pumpWatchSource];
const watchSourceIndex = discoverySources.indexOf(pumpWatchSource);
const watchSourceBit = 1 << watchSourceIndex;
const dex = 'https://api.dexscreener.com';
const profiles = dex + '/token-profiles/latest/v1';
const rising = 'https://pumpdata.fun/trending.json?window=1h&min_mcap=5000&max_mcap=10000';
const latest = 'https://pumpdata.fun/launches/since.json';
const pumpMigrations = 'https://pumpdata.fun/graduations/since.json';
const meta = 'https://market-api.metadao.fi/api/launches/live';
const heliusDocumentation = 'https://www.helius.dev/docs/billing/credits';
const metaCompaniesUrl = 'https://metadao.fi/companies';
const backableApi = 'https://backable.biz/api/raises/search';
const backableRaises = 'https://backable.biz/raises/';
const gmgnRanking = 'https://papi.gmgn.ai/v1/market/rank';
const gmgnTrending = 'https://gmgn.ai/trend?chain=sol';
const gmgnLimit = 30;
const nyDateTime = new Intl.DateTimeFormat('pt-BR', {
 dateStyle: 'short', timeStyle: 'short', timeZone: 'America/New_York',
});
const walletPattern = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const nyDate = new Intl.DateTimeFormat('en-CA', {timeZone: 'America/New_York'});
const money = new Intl.NumberFormat('pt-BR', {maximumFractionDigits: 0});

const known = value => typeof value === 'string' && walletPattern.test(value);
const label = value => typeof value === 'string' ? value.trim().slice(0, 100) : '';
const number = value => typeof value === 'number' && Number.isFinite(value);
const dayStamp = ms => Date.parse(nyDate.format(ms) + 'T00:00:00Z');
const formatUsd = value => 'US$ ' + money.format(value);

function rows(payload) {
 const data = Array.isArray(payload) ? payload
  : payload?.launches ?? payload?.coins ?? payload?.items ?? payload?.tokens ?? payload?.data ?? payload?.rows;
 if (!Array.isArray(data)) throw new Error('Formato de lista indisponível');
 return data.map(entry => Array.isArray(entry) && Array.isArray(payload.columns)
  ? Object.fromEntries(payload.columns.map((column, index) => [column, entry[index]])) : entry);
}

function trendingRows(payload) {
 const groups = [payload?.new, payload?.hot].filter(Array.isArray);
 if (!groups.length) return rows(payload);
 return groups.flatMap(launches => rows({launches, columns:payload.columns}));
}

function selectMarkets(pairs, mints) {
 const markets = new Map();
 for (const pair of rows(pairs)) {
  const mint = pair?.baseToken?.address;
  if (!mints.has(mint) || pair.chainId !== 'solana' || !known(pair.pairAddress)) continue;
  if (!number(pair.liquidity?.usd)) continue;
  if ((markets.get(mint)?.liquidity?.usd ?? 0) <= pair.liquidity.usd) markets.set(mint, pair);
 }
 return markets;
}

function isRising(pair) {
 return number(pair.marketCap) && pair.marketCap >= 5000 && pair.marketCap <= 10000
  && pair.priceChange?.h1 > 0 && pair.volume?.h1 > 0 && pair.txns?.h1?.buys > 0
  && pair.liquidity?.usd > 0;
}

async function readPumpWatch(now, read) {
 const since = Math.floor(now / 1000) - 3600;
 const feed = await read(`${pumpMigrations}?since=${since}`, {parse:async response => {
  const data = await response.json();
  const asOf = Date.parse(data?.as_of);
  if (!Array.isArray(data?.graduations) || !Number.isFinite(asOf) || asOf < now - 5 * minute || asOf > now + minute) {
   throw new Error('Pumpdata: janela de migrações inválida ou desatualizada');
  }
  return data.graduations;
 }});
 if (!feed) return null;

 const migrations = new Map();
 for (const entry of feed) {
  const migratedAt = entry?.ts * 1000;
  if (known(entry?.mint) && Number.isInteger(entry.ts) && entry.same_second === false &&
      migratedAt >= since * 1000 && migratedAt <= now - 5 * minute) {
   migrations.set(entry.mint, Math.max(migrations.get(entry.mint) ?? 0, migratedAt));
  }
 }
 const mints = [...migrations.keys()].sort((a, b) => migrations.get(b) - migrations.get(a)).slice(0, 30);
 const checked = new Set(mints);
 const pairs = mints.length ? await read(dex + '/tokens/v1/solana/' + mints.join(','), {parse:async response => {
  const data = await response.json();
  if (!Array.isArray(data)) throw new Error('DEX Screener: lista de pares inválida');
  return data;
 }}) : [];
 if (!pairs) return null;

 const candidates = new Map();
 for (const pair of pairs) {
  const mint = pair?.baseToken?.address;
  const liquidity = pair?.liquidity?.usd;
  const volume = pair?.volume?.m5;
  const trades = pair?.txns?.m5;
  if (!checked.has(mint) || pair.chainId !== 'solana' || pair.dexId !== 'pumpswap' || !known(pair.pairAddress) ||
      !number(liquidity) || liquidity < 10_000 || !number(volume) || volume <= 0 ||
      !(trades?.buys > 0 && trades?.sells > 0) || (candidates.get(mint)?.liquidity ?? 0) >= liquidity) continue;
  candidates.set(mint, {
   mint, pair:pair.pairAddress, liquidity, volume,
   marketCap:number(pair.marketCap) && pair.marketCap > 0 ? pair.marketCap : null,
   name:label(pair.baseToken.name) || mint, symbol:label(pair.baseToken.symbol),
   migratedAt:new Date(migrations.get(mint)).toISOString(),
  });
 }
 return {checkedAt:new Date(now).toISOString(), sampled:mints.length,
  candidates:[...candidates.values()].sort((a, b) => b.liquidity - a.liquidity).slice(0, 5)};
}

function getCreateProof(tx, mint, creator) {
 if (tx?.meta?.err !== null) return false;
 const message = tx.transaction?.message;
 const signatures = message?.accountKeys ?? [];
 if (!signatures.some(key => key?.signer && key.pubkey === creator)) return false;
 const instructions = [
  ...(message.instructions ?? []),
  ...(tx.meta.innerInstructions ?? []).flatMap(group => group.instructions ?? []),
 ];
 return instructions.some(instruction =>
  ['spl-token', 'spl-token-2022'].includes(instruction.program)
  && ['initializeMint', 'initializeMint2'].includes(instruction.parsed?.type)
  && instruction.parsed.info?.mint === mint);
}

function observedAuthority(tx, mint) {
 const message = tx?.transaction?.message;
 const instructions = [...(message?.instructions ?? []),
  ...(tx?.meta?.innerInstructions ?? []).flatMap(group => group.instructions ?? [])];
 const authorities = new Set(instructions.flatMap(instruction => {
  const info = instruction.parsed?.info;
  if (!['spl-token', 'spl-token-2022'].includes(instruction.program)
      || !['initializeMint', 'initializeMint2'].includes(instruction.parsed?.type)
      || info?.mint !== mint || !known(info.mintAuthority) || info.mintAuthority === mint) return [];
  return [info.mintAuthority];
 }));
 return authorities.size === 1 ? [...authorities][0] : null;
}

function frequency(launches, now) {
 const counts = [0, 0, 0];
 const today = dayStamp(now);
 const seen = new Set();
 for (const launch of launches) {
  if (!known(launch?.mint) || seen.has(launch.mint)) continue;
  const time = typeof launch.created === 'number' ? launch.created * 1000 : Date.parse(launch.created);
  if (!Number.isFinite(time) || time > now) continue;
  const age = (today - dayStamp(time)) / day;
  if (age >= 1 && age <= 90) {
   counts[Math.floor((age - 1) / 30)]++;
   seen.add(launch.mint);
  }
 }
 return counts;
}

function prelaunchRecord(row, source, observedAt) {
 const title = label(row?.name ?? row?.title ?? row?.project?.name);
 const announced = row?.startDate ?? row?.startAt ?? row?.startsAt ?? row?.launch_start;
 const start = typeof announced === 'number' ? announced * (announced < 1e12 ? 1000 : 1) : Date.parse(announced);
 if (!title || !Number.isFinite(start) || start <= observedAt) return null;
 if (row.eventStatus && !/(^|\/)EventScheduled$/.test(row.eventStatus)) return null;
 if (row.status && !/^(scheduled|upcoming|pending|announced)$/i.test(row.status)) return null;
 let official;
 try {
  official = new URL(row.url ?? row.project?.url ?? '', source);
 } catch {
  return null;
 }
 const host = new URL(source).hostname;
 if (official.protocol !== 'https:' || official.username || official.password
  || (official.hostname !== host && official.hostname !== 'metadao.fi' && official.hostname !== 'backable.biz')
  || !/^\/(companies|raises)\/.+/.test(official.pathname)) return null;
 official.hash = '';
 const dayLabel = nyDateTime.format(start);
 return {id: 'project:' + official.href, category: 'moedas-em-ascensao', title,
  detail: 'Pré-lançamento com início anunciado para ' + dayLabel + ' (Nova York).',
  stage: 'prelaunch', projectUrl: official.href, tokenMint: null, creatorAddress: null, source: official.href};
}

function prelaunchEntries(html) {
 return [...html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)].flatMap(match => {
  try {
   const data = JSON.parse(match[1]);
   return [data].flat().flatMap(item => item?.['@graph'] ?? [item])
    .filter(row => [row?.['@type']].flat().some(type => /Event$/.test(type)));
  } catch {
   return [];
  }
 });
}

function htmlAttribute(tag, name) {
 return tag?.match(new RegExp('\\s' + name + '=["\\x27]([^"\\x27]*)["\\x27]', 'i'))?.[1];
}

function directoryEntries(html) {
 const events = prelaunchEntries(html);
 const companies = [];
 for (const match of html.matchAll(/<article\b[^>]*\bdata-slot=["']company-card["'][^>]*>[\s\S]*?<\/article>/gi)) {
  const card = match[0];
  const link = card.match(/<a\b[^>]*\bdata-slot=["']company-card-link["'][^>]*>/i)?.[0];
  const path = htmlAttribute(link, 'href');
  const name = label(htmlAttribute(link, 'aria-label')?.replace(/&(amp|quot|apos|lt|gt|#39);/g, entity => ({
   '&amp;':'&', '&quot;':'"', '&apos;':"'", '&#39;':"'", '&lt;':'<', '&gt;':'>',
  })[entity]));
  if (!name || !/^\/companies\/[a-z0-9-]+\/?$/i.test(path ?? '')) continue;
  const url = new URL(path, metaCompaniesUrl).href;
  if (/<span\b[^>]*>\s*Live\s*<\/span>/i.test(card)) companies.push({name, url});
  if (/<span\b[^>]*>\s*Upcoming\s*<\/span>/i.test(card)) {
   const startDate = htmlAttribute(card.match(/<time\b[^>]*>/i)?.[0], 'datetime');
   if (Number.isFinite(Date.parse(startDate))) events.push({name, url, startDate, status:'upcoming'});
  }
  companies.push({name, url, listing:true});
 }
 if (!companies.length && !events.length) throw new Error('Diretório MetaDAO indisponível');
 return {events, live:companies.filter(company => !company.listing)};
}

function providerRows(payload, key) {
 if (!Array.isArray(payload?.[key])) throw new Error('Formato de lista indisponível');
 return payload[key];
}

function fundraisingRecord({launchAddress, name, tokenMint, closeAt, projectUrl, source}, observedAt) {
 const title = label(name);
 if (!known(launchAddress) || !title || !Number.isFinite(closeAt) || closeAt <= observedAt) return null;
 return {id:'project:raise:' + launchAddress, category:'moedas-em-ascensao', title, stage:'prelaunch',
  projectUrl:projectUrl ?? null, tokenMint:known(tokenMint) ? tokenMint : null, creatorAddress:null,
  detail:'Captação aberta com encerramento previsto para ' + nyDateTime.format(closeAt) + ' (Nova York). ' +
   'Início da negociação pública sem confirmação nesta leitura.', source};
}

function confirmedZeroSupply(launch, account) {
 if (!(launch?.buyers_first_10s > 0) || !known(launch.mint)) return false;
 const data = account?.value?.data;
 const info = data?.parsed?.info;
 return ['spl-token', 'spl-token-2022'].includes(data?.program)
  && data.parsed.type === 'mint' && info?.isInitialized === true
  && info.supply === '0' && info.mintAuthority === null;
}

function openStorage(path) {
 if (path !== ':memory:' && !existsSync(dirname(path))) mkdirSync(dirname(path), {recursive: true});
 const db = new DatabaseSync(path);
 db.exec(`
  CREATE TABLE IF NOT EXISTS scans (checked_at TEXT PRIMARY KEY, body TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS cards (id TEXT PRIMARY KEY, checked_at TEXT NOT NULL, body TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS cache (key TEXT PRIMARY KEY, expires INTEGER NOT NULL, body TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS exclusions (wallet TEXT PRIMARY KEY, body TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS developer_discoveries (
   mint TEXT PRIMARY KEY, creator TEXT, title TEXT, sources INTEGER NOT NULL,
   seen_at INTEGER NOT NULL, checked_at INTEGER, next_at INTEGER NOT NULL,
   status TEXT NOT NULL DEFAULT 'pending', reason TEXT, signature TEXT, attempts INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS developer_discoveries_due ON developer_discoveries(status, next_at);
  CREATE TABLE IF NOT EXISTS pump_watch_sightings (
   mint TEXT PRIMARY KEY, last_seen_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS approved_research_devs (
   creator TEXT PRIMARY KEY, approved_at INTEGER NOT NULL
  );
 `);
 return db;
}

function listDeveloperDiscoveries(db) {
 return db.prepare(`WITH ranked AS (
  SELECT *, row_number() OVER (PARTITION BY creator ORDER BY checked_at DESC, seen_at DESC, mint) AS position
  FROM developer_discoveries WHERE creator IS NOT NULL AND attempts > 0 AND status <> 'discarded'
   AND NOT EXISTS (SELECT 1 FROM exclusions WHERE wallet = developer_discoveries.creator)
 ) SELECT mint, creator, title, sources, checked_at, status, reason, signature FROM ranked
 WHERE position = 1 ORDER BY checked_at DESC, mint LIMIT 10`).all().map(row => ({
  mint:row.mint, creator:row.creator, title:row.title,
  sources:discoverySources.filter((_, index) => row.sources & (1 << index)),
  checkedAt:new Date(row.checked_at).toISOString(), status:row.status,
  reason:row.reason, signature:row.signature,
 }));
}

async function trackDevelopers(db, now, rpc, {feedRows, risingRows, dexRows, fundraising, gmgnRows, watchCandidates, readPumpCreator}) {
 const observe = db.prepare(`INSERT INTO developer_discoveries (mint, creator, title, sources, seen_at, next_at)
  VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(mint) DO UPDATE SET
  sources = developer_discoveries.sources | excluded.sources,
  creator = coalesce(developer_discoveries.creator, excluded.creator),
  title = coalesce(developer_discoveries.title, excluded.title)
  WHERE (developer_discoveries.sources & excluded.sources) <> excluded.sources
   OR (developer_discoveries.creator IS NULL AND excluded.creator IS NOT NULL)
   OR (developer_discoveries.title IS NULL AND excluded.title IS NOT NULL)`);
 const seen = new Set();
 function add(mint, creator, title, source, observedAt = now) {
  if (!known(mint)) return;
  seen.add(mint);
  observe.run(mint, known(creator) && creator !== mint ? creator : null, label(title) || null,
   1 << source, observedAt, now);
 }
 for (const row of feedRows ?? []) {
  const created = row?.created * 1000;
  add(row?.mint, row?.creator, row?.name, 0, Number.isFinite(created) && created > 0 && created <= now ? created : now);
 }
 for (const row of risingRows ?? []) add(row?.mint ?? row?.address, row?.creator, row?.name, 0);
 for (const row of dexRows ?? []) if (row?.chainId === 'solana') add(row.tokenAddress, null, null, 1);
 for (const row of gmgnRows ?? []) add(row?.address, null, row?.name || row?.symbol, 4);
 for (const row of fundraising) {
  if (row.stage === 'prelaunch' && row.tokenMint) {
   add(row.tokenMint, null, row.title, new URL(row.source).hostname === 'backable.biz' ? 3 : 2);
  }
 }

 const revisitWatch = db.prepare(`UPDATE developer_discoveries SET seen_at = ?, next_at = min(next_at, ?),
  attempts = CASE WHEN status = 'discarded' THEN 0 ELSE attempts END, status = 'pending'
  WHERE mint = ? AND (sources & ?) = 0 AND (status = 'pending' OR reason IN
   ('creation_history_unavailable', 'creation_signature_unavailable', 'creation_transaction_unavailable'))`);
 for (const row of watchCandidates) {
  revisitWatch.run(now, now, row.mint, watchSourceBit);
  add(row.mint, null, row.name, watchSourceIndex);
 }

 const due = db.prepare(`SELECT mint, creator, attempts, sources FROM developer_discoveries
  WHERE status = 'pending' AND next_at <= ? AND seen_at >= ? AND (creator IS NOT NULL) = ?
  ORDER BY attempts DESC, seen_at DESC, mint LIMIT ?`);
 const max = discoveryChecksPerRound;
 const firstWatch = db.prepare(`SELECT mint, creator, attempts, sources FROM developer_discoveries
  WHERE status = 'pending' AND next_at <= ? AND seen_at >= ? AND (sources & ?) != 0
  ORDER BY seen_at, mint LIMIT 1`).get(now, now - 30 * minute, watchSourceBit);
 const ready = [due.all(now, now - 30 * minute, 1, max), due.all(now, now - 30 * minute, 0, max)];
 const selected = [firstWatch, ...ready.flatMap(rows => rows.slice(0, 1)), ...ready.flatMap(rows => rows.slice(1))]
  .filter((row, index, all) => row && all.findIndex(other => other?.mint === row.mint) === index).slice(0, max);
 const update = db.prepare(`UPDATE developer_discoveries SET creator = ?, checked_at = ?, next_at = ?,
  status = ?, reason = ?, signature = ?, attempts = attempts + 1 WHERE mint = ?`);
 const proofCache = db.prepare('SELECT body FROM cache WHERE key = ? AND expires > ?');
 const saveProof = db.prepare('INSERT OR REPLACE INTO cache VALUES (?, ?, ?)');
 const counts = {tokensObserved:seen.size, checked:selected.length, confirmed:0, discarded:0, pending:0, reasons:{}};
 const confirmedWallets = new Set();
 for (const result of await Promise.all(selected.map(async candidate => {
  const {mint, creator, attempts} = candidate;
  const key = 'mint:' + mint;
  const hit = proofCache.get(key, now);
  const proof = hit ? JSON.parse(hit.body) : null;
  if (known(proof?.creator) && (!creator || proof.creator === creator)) {
   return {mint, creator:proof.creator, signature:proof.signature, status:'confirmed', reason:'creation_verified'};
  }
  const retry = reason => ({mint, creator, status:attempts < 2 ? 'pending' : 'discarded', reason});
  const signatures = await rpc('getSignaturesForAddress', [mint, {limit:1000, commitment:'finalized'}]);
  if (!Array.isArray(signatures) || !signatures.length) return retry('creation_history_unavailable');
  if (signatures.length === 1000) return {mint, creator, status:'discarded', reason:'history_window_exhausted'};
  const first = signatures.at(-1);
  if (!first?.signature || first.err !== null) return retry('creation_signature_unavailable');
  const tx = await rpc('getTransaction', [first.signature, {
   encoding:'jsonParsed', commitment:'finalized', maxSupportedTransactionVersion:0,
  }]);
  if (!tx) return retry('creation_transaction_unavailable');
  const authority = observedAuthority(tx, mint);
  const hintedCreator = !creator && (candidate.sources & watchSourceBit) ? await readPumpCreator(mint) : null;
  const wallet = creator ?? (hintedCreator && getCreateProof(tx, mint, hintedCreator) ? hintedCreator : authority);
  if (!wallet || !getCreateProof(tx, mint, wallet)) {
   return {mint, creator, status:'discarded', reason:wallet ? 'creation_signature_mismatch' : 'creator_not_identified'};
  }
  saveProof.run(key, now + 90 * day, JSON.stringify({creator:wallet, signature:first.signature}));
  return {mint, creator:wallet, signature:first.signature, status:'confirmed', reason:'creation_verified'};
 }))) {
  update.run(result.creator, now, now + 2 * minute, result.status, result.reason, result.signature ?? null, result.mint);
  counts[result.status]++;
  if (result.status === 'confirmed') confirmedWallets.add(result.creator);
  counts.reasons[result.reason] = (counts.reasons[result.reason] ?? 0) + 1;
 }
 db.prepare(`DELETE FROM developer_discoveries WHERE (attempts = 0 AND seen_at < ?)
  OR (status = 'pending' AND seen_at < ?) OR (checked_at < ?)`)
  .run(now - 30 * minute, now - day, now - 30 * day);
 return {counts, confirmedWallets};
}

function makeCollector(db, fetcher = fetch, heliusKey, gmgnKey) {
 const sourceBackoff = new Map();
 async function scan(now = Date.now()) {
  const checkedAt = new Date(now).toISOString();
  const successful = new Set(), failed = new Set();
  const failureReasons = new Map();
  async function read(url, {publicUrl = url, json = true, init, parse = async response => json ? response.json() : response.text()} = {}) {
   const {hostname, pathname} = new URL(publicUrl);
   function failedRead(reason) {
    failed.add(publicUrl);
    failureReasons.set(hostname + pathname.slice(0, 80), reason);
    return null;
   }
   if ((sourceBackoff.get(hostname) ?? 0) > now) return failedRead('backoff');
   let failure = 'request';
   try {
    const response = await fetcher(url, {...init, redirect: 'error', signal: AbortSignal.timeout(4500)});
    if (response.status === 429 || response.status === 402) {
     const raw = response.headers.get('Retry-After');
     const delay = Number(raw) > 0 ? Number(raw) * 1000 : Math.max(minute * 5, (Date.parse(raw) || 0) - now);
     sourceBackoff.set(hostname, now + delay);
    }
    if (!response.ok) return failedRead('http_' + response.status);
    failure = 'format';
    const data = await parse(response);
    successful.add(publicUrl);
    return data;
   } catch (error) {
    return failedRead(error?.name === 'TimeoutError' ? 'timeout' : failure);
   }
  }
  async function cached(key, ttl, load) {
   const hit = db.prepare('SELECT body FROM cache WHERE key=? AND expires>?').get(key, now);
   if (hit) return JSON.parse(hit.body);
   const value = await load();
   if (value !== null && value !== undefined) db.prepare(
    'INSERT OR REPLACE INTO cache VALUES (?,?,?)').run(key, now + ttl, JSON.stringify(value));
   return value;
  }
  async function rpc(method, params) {
   if (!heliusKey) { failed.add(heliusDocumentation); return null; }
   const rpcUrl = new URL('https://mainnet.helius-rpc.com/');
   rpcUrl.searchParams.set('api-key', heliusKey);
   return read(rpcUrl.href, {publicUrl: heliusDocumentation,
    init: {method: 'POST', headers: {'Content-Type': 'application/json'},
     body: JSON.stringify({jsonrpc:'2.0', id:'walker-research', method, params})},
    parse: async response => {
     const data = await response.json();
     if (data.error || !('result' in data)) throw new Error('Resultado RPC indisponível');
     return data.result;
    },
   });
  }

  function readGmgnRanking() {
   if (!gmgnKey) return null;
   const url = new URL(gmgnRanking);
   url.search = new URLSearchParams({chain:'sol', interval:'5m', limit:String(gmgnLimit),
    timestamp:String(Math.floor(Date.now() / 1000)), client_id:randomUUID()});
   return read(url.href, {publicUrl:gmgnTrending, init:{headers:{'X-APIKEY':gmgnKey}},
    parse: async response => {
     const payload = await response.json();
     if ((payload?.code !== 0 && payload?.code !== '0') || !Array.isArray(payload?.data?.rank)) {
      throw new Error('Ranking do GMGN indisponível');
     }
     return payload.data.rank.slice(0, gmgnLimit);
    },
   });
  }

  const [dexRows, risingRows, feedRows, metaRows, directory, backableRows, gmgnRows, pumpWatch] = await Promise.all([
   read(profiles, {parse: async res => rows(await res.json())}),
   read(rising, {parse: async res => trendingRows(await res.json())}),
   read(latest, {parse: async res => rows(await res.json())}),
   read(meta, {parse: async res => providerRows(await res.json(), 'launches')}),
   read(metaCompaniesUrl, {parse: async res => directoryEntries(await res.text())}),
   read(backableApi, {parse: async res => providerRows(await res.json(), 'data')}),
   readGmgnRanking(),
   readPumpWatch(now, read),
  ]);

  const records = new Map();
  for (const entry of directory?.events ?? []) {
   const record = prelaunchRecord(entry, metaCompaniesUrl, now);
   if (record) records.set(record.id, record);
  }
  for (const entry of metaRows ?? []) {
   const name = label(entry?.tokenName);
   const company = (directory?.live ?? []).filter(item => item.name.toLowerCase() === name.toLowerCase());
   const projectUrl = company.length === 1 ? company[0].url : null;
   const record = fundraisingRecord({launchAddress:entry?.launchAddress, name, tokenMint:entry?.tokenAddress,
    closeAt:entry?.closeTime * 1000, projectUrl, source:projectUrl ?? meta}, now);
   if (record) records.set(record.id, record);
  }
  for (const entry of backableRows ?? []) {
   if (!known(entry?.launchAddr)) continue;
   const projectUrl = backableRaises + entry.launchAddr;
   if (entry.state === 'Initialized') {
    const record = prelaunchRecord({name:entry.name, startDate:entry.idealStartDate, url:projectUrl}, backableApi, now);
    if (record) {
     record.id = 'project:raise:' + entry.launchAddr;
     if (!records.has(record.id)) records.set(record.id, record);
    }
   }
   if (entry.state === 'Live' && number(entry.unixTimestampStarted) && number(entry.secondsForLaunch)) {
    const record = fundraisingRecord({launchAddress:entry.launchAddr, name:entry.name, tokenMint:entry.baseMintAcct,
     closeAt:(entry.unixTimestampStarted + entry.secondsForLaunch) * 1000, projectUrl, source:projectUrl}, now);
    if (record) records.set(record.id, record);
   }
  }
  const fundraisingRecords = records.size;

  const recentLaunches = new Map();
  for (const row of feedRows ?? []) {
   if (known(row?.mint)) recentLaunches.set(row.mint, row);
  }
  const mints = new Set([
   ...(risingRows ?? []).map(row => row?.mint ?? row?.address),
   ...(dexRows ?? []).filter(row => row?.chainId === 'solana').map(row => row.tokenAddress),
   ...recentLaunches.keys(),
  ].filter(known).slice(0, 90));

  async function quotes(addresses) {
   const result = new Map();
   const items = [...addresses];
   for (let index = 0; index < items.length; index += quoteBatchSize) {
    const chunk = new Set(items.slice(index, index + quoteBatchSize));
    const url = dex + '/tokens/v1/solana/' + [...chunk].join(',');
    const markets = await read(url, {parse: async res => selectMarkets(await res.json(), chunk)});
    for (const [mint, pair] of markets ?? []) result.set(mint, pair);
   }
   return result;
  }
  const markets = await quotes(mints);
  const verifiedWallets = new Set();
  async function readPumpCreator(mint) {
   const detail = await cached('pump-launch:' + mint, day, () => read('https://pumpdata.fun/free/launch/' + mint));
   const creator = detail?.deployer?.address;
   return detail?.mint === mint && known(creator) && creator !== mint ? creator : null;
  }
  const candidates = [...markets].filter(([, pair]) => isRising(pair));
  for (const [mint, pair] of candidates.slice(0, 6)) {
   const proof = await cached('mint:' + mint, 90 * day, async () => {
    const creator = await readPumpCreator(mint);
    if (!creator) return null;
    const signatures = await rpc('getSignaturesForAddress', [mint, {limit:1000, commitment:'finalized'}]);
    if (!Array.isArray(signatures) || !signatures.length || signatures.length === 1000) return null;
    const first = signatures.at(-1);
    if (!first?.signature || first.err !== null) return null;
    const tx = await rpc('getTransaction', [first.signature, {
     encoding:'jsonParsed', commitment:'finalized', maxSupportedTransactionVersion:0,
    }]);
    return getCreateProof(tx, mint, creator) ? {creator, signature:first.signature} : null;
   });
   if (!proof) continue;
   verifiedWallets.add(proof.creator);
   const id = 'token:' + mint;
   const title = label(pair.baseToken?.name) || label(pair.baseToken?.symbol) || mint;
   records.set(id, {id, category:'moedas-em-ascensao', title, stage:'launched',
    tokenMint:mint, creatorAddress:proof.creator,
    detail:`Valor de mercado de ${formatUsd(pair.marketCap)} e alta de ${pair.priceChange.h1}% em 1 hora, na leitura desta rodada. Carteira criadora ${proof.creator}. Criação confirmada on-chain.`,
    source:'https://dexscreener.com/solana/' + pair.pairAddress});
  }

  const watchCandidates = pumpWatch?.candidates ?? [];
  const {counts:developerTracking, confirmedWallets} = await trackDevelopers(db, now, rpc, {
   feedRows, risingRows, dexRows, fundraising:records.values(), gmgnRows, watchCandidates, readPumpCreator,
  });
  for (const wallet of confirmedWallets) verifiedWallets.add(wallet);
  const watchedCreator = db.prepare("SELECT creator FROM developer_discoveries WHERE mint = ? AND status = 'confirmed'");
  for (const {mint} of watchCandidates) {
   const wallet = watchedCreator.get(mint)?.creator;
   if (known(wallet)) verifiedWallets.add(wallet);
  }

  const blocked = db.prepare('SELECT wallet FROM exclusions WHERE wallet=?');
  const proofOfZero = db.prepare('INSERT OR IGNORE INTO exclusions VALUES (?,?)');
  for (const creator of verifiedWallets) {
   if (blocked.get(creator)) continue;
   const url = 'https://pumpdata.fun/free/deployer/' + creator;
   const history = await cached('wallet:' + creator, 12 * 60 * minute, () => read(url));
   if (history?.address !== creator || !Array.isArray(history.recent_launches)) continue;
   const launches = history.recent_launches;
   const suspicious = launches.filter(launch => known(launch?.mint) && launch.buyers_first_10s > 0
    && (launch.dead_next_day === true || launch.close_mult_24h === 0 || launch.live === false));
   for (const launch of suspicious.slice(0, 8)) {
    const account = await cached('zeragem:' + launch.mint, day,
     () => rpc('getAccountInfo', [launch.mint, {encoding:'jsonParsed', commitment:'finalized'}]));
    if (confirmedZeroSupply(launch, account)) {
     proofOfZero.run(creator, JSON.stringify({wallet:creator, mint:launch.mint, checkedAt,
      source:'https://solscan.io/token/' + launch.mint, basis:'Oferta zerada, emissão revogada e compradores registrados.'}));
     break;
    }
   }
   if (blocked.get(creator)) continue;
   const counts = frequency(launches, now);
   const graduated = launches.filter(item => item?.graduated && known(item.mint)).slice(0, 12);
   const sample = graduated.length >= 2 ? await cached('developer-markets:' + creator, 5 * minute,
    async () => [...(await quotes(new Set(graduated.map(row => row.mint)))).values()]) : [];
   const active = sample.filter(pair => pair.pairCreatedAt < now - day
     && pair.liquidity?.usd >= 5000 && pair.volume?.h24 > 0 && pair.txns?.h24?.buys > 0);
   const best = active.length >= 2 && history.record?.best_peak_usd >= 1_000_000;
   if (!best && counts.some(count => count === 0)) continue;
   const id = 'dev:' + creator;
   records.set(id, {id, category:best ? 'melhores-devs' : 'devs-frequentes',
    title:creator.slice(0, 4) + '…' + creator.slice(-4), creatorAddress:creator, tokenMint:null,
    detail:best
     ? `${active.length} lançamentos da amostra com liquidez e negociação após a estreia. Carteira em análise. A triagem de zeragem do histórico completo está pendente.`
     : `Lançamentos registrados nos três blocos de 30 dias (mais recente primeiro): ${counts.join(', ')}. Frequência verificada na amostra. Carteira em análise.`,
    source:url});
  }

  const old = db.prepare('SELECT body FROM cards WHERE id=?');
  const changed = [...records.values()].flatMap(record => {
   const prior = old.get(record.id);
   return prior?.body === JSON.stringify(record) ? [] : [{id:record.id, type:prior ? 'updated' : 'new'}];
  });
  const payload = {checkedAt, status:failed.size ? 'partial' : 'complete',
   sources:[...successful].slice(0, 50), failedSources:[...failed].slice(0, 50),
   records:[...records.values()], changes:changed, pumpWatch,
   diagnostics:{fundraisingRecords, marketCandidates:candidates.length, developerTracking,
    failureReasons:Object.fromEntries(failureReasons)}};
  db.exec('BEGIN');
  try {
   const upsert = db.prepare('INSERT OR REPLACE INTO cards VALUES (?,?,?)');
   for (const record of records.values()) upsert.run(record.id, checkedAt, JSON.stringify(record));
   const sighting = db.prepare(`INSERT INTO pump_watch_sightings VALUES (?, ?)
    ON CONFLICT(mint) DO UPDATE SET last_seen_at = max(last_seen_at, excluded.last_seen_at)`);
   for (const {mint} of watchCandidates) sighting.run(mint, now);
   db.prepare('DELETE FROM pump_watch_sightings WHERE last_seen_at < ?').run(now - day);
   db.prepare('INSERT INTO scans VALUES (?,?)').run(checkedAt, JSON.stringify(payload));
   db.prepare('DELETE FROM scans WHERE checked_at < ?').run(new Date(now - 30 * day).toISOString());
   db.prepare('DELETE FROM cache WHERE expires < ?').run(now);
   db.exec('COMMIT');
  } catch (error) {
   db.exec('ROLLBACK');
   throw error;
  }
  return payload;
 }
 return scan;
}

function bearerMatches(received, token) {
 if (!token) return false;
 const digest = value => createHash('sha256').update(value).digest();
 return timingSafeEqual(digest(received ?? ''), digest('Bearer ' + token));
}

async function recordApprovedDev(db, request, reply) {
 let body = '';
 for await (const chunk of request) {
  body += chunk;
  if (body.length > 1024) return reply(413, {error:'Requisição muito grande.'});
 }
 let data;
 try { data = JSON.parse(body); } catch { return reply(400, {error:'Dados inválidos.'}); }
 if (!known(data?.creator)) return reply(422, {error:'Carteira inválida.'});
 db.prepare('INSERT OR IGNORE INTO approved_research_devs VALUES (?, ?)').run(data.creator, Date.now());
 return reply(200, {approved:true});
}

function serve(db, token, lastRound, request, response, simulationToken) {
 const url = new URL(request.url, 'http://localhost');
 const reply = (code, payload) => response.writeHead(code, {
  'Content-Type':'application/json','Cache-Control':'no-store',
 }).end(JSON.stringify(payload));
 if (request.method === 'GET' && url.pathname === '/health') return reply(200, {status:'ok', intervalSeconds:60, lastRound});
 if (url.pathname === '/simulation-candidates' && request.method === 'GET') {
  if (!bearerMatches(request.headers.authorization, simulationToken)) return reply(401, {error:'Acesso restrito'});
  const candidates = db.prepare(`SELECT sighting.mint, sighting.last_seen_at AS observedAt,
      discovery.creator, discovery.signature, discovery.title
    FROM pump_watch_sightings AS sighting JOIN developer_discoveries AS discovery USING(mint)
    JOIN approved_research_devs AS approval ON approval.creator = discovery.creator
    WHERE sighting.last_seen_at >= ? AND discovery.status = 'confirmed'
      AND discovery.signature IS NOT NULL AND NOT EXISTS (SELECT 1 FROM exclusions WHERE wallet = discovery.creator)
    ORDER BY sighting.last_seen_at DESC, sighting.mint LIMIT 100`).all(Date.now() - 15 * minute);
  const latest = db.prepare('SELECT body FROM scans ORDER BY checked_at DESC LIMIT 1').get();
  const snapshot = latest ? JSON.parse(latest.body).pumpWatch : null;
  const creatorFor = db.prepare(`SELECT discovery.creator, EXISTS(SELECT 1 FROM exclusions
   WHERE wallet=discovery.creator) AS excluded FROM developer_discoveries discovery WHERE mint=?`);
  const pumpWatch = snapshot ? {...snapshot,candidates:snapshot.candidates.flatMap(candidate => {
   const author = creatorFor.get(candidate.mint);
   return author?.excluded ? [] : [{...candidate,creator:author?.creator ?? null}];
  })} : null;
  return reply(200, {candidates,pumpWatch});
 }
 if (!bearerMatches(request.headers.authorization, token)) {
  return reply(401, {error:'Acesso restrito'});
 }
 if (request.method === 'POST' && url.pathname === '/dev-approvals') {
  return recordApprovedDev(db, request, reply).catch(() => reply(503, {error:'Aprovação indisponível.'}));
 }
 if (request.method !== 'GET') return reply(405, {error:'Método inválido'});
 if (url.pathname === '/research') {
  const recent = db.prepare('SELECT checked_at, body FROM scans ORDER BY checked_at DESC LIMIT 1').get();
  const records = db.prepare(`SELECT checked_at,body FROM cards
   WHERE NOT EXISTS (SELECT 1 FROM exclusions WHERE cards.id='dev:' || exclusions.wallet)
   ORDER BY checked_at DESC LIMIT 500`).all()
   .map(row => ({...JSON.parse(row.body), checked_at:row.checked_at}));
  const excludedWallets = db.prepare('SELECT wallet FROM exclusions').all().map(row => row.wallet);
  return reply(200, {checkedAt:recent?.checked_at ?? null, records, excludedWallets,
   pumpWatch:recent ? JSON.parse(recent.body).pumpWatch ?? null : null,
   developerDiscoveries:listDeveloperDiscoveries(db)});
 }
 if (url.pathname === '/scans') {
  const limit = Number(url.searchParams.get('limit') ?? 10);
  const before = url.searchParams.get('before') ?? '~';
  if (!Number.isInteger(limit) || limit < 1 || limit > 21 || before.length > 24) {
   return reply(400, {error:'Paginação inválida'});
  }
  const scans = db.prepare('SELECT body FROM scans WHERE checked_at < ? ORDER BY checked_at DESC LIMIT ?')
    .all(before, limit).map(row => JSON.parse(row.body));
  return reply(200, {scans});
 }
 return reply(404, {error:'Rota inválida'});
}

if (require.main === module) {
 const db = openStorage(process.env.WALKER_RESEARCH_DB ?? '/data/research.db');
 const run = makeCollector(db, fetch, process.env.HELIUS_API_KEY, process.env.GMGN_API_KEY?.trim());
 const token = process.env.WALKER_RESEARCH_TOKEN;
 if (!token || !process.env.HELIUS_API_KEY) throw new Error('Credenciais de pesquisa ausentes');
 let lastRound = db.prepare('SELECT checked_at FROM scans ORDER BY checked_at DESC LIMIT 1').get()?.checked_at ?? null;
 const simulationToken = process.env.WALKER_SIMULATION_READ_TOKEN;
 const server = createServer((req,res) => serve(db, token, lastRound, req, res, simulationToken));
 server.listen(Number(process.env.PORT ?? 8080), process.env.WALKER_BIND_HOST || '127.0.0.1', () => {
  process.send?.({port:server.address().port});
 });
 async function tick() {
  const started = Date.now();
  try {
   const scan = await run(started);
   lastRound = scan.checkedAt;
   console.log(JSON.stringify({checkedAt:lastRound,status:scan.status,records:scan.records.length,
    sources:scan.sources.length,failedSources:scan.failedSources.length,...scan.diagnostics}));
  } catch (error) {
   console.error('Falha na rodada do Walker', error.name);
  } finally {
   setTimeout(tick, Math.max(1, minute - (Date.now() - started)));
  }
 }
 tick();
}

module.exports = {rows, prelaunchRecord, frequency, isRising, getCreateProof, confirmedZeroSupply, openStorage,
 makeCollector, listDeveloperDiscoveries, serve};
