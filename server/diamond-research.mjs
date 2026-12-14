const researchCategories = new Set(['melhores-devs', 'devs-frequentes', 'moedas-em-ascensao']);
const solanaAddress = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const isoTimestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const developerDiscoverySources = new Set(['Pump.fun', 'Dexscreener', 'MetaDAO', 'Backable', 'GMGN', 'Pump.fun em observação']);

function visibleDeveloperDiscoveries(value) {
 if (!Array.isArray(value)) return [];
 const wallets = new Set();
 const list = [];
 for (const row of value) {
  if (!validResearchAddress(row?.creator) || !validResearchAddress(row.mint)
      || !validResearchTimestamp(row.checkedAt) || !['pending', 'confirmed'].includes(row.status)
      || wallets.has(row.creator)) continue;
  const signature = typeof row.signature === 'string' && /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(row.signature)
   ? row.signature : null;
  if (row.status === 'confirmed' && !signature) continue;
  wallets.add(row.creator);
  list.push({mint:row.mint, creator:row.creator, checkedAt:row.checkedAt, status:row.status, signature,
   title:typeof row.title === 'string' ? row.title.slice(0, 100) : null,
   reason:typeof row.reason === 'string' ? row.reason.slice(0, 80) : null,
   sources:Array.isArray(row.sources)
    ? [...new Set(row.sources.filter(source => developerDiscoverySources.has(source)))] : [],
  });
  if (list.length === 10) break;
 }
 return list;
}

function researchResponse(body, status = 200) {
 return Response.json(body, {status, headers: {'Cache-Control': 'no-store'}});
}

function validResearchUrl(value) {
 if (typeof value !== 'string' || value.length > 1000) return false;
 try {
  const url = new URL(value);
  return url.protocol === 'https:' && !url.username && !url.password;
 } catch {
  return false;
 }
}

function validResearchAddress(value) {
 return typeof value === 'string' && solanaAddress.test(value);
}

function validResearchTimestamp(value) {
 if (typeof value !== 'string' || !isoTimestamp.test(value)) return false;
 const date = new Date(value);
 return Number.isFinite(date.valueOf()) && date.toISOString() === value;
}

function currentPumpWatch(value) {
 if (!validResearchTimestamp(value?.checkedAt) || Date.now() - Date.parse(value.checkedAt) > 3 * 60_000 ||
     !Number.isInteger(value.sampled) || value.sampled < 0 || !Array.isArray(value.candidates)) return null;
 return {checkedAt:value.checkedAt, sampled:value.sampled, candidates:value.candidates.filter(row =>
  validResearchAddress(row?.mint) && validResearchAddress(row.pair) && typeof row.name === 'string' &&
  typeof row.symbol === 'string' && Number.isFinite(row.liquidity) && Number.isFinite(row.volume) &&
  (row.marketCap === null || Number.isFinite(row.marketCap))).slice(0, 5)};
}

function validResearchRecord(record) {
 if (!record || typeof record !== 'object') return false;
 const {address, category, title, detail, source, tokenMint, creatorAddress, stage, projectUrl} = record;
 if (!researchCategories.has(category) || (stage != null && !['prelaunch', 'launched'].includes(stage))) return false;
 if ((stage != null || projectUrl != null) && category !== 'moedas-em-ascensao') return false;
 if (projectUrl != null && !validResearchUrl(projectUrl)) return false;
 if (stage === 'prelaunch') {
  if (!projectUrl || address != null || tokenMint != null) return false;
 } else if (!validResearchAddress(address) || (projectUrl && tokenMint != null && tokenMint !== address)) {
  return false;
 }
 if (typeof title !== 'string' || !title.trim() || title.length > 100) return false;
 if (typeof detail !== 'string' || !detail.trim() || detail.length > 1000) return false;
 return validResearchUrl(source)
  && (tokenMint == null || validResearchAddress(tokenMint))
  && (creatorAddress == null || validResearchAddress(creatorAddress));
}

function validResearchSources(values) {
 return Array.isArray(values) && values.length <= 50 && values.every(validResearchUrl);
}

