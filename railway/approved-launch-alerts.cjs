const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const CONCURRENCY = 4;
const MAX_TRANSACTIONS_PER_PAGE = 12;
const MAX_VISIBLE_LAUNCHES = 100;

function approvedLaunchAlerts(db,identifyLaunches,pageSize) {
 db.exec(`
  CREATE TABLE IF NOT EXISTS approved_launch_watches (
   address TEXT PRIMARY KEY, label TEXT NOT NULL, registered_at INTEGER NOT NULL,
   checked_at INTEGER, error TEXT, cursor TEXT, before_signature TEXT, head TEXT,
   from_wallet_list INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS approved_launch_alerts (
   mint TEXT PRIMARY KEY, name TEXT, creator TEXT NOT NULL, platform TEXT NOT NULL,
   signature TEXT NOT NULL, at INTEGER NOT NULL
  );
 `);
 if (!db.prepare('PRAGMA table_info(approved_launch_watches)').all().some(field=>field.name==='from_wallet_list')) {
  db.exec('ALTER TABLE approved_launch_watches ADD COLUMN from_wallet_list INTEGER NOT NULL DEFAULT 0');
 }
 if (!db.prepare('PRAGMA table_info(approved_launch_alerts)').all().some(field=>field.name==='detected_at')) {
  db.exec('ALTER TABLE approved_launch_alerts ADD COLUMN detected_at INTEGER');
 }
 const insertWatch = db.prepare(`
  INSERT INTO approved_launch_watches(address,label,registered_at) VALUES(?,?,?)
  ON CONFLICT(address) DO UPDATE SET label=excluded.label,from_wallet_list=0
  WHERE approved_launch_watches.from_wallet_list=1
 `);
 const syncWalletList = db.prepare(`
  INSERT OR IGNORE INTO approved_launch_watches(address,label,registered_at,from_wallet_list)
  SELECT address,label,?,1 FROM creator_watches
  UNION ALL SELECT address,'',?,1 FROM wallets
 `);
 const pruneWalletList = db.prepare(`
  DELETE FROM approved_launch_watches WHERE from_wallet_list=1
  AND NOT EXISTS (SELECT 1 FROM wallets WHERE wallets.address=approved_launch_watches.address)
  AND NOT EXISTS (SELECT 1 FROM creator_watches WHERE creator_watches.address=approved_launch_watches.address)
 `);
 const findWatch = db.prepare('SELECT address,label,checked_at,error FROM approved_launch_watches WHERE address=?');
 const watches = db.prepare('SELECT * FROM approved_launch_watches ORDER BY registered_at,address');
 const saveProgress = db.prepare(`
  UPDATE approved_launch_watches SET checked_at=?, error=NULL, cursor=?, before_signature=?, head=? WHERE address=?
 `);
 const saveError = db.prepare('UPDATE approved_launch_watches SET error=? WHERE address=?');
 const record = db.prepare(`
  INSERT OR IGNORE INTO approved_launch_alerts(mint,name,creator,platform,signature,at,detected_at)
  VALUES(?,?,?,?,?,?,?)
 `);
 const releases = db.prepare('SELECT mint,name,creator,platform,signature,at FROM approved_launch_alerts ORDER BY at DESC,mint LIMIT ?');
 const launchStats = db.prepare(`
  WITH confirmed AS (
   SELECT mint, creator, at FROM creator_launches WHERE test=0 AND creator<>''
  )
  SELECT creator, COUNT(*) AS count, MAX(at) AS latestAt FROM (
   SELECT creator, at FROM confirmed
   UNION ALL
   SELECT creator, at FROM approved_launch_alerts AS alert
   WHERE NOT EXISTS (SELECT 1 FROM confirmed WHERE mint=alert.mint)
  )
  GROUP BY creator
 `);
 let scanning = false;

 function syncWallets() {
  pruneWalletList.run();
  const now = Date.now();
  return syncWalletList.run(now,now).changes;
 }

 function register(body) {
  const {address,label} = body??{};
  if (typeof address!=='string'||!ADDRESS.test(address)||typeof label!=='string'||!label.trim()||label.length>160) return null;
  const saved = insertWatch.run(address,label.trim(),Date.now());
  if (saved.changes) console.log(JSON.stringify({evento:'walker-alerta-dev-cadastrado',carteira:address}));
  return findWatch.get(address);
 }

 async function poll(watch,readSignatures,readTransaction) {
  const {address,cursor,before_signature:before,head,registered_at:registeredAt} = watch;
  try {
   const entries = await readSignatures(address,cursor,before);
   if (!Array.isArray(entries)) throw Error('resposta_de_assinaturas_invalida');
   if (before&&entries.some(entry=>entry.signature===before)) throw Error('pagina_sem_progresso');
   const scoped = cursor ? entries : entries.filter(entry=>entry.blockTime==null||entry.blockTime*1000>=registeredAt);
   const checked = scoped.slice(0,MAX_TRANSACTIONS_PER_PAGE);
   for (const entry of checked) {
    if (entry.err) continue;
    const transaction = await readTransaction(entry.signature);
    if (transaction?.transaction?.signatures?.[0]!==entry.signature) throw Error('assinatura_divergente');
    if (!transaction.meta||!Number.isFinite(transaction.blockTime)) throw Error('transacao_incompleta');
    for (const launch of identifyLaunches(transaction,address,creator=>creator===address)) {
     if (launch.creator===address&&launch.at>=registeredAt) {
      const saved = record.run(launch.mint,launch.name??null,address,launch.platform,launch.signature,launch.at,Date.now());
      if (saved.changes) console.log(JSON.stringify({
       evento:'walker-lancamento-dev-confirmado',carteira:address,mint:launch.mint,nome:launch.name??null,
       plataforma:launch.platform,assinatura:launch.signature,lancado_em:launch.at,
       versao:transaction.version??null,
      }));
     }
    }
   }
   const more = checked.length<scoped.length||(entries.length===pageSize&&scoped.length===entries.length);
   const nextHead = head??entries[0]?.signature??cursor;
   const checkedAt = more ? watch.checked_at : Date.now();
   saveProgress.run(checkedAt,more?cursor:nextHead,more?checked.at(-1).signature:null,more?nextHead:null,address);
   if (!more&&!watch.checked_at) console.log(JSON.stringify({evento:'walker-alerta-dev-consultado',carteira:address,consultada_em:checkedAt}));
  } catch {
   saveError.run('consulta_de_lancamentos_falhou',address);
  }
 }

 return {
  register,
  syncWallets,
  launchStats: () => Object.fromEntries(launchStats.all().map(({creator,count,latestAt})=>[creator,{count,latestAt}])),
  async scan(readSignatures,readTransaction) {
   if (scanning) return;
   scanning = true;
   try {
    const added = syncWallets();
    const rows = watches.all();
    const queue = rows.values();
    async function scanNext() {
     for (const watch of queue) await poll(watch,readSignatures,readTransaction);
    }
    await Promise.all(Array.from({length:CONCURRENCY},scanNext));
    console.log(JSON.stringify({
     evento:'walker-alertas-dev-ciclo',carteiras:rows.length,adicionadas:added,
     falhas:watches.all().filter(watch=>watch.error).length,
    }));
   } finally {
    scanning = false;
   }
  },
  withWatches(existing) {
   const merged = new Map(existing.map(watch=>[watch.address,watch]));
   for (const {address,label,checked_at,error} of watches.all()) {
    const prior = merged.get(address);
    merged.set(address,{address,label:label||prior?.label,checked_at,error});
   }
   return [...merged.values()];
  },
  withLaunches(existing) {
   const merged = new Map(existing.map(launch=>[launch.mint,launch]));
   for (const launch of releases.all(MAX_VISIBLE_LAUNCHES)) {
    const prior = merged.get(launch.mint);
    if (!prior?.creator||prior.test) merged.set(launch.mint,{...launch,test:0});
   }
   return [...merged.values()].sort((a,b)=>Number(a.test??0)-Number(b.test??0)||b.at-a.at).slice(0,MAX_VISIBLE_LAUNCHES);
  },
 };
}