async function readMinuteResearch(env, path, payload) {
 if (!env.WALKER_RESEARCH_ORIGIN || !env.WALKER_RESEARCH_TOKEN) return {state:'unconfigured'};
 try {
  const origin = new URL(env.WALKER_RESEARCH_ORIGIN);
  if (origin.protocol !== 'http:' || origin.hostname !== '127.0.0.1' || !origin.port
      || origin.username || origin.password) return {state:'invalid-origin'};
  const headers = {Authorization: 'Bearer ' + env.WALKER_RESEARCH_TOKEN};
  if (payload) headers['Content-Type'] = 'application/json';
  const response = await fetch(new URL(path, origin.href), {
   headers, ...(payload ? {method:'POST', body:JSON.stringify(payload)} : {}),
   signal: AbortSignal.timeout(2500),
   redirect: 'manual',
  });
  if (!response.ok) {
   console.warn('Inteligência do Walker indisponível', response.status);
   return {state:'unavailable'};
  }
  return {state:'connected', data:await response.json()};
 } catch (error) {
  console.warn('Falha na leitura da Inteligência do Walker', error.name);
  return {state:'unavailable'};
 }
}

async function serveHomePumpWatch(request, env) {
 if (request.method !== 'GET') return researchResponse({erro:'Método não permitido.'}, 405);
 const historyLimit = 21;
 const historyPath = '/scans?limit=' + historyLimit;
 const latest = await readMinuteResearch(env, historyPath);
 const scans = latest.data?.scans;
 const watch = Array.isArray(scans) ? currentPumpWatch(scans[0]?.pumpWatch) : null;
 if (!watch) return researchResponse({erro:'Observação do Pump.fun indisponível.'}, 503);
 if (!watch.candidates.length) return researchResponse({coins:[]});

 const migrationTime = candidate => validResearchTimestamp(candidate.migratedAt)
  ? Date.parse(candidate.migratedAt) : Date.parse(watch.checkedAt) - 3_600_000;
 const earliestMigration = Math.min(...watch.candidates.map(migrationTime));
 const mintSet = new Set(watch.candidates.map(candidate => candidate.mint));
 const entries = new Map();
 let page = scans;
 let oldest = Infinity;
 let reachedStart = false;
 // A migração aparece na observação por até uma hora. Cada página cobre até 21 rodadas.
 for (let pageNumber = 0; pageNumber < 4; pageNumber++) {
  for (const scan of page) {
   const observedAt = scan.pumpWatch?.checkedAt;
   if (!validResearchTimestamp(observedAt) || !Array.isArray(scan.pumpWatch.candidates)) continue;
   for (const coin of scan.pumpWatch.candidates) {
    if (!mintSet.has(coin?.mint) || (entries.get(coin.mint)?.observedAt ?? '~') <= observedAt) continue;
    entries.set(coin.mint,{observedAt,marketCap:positiveWatchCap(coin.marketCap)});
   }
  }
  const before = page.at(-1)?.checkedAt;
  if (validResearchTimestamp(before)) oldest = Date.parse(before);
  reachedStart = page.length < historyLimit;
  if (reachedStart || oldest <= earliestMigration || pageNumber === 3 || !validResearchTimestamp(before)) break;
  const earlier = await readMinuteResearch(env, historyPath + '&before=' + encodeURIComponent(before));
  if (!Array.isArray(earlier.data?.scans)) break;
  page = earlier.data.scans;
 }

 return researchResponse({coins:watch.candidates.map(candidate => {
  const {mint,name,symbol,pair} = candidate;
  const entry = (reachedStart || oldest <= migrationTime(candidate)) ? entries.get(mint) : null;
  const entryMarketCap = entry?.marketCap ?? null;
  const currentMarketCap = positiveWatchCap(candidate.marketCap);
  return {mint,name,symbol,pair,entryMarketCap,
   change:entryMarketCap !== null && currentMarketCap !== null ? currentMarketCap / entryMarketCap - 1 : null,
  };
 })});
}

function positiveWatchCap(value) {
 return Number.isFinite(value) && value > 0 ? value : null;
}

function validMinuteRecord(record) {
 if (!record || !validResearchTimestamp(record.checked_at)) return false;
 const address = record.category === 'moedas-em-ascensao' ? record.tokenMint : record.creatorAddress;
 if (!validResearchRecord({...record, address: address ?? undefined})) return false;
 if (record.stage === 'prelaunch') return record.id === 'project:' + record.projectUrl;
 return record.id === (record.category === 'moedas-em-ascensao' ? 'token:' : 'dev:') + address;
}

async function serveResearchScans(request, env, url) {
 if (request.method !== 'GET') return researchResponse({erro: 'Método não permitido.'}, 405);
 const db = env.RESEARCH_DB;
 if (!db) return researchResponse({erro: 'Base de pesquisa indisponível.'}, 503);

 const limit = Number(url.searchParams.get('limit') ?? 10);
 const before = url.searchParams.get('before');
 if (!Number.isInteger(limit) || limit < 1 || limit > 20 || (before !== null && !validResearchTimestamp(before))) {
  return researchResponse({erro: 'Paginação inválida.'}, 400);
 }
 const params = new URLSearchParams({limit: String(limit + 1)});
 if (before) params.set('before', before);
 const [{results}, minute] = await Promise.all([
  db.prepare(`SELECT checked_at, payload, changes FROM diamond_research_scans
     WHERE checked_at < ?
     ORDER BY checked_at DESC LIMIT ?`).bind(before ?? '~', limit + 1).all(),
  readMinuteResearch(env, '/scans?' + params),
 ]);
 const history = results.map(row => {
  const {records, sources, failedSources} = JSON.parse(row.payload);
  return {
   checkedAt: row.checked_at,
   status: failedSources.length ? 'partial' : 'complete',
   records,
   sources,
   failedSources,
   changes: JSON.parse(row.changes),
  };
 });
 const collector = minute.data;
 const minuteScans = Array.isArray(collector?.scans) ? collector.scans.filter(scan =>
  validResearchTimestamp(scan?.checkedAt) && (!before || scan.checkedAt < before)
  && Array.isArray(scan.sources) && Array.isArray(scan.failedSources)
  && Array.isArray(scan.records) && Array.isArray(scan.changes)).map(scan => ({
   ...scan,
   sources: scan.sources.filter(validResearchUrl).slice(0, 50),
   failedSources: scan.failedSources.filter(validResearchUrl).slice(0, 50),
  })) : [];
 const byTime = new Map([...minuteScans, ...history].map(scan => [scan.checkedAt, scan]));
 const sorted = [...byTime.values()].sort((left, right) => right.checkedAt.localeCompare(left.checkedAt));
 const scans = sorted.slice(0, limit);
 const next = sorted.length > limit ? scans.at(-1).checkedAt : null;
 return researchResponse({scans, next, minuteCollector:minute.state});
}

async function readDiamondResearch(db, env) {
  const [[review, records], minute] = await Promise.all([db.batch([
   db.prepare('SELECT checked_at FROM diamond_research_review WHERE id = 1'),
   db.prepare(`SELECT id, category, title, detail, source, checked_at,
     coalesce(token_mint, CASE WHEN id LIKE 'token:%' THEN substr(id, 7) END) AS tokenMint,
     coalesce(creator_address, CASE WHEN id LIKE 'dev:%' THEN substr(id, 5) END) AS creatorAddress
     FROM diamond_research ORDER BY checked_at DESC, id`),
  ]), readMinuteResearch(env, '/research')]);
  const collector = minute.data;
  const excludedWallets = Array.isArray(collector?.excludedWallets)
   ? collector.excludedWallets.filter(validResearchAddress) : [];
  const excluded = new Set(excludedWallets);
  const incoming = Array.isArray(collector?.records) ? collector.records.filter(validMinuteRecord) : [];
  const combined = new Map(records.results.map(row => [row.id, row]));
  for (const record of incoming) {
   const saved = combined.get(record.id);
   if (saved && (saved.checked_at >= record.checked_at || saved.tokenMint && !record.tokenMint)) continue;
   combined.set(record.id, record);
  }
  const seenMints = new Set();
  const cards = [];
  for (const record of [...combined.values()].sort((left, right) => right.checked_at.localeCompare(left.checked_at))) {
   if (record.category !== 'moedas-em-ascensao' && excluded.has(record.creatorAddress)) continue;
   if (record.category === 'moedas-em-ascensao' && record.tokenMint) {
    if (seenMints.has(record.tokenMint)) continue;
    seenMints.add(record.tokenMint);
   }
   if (record.id.startsWith('project:')) {
    record.projectUrl = record.id.slice('project:'.length);
    record.stage = record.tokenMint ? 'launched' : 'prelaunch';
   }
   cards.push(record);
  }
  const savedAt = review.results[0]?.checked_at;
  const collectedAt = validResearchTimestamp(collector?.checkedAt) ? collector.checkedAt : null;
  const checkedAt = [savedAt, collectedAt].filter(Boolean).sort().at(-1) ?? null;
  return {checkedAt, records: cards, excludedWallets, pumpWatch:currentPumpWatch(collector?.pumpWatch),
   developerDiscoveries:visibleDeveloperDiscoveries(collector?.developerDiscoveries),
   developerTrackingAvailable:Array.isArray(collector?.developerDiscoveries),
  };
}