function launchMarketCaps(db,fetchPairs,readLaunches,now=Date.now) {
 db.exec(`
  CREATE TABLE IF NOT EXISTS dev_launch_market_cap_start (
   id INTEGER PRIMARY KEY CHECK(id=1), started_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS dev_launch_market_caps (
   mint TEXT PRIMARY KEY, entry_usd REAL, entry_at INTEGER,
   current_usd REAL, current_at INTEGER NOT NULL
  );
 `);
 db.prepare('INSERT OR IGNORE INTO dev_launch_market_cap_start VALUES (1,?)').run(now());
 const {started_at:startedAt} = db.prepare('SELECT started_at FROM dev_launch_market_cap_start WHERE id=1').get();
 const read = db.prepare('SELECT * FROM dev_launch_market_caps WHERE mint=?');
 const readSimulatedEntry = db.prepare(`SELECT cap_usd AS entry_usd, observed_at AS entry_at
  FROM entry_market_caps WHERE position_id=? AND observed_at>=? AND cap_usd>0`);
 const save = db.prepare(`INSERT INTO dev_launch_market_caps(mint,entry_usd,entry_at,current_usd,current_at)
  VALUES (?,?,?,?,?) ON CONFLICT(mint) DO UPDATE SET
  entry_usd=coalesce(dev_launch_market_caps.entry_usd,excluded.entry_usd),
  entry_at=coalesce(dev_launch_market_caps.entry_at,excluded.entry_at),
  current_usd=excluded.current_usd,current_at=excluded.current_at
  WHERE excluded.current_at>=dev_launch_market_caps.current_at`);
 const batchSize = 30;
 const displayLimit = 6;
 let pending = false;

 function simulatedEntry({mint,at}) {
  return readSimulatedEntry.get('copy:creator-launch:'+mint,at);
 }

 return {
  async refresh() {
   if (pending) return;
   pending = true;
   try {
    const launches = readLaunches().filter(({mint,creator,test})=>creator&&!test&&ADDRESS.test(mint));
    const targets = launches.filter((launch,index)=>index<displayLimit ||
     (launch.at>=startedAt && !read.get(launch.mint)?.entry_usd && !simulatedEntry(launch)));
    for (let offset=0;offset<targets.length;offset+=batchSize) {
     const batch = targets.slice(offset,offset+batchSize);
     const {pairs,at} = await fetchPairs(batch.map(({mint})=>mint));
     const caps = new Map();
     for (const pair of pairs) {
      const mint = pair.baseToken?.address;
      if (pair.chainId==='solana' && Number.isFinite(pair.marketCap) && pair.marketCap>0 && !caps.has(mint)) {
       caps.set(mint,pair.marketCap);
      }
     }
     for (const launch of batch) {
      const cap = caps.get(launch.mint) ?? null;
      const entry = launch.at>=startedAt && launch.at<=at && cap!==null ? cap : null;
      save.run(launch.mint,entry,entry===null?null:at,cap,at);
     }
    }
   } finally {
    pending = false;
   }
  },
  withMarketCaps(launches) {
   return launches.map(launch=>{
    if (!launch.creator||launch.test) return launch;
    const quote = read.get(launch.mint);
    const simulation = simulatedEntry(launch);
    const entry = simulation && simulation.entry_at<(quote?.entry_at??Infinity) ? simulation : quote;
    return {...launch,marketCap:{
     entryUsd:entry?.entry_usd??null,entryAt:entry?.entry_at??null,
     currentUsd:quote?.current_usd??null,currentAt:quote?.current_at??null,
    }};
   });
  },
 };
}

module.exports = {approvedLaunchAlerts,launchMarketCaps};