async function registerApprovedLaunchWatch(env,record) {
 if (record.category === 'moedas-em-ascensao') return true;
 if (!validResearchAddress(record.creatorAddress)||!env.WALKER_RAILWAY_ORIGIN||!env.WALKER_BRIDGE_TOKEN) {
  console.warn('Alerta Walker: cadastro inválido ou ponte indisponível.');
  return false;
 }
 try {
  const label = String(record.title || record.creatorAddress).trim().slice(0,160);
  const upstreamUrl = new URL('/approved-launch-watches',env.WALKER_RAILWAY_ORIGIN);
  const response = await fetch(upstreamUrl.href,{
   method:'POST',redirect:'manual',signal:AbortSignal.timeout(5000),
   headers:{Authorization:'Bearer '+env.WALKER_BRIDGE_TOKEN,'Content-Type':'application/json'},
   body:JSON.stringify({address:record.creatorAddress,label}),
  });
  if (!response.ok) {
   console.warn('Alerta Walker: serviço recusou cadastro.',response.status);
   return false;
  }
  const {watch} = await response.json();
  if (watch?.address===record.creatorAddress) return true;
  console.warn('Alerta Walker: confirmação de cadastro ausente.');
  return false;
 } catch (error) {
  console.warn('Alerta Walker: falha ao enviar cadastro.',error.name);
  return false;
 }
}

async function approveDiamondFind(request, db, env) {
 if (!request.headers.get('oai-authenticated-user-id')) {
  return researchResponse({erro:'Entre no simulador.'}, 401);
 }
 if (request.headers.get('Origin') !== new URL(request.url).origin) {
  return researchResponse({erro:'Origem não autorizada.'}, 403);
 }

 const {id} = await request.json().catch(() => null) ?? {};
 if (typeof id !== 'string' || !id || id.length > 1010) {
  return researchResponse({erro:'Identificador de achado inválido.'}, 400);
 }
 const select = db.prepare('SELECT record, approved_at FROM diamond_approvals WHERE id = ?').bind(id);
 const prior = await select.first();
 if (prior) {
  const record = JSON.parse(prior.record);
  if (record.category!=='moedas-em-ascensao' && (await readDiamondResearch(db,env)).excludedWallets.includes(record.creatorAddress)) {
   return researchResponse({erro:'Esta carteira foi excluída da pesquisa.'},409);
  }
  if (!(await registerApprovedLaunchWatch(env,record))) {
   return researchResponse({erro:'A carteira segue aprovada. O alerta está indisponível. Tente novamente.'},503);
  }
  return researchResponse({record,approvedAt:prior.approved_at,launchWatch:record.category!=='moedas-em-ascensao'});
 }

 const {records, developerDiscoveries, excludedWallets} = await readDiamondResearch(db, env);
 let record = records.find(item => item.id === id);
 if (!record) {
  const found = developerDiscoveries.find(item => item.status === 'confirmed' && id === 'dev:' + item.creator);
  if (found) {
   record = {id, category:'melhores-devs', title:`Dev ${found.creator.slice(0, 6)}…${found.creator.slice(-6)}`,
    detail:`Carteira criadora de ${found.title || found.mint}. Autoria confirmada na transação de criação.`,
    creatorAddress:found.creator, tokenMint:found.mint, checked_at:found.checkedAt,
    source:'https://solscan.io/tx/' + found.signature};
  }
 }
 if (!record || !validResearchUrl(record.source)) {
  return researchResponse({erro:'Este achado já não está disponível para aprovação. Confira a varredura atual.'}, 404);
 }
 if (record.category !== 'moedas-em-ascensao') {
  if (!validResearchAddress(record.creatorAddress)) {
   return researchResponse({erro:'A carteira criadora deste achado é inválida.'}, 422);
  }
  if (excludedWallets.includes(record.creatorAddress)) {
   return researchResponse({erro:'Esta carteira foi excluída da pesquisa.'},409);
  }
  const sync = await readMinuteResearch(env, '/dev-approvals', {creator:record.creatorAddress});
  if (sync.data?.approved !== true) {
   return researchResponse({erro:'O coletor está indisponível. Tente aprovar a carteira novamente.'}, 503);
  }
  if (!(await registerApprovedLaunchWatch(env,record))) {
   return researchResponse({erro:'Alerta indisponível. Tente aprovar a carteira novamente.'},503);
  }
 }

 const [, saved] = await db.batch([
  db.prepare(`INSERT INTO diamond_approvals (id, record, approved_at)
   VALUES (?, ?, ?) ON CONFLICT(id) DO NOTHING`).bind(id, JSON.stringify(record), new Date().toISOString()),
  select,
 ]);
 const approval = saved.results[0];
 return researchResponse({record:JSON.parse(approval.record),approvedAt:approval.approved_at,launchWatch:record.category!=='moedas-em-ascensao'});
}

async function serveDiamondResearch(request, env) {
 const db = env.RESEARCH_DB;
 if (!db) return researchResponse({erro: 'Base de pesquisa indisponível.'}, 503);
 if (request.method === 'GET') {
  const [research, approvals] = await Promise.all([readDiamondResearch(db, env), db.prepare(
   'SELECT record, approved_at FROM diamond_approvals ORDER BY approved_at DESC, id'
  ).all()]);
  const excluded = new Set(research.excludedWallets);
  const approved = approvals.results.map(row => ({record:JSON.parse(row.record), approvedAt:row.approved_at}))
   .filter(({record}) => record.category === 'moedas-em-ascensao' || !excluded.has(record.creatorAddress));
  return researchResponse({...research, approved});
 }
 if (request.method === 'POST') return approveDiamondFind(request, db, env);
 if (request.method !== 'PUT') return researchResponse({erro: 'Método não permitido.'}, 405);

 // A rotina interna registra observações via PUT. As aprovações do navegador usam POST.
 if (request.headers.has('oai-authenticated-user-id') || request.headers.has('Origin')
     || request.headers.get('X-Walker-Research') !== 'scheduled-update') {
  return researchResponse({erro: 'Escrita reservada à varredura do Walker.'}, 403);
 }
 const payload = await request.json().catch(() => null);
 const records = payload?.records;
 const checkedAt = payload?.checkedAt;
 const sources = payload?.sources ?? [];
 const failedSources = payload?.failedSources ?? [];
 if (!validResearchTimestamp(checkedAt) || Date.parse(checkedAt) > Date.now()
     || !Array.isArray(records) || records.length > 50 || !records.every(validResearchRecord)
     || !validResearchSources(sources) || !validResearchSources(failedSources)) {
  return researchResponse({erro: 'Data, fontes ou registros de pesquisa inválidos.'}, 400);
 }

 const uniqueRecords = new Map();
 for (const {address, category, title, detail, source, tokenMint, creatorAddress, stage, projectUrl} of records) {
  const kind = category === 'moedas-em-ascensao' ? 'token' : 'dev';
  const project = projectUrl ? new URL(projectUrl) : null;
  if (project) project.hash = '';
  const id = project ? `project:${project.href}` : `${kind}:${address}`;
  if (stage === 'prelaunch' && uniqueRecords.get(id)?.tokenMint) continue;
  uniqueRecords.set(id, {
   id, address: address ?? null, category, title: title.trim(), detail: detail.trim(), source,
   tokenMint: tokenMint ?? (kind === 'token' ? address ?? null : null),
   creatorAddress: creatorAddress ?? (kind === 'dev' ? address : null),
   ...(project ? {projectUrl: project.href, stage: stage === 'prelaunch' ? 'prelaunch' : 'launched'} : {}),
  });
 }
 const scan = JSON.stringify({
  records: [...uniqueRecords.values()],
  sources: [...new Set([...sources, ...records.map(record => record.source)])],
  failedSources: [...new Set(failedSources)],
 });

 // Insert the immutable scan before updating the existing research view in the same transaction.
 // On retry, only the identical payload can reach the updates.
 const [, , , saved] = await db.batch([
  db.prepare(`WITH submitted AS (
     SELECT json_extract(value, '$.id') AS id,
            json_extract(value, '$.category') AS category,
            json_extract(value, '$.title') AS title,
            json_extract(value, '$.detail') AS detail,
            json_extract(value, '$.source') AS source,
            json_extract(value, '$.tokenMint') AS token_mint,
            json_extract(value, '$.creatorAddress') AS creator_address
     FROM json_each(?2, '$.records')
    )
    INSERT INTO diamond_research_scans (checked_at, payload, changes)
    SELECT ?1, ?2, json_group_array(json_object(
     'id', submitted.id, 'type', CASE WHEN prior.id IS NULL THEN 'new' ELSE 'updated' END
    ))
    FROM submitted LEFT JOIN diamond_research AS prior ON prior.id = submitted.id
    WHERE prior.id IS NULL OR (prior.checked_at <= ?1 AND
      (prior.token_mint IS NULL OR submitted.token_mint IS NOT NULL) AND
      (prior.category <> submitted.category OR prior.title <> submitted.title
       OR prior.detail <> submitted.detail OR prior.source <> submitted.source
       OR coalesce(prior.token_mint, CASE WHEN prior.id LIKE 'token:%' THEN substr(prior.id, 7) END)
          IS NOT submitted.token_mint
       OR coalesce(prior.creator_address, CASE WHEN prior.id LIKE 'dev:%' THEN substr(prior.id, 5) END)
          IS NOT submitted.creator_address))
    ON CONFLICT(checked_at) DO NOTHING`).bind(checkedAt, scan),
  db.prepare(`INSERT INTO diamond_research
     (id, category, title, detail, source, checked_at, token_mint, creator_address)
    SELECT json_extract(entry.value, '$.id'), json_extract(entry.value, '$.category'),
     json_extract(entry.value, '$.title'), json_extract(entry.value, '$.detail'),
     json_extract(entry.value, '$.source'), saved.checked_at,
     json_extract(entry.value, '$.tokenMint'), json_extract(entry.value, '$.creatorAddress')
    FROM diamond_research_scans AS saved, json_each(saved.payload, '$.records') AS entry
    WHERE saved.checked_at = ?1 AND saved.payload = ?2
    ON CONFLICT(id) DO UPDATE SET category = excluded.category, title = excluded.title,
      detail = excluded.detail, source = excluded.source, checked_at = excluded.checked_at,
      token_mint = excluded.token_mint, creator_address = excluded.creator_address
    WHERE excluded.checked_at > diamond_research.checked_at
     AND (diamond_research.token_mint IS NULL OR excluded.token_mint IS NOT NULL)`).bind(checkedAt, scan),
  db.prepare(`INSERT INTO diamond_research_review (id, checked_at)
    SELECT 1, checked_at FROM diamond_research_scans
    WHERE checked_at = ?1 AND payload = ?2
    ON CONFLICT(id) DO UPDATE SET checked_at = excluded.checked_at
    WHERE excluded.checked_at > diamond_research_review.checked_at`).bind(checkedAt, scan),
  db.prepare('SELECT payload FROM diamond_research_scans WHERE checked_at = ?').bind(checkedAt),
 ]);
 if (saved.results[0]?.payload !== scan) {
  return researchResponse({erro: 'Já existe uma varredura diferente com este horário.'}, 409);
 }
 return researchResponse({checkedAt, received: records.length});
}
