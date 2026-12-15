const {createServer} = require('node:http');
const {timingSafeEqual} = require('node:crypto');
const {DatabaseSync} = require('node:sqlite');

const db = new DatabaseSync(process.env.WALKER_DB || '/data/walker.sqlite');
const bankrollUsd = 1000;
const withdrawalUsd = 1;
const withdrawalFeeUsd = 0.01;

db.exec(`
 PRAGMA busy_timeout=5000;
 PRAGMA journal_mode=WAL;
 CREATE TABLE IF NOT EXISTS wallets (address TEXT PRIMARY KEY, active INTEGER DEFAULT 1, cursor TEXT);
 CREATE TABLE IF NOT EXISTS wallet_scans (
  address TEXT PRIMARY KEY, base TEXT, head TEXT, before_signature TEXT,
  cutoff INTEGER NOT NULL, page TEXT, next_index INTEGER NOT NULL DEFAULT 0, complete INTEGER NOT NULL DEFAULT 0
 );
 CREATE TABLE IF NOT EXISTS decisions (signature TEXT PRIMARY KEY, address TEXT, mint TEXT, at INTEGER, status TEXT, reason TEXT, quote TEXT, position_id TEXT UNIQUE);
 CREATE TABLE IF NOT EXISTS quotes (mint TEXT, at INTEGER, pool TEXT, price REAL, cap REAL, liquidity REAL, name TEXT, symbol TEXT, PRIMARY KEY(mint,at));
 CREATE TABLE IF NOT EXISTS position_tracking (position_id TEXT PRIMARY KEY, peak REAL NOT NULL, diamond INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS entry_market_caps (position_id TEXT PRIMARY KEY, observed_at INTEGER NOT NULL, cap_usd REAL NOT NULL);
 CREATE TABLE IF NOT EXISTS positions (id TEXT PRIMARY KEY, mint TEXT, name TEXT, symbol TEXT, pool TEXT, entry REAL, at INTEGER, size REAL, exit REAL, closed_at INTEGER, pnl REAL);
`);

db.exec(`CREATE TABLE IF NOT EXISTS paper_round (id INTEGER PRIMARY KEY CHECK(id=1), started_at INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS paper_withdrawals (
  id INTEGER PRIMARY KEY, position_id TEXT NOT NULL, at INTEGER NOT NULL,
  count INTEGER NOT NULL, gross_usd REAL NOT NULL, fee_usd REAL NOT NULL, pnl_usd REAL NOT NULL
 );`);
db.exec('BEGIN IMMEDIATE');
try {
 if (!db.prepare('SELECT id FROM paper_round WHERE id=1').get()) {
  db.prepare('INSERT INTO paper_round VALUES(1,?)').run(Date.now());
 }
 db.exec('COMMIT');
} catch (error) { db.exec('ROLLBACK'); throw error; }
db.exec('CREATE INDEX IF NOT EXISTS positions_open_mint ON positions(mint) WHERE closed_at IS NULL');
db.exec('CREATE TABLE IF NOT EXISTS prior_round_signatures (signature TEXT NOT NULL PRIMARY KEY)');
const wasProcessedInPriorRound = db.prepare('SELECT 1 FROM prior_round_signatures WHERE signature=?');

db.exec(`CREATE TABLE IF NOT EXISTS wallet_groups (
 address TEXT PRIMARY KEY, group_id TEXT NOT NULL CHECK(group_id IN ('1','2'))
);
CREATE TABLE IF NOT EXISTS first_wallet_buys (
 address TEXT NOT NULL, mint TEXT NOT NULL, signature TEXT NOT NULL, at INTEGER NOT NULL,
 PRIMARY KEY(address,mint)
);
CREATE TABLE IF NOT EXISTS diamond_alerts (
 signature TEXT PRIMARY KEY, detected_at INTEGER NOT NULL, due_at INTEGER NOT NULL, price REAL
);
CREATE INDEX IF NOT EXISTS diamond_alerts_due ON diamond_alerts(due_at);
CREATE TABLE IF NOT EXISTS chronological_wallet_scans (
 address TEXT PRIMARY KEY, base TEXT, head TEXT, before_signature TEXT,
 cutoff INTEGER NOT NULL, complete INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS chronological_wallet_pages (
 address TEXT NOT NULL, page_number INTEGER NOT NULL, entries TEXT NOT NULL,
 PRIMARY KEY(address,page_number)
);
CREATE INDEX IF NOT EXISTS decisions_address_mint ON decisions(address,mint,at);`);
const saveFirstWalletBuy=db.prepare(`INSERT INTO first_wallet_buys VALUES(?,?,?,?)
 ON CONFLICT(address,mint) DO UPDATE SET signature=excluded.signature,at=excluded.at
 WHERE excluded.at<first_wallet_buys.at`);
db.exec('BEGIN IMMEDIATE');
try{
 db.exec('CREATE TABLE IF NOT EXISTS walker_entry_migrations (id TEXT PRIMARY KEY)');
 if(db.prepare("INSERT OR IGNORE INTO walker_entry_migrations VALUES('first-wallet-buy-v1')").run().changes){
  function importBuyHistory(history){
   if(!history.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='decisions'").get()) return;
   for(const row of history.prepare(`SELECT address,mint,signature,at FROM decisions
    WHERE address IS NOT NULL AND mint IS NOT NULL AND at IS NOT NULL AND signature IS NOT NULL
    ORDER BY at,signature`).iterate()) saveFirstWalletBuy.run(row.address,row.mint,row.signature,row.at);
  }
  importBuyHistory(db);
 }
 db.exec('COMMIT');
}catch(error){db.exec('ROLLBACK');throw error;}
const walletGroup=db.prepare('SELECT group_id FROM wallet_groups WHERE address=?');
const setWalletGroup=db.prepare(`INSERT INTO wallet_groups VALUES(?,?)
 ON CONFLICT(address) DO UPDATE SET group_id=excluded.group_id`);
const DIAMOND_ENTRY_USD=20;
const DIAMOND_WAIT_MS=120_000;
const USDC='EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';


db.exec('BEGIN IMMEDIATE');
try {
 db.exec(`CREATE TABLE IF NOT EXISTS excluded_repeat_positions (
  position_id TEXT PRIMARY KEY, first_position_id TEXT NOT NULL
 );
 INSERT OR IGNORE INTO excluded_repeat_positions
 SELECT position_id,first_position_id FROM (
  SELECT p.id AS position_id,
   first_value(p.id) OVER wallet_token AS first_position_id,
   row_number() OVER wallet_token AS purchase_number
  FROM decisions d JOIN positions p ON p.id=d.position_id
  WHERE d.address IS NOT NULL AND d.mint IS NOT NULL
  WINDOW wallet_token AS (PARTITION BY d.address,d.mint ORDER BY d.at,p.at,d.signature)
 ) WHERE purchase_number>1;
 CREATE TEMP TRIGGER IF NOT EXISTS walker_entries_only_from_observation_or_manual
 BEFORE INSERT ON main.positions
 WHEN NEW.id NOT GLOB 'copy:pump-watch:*' AND NEW.id NOT GLOB 'copy:manual:*'
  AND NOT (NEW.id GLOB 'reserve:*' AND
    EXISTS (SELECT 1 FROM main.positions p WHERE p.id=substr(NEW.id,9) AND p.closed_at IS NULL))
 BEGIN SELECT RAISE(ABORT,'Walker: origem de entrada não autorizada'); END;
 CREATE VIEW IF NOT EXISTS valid_positions AS
 SELECT p.* FROM positions p WHERE NOT EXISTS (
  SELECT 1 FROM excluded_repeat_positions x
  WHERE x.position_id=CASE WHEN substr(p.id,1,8)='reserve:' THEN substr(p.id,9) ELSE p.id END
 );
 CREATE VIEW IF NOT EXISTS valid_paper_withdrawals AS
 SELECT w.* FROM paper_withdrawals w WHERE NOT EXISTS (
  SELECT 1 FROM excluded_repeat_positions x WHERE x.position_id=w.position_id
 );`);
 db.exec('COMMIT');
}catch(error){db.exec('ROLLBACK');throw error;}
if(require.main===module){
 const removed=db.prepare(`SELECT p.symbol,p.mint,d.address,count(*) AS extras
  FROM excluded_repeat_positions x JOIN positions p ON x.position_id=p.id
  JOIN decisions d ON d.position_id=p.id GROUP BY d.address,p.mint`).all();
 console.log(JSON.stringify({evento:'walker-historico-recompras-corrigido',pares:JSON.stringify(removed)}));
}


db.exec('BEGIN IMMEDIATE');
try {
 db.exec('CREATE TABLE IF NOT EXISTS simulator_resets (name TEXT PRIMARY KEY, started_at INTEGER NOT NULL)');
 db.exec('CREATE TABLE IF NOT EXISTS paper_archived_positions (position_id TEXT PRIMARY KEY, archived_at INTEGER NOT NULL)');
 const name = 'livecoinalert-initial-round';
 if (!db.prepare('SELECT 1 FROM simulator_resets WHERE name=?').get(name)) {
  const startedAt = Date.now();
  db.prepare('INSERT INTO paper_archived_positions SELECT id,? FROM positions WHERE closed_at IS NULL').run(startedAt);
  db.prepare('UPDATE positions SET closed_at=? WHERE id IN (SELECT position_id FROM paper_archived_positions WHERE archived_at=?)')
   .run(startedAt,startedAt);
  db.prepare('INSERT INTO simulator_resets VALUES (?,?)').run(name,startedAt);
 }
 db.exec('COMMIT');
} catch (error) {
 db.exec('ROLLBACK');
 throw error;
}
const simulatorResetAt = db.prepare('SELECT started_at FROM simulator_resets WHERE name=?').get('livecoinalert-initial-round')?.started_at ?? db.prepare('SELECT max(started_at) AS started_at FROM simulator_resets').get()?.started_at;
const originalRoundAt = db.prepare('SELECT started_at FROM paper_round WHERE id=1').get().started_at;
const roundStartedAt = simulatorResetAt ?? originalRoundAt;
const simulatorResultsSince = simulatorResetAt ?? 0;

db.exec('CREATE TABLE IF NOT EXISTS research_wallet_pauses (address TEXT PRIMARY KEY)');
const researchWalletPaused = db.prepare('SELECT 1 FROM research_wallet_pauses WHERE address=?');
const creatorLaunches=require('./creator-launches.cjs').creatorLaunchStore(db);
const SOL='So11111111111111111111111111111111111111112';
const SYSTEM='11111111111111111111111111111111';
const AMM='pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';
const PUMP='6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
const SWAP_PROGRAMS=new Map([[AMM,'PumpSwap'],[PUMP,'Pump.fun']]);
const MAX_WALLETS=100;
const WALLET_SCAN_CONCURRENCY=4;
const SIGNATURE_PAGE_SIZE=24;
const creatorWatches=require('./creator-watch.cjs').creatorWatchStore(db,creatorLaunches,SIGNATURE_PAGE_SIZE);
const {approvedLaunchAlerts,launchMarketCaps}=require('./approved-launch-alerts.cjs');
const approvedAlerts=approvedLaunchAlerts(db,require('./creator-launches.cjs').identifyLaunches,SIGNATURE_PAGE_SIZE);
const readApprovedLaunches=()=>approvedAlerts.withLaunches(creatorLaunchSimulation.visibleLaunches(creatorLaunches.read()));
const creatorLaunchMarketCaps=launchMarketCaps(db,fetchPairs,readApprovedLaunches);

const TRANSACTIONS_PER_WALLET=12;
const TX_CONCURRENCY=3;
const PAPER_ENTRY_USD=10;
const LOW_CAP_ENTRY_USD=20;
const LOW_CAP_THRESHOLD_USD=100_000;
const MARKET_CAP_MAX_AGE_MS=30_000;
const MARKET_CAP_TIMEOUT_MS=2_000;
const MIN_COPY_MARKET_CAP_USD=30_000;
const ENTRY_WINDOW_MS=900_000;
const STABLE_PAYMENT_MINTS=new Set([
 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
]);
const key=process.env.HELIUS_API_KEY;
const bearer=process.env.WALKER_BRIDGE_TOKEN;
const rpcUrl=key && !key.startsWith('$') ? 'https://mainnet.helius-rpc.com/?api-key='+encodeURIComponent(key) : null;
const state={rpc_configurado:Boolean(rpcUrl),ultimo_ciclo:null,ultimo_rpc:null,ciclos:0,erro:null};
function addressValid(s) {
 if (typeof s!=='string'||!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s)) return false;
 const alphabet='123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
 let n=0n;
 for(const c of s) n=n*58n+BigInt(alphabet.indexOf(c));
 return s.match(/^1*/)[0].length+(n===0n?0:Math.ceil(n.toString(16).length/2))===32;
}
async function rpc(method,params) {
 if(!rpcUrl) throw Error('helius_ausente');
 const response=await traceQuoteFetch(rpcUrl,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params}),signal:AbortSignal.timeout(9000)});
 if(!response.ok) throw Error('helius_http_'+response.status);
 const j=await response.json();
 if(j.error) throw Error('helius_rpc_'+Number(j.error.code));
 state.ultimo_rpc=Date.now();
 return j.result;
}
function swapCalls(message,meta) {
 const groups=new Map((meta.innerInstructions??[]).map(group=>[group.index,group.instructions]));
 const calls=[];
 for(const [index,outer] of message.instructions.entries()){
  const inner=groups.get(index)??[];
  if(SWAP_PROGRAMS.has(outer.programId)) calls.push({program:outer.programId,children:inner});
  for(const [offset,ix] of inner.entries()){
   if(!SWAP_PROGRAMS.has(ix.programId)) continue;
   const nested=[];
   for(const child of inner.slice(offset+1)){
    if(!Number.isInteger(ix.stackHeight)||!Number.isInteger(child.stackHeight)||child.stackHeight<=ix.stackHeight) break;
    nested.push(child);
   }
   calls.push({program:ix.programId,children:nested});
  }
 }
 return calls;
}
function classifyBuy(tx,address) {
 const reject=reason=>({buy:null,reason});
 if(!tx||tx.meta?.err!==null||!Number.isSafeInteger(tx.blockTime)) return reject('transacao_invalida_ou_com_erro');
 const {message,signatures}=tx.transaction;
 if(!message.accountKeys.some(k=>k.pubkey===address&&k.signer)) return reject('carteira_nao_assinou');
 const knownCalls=swapCalls(message,tx.meta);
 const calls=knownCalls.length || walletGroup.get(address)?.group_id!=='1'
  ? knownCalls : loggedSwapCalls(message,tx.meta);
 if(!calls.length) return reject('protocolo_nao_reconhecido');

 const accounts=new Map();
 const net=new Map();
 for(const [balances,sign] of [[tx.meta.preTokenBalances??[],-1n],[tx.meta.postTokenBalances??[],1n]]){
  for(const balance of balances){
   accounts.set(message.accountKeys[balance.accountIndex]?.pubkey,{owner:balance.owner,mint:balance.mint});
   if(balance.owner===address) net.set(balance.mint,(net.get(balance.mint)??0n)+sign*BigInt(balance.uiTokenAmount.amount));
  }
 }
 for(const ix of [...message.instructions,...(tx.meta.innerInstructions??[]).flatMap(group=>group.instructions)]){
  const {type,info}=ix.parsed??{};
  if(['initializeAccount','initializeAccount2','initializeAccount3'].includes(type)&&info?.account){
   accounts.set(info.account,{owner:info.owner,mint:info.mint});
  }
 }
 const fills=[];
 let sawSpend=false;
 for(const call of calls){
  const spent=new Map();
  const received=new Map();
  for(const ix of call.children){
   const {type,info}=ix.parsed??{};
   if(type!=='transfer'&&type!=='transferChecked') continue;
   const from=accounts.get(info.source),to=accounts.get(info.destination);
   const native=ix.programId===SYSTEM;
   if(!native&&ix.program!=='spl-token'&&ix.program!=='spl-token-2022') continue;
   const mint=native?SOL:info.mint??from?.mint??to?.mint;
   const raw=info.lamports??info.tokenAmount?.amount??info.amount;
   if(!mint||raw==null||BigInt(raw)<=0n) continue;
   const ownsSource=native?info.source===address:from?.owner===address||info.authority===address;
   const ownsDestination=native?info.destination===address:to?.owner===address;
   if(ownsSource&&!ownsDestination) spent.set(mint,(spent.get(mint)??0n)+BigInt(raw));
   if(!ownsSource&&ownsDestination&&mint!==SOL&&(net.get(mint)??0n)>0n) received.set(mint,(received.get(mint)??0n)+BigInt(raw));
  }
  sawSpend ||= spent.size>0;
  for(const [mint,receivedRaw] of received){
   const payment=[...spent].filter(([asset])=>asset!==mint&&(asset===SOL||(net.get(asset)??0n)<0n));
   if(payment.length) fills.push({mint,payment,receivedRaw,protocol:SWAP_PROGRAMS.get(call.program)??'DEX Solana'});
  }
 }
 const mints=new Set(fills.map(fill=>fill.mint));
 if(!mints.size) return reject(sawSpend?'token_recebido_sem_prova_de_troca':'ativo_gasto_sem_prova_na_troca');
 if(mints.size!==1) return reject('mais_de_um_token_comprado_na_assinatura');
 const {mint,protocol}=fills[0];
 const payments=new Map();
 let receivedRaw=0n;
 for(const fill of fills){
  receivedRaw+=fill.receivedRaw;
  for(const [asset,amount] of fill.payment) payments.set(asset,(payments.get(asset)??0n)+amount);
 }
 const spent=[...payments].map(([asset,amount])=>({asset,amount:String(amount)}));
 const received=net.get(mint);
 const balances=tx.meta.postTokenBalances??[];
 const decimals=balances.find(balance=>balance.owner===address&&balance.mint===mint)?.uiTokenAmount.decimals;
 const [payment]=spent;
 const paymentDecimals=payment.asset===SOL?9:
  tx.meta.preTokenBalances?.find(balance=>balance.owner===address&&balance.mint===payment.asset)?.uiTokenAmount.decimals;
 let execution=null;
 if(spent.length===1&&received===receivedRaw&&Number.isInteger(decimals)&&decimals>=0&&
    Number.isInteger(paymentDecimals)&&paymentDecimals>=0){
  const tokenAmount=Number(received)/10**decimals;
  const paidAmount=Number(payment.amount)/10**paymentDecimals;
  const price=paidAmount/tokenAmount;
  if(Number.isFinite(price)&&price>0) execution={price,paymentMint:payment.asset,paidAmount,tokenAmount,
   paidRaw:payment.amount,receivedRaw:String(received),paymentDecimals,tokenDecimals:decimals};
 }
 return {buy:{mint,address,signature:signatures[0],at:tx.blockTime*1000,protocol,spent,execution,tokenDecimals:decimals},reason:null};
}
function buyFrom(tx,address) {
 return classifyBuy(tx,address).buy;
}
const skippedMarketReasons=['sem_liquidez_confirmada','sem_cotacao_valida','fonte_de_cotacao_indisponivel'];
function registerBuy(buy,now=Date.now(),marketCap=null) {
 let decision;
 db.exec('BEGIN IMMEDIATE');
 try{
  decision=db.prepare('SELECT * FROM decisions WHERE signature=?').get(buy.signature);
  if(!decision && !wasProcessedInPriorRound.get(buy.signature)){
   db.prepare('INSERT INTO decisions VALUES(?,?,?,?,?,?,?,?)').run(
     buy.signature,buy.address,buy.mint,buy.at,'ignorada','entrada_automatica_restrita_a_observacao',null,null);
   db.exec('COMMIT');
   return db.prepare('SELECT * FROM decisions WHERE signature=?').get(buy.signature);
   const wallet=db.prepare('SELECT active FROM wallets WHERE address=?').get(buy.address);
   const first=db.prepare('INSERT OR IGNORE INTO first_wallet_buys VALUES(?,?,?,?)')
    .run(buy.address,buy.mint,buy.signature,buy.at).changes;
   if(!first && walletGroup.get(buy.address)?.group_id!=='1'){
    db.prepare('INSERT INTO decisions VALUES(?,?,?,?,?,?,?,?)').run(
     buy.signature,buy.address,buy.mint,buy.at,'ignorada','compra_repetida_carteira_token',null,null);
    db.exec('COMMIT');
    return db.prepare('SELECT * FROM decisions WHERE signature=?').get(buy.signature);
   }
   if(wallet?.active && walletGroup.get(buy.address)?.group_id==='1' && now>=buy.at && now<buy.at+ENTRY_WINDOW_MS){
    db.prepare('INSERT INTO diamond_alerts VALUES(?,?,?,?)')
     .run(buy.signature,now,now,null);
    db.prepare('INSERT INTO decisions VALUES(?,?,?,?,?,?,?,?)').run(
     buy.signature,buy.address,buy.mint,buy.at,'pendente','diamante_aguardando_cotacao_compra',JSON.stringify({tokenDecimals:buy.tokenDecimals??buy.execution?.tokenDecimals,origin:'compra_carteira_dev',protocol:buy.protocol}),null);
    db.exec('COMMIT');
    return db.prepare('SELECT * FROM decisions WHERE signature=?').get(buy.signature);
   }
   const marketCapUsd=Number.isFinite(marketCap?.cap)&&marketCap.cap>0?marketCap.cap:null;
   const size=marketCapUsd!==null&&marketCapUsd<LOW_CAP_THRESHOLD_USD?LOW_CAP_ENTRY_USD:PAPER_ENTRY_USD;
   let reason=null;
   if(!wallet?.active) reason='carteira_inativa';
   else if(now<buy.at) reason='compra_no_futuro';
   else if(buy.at<roundStartedAt) reason='compra_anterior_a_rodada';
   else if(now>=buy.at+ENTRY_WINDOW_MS) reason='prazo_da_compra_expirado';
   else if(!Number.isFinite(buy.execution?.price)||buy.execution.price<=0) reason='valores_da_troca_indeterminados';
   else if(marketCapUsd===null) reason='capitalizacao_nao_confirmada';
   else if(marketCapUsd<MIN_COPY_MARKET_CAP_USD) reason='capitalizacao_abaixo_do_minimo';
   else if(walletHasOpenPosition(buy.address)) reason='posicao_aberta_na_carteira';
   else if(db.prepare('SELECT 1 FROM valid_positions WHERE mint=? AND closed_at IS NULL LIMIT 1').get(buy.mint)) reason='posicao_aberta_no_token';
   else if(!(summary().availableUsd>=size)) reason='saldo_ficticio_insuficiente_ou_indeterminado';
   const id=reason?null:'copy:'+buy.signature;
   if(id){
    db.prepare('INSERT INTO positions(id,mint,name,symbol,pool,entry,at,size) VALUES(?,?,?,?,?,?,?,?)')
     .run(id,buy.mint,buy.mint,buy.mint.slice(0,8),null,buy.execution.price,now,size);
    if(marketCapUsd!==null) db.prepare('INSERT INTO entry_market_caps VALUES(?,?,?)').run(id,marketCap.at,marketCapUsd);
   }
   db.prepare('INSERT INTO decisions VALUES(?,?,?,?,?,?,?,?)').run(buy.signature,buy.address,buy.mint,buy.at,
    id?'aprovada':'reprovada',reason??'compra_confirmada_copia_direta',
    buy.execution?JSON.stringify({source:'transacao',...buy.execution,cap:marketCapUsd,capSource:marketCapUsd===null?null:'dexscreener',capObservedAt:marketCap?.at??null,capPool:marketCap?.pool??null,initialEntryUsd:id?size:null}):null,id);
   decision=db.prepare('SELECT * FROM decisions WHERE signature=?').get(buy.signature);
   if(require.main===module) console.log(JSON.stringify({evento:'walker-copia-direta',assinatura:buy.signature,
    mint:buy.mint,compra_em:buy.at,decidida_em:now,motivo:decision.reason,posicao_id:id,capitalizacao_usd:marketCapUsd,capitalizacao_fonte:marketCapUsd===null?null:'dexscreener',capitalizacao_observada_em:marketCap?.at??null,entrada_usd:id?size:null}));
  }
  db.exec('COMMIT');
 }catch(error){db.exec('ROLLBACK');throw error;}
 return decision;
}
function summary() {
 const row=db.prepare('SELECT count(*) FILTER(WHERE closed_at IS NULL) AS open,coalesce(sum(pnl),0) AS pnlUsd,coalesce(sum(size) FILTER(WHERE closed_at IS NULL),0) AS committed FROM valid_positions WHERE at>=? OR ?=0').get(simulatorResultsSince,simulatorResultsSince);

 const withdrawn=db.prepare('SELECT coalesce(sum(count),0) AS count,coalesce(sum(gross_usd-fee_usd),0) AS net,coalesce(sum(pnl_usd),0) AS pnl FROM valid_paper_withdrawals WHERE at>=? OR ?=0').get(simulatorResultsSince,simulatorResultsSince);
 const pnlUsd=row.pnlUsd+withdrawn.pnl;
 return {open:row.open,bankrollUsd,pnlUsd,balanceUsd:bankrollUsd+pnlUsd,availableUsd:bankrollUsd+pnlUsd-row.committed,
  withdrawalCount:withdrawn.count,withdrawalNetUsd:withdrawn.net,roundStartedAt};
}
db.exec("CREATE TABLE IF NOT EXISTS paper_reporting_rounds (id TEXT PRIMARY KEY, started_at INTEGER NOT NULL)");
db.prepare('INSERT OR IGNORE INTO paper_reporting_rounds VALUES (?,?)').run('initial-holder-round',roundStartedAt);
const holderRoundAt=db.prepare('SELECT started_at FROM paper_reporting_rounds WHERE id=?').get('initial-holder-round').started_at;

function holderLedger(){
 const openMarks=new Map(tradesWithPositionValues().trades.filter(trade=>trade.state==='open').map(trade=>[trade.id,trade]));
 const rows=db.prepare( `
  SELECT d.address,d.signature,d.position_id AS parent,p.id,p.mint,p.name,p.symbol,
    p.at,p.entry,p.size,p.pnl,p.closed_at
  FROM decisions d JOIN valid_positions p ON d.position_id=CASE WHEN p.id LIKE 'reserve:%' THEN substr(p.id,9) ELSE p.id END
  WHERE d.status='aprovada' AND d.position_id LIKE 'copy:%'
  ORDER BY p.at DESC,p.id
 `).all();
 const withdrawals=db.prepare( `
  SELECT position_id,SUM(pnl_usd) AS pnl,SUM(gross_usd-fee_usd-pnl_usd) AS basis
  FROM valid_paper_withdrawals GROUP BY position_id
 `).all();
 const byWithdrawal=new Map(withdrawals.map(row=>[row.position_id,row]));
 const operations=new Map();
 function group(){return {usd:null,basis:0,missing:0};}
 function component(target,usd,basis){
  if(!Number.isFinite(usd)||!Number.isFinite(basis)||basis<=0){target.missing++;return;}
  target.usd=(target.usd??0)+usd;
  target.basis+=basis;
 }
 for(const row of rows){
  const op=operations.get(row.parent)??{signature:row.signature,wallet:row.address,mint:row.mint,name:row.name,symbol:row.symbol,
   entryAt:row.at,entryPrice:row.entry,entryReturnPct:0,realized:group(),open:group()};
  if(row.id===row.parent){op.name=row.name;op.symbol=row.symbol;op.entryPrice=row.entry;op.entryAt=row.at;}
  if(row.closed_at!==null) component(op.realized,row.pnl,row.size);
  else{
   const mark=openMarks.get(row.id);
   component(op.open,mark?.unrealizedPnlUsd??mark?.indicativeUnrealizedPnlUsd,row.size);
  }
  const withdrawal=byWithdrawal.get(row.id);
  if(withdrawal) component(op.realized,withdrawal.pnl,withdrawal.basis);
  operations.set(row.parent,op);
 }
 function finish(group){
  return {...group,pct:group.basis>0?100*group.usd/group.basis:null};
 }
 const wallets=new Map();
 for(const op of operations.values()){
  const wallet=wallets.get(op.wallet)??{previous:{entries:0,realized:group(),open:group(),trades:[]},current:{entries:0,realized:group(),open:group(),trades:[]}};
  const round=op.entryAt<holderRoundAt?wallet.previous:wallet.current;
  round.entries++;
  for(const status of ['realized','open']){
   const result=op[status],total=round[status];
   if(Number.isFinite(result.usd)) component(total,result.usd,result.basis);
   if(result.missing) total.missing++;
   op[status]=finish(result);
  }
  const {wallet:address,...trade}=op;
  round.trades.push(trade);
  wallets.set(address,wallet);
 }
 for(const wallet of wallets.values()) for(const round of [wallet.previous,wallet.current]){
  round.realized=finish(round.realized);
  round.open=finish(round.open);
 }
 return wallets;
}


const researchWalletPauses = db.prepare('SELECT address FROM research_wallet_pauses ORDER BY address');
const simulatedWalletActivity = db.prepare(`
 SELECT DISTINCT d.address FROM decisions d
 JOIN positions p ON p.id IN (d.position_id, 'reserve:' || d.position_id)
 WHERE d.address IS NOT NULL AND d.status='aprovada' AND p.closed_at IS NULL
`);

function wallets(){
 const ledger=holderLedger();
 const settledWallets = new Map(db.prepare(`
  WITH realized_withdrawals AS (
   SELECT position_id, SUM(pnl_usd) AS pnl, SUM(gross_usd-fee_usd-pnl_usd) AS basis
   FROM valid_paper_withdrawals GROUP BY position_id
  ), settled AS (
   SELECT d.address, SUM(p.pnl+COALESCE(w.pnl,0)) AS pnl,
    SUM(p.size+COALESCE(w.basis,0)) AS basis
   FROM decisions d
   JOIN valid_positions p ON p.id IN (d.position_id, 'reserve:' || d.position_id)
   LEFT JOIN realized_withdrawals w ON w.position_id=p.id
   GROUP BY d.position_id
   HAVING COUNT(*)=COUNT(p.closed_at) AND COUNT(*)=COUNT(p.pnl)
  )
  SELECT address, COUNT(*) AS total,
   COUNT(*) FILTER (WHERE pnl > 0.00000001) AS wins,
   COUNT(*) FILTER (WHERE pnl < -0.00000001) AS losses,
   SUM(pnl) AS pnl, SUM(basis) AS basis
  FROM settled GROUP BY address
 `).all().map(row=>[row.address,row]));
 const realizedByWallet=new Map(db.prepare(`
  WITH realized AS (
   SELECT d.address,p.pnl,p.size
   FROM valid_positions p JOIN decisions d ON d.position_id=CASE WHEN substr(p.id,1,8)='reserve:' THEN substr(p.id,9) ELSE p.id END
   WHERE p.closed_at IS NOT NULL
   UNION ALL
   SELECT d.address,w.pnl_usd,w.gross_usd-w.fee_usd-w.pnl_usd
   FROM valid_paper_withdrawals w JOIN decisions d ON d.position_id=w.position_id
  )
  SELECT address, SUM(pnl) AS pnl, SUM(size) FILTER(WHERE pnl IS NOT NULL) AS basis,
   COUNT(*) FILTER(WHERE pnl IS NULL OR size IS NULL) AS missing
  FROM realized GROUP BY address
 `).all().map(row=>[row.address,row]));
 const closedTradeTotal=db.prepare(`
  SELECT SUM(pnl) AS pnl,
   COUNT(*) FILTER (WHERE pnl > 0) AS profitable,
   COUNT(*) FILTER (WHERE pnl < 0) AS losing
  FROM (
   SELECT SUM(p.pnl) AS pnl FROM decisions d
   JOIN valid_positions p ON p.id IN (d.position_id, 'reserve:' || d.position_id)
   WHERE d.address=? AND p.closed_at IS NOT NULL AND p.pnl IS NOT NULL
   GROUP BY d.position_id
  )
 `);
 return {
  pausadas_da_varredura:researchWalletPauses.all().map(row=>row.address),
  atividade_simulada:simulatedWalletActivity.all().map(row=>row.address),
  carteiras:db.prepare('SELECT address,active FROM wallets ORDER BY rowid').all().map(w=>{
  const d=db.prepare('SELECT * FROM decisions WHERE address=? AND reason NOT IN (?,?,?) ORDER BY at DESC,signature LIMIT 1')
   .get(w.address,...skippedMarketReasons);
  const total=closedTradeTotal.get(w.address);
  const settled=settledWallets.get(w.address);
  const realized=realizedByWallet.get(w.address);
  return {carteira:w.address,ativa:Boolean(w.active),grupo:walletGroup.get(w.address)?.group_id??null,roundStartedAt:holderRoundAt,holderLedger:ledger.get(w.address)??null,resultado_realizado_usd:realized?.pnl??null,resultado_realizado_base_usd:realized?.basis??null,resultado_realizado_pendente:realized?.missing??0,
   operacoes_concluidas:settled?.total??0,operacoes_com_lucro:settled?.wins??0,operacoes_com_prejuizo:settled?.losses??0,
   lucro_liquido_concluido_usd:settled?.pnl??null,capital_concluido_usd:settled?.basis??null,
   trades_com_lucro:total.profitable,trades_com_prejuizo:total.losing,
   mint:d?.mint??null,ocorrido_em:d?.at??null,assinatura:d?.signature??null,
   decisao:d?{status:d.status,posicao_id:d.position_id}:null,motivo:d?.reason??'compra_confirmada_da_carteira_ausente'};
 })};
}
async function fetchPairs(targets,timeoutMs=9000){
 const res=await traceQuoteFetch('https://api.dexscreener.com/tokens/v1/solana/'+targets.join(','),{signal:AbortSignal.timeout(timeoutMs)});
 if(!res.ok) throw Error('dex_http_'+res.status);
 const pairs=(await res.json()).sort((a,b)=>(b.liquidity?.usd??0)-(a.liquidity?.usd??0));
 return {at:Date.now(),pairs};
}
function priceInPaymentAsset(pair,execution){
 return pair.quoteToken?.address===execution.paymentMint ? Number(pair.priceNative) :
  STABLE_PAYMENT_MINTS.has(execution.paymentMint)?Number(pair.priceUsd):NaN;
}
const pendingEntryMarketCaps=new Map();
async function marketCapForEntry(mint,now){
 const cached=db.prepare('SELECT cap,at,pool FROM quotes WHERE mint=? AND at BETWEEN ? AND ? AND cap>0 ORDER BY at DESC LIMIT 1')
  .get(mint,now-MARKET_CAP_MAX_AGE_MS,now);
 if(cached) return cached;
 if(!pendingEntryMarketCaps.has(mint)){
  const pending=fetchPairs([mint],MARKET_CAP_TIMEOUT_MS).then(({at,pairs})=>{
   const pair=pairs.find(p=>p?.chainId==='solana'&&p.baseToken?.address===mint&&addressValid(p.pairAddress)&&
    Number.isFinite(p.marketCap)&&p.marketCap>0&&Number(p.priceUsd)>0);
   if(!pair) return null;
   db.prepare('INSERT OR IGNORE INTO quotes VALUES(?,?,?,?,?,?,?,?)').run(mint,at,pair.pairAddress,
    Number(pair.priceUsd),pair.marketCap,Number(pair.liquidity?.usd)||0,pair.baseToken.name??null,pair.baseToken.symbol??null);
   return {cap:pair.marketCap,at,pool:pair.pairAddress};
  },()=>null).finally(()=>pendingEntryMarketCaps.delete(mint));
  pendingEntryMarketCaps.set(mint,pending);
 }
 return pendingEntryMarketCaps.get(mint);
}
async function quoteTick(){
 const mints = db.prepare('SELECT mint FROM valid_positions WHERE closed_at IS NULL UNION SELECT mint FROM decisions ORDER BY mint LIMIT 20').all().map(x=>x.mint);
 // Public discovery also observes likely candidates before a trader buys them.
 const profiles=await fetch('https://api.dexscreener.com/token-profiles/latest/v1',{signal:AbortSignal.timeout(8000)}).then(r=>r.ok?r.json():[]);
 for(const p of profiles.filter(x=>x.chainId==='solana').slice(0,10)) if(addressValid(p.tokenAddress)) mints.push(p.tokenAddress);
 const targets=[...new Set(mints)].slice(0,30);
 if(!targets.length) return;
 const {at:now,pairs}=await fetchPairs(targets);
 for(const p of pairs){
  if(!targets.includes(p.baseToken?.address)||!addressValid(p.pairAddress)||!(Number(p.priceUsd)>0)) continue;
  const mint=p.baseToken.address, cap=p.marketCap>0?p.marketCap:null;
  db.prepare('INSERT OR IGNORE INTO quotes VALUES(?,?,?,?,?,?,?,?)').run(mint,now,p.pairAddress,Number(p.priceUsd),cap,Number(p.liquidity?.usd)||0,p.baseToken.name??null,p.baseToken.symbol??null);
  if(!automaticExitsEnabled || !(p.liquidity?.usd>0)) continue;
  db.prepare('UPDATE positions SET exit=?,closed_at=?,pnl=size*(?/entry-1) WHERE mint=? AND pool=? AND closed_at IS NULL AND id IN (SELECT id FROM valid_positions) AND (at<? OR substr(id,1,5)<>? OR substr(id,1,12)=?) AND ?<=(entry*0.85)')
   .run(Number(p.priceUsd),now,Number(p.priceUsd),mint,p.pairAddress,roundStartedAt,'copy:','copy:manual:',Number(p.priceUsd));

 }
 db.prepare('DELETE FROM quotes WHERE at<?').run(now-900000);
}
async function finalizedTransaction(signature,request=rpc){
 const tx=await request('getTransaction',[signature,{commitment:'finalized',encoding:'jsonParsed',maxSupportedTransactionVersion:1}]);
 if(!tx) throw Error('transacao_finalizada_indisponivel');
 return tx;
}
async function processSignature(signature,address,request=rpc){
 if(wasProcessedInPriorRound.get(signature)) return null;
 const prior=db.prepare('SELECT * FROM decisions WHERE signature=?').get(signature);
 if(prior) return prior.address===address?prior:null;
 const tx=await finalizedTransaction(signature,request);
 creatorLaunches.record(tx,address);
 if(tx.blockTime*1000<roundStartedAt) return null;
 const buy=buyFrom(tx,address);
 if(!buy||buy.signature!==signature) return null;
 const account=await request('getAccountInfo',[address,{commitment:'finalized'}]);
 if(account?.value?.owner!==SYSTEM||account.value.executable) throw Error('carteira_sem_prova');
 if(!db.prepare('SELECT active FROM wallets WHERE address=?').get(address)?.active) return null;
 const detectedAt=Date.now();
 const isDiamond=walletGroup.get(address)?.group_id==='1';
 const marketCap=!isDiamond&&buy.execution&&detectedAt<buy.at+ENTRY_WINDOW_MS
  ? await marketCapForEntry(buy.mint,detectedAt) : null;
 const decision=registerBuy(buy,isDiamond?detectedAt:Date.now(),marketCap);
 if(decision?.reason==='diamante_aguardando_preco_alerta'){
  await captureDiamondPrice(decision);
  return db.prepare('SELECT * FROM decisions WHERE signature=?').get(signature);
 }
 return decision;
}
async function captureDiamondPrice(decision){
 let price=null;
 try{
  const {pairs}=await fetchPairs([decision.mint],2000);
  const pair=pairs.find(pair=>pair.chainId==='solana'&&pair.baseToken?.address===decision.mint&&
   Number.isFinite(Number(pair.priceUsd))&&Number(pair.priceUsd)>0);
  price=pair?Number(pair.priceUsd):null;
 }catch{}
 db.exec('BEGIN IMMEDIATE');
 try{
  const pending=db.prepare("SELECT 1 FROM decisions WHERE signature=? AND reason='diamante_aguardando_preco_alerta'").get(decision.signature);
  if(pending && price!==null){
   db.prepare('UPDATE diamond_alerts SET price=? WHERE signature=?').run(price,decision.signature);
   db.prepare("UPDATE decisions SET reason='diamante_aguardando_dois_minutos',quote=json_set(quote,'$.alertPriceUsd',?) WHERE signature=?").run(price,decision.signature);
  }else if(pending){
   db.prepare("UPDATE decisions SET status='reprovada',reason='diamante_sem_preco_alerta' WHERE signature=?").run(decision.signature);
   db.prepare('DELETE FROM diamond_alerts WHERE signature=?').run(decision.signature);
  }
  db.exec('COMMIT');
 }catch(error){db.exec('ROLLBACK');throw error;}
}
async function diamondQuote(inputMint,outputMint,amount){
 const url=new URL('https://api.jup.ag/swap/v2/order');
 url.search=new URLSearchParams({inputMint,outputMint,amount});
 if (outputMint===USDC && inputMint!==USDC) url.searchParams.set('slippageBps',String(PAPER_SELL_SLIPPAGE_BPS));
 const headers = process.env.JUPITER_API_KEY ? {'x-api-key':process.env.JUPITER_API_KEY} : {};
 const response=await traceQuoteFetch(url,{headers,signal:AbortSignal.timeout(5000)});
 if(!response.ok) return null;
 const quote=await response.json();
 const trace=currentQuoteRequest.getStore();
 if (trace) observePrice(trace,quote,null);
 if(quote.inputMint!==inputMint||quote.outputMint!==outputMint||quote.inAmount!==amount||
    !Array.isArray(quote.routePlan)||!quote.routePlan.length||typeof quote.outAmount!=='string'||
    !/^[1-9]\d{0,19}$/.test(quote.outAmount)) return null;
 return quote.outAmount;
}
function loggedSwapCalls(message,meta) {
 const loggedPrograms = new Set();
 let rootProgram;
 for (const log of meta.logMessages ?? []) {
  const invocation = /^Program (\w+) invoke \[1\]$/.exec(log);
  if (invocation) rootProgram = invocation[1];
  else if (rootProgram && /^Program log: Instruction: (?:Swap\w*|Buy\w*|Route\w*|SharedAccountsRoute\w*|Exact(?:In|Out)\w*)$/i.test(log)) {
   loggedPrograms.add(rootProgram);
  } else if (rootProgram && log === 'Program ' + rootProgram + ' success') {
   rootProgram = undefined;
  }
 }
 return (meta.innerInstructions ?? []).flatMap(({index,instructions}) => {
  const program = message.instructions[index]?.programId;
  return loggedPrograms.has(program) ? [{program,children:instructions}] : [];
 });
}
async function copyDevPurchase(alert,quote) {
 const trade = JSON.parse(alert.decisionQuote ?? '{}');
 const size = DIAMOND_ENTRY_USD;
 const cutoff = alert.purchaseAt + ENTRY_WINDOW_MS;
 let amount, pair, reason;
 if (!Number.isInteger(trade.tokenDecimals) || trade.tokenDecimals < 0) {
  reason = 'diamante_quantidade_indeterminada';
 } else if (Date.now() >= cutoff) {
  reason = 'diamante_sem_cotacao_compra';
 } else {
  [amount, pair] = await Promise.all([
   quote(USDC,alert.mint,String(Math.round(size*1_000_000))).catch(()=>null),
   fetchPairs([alert.mint],2000).then(({pairs})=>pairs.find(item=>
    item.chainId==='solana' && item.baseToken?.address===alert.mint && addressValid(item.pairAddress)
   )).catch(()=>null),
  ]);
 }
 const tokens = Number(amount) / 10 ** trade.tokenDecimals;
 const price = size/tokens;
 const now = Date.now();
 db.exec('BEGIN IMMEDIATE');
 try {
  const pending = db.prepare('SELECT 1 FROM diamond_alerts WHERE signature=? AND due_at=?').get(alert.signature,alert.due_at);
  if (pending) {
   const wallet = db.prepare('SELECT active FROM wallets WHERE address=?').get(alert.address);
   if (!wallet?.active || walletGroup.get(alert.address)?.group_id !== '1') reason = 'carteira_inativa';
   else if (walletHasOpenPosition(alert.address)) reason = 'posicao_aberta_na_carteira';
   else if (db.prepare('SELECT 1 FROM positions WHERE mint=? AND closed_at IS NULL LIMIT 1').get(alert.mint)) reason = 'posicao_aberta_no_token';
   else if (!(summary().availableUsd >= size)) reason = 'saldo_ficticio_insuficiente_ou_indeterminado';
   if (!reason && (!Number.isFinite(price) || price <= 0) && now < cutoff) {
    db.prepare('UPDATE diamond_alerts SET due_at=? WHERE signature=?').run(Math.min(now+15_000,cutoff),alert.signature);
   } else {
    if (!reason && (now >= cutoff || !Number.isFinite(price) || price <= 0)) reason = 'diamante_sem_cotacao_compra';
    const id = reason ? null : 'copy:' + alert.signature;
    if (id) {
     db.prepare('INSERT INTO positions(id,mint,name,symbol,pool,entry,at,size) VALUES(?,?,?,?,?,?,?,?)')
      .run(id,alert.mint,pair?.baseToken?.name??alert.mint,pair?.baseToken?.symbol??alert.mint.slice(0,8),pair?.pairAddress??null,price,now,size);
     if (Number.isFinite(pair?.marketCap) && pair.marketCap>0) {
      db.prepare('INSERT INTO entry_market_caps(position_id,observed_at,cap_usd) VALUES(?,?,?)').run(id,now,pair.marketCap);
     }
    }
    db.prepare('UPDATE decisions SET status=?,reason=?,quote=?,position_id=? WHERE signature=?')
     .run(id?'aprovada':reason==='posicao_aberta_no_token'?'ignorada':'reprovada',reason??'diamante_entrada_simulada',
      JSON.stringify(id ? {...trade,source:'jupiter',paymentMint:USDC,price,paidAmount:size,tokenRaw:amount,
       tokenAmount:tokens,initialEntryUsd:size,checkedAt:now} : trade),id,alert.signature);
    db.prepare('DELETE FROM diamond_alerts WHERE signature=?').run(alert.signature);
   }
  }
  db.exec('COMMIT');
 } catch (error) {
  if (db.isTransaction) db.exec('ROLLBACK');
  throw error;
 }
}
state.dev_wallet_copy_mode = 'disabled';
if (require.main === module) {
 console.log(JSON.stringify({evento:'walker-entradas-automaticas-restritas-a-observacao',modo:state.dev_wallet_copy_mode}));
}
let checkingDiamonds=false;
async function checkDiamondEntries(now=Date.now(),quote=diamondQuote){
 if(state.dev_wallet_copy_mode === 'disabled') return;
 if(checkingDiamonds) return;
 checkingDiamonds=true;
 try{
  const due=db.prepare(`SELECT a.*,d.mint,d.address,d.reason AS decisionReason,d.quote AS decisionQuote,d.at AS purchaseAt FROM diamond_alerts a JOIN decisions d USING(signature)
   WHERE a.due_at<=? AND a.detected_at>=? ORDER BY a.due_at LIMIT 20`).all(now,simulatorResultsSince);
  for(const alert of due){
   if (alert.decisionReason === 'diamante_aguardando_cotacao_compra') {
    await copyDevPurchase(alert,quote);
    continue;
   }
   let reason=alert.price===null?'diamante_sem_preco_alerta':'diamante_sem_cotacao_compra';
   let bought=null,sold=null,price=null;
   if(alert.price!==null){
    try{
     const amount=String(DIAMOND_ENTRY_USD*1_000_000);
     bought=await quote(USDC,alert.mint,amount);
     if(bought){
      reason='diamante_sem_cotacao_venda';
      sold=await quote(alert.mint,USDC,bought);
      if(sold){
       reason='diamante_preco_fora_da_faixa';
       const decimals=db.prepare('SELECT quote FROM decisions WHERE signature=?').get(alert.signature);
       const tokenDecimals=JSON.parse(decimals.quote??'null')?.tokenDecimals;
       if(Number.isInteger(tokenDecimals)){
        price=DIAMOND_ENTRY_USD/(Number(bought)/10**tokenDecimals);
        if(price>=alert.price*0.95 && price<=alert.price*1.05) reason=null;
       }else reason='diamante_quantidade_indeterminada';
      }
     }
    }catch{}
   }
   db.exec('BEGIN IMMEDIATE');
   try{
    if(db.prepare('SELECT 1 FROM diamond_alerts WHERE signature=?').get(alert.signature)){
     if(!reason&&!db.prepare('SELECT active FROM wallets WHERE address=?').get(alert.address)?.active) reason='carteira_inativa';
     if(!reason&&walletHasOpenPosition(alert.address)) reason='posicao_aberta_na_carteira';
     if(!reason&&!(summary().availableUsd>=DIAMOND_ENTRY_USD)) reason='saldo_ficticio_insuficiente_ou_indeterminado';
     const id=reason?null:'copy:'+alert.signature;
     if(id) db.prepare('INSERT INTO positions(id,mint,name,symbol,pool,entry,at,size) VALUES(?,?,?,?,?,?,?,?)')
      .run(id,alert.mint,alert.mint,alert.mint.slice(0,8),null,price,Date.now(),DIAMOND_ENTRY_USD);
     db.prepare('UPDATE decisions SET status=?,reason=?,quote=?,position_id=? WHERE signature=?')
      .run(id?'aprovada':'reprovada',reason??'diamante_entrada_simulada',JSON.stringify({
       source:'jupiter',price,paymentMint:USDC,paidAmount:DIAMOND_ENTRY_USD,tokenRaw:bought,
       sellUsdcRaw:sold,initialEntryUsd:id?DIAMOND_ENTRY_USD:null,
       alertPriceUsd:alert.price,alertAt:alert.detected_at,checkDueAt:alert.due_at,checkedAt:Date.now(),
      }),id,alert.signature);
     db.prepare('DELETE FROM diamond_alerts WHERE signature=?').run(alert.signature);
     if(require.main===module) console.log(JSON.stringify({evento:'walker-diamante',assinatura:alert.signature,motivo:reason??'diamante_entrada_simulada',posicao_id:id}));
    }
    db.exec('COMMIT');
   }catch(error){db.exec('ROLLBACK');throw error;}
  }
 }finally{checkingDiamonds=false;}
}
function recentSignatures(address,cursor,before,request=rpc){
 return request('getSignaturesForAddress',[address,{
  commitment:'finalized',limit:SIGNATURE_PAGE_SIZE,...(cursor?{until:cursor}:{}),...(before?{before}:{}),
 }]);
}
async function scanWallet(wallet,readSignatures,readTransaction){
 const {address,cursor}=wallet;
 const eligible=()=> {
  const row=db.prepare('SELECT active,cursor FROM wallets WHERE address=?').get(address);
  return row?.active&&row.cursor===cursor;
 };
 if(!eligible()) return 'cancelada';
 const select=db.prepare('SELECT * FROM chronological_wallet_scans WHERE address=?');
 db.prepare('INSERT OR IGNORE INTO chronological_wallet_scans(address,base,cutoff) VALUES(?,?,?)')
  .run(address,cursor,Math.ceil(Math.max(roundStartedAt,Date.now()-ENTRY_WINDOW_MS)/1000));
 const scan=select.get(address);
 const lastPage=db.prepare('SELECT * FROM chronological_wallet_pages WHERE address=? ORDER BY page_number DESC LIMIT 1');
 if(!scan.complete){
  const entries=await readSignatures(address,cursor,scan.before_signature);
  if(!eligible()||!select.get(address)) return 'cancelada';
  const last=entries.at(-1);
  if(last?.signature===scan.before_signature) throw Error('pagina_sem_progresso');
  const scoped=cursor?entries:entries.filter(item=>item.blockTime===null||item.blockTime>=scan.cutoff);
  const complete=entries.length<SIGNATURE_PAGE_SIZE||scoped.length<entries.length;
  db.exec('BEGIN IMMEDIATE');
  try{
   if(scoped.length) db.prepare('INSERT INTO chronological_wallet_pages VALUES(?,?,?)')
    .run(address,(lastPage.get(address)?.page_number??0)+1,JSON.stringify(scoped.reverse()));
   db.prepare('UPDATE chronological_wallet_scans SET head=coalesce(head,?),before_signature=?,complete=? WHERE address=?')
    .run(entries[0]?.signature??null,last?.signature??null,Number(complete),address);
   db.exec('COMMIT');
  }catch(error){db.exec('ROLLBACK');throw error;}
  if(!complete) return 'retomada';
 }
 let processed=0;
 let page;
 while(processed<TRANSACTIONS_PER_WALLET && (page=lastPage.get(address))){
  const entries=JSON.parse(page.entries);
  for(const item of entries.slice(0,TRANSACTIONS_PER_WALLET-processed)){
   if(!item.err && (item.blockTime==null||item.blockTime*1000>=roundStartedAt)){
    await readTransaction(item.signature,address);
   }
   if(!eligible()||!select.get(address)) return 'cancelada';
   entries.shift();
   processed++;
   if(entries.length) db.prepare('UPDATE chronological_wallet_pages SET entries=? WHERE address=? AND page_number=?')
    .run(JSON.stringify(entries),address,page.page_number);
   else db.prepare('DELETE FROM chronological_wallet_pages WHERE address=? AND page_number=?').run(address,page.page_number);
  }
 }
 if(lastPage.get(address)) return 'retomada';
 db.exec('BEGIN IMMEDIATE');
 try{
  const head=select.get(address)?.head;
  if(head) db.prepare('UPDATE wallets SET cursor=? WHERE address=? AND active=1 AND cursor IS ?').run(head,address,cursor);
  db.prepare('DELETE FROM chronological_wallet_scans WHERE address=?').run(address);
  db.exec('COMMIT');
 }catch(error){db.exec('ROLLBACK');throw error;}
 return 'concluida';
}
let running=false;
async function scanWallets(wallets,readSignatures=recentSignatures,readTransaction=processSignature){
 const stats={carteiras_consultadas:0,carteiras_concluidas:0,carteiras_paginadas:0,carteiras_com_erro:0,erro:null};
 const queue=wallets.values();
 async function scan(){
  for(const wallet of queue){
   stats.carteiras_consultadas++;
   try{
    const result=await scanWallet(wallet,readSignatures,readTransaction);
    if(result==='retomada') stats.carteiras_paginadas++;
    if(result==='concluida') stats.carteiras_concluidas++;
   }catch(e){
    stats.carteiras_com_erro++;
    stats.erro??=/^(helius_|transacao_|carteira_|pagina_)/.test(e.message)?e.message:'consulta_carteira_falhou';
   }
  }
 }
 await Promise.all(Array.from({length:Math.min(WALLET_SCAN_CONCURRENCY,wallets.length)},scan));
 return stats;
}
async function tick(){
 if(running) return;
 running=true;
 try {
  state.erro=null;
  state.erro_cotacao=null;
  state.carteiras_consultadas=0;
  state.carteiras_concluidas=0;
  state.carteiras_paginadas=0;
  state.carteiras_com_erro=0;
  if(!rpcUrl){state.erro='helius_ausente';return;}
  // Even an empty watchlist verifies connectivity without a browser.
  if(!state.ultimo_rpc) await rpc('getSlot',[{commitment:'finalized'}]);
  const list=db.prepare('SELECT * FROM wallets WHERE active=1').all();
  await creatorWatches.scan(recentSignatures,finalizedTransaction);
  const {erro,...scanStats}=await scanWallets(list);
  Object.assign(state,scanStats);
  state.erro??=erro;
  state.ciclos++;
  if(list.length) try{await quoteTick();}catch(e){state.erro_cotacao=e.message;}
  try{await creatorLaunches.refresh(fetchPairs);state.erro_lancamentos=null;}catch(e){state.erro_lancamentos=e.message;}
 }catch(e){state.erro=/^(helius_|dex_|transacao_|carteira_|lote_)/.test(e.message)?e.message:'ciclo_falhou';}
 finally{
  state.ultimo_ciclo=Date.now();
  running=false;
  console.log(JSON.stringify({evento:'walker-preview-ciclo',...state,aguardando_cotacao:0}));
 }
}

 const {AsyncLocalStorage} = require('node:async_hooks');
 const {randomUUID} = require('node:crypto');
 const currentQuoteRequest = new AsyncLocalStorage();
 const appliedQuoteRounds = new Map();
 let quoteRound = 0;
 const quoteBootId = randomUUID();

 function quoteSetting(name, fallback, min, max, integer = false) {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
   throw Error('Walker: configuração inválida: '+name);
  }
  return value;
 }

 function newQuoteRound(lane, scheduledTs) {
  const sequence = ++quoteRound;
  return {sequence, round_id:quoteBootId+':'+sequence, lane, scheduled_ts:scheduledTs, started_ts:Date.now()};
 }

 function newQuoteTrace(provider) {
  return {provider, sent_ts:null, received_ts:null, provider_latency_ms:null,
   request_finished_ts:null, request_duration_ms:null, http_status:null,
   price:null, price_source_ts:null, quote_age_ms:null, quote_used:false, cache_hit:false, discard_reason:null};
 }

 function quoteFailure(error) {
  return ['TimeoutError','AbortError'].includes(error?.name) ? 'timeout' : 'provider_error';
 }

 async function traceQuoteFetch(url, options) {
  const trace = currentQuoteRequest.getStore();
  if (!trace) return fetch(url,options);
  trace.sent_ts = Date.now();
  try {
   const response = await fetch(url,options);
   trace.received_ts = Date.now();
   trace.provider_latency_ms = trace.received_ts - trace.sent_ts;
   trace.http_status = response.status;
   if (!response.ok) trace.discard_reason = 'http_'+response.status;
   return response;
  } catch (error) {
   trace.discard_reason = quoteFailure(error);
   throw error;
  }
 }

 async function readQuote(trace, read) {
  try {
   return await currentQuoteRequest.run(trace,read);
  } catch (error) {
   trace.discard_reason ??= quoteFailure(error);
   throw error;
  } finally {
   if (trace.sent_ts !== null) {
    trace.request_finished_ts = Date.now();
    trace.request_duration_ms = trace.request_finished_ts - trace.sent_ts;
   }
  }
 }

 function observePrice(trace, data, price) {
  trace.price = Number.isFinite(price) && price > 0 ? price : null;
  // The listing time and HTTP Date cannot establish when the price was observed.
  const raw = data?.priceUpdatedAt ?? data?.priceTimestamp;
  const numeric = Number(raw);
  const timestamp = raw == null ? NaN : Number.isFinite(numeric)
   ? (numeric < 1e12 ? numeric * 1000 : numeric) : Date.parse(raw);
  if (timestamp > 0) {
   trace.price_source_ts = timestamp;
   if (trace.received_ts !== null) trace.quote_age_ms = trace.received_ts - timestamp;
  }
 }

 function newQuoteDecision() {
  return {stop_decision:'not_triggered', decision_reason:'no_quote', decision_ts:null,
   db_confirmed_ts:null, exit_recorded_ts:null, quote_to_exit_ms:null};
 }

 function logQuoteAttempt(round, position, traces, decision, skipReason = null) {
  const {sequence,...timing} = round;
  const logEmitted = Date.now();
  for (const trace of traces) {
   console.log(JSON.stringify({evento:'walker-tentativa-cotacao',
    ...timing, skipped:skipReason!==null, skip_reason:skipReason,
    coin:position?.name ?? null, position_id:position?.id ?? null, mint:position?.mint ?? null,
    ...trace, ...decision, log_emitted_ts:logEmitted}));
  }
 }

 function scheduleQuoteRounds(interval, run) {
  function schedule(scheduledTs) {
   setTimeout(() => {
    schedule(Date.now()+interval);
    void run(scheduledTs);
   },Math.max(0,scheduledTs-Date.now()));
  }
  schedule(Date.now()+interval);
 }
const POSITION_QUOTE_INTERVAL_MS=quoteSetting('WALKER_POSITION_QUOTE_INTERVAL_MS',10_000,2_000,60_000,true);
state.position_quote_poll_ms=POSITION_QUOTE_INTERVAL_MS;
const POSITION_QUOTE_MAX_AGE_MS=30_000;
const positionQuotes=new Map();
let refreshingPositionQuotes=false;

const executionChecks=new Map();
async function reconcilePumpQuote(position,execution,quoteMint,trace,protectedPolling){
 const signature=position.id.replace(/^(reserve:)?copy:/,'');
 const key=signature+':'+quoteMint;
 const prior=executionChecks.get(key);
 if(!protectedPolling && prior && Date.now()-prior.at<300_000) {trace.cache_hit=true;return prior.result;}
 let result=null;
 try{
  const tx=await rpc('getTransaction',[signature,{commitment:'finalized',encoding:'jsonParsed',maxSupportedTransactionVersion:1}]);
  if(tx?.meta?.err===null&&tx.transaction?.signatures?.[0]===signature){
   const net=mint=>{
    let amount=0n;
    let decimals;
    for(const [balances,sign] of [[tx.meta.preTokenBalances??[],-1n],[tx.meta.postTokenBalances??[],1n]]){
     for(const balance of balances){
      if(balance.mint!==mint||balance.owner!==position.source_wallet) continue;
      amount+=sign*BigInt(balance.uiTokenAmount.amount);
      decimals=balance.uiTokenAmount.decimals;
     }
    }
    return decimals===undefined?null:Number(amount)/10**decimals;
   };
   const payment=-net(quoteMint);
   const received=net(position.mint);
   if(Number.isFinite(payment)&&payment>0&&Number.isFinite(received)&&received>0&&Math.abs(received-execution.tokenAmount)<received*1e-8){
    result={...execution,paymentMint:quoteMint,price:payment/received};
   }
  }
 }catch(error){trace.discard_reason ??= quoteFailure(error);}
 executionChecks.set(key,{result,at:Date.now()});
 return result;
}

const diamondExitQuotes=new Map();

async function quoteDiamondExit(position,execution,nearStop,trace){
 const initialCost=execution.paidAmount;
 const initialRaw=execution.tokenRaw;
 if(!(position.entry>0 && position.size>0 && position.size<=initialCost) ||
    typeof initialRaw!=='string' || !/^[1-9]\d{0,19}$/.test(initialRaw)) return null;
 const precision=1_000_000_000_000;
 const raw=BigInt(initialRaw)*BigInt(Math.round(position.size/initialCost*precision))/BigInt(precision);
 if(raw===0n) return null;

 const cached=diamondExitQuotes.get(position.id);
 if(!nearStop && cached?.raw===raw && Date.now()-cached.checkedAt<15_000) {
  trace.cache_hit=true;
  trace.price=cached.quote?.price??null;
  trace.price_source_ts=cached.quote?.sourceAt??null;
  if (trace.price_source_ts!==null) trace.quote_age_ms=Date.now()-trace.price_source_ts;
  if (!cached.quote) trace.discard_reason='cached_no_route';
  return cached.quote;
 }

 let quote=null;
 try{
  const output=await diamondQuote(position.mint,USDC,String(raw));
  if(output){
   const soldCost=initialCost*(Number(raw)/Number(initialRaw));
   const price=position.entry*(Number(output)/1_000_000)/soldCost;
   if(Number.isFinite(price)&&price>0) {trace.price=price;quote={price,at:Date.now(),sourceAt:trace.price_source_ts};}
  }
 }catch(error){trace.discard_reason ??= quoteFailure(error);}
 if(!nearStop) diamondExitQuotes.set(position.id,{raw,quote,checkedAt:Date.now()});
 return quote;
}

const STOP_PROTECTION_AT_PCT = quoteSetting('WALKER_STOP_PROTECTION_AT_PCT',7,0,99);
const STOP_PROTECTION_INTERVAL_MS = 2000;
const stopProtectionPositions = new Set();
state.stop_protection_poll_ms = STOP_PROTECTION_INTERVAL_MS;
state.stop_protection_active = 0;

function nearPaperStop(position,price) {
 const peak = paperTrailingPeak.get(position.id)?.price;
 const threshold = peak === undefined
  ? position.entry * (1 - STOP_PROTECTION_AT_PCT / 100)
  : peak * (1 - (PAPER_TRAILING_STOP_PCT - 2) / 100);
 return position.at >= simulatorResultsSince && position.entry > 0 &&
  Number.isFinite(price) && price > 0 && price <= threshold + Number.EPSILON * threshold;
}

const quotePositionStillOpen=db.prepare('SELECT 1 FROM positions WHERE id=? AND closed_at IS NULL');
const paperEntryHistory = (function createPaperEntryHistory(db, startsAt, readTrades) {
 db.exec(`
  CREATE TABLE IF NOT EXISTS paper_central_market_caps (
   mint TEXT PRIMARY KEY, observed_at INTEGER NOT NULL, cap_usd REAL NOT NULL
  );
  CREATE TABLE IF NOT EXISTS paper_position_market_peaks (
   position_id TEXT PRIMARY KEY, observed_at INTEGER NOT NULL, cap_usd REAL NOT NULL
  );
  CREATE INDEX IF NOT EXISTS paper_positions_entry_history ON positions(at DESC, id DESC);
 `);
 const saveCentral = db.prepare(`INSERT INTO paper_central_market_caps VALUES (?,?,?)
  ON CONFLICT(mint) DO UPDATE SET observed_at=excluded.observed_at,cap_usd=excluded.cap_usd
  WHERE excluded.observed_at < paper_central_market_caps.observed_at`);
 const savePeak = db.prepare(`INSERT INTO paper_position_market_peaks
  SELECT id,?,? FROM positions
  WHERE id=? AND at>=? AND at<=? AND (closed_at IS NULL OR closed_at>=?)
  ON CONFLICT(position_id) DO UPDATE SET observed_at=excluded.observed_at,cap_usd=excluded.cap_usd
  WHERE excluded.cap_usd > paper_position_market_peaks.cap_usd`);
 const read = db.prepare(`
  SELECT p.mint, p.name, p.symbol, p.at AS entryAt, p.id AS positionId,
         p.closed_at AS exitAt, a.archived_at AS archivedAt, p.size AS sizeUsd, p.pnl AS pnlUsd,
         r.id AS reserveId, r.size AS reserveSizeUsd, r.pnl AS reservePnlUsd,
         r.closed_at AS reserveExitAt, ra.archived_at AS reserveArchivedAt,
         coalesce(c.cap_usd,l.entry_usd) AS centralCap,
         coalesce(c.observed_at,l.entry_at) AS centralAt,
         e.cap_usd AS simulatorCap, e.observed_at AS simulatorCapAt,
         max(coalesce(e.cap_usd,0),coalesce(m.cap_usd,0)) AS peakCap,
         CASE WHEN m.cap_usd > coalesce(e.cap_usd,0) THEN m.observed_at ELSE e.observed_at END AS peakAt
  FROM valid_positions p
  LEFT JOIN valid_positions r ON r.id='reserve:'||p.id
  LEFT JOIN paper_archived_positions a ON a.position_id=p.id
  LEFT JOIN paper_archived_positions ra ON ra.position_id=r.id
  LEFT JOIN paper_central_market_caps c ON c.mint=p.mint AND c.observed_at<=p.at
  LEFT JOIN dev_launch_market_caps l ON l.mint=p.mint AND l.entry_at BETWEEN ? AND p.at
  LEFT JOIN entry_market_caps e ON e.position_id=p.id AND (p.closed_at IS NULL OR e.observed_at<=p.closed_at)
  LEFT JOIN paper_position_market_peaks m ON m.position_id=p.id AND (p.closed_at IS NULL OR m.observed_at<=p.closed_at)
  WHERE p.at>=? AND (p.at,p.id)<(?,?) AND p.id NOT GLOB 'reserve:*'
  ORDER BY p.at DESC,p.id DESC LIMIT 51`);
 const readWithdrawals = db.prepare(`SELECT
  coalesce(sum(gross_usd-fee_usd-pnl_usd),0) AS basis,
  coalesce(sum(pnl_usd),0) AS pnl
  FROM valid_paper_withdrawals WHERE position_id IN (?,?)`);

 function captureCentral(snapshot, observedAt) {
  if (!Number.isSafeInteger(observedAt) || observedAt<startsAt) return;
  for (const coin of snapshot.candidates.slice(0,5)) {
   if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(coin?.mint ?? '') && Number.isFinite(coin.marketCap) && coin.marketCap>0) {
    saveCentral.run(coin.mint,observedAt,coin.marketCap);
   }
  }
 }

 function capturePeak(position, pair, at) {
  if (position.at<startsAt || !Number.isSafeInteger(at) || at>Date.now() ||
      pair.baseToken?.address!==position.mint || !Number.isFinite(pair.marketCap) || pair.marketCap<=0) return;
  const id = position.id.startsWith('reserve:') ? position.id.slice(8) : position.id;
  savePeak.run(at,pair.marketCap,id,startsAt,at,at);
 }

 function resultFor(positionId, size, exitAt, realized, marks) {
  if (!Number.isFinite(size) || size<=0) return null;
  if (exitAt!==null) return Number.isFinite(realized) ? {pnl:realized,basis:size,indicative:false} : null;
  const mark = marks.get(positionId);
  const pnl = mark?.unrealizedPnlUsd ?? mark?.indicativeUnrealizedPnlUsd;
  if (!Number.isFinite(pnl)) return null;
  return {pnl,basis:size,indicative:!Number.isFinite(mark.unrealizedPnlUsd)};
 }

 function present(row, marks) {
  const {positionId,archivedAt,peakCap,sizeUsd,pnlUsd,reserveId,reserveSizeUsd,reservePnlUsd,
   reserveExitAt,reserveArchivedAt,...entry} = row;
  const open = entry.exitAt===null || Boolean(reserveId && reserveExitAt===null);
  const archived = archivedAt || reserveArchivedAt;
  const rows = [resultFor(positionId,sizeUsd,entry.exitAt,pnlUsd,marks)];
  if (reserveId) rows.push(resultFor(reserveId,reserveSizeUsd,reserveExitAt,reservePnlUsd,marks));
  const withdrawal = readWithdrawals.get(positionId,reserveId);
  const basis = rows.reduce((sum,part)=>sum+(part?.basis??0),withdrawal.basis);
  const pnl = rows.reduce((sum,part)=>sum+(part?.pnl??0),withdrawal.pnl);
  const available = !archived && rows.every(Boolean) && basis>0;
  return {...entry,peakCap:peakCap || null,holderSnapshots:paperEntryHolders.forEntry(row),
   status:archived ? 'arquivada' : open ? 'aberta' : 'encerrada',
   exitAt:archived || open ? null : Math.max(entry.exitAt,reserveExitAt??0),
   returnFraction:available ? pnl/basis : null,
   returnIndicative:available && rows.some(part=>part.indicative),
  };
 }

 function page(cursor) {
  let at = Number.MAX_SAFE_INTEGER;
  let id = '';
  if (cursor !== null) {
   if (!/^[\w-]{1,440}$/.test(cursor)) return null;
   try {
    [at,id] = JSON.parse(Buffer.from(cursor,'base64url').toString('utf8'));
   } catch { return null; }
   if (!Number.isSafeInteger(at) || at<startsAt || typeof id!=='string' || !id || id.length>220) return null;
  }
  const rows = read.all(startsAt,startsAt,at,id);
  const more = rows.length>50;
  if (more) rows.pop();
  const last = rows.at(-1);
  const marks = new Map(rows.some(row=>row.exitAt===null || (row.reserveId && row.reserveExitAt===null))
   ? readTrades().filter(trade=>trade.state==='open').map(trade=>[trade.id,trade]) : []);
  return {startsAt,entries:rows.map(row=>present(row,marks)),
   nextCursor:more ? Buffer.from(JSON.stringify([last.entryAt,last.positionId])).toString('base64url') : null};
 }
 return {captureCentral,capturePeak,page};
})(db,1797177780000,()=>tradesWithPositionValues().trades);
const paperDevSaleAlert=(function createPaperDevSaleAlert({db,rpc,addressValid,base58Decode,hash,now=Date.now,fetchImpl=fetch}) {
 const pumpProgram = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
 const tradeEvent = hash('sha256').update('event:TradeEvent').digest().subarray(0,8);
 const windowSecs = 10;
 db.exec(`
  CREATE TABLE IF NOT EXISTS paper_dev_alert_start (id INTEGER PRIMARY KEY CHECK (id=1), at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS paper_dev_alerts (
   mint TEXT PRIMARY KEY, queued_at INTEGER NOT NULL, retry_at INTEGER NOT NULL DEFAULT 0,
   attempts INTEGER NOT NULL DEFAULT 0, state TEXT NOT NULL DEFAULT 'pending',
   sold_fraction REAL, wallet TEXT, window_ends_at INTEGER, checked_at INTEGER
  );
 `);
 db.prepare('INSERT OR IGNORE INTO paper_dev_alert_start VALUES (1,?)').run(now());
 db.exec(`CREATE TRIGGER IF NOT EXISTS paper_dev_alert_after_entry AFTER INSERT ON positions
  WHEN NEW.at >= (SELECT at FROM paper_dev_alert_start WHERE id=1) AND NEW.id NOT GLOB 'reserve:*'
  BEGIN INSERT OR IGNORE INTO paper_dev_alerts(mint,queued_at) VALUES(NEW.mint,NEW.at); END;`);
 const startedAt = db.prepare('SELECT at FROM paper_dev_alert_start WHERE id=1').get().at;
 const enqueue = db.prepare('INSERT OR IGNORE INTO paper_dev_alerts(mint,queued_at) VALUES(?,?)');
 const next = db.prepare(`SELECT mint,attempts FROM paper_dev_alerts
  WHERE state='pending' AND retry_at<=? ORDER BY attempts,queued_at LIMIT 1`);
 const read = db.prepare(`SELECT state,sold_fraction AS soldFraction,wallet,
  window_ends_at AS windowEndsAt,checked_at AS checkedAt FROM paper_dev_alerts WHERE mint=?`);
 const completed = db.prepare(`UPDATE paper_dev_alerts SET state='checked',sold_fraction=?,wallet=?,
  window_ends_at=?,checked_at=? WHERE mint=?`);
 const retry = db.prepare('UPDATE paper_dev_alerts SET attempts=?,state=?,retry_at=?,checked_at=? WHERE mint=?');
 let busy = false;

 function amountSold(transaction,mintBytes,walletBytes) {
  const stack = [];
  let amount = 0n;
  if (!Array.isArray(transaction?.meta?.logMessages) || transaction.meta.logMessages.includes('Log truncated')) {
   throw Error('historico_incompleto');
  }
  for (const line of transaction.meta.logMessages) {
   if (line.startsWith('Program ') && line.includes(' invoke [')) stack.push(line.split(' ')[1]);
   else if (line.startsWith('Program ') && (line.endsWith(' success') || line.includes(' failed:'))) {
    if (stack.at(-1)===line.split(' ')[1]) stack.pop();
   } else if (stack.at(-1)===pumpProgram && line.startsWith('Program data: ')) {
    const event = Buffer.from(line.slice(14),'base64');
    if (event.length>=89 && event.subarray(0,8).equals(tradeEvent) &&
        event.subarray(8,40).equals(mintBytes) && event[56]===0 && event.subarray(57,89).equals(walletBytes)) {
     amount += event.readBigUInt64LE(48);
    }
   }
  }
  return amount;
 }

 async function audit(mint) {
  if (!addressValid(mint)) throw Error('mint_invalido');
  const response = await fetchImpl('https://pumpdata.fun/free/launch/'+mint,{signal:AbortSignal.timeout(6000)});
  if (!response.ok) throw Error('origem_indisponivel');
  const launch = await response.json();
  const wallet = launch?.deployer?.address;
  const launched = Math.floor(Date.parse(launch?.created)/1000);
  const windowEnd = launched+windowSecs;
  if (launch?.mint!==mint || !addressValid(wallet) || !Number.isSafeInteger(launched) || now()<(windowEnd+15)*1000) {
   throw Error('lancamento_indeterminado');
  }
  const migrated = Date.parse(launch.migrated_at);
  // A second containing the migration is ambiguous without transaction ordering.
  const through = Number.isFinite(migrated) ? Math.min(windowEnd,Math.floor(migrated/1000)-1) : windowEnd;
  const mintBytes = Buffer.from(base58Decode(mint));
  const walletBytes = Buffer.from(base58Decode(wallet));
  const limit = 100;
  let before;
  let covered = false;
  const signatures = new Map();
  for (let page=0;page<3;page++) {
   const batch = await rpc('getSignaturesForAddress',[wallet,{limit,commitment:'finalized',...(before ? {before} : {})}]);
   if (!Array.isArray(batch)) throw Error('historico_indisponivel');
   for (const row of batch) {
    if (row.err===null && Number.isSafeInteger(row.blockTime) && row.blockTime>=launched-1 && row.blockTime<=through) {
     signatures.set(row.signature,row.blockTime);
    }
   }
   const oldest = batch.at(-1);
   if (batch.length<limit || (Number.isSafeInteger(oldest?.blockTime) && oldest.blockTime<launched-1)) {
    covered = true;
    break;
   }
   before = oldest.signature;
  }
  if (!covered || signatures.size===0 || signatures.size>20) throw Error('historico_incompleto');
  let sold=0n;
  let initialSupply=null;
  const entries=[...signatures.entries()];
  for (let offset=0;offset<entries.length;offset+=3) {
   const trades = await Promise.all(entries.slice(offset,offset+3).map(async ([signature,at])=>({at,
    transaction:await rpc('getTransaction',[signature,{encoding:'json',commitment:'finalized',maxSupportedTransactionVersion:1}])})));
   for (const {transaction,at} of trades) {
    if (!transaction || transaction.meta?.err!==null) throw Error('historico_incompleto');
    if (at>=launched) sold += amountSold(transaction,mintBytes,walletBytes);
    if (Math.abs(at-launched)<=2 && transaction.meta.logMessages?.some(line=>/^Program log: Instruction: Create(V2)?$/.test(line))) {
     const balances=transaction.meta.postTokenBalances?.filter(balance=>balance.mint===mint)??[];
     const initial = balances.reduce((total,balance)=>total+BigInt(balance.uiTokenAmount.amount),0n);
     if (initial>0n) initialSupply=initial;
    }
   }
  }
  if (!initialSupply) throw Error('oferta_inicial_indeterminada');
  return {soldFraction:Number(sold)/Number(initialSupply),wallet,windowEndsAt:windowEnd*1000};
 }

 function enqueueCentral(snapshot) {
  for (const candidate of snapshot.candidates.slice(0,5)) {
   if (addressValid(candidate?.mint)) enqueue.run(candidate.mint,now());
  }
 }

 async function scan() {
  if (busy) return;
  busy=true;
  try {
   const item=next.get(now());
   if (!item) return;
   try {
    const result=await audit(item.mint);
    completed.run(result.soldFraction,result.wallet,result.windowEndsAt,now(),item.mint);
   } catch (error) {
    const attempts=item.attempts+1;
    retry.run(attempts,attempts>=3 ? 'unavailable' : 'pending',now()+60_000,now(),item.mint);
   }
  } finally { busy=false; }
 }

 function atEntry(mint,entryAt) {
  if (!Number.isFinite(entryAt) || entryAt<startedAt) return null;
  const result=read.get(mint);
  if (result?.state==='checked' && result.windowEndsAt>entryAt) return {state:'unavailable'};
  return result??null;
 }

 function forCandidates(mints) {
  return Object.fromEntries(mints.map(mint=>[mint,read.get(mint)??null]));
 }

 return {atEntry,audit,enqueueCentral,forCandidates,scan};
})({db,rpc,addressValid,
  base58Decode:(address)=>{
   let value=0n;
   for(const char of address) value=value*58n+BigInt('123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'.indexOf(char));
   return Buffer.from(value.toString(16).padStart(64,'0'),'hex');
  },hash:require('node:crypto').createHash});
 const paperEntryHolders = (function createPaperEntryHolders({db, rpc, addressValid, now = Date.now}) {
 const maxDelay = 30_000;
 const beforeEntryBudget = 1_500;
 const limit = 1000;
 db.exec(`
  CREATE TABLE IF NOT EXISTS paper_holder_tracking (id INTEGER PRIMARY KEY CHECK (id=1), started_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS paper_holder_samples (
   stage TEXT NOT NULL, reference TEXT NOT NULL, mint TEXT NOT NULL, event_at INTEGER NOT NULL,
   read_at INTEGER, holder_count INTEGER, indexed_slot INTEGER,
   PRIMARY KEY (stage, reference)
  );
  CREATE INDEX IF NOT EXISTS pending_paper_holder_samples ON paper_holder_samples(event_at) WHERE read_at IS NULL;
 `);
 db.prepare('INSERT OR IGNORE INTO paper_holder_tracking VALUES (1,?)').run(now());
 const startedAt = db.prepare('SELECT started_at FROM paper_holder_tracking WHERE id=1').get().started_at;
 db.exec(`
  CREATE TRIGGER IF NOT EXISTS paper_holder_sample_on_entry AFTER INSERT ON positions
  WHEN NEW.at >= (SELECT started_at FROM paper_holder_tracking WHERE id=1) AND NEW.id NOT GLOB 'reserve:*'
  BEGIN
   INSERT OR IGNORE INTO paper_holder_samples(stage,reference,mint,event_at)
   VALUES ('simulator',NEW.id,NEW.mint,NEW.at);
  END;
 `);
 const queueCentral = db.prepare(`
  INSERT INTO paper_holder_samples(stage,reference,mint,event_at)
  SELECT 'central',mint,mint,observed_at FROM paper_central_market_caps WHERE mint=? AND observed_at=?
  ON CONFLICT(stage,reference) DO NOTHING`);
 const pending = db.prepare(`SELECT stage,reference,mint,event_at FROM paper_holder_samples
  WHERE stage='central' AND read_at IS NULL ORDER BY event_at LIMIT 2`);
 const expire = db.prepare('UPDATE paper_holder_samples SET read_at=? WHERE read_at IS NULL AND event_at<?');
 const finish = db.prepare(`UPDATE paper_holder_samples SET read_at=?,holder_count=?,indexed_slot=?
  WHERE stage=? AND reference=? AND read_at IS NULL`);
 const read = db.prepare(`SELECT event_at AS eventAt,read_at AS readAt,holder_count AS count,indexed_slot AS indexedSlot
  FROM paper_holder_samples WHERE stage=? AND reference=? AND event_at=?`);
 const buying = new Set();
 let busy = false;

 function captureCentral(snapshot, observedAt) {
  if (!Number.isSafeInteger(observedAt) || observedAt < startedAt) return;
  for (const coin of snapshot.candidates.slice(0, 5)) {
   if (addressValid(coin?.mint)) queueCentral.run(coin.mint, observedAt);
  }
  scanSafely();
 }

 async function countOwners({mint, event_at: eventAt}, budget = maxDelay) {
  const owners = new Set();
  const accounts = new Set();
  const cursors = new Set();
  let cursor, indexedSlot = null;
  for (let page = 1; page <= 8 && now() - eventAt <= budget; page++) {
   const result = await rpc('getTokenAccounts', {mint, limit, ...(cursor ? {cursor} : {page})});
   const rows = result?.token_accounts;
   if (!Array.isArray(rows) || now() - eventAt > budget) return null;
   if (Number.isSafeInteger(result.last_indexed_slot)) {
    indexedSlot = indexedSlot === null ? result.last_indexed_slot : Math.min(indexedSlot, result.last_indexed_slot);
   }
   for (const account of rows) {
    if (account?.mint !== mint || !addressValid(account.address) || !addressValid(account.owner) ||
        accounts.has(account.address) || !/^\d+$/.test(String(account.amount))) return null;
    accounts.add(account.address);
    if (/[1-9]/.test(String(account.amount))) owners.add(account.owner);
   }
   const pageSize = Number.isSafeInteger(result.limit) && result.limit > 0 ? Math.min(limit, result.limit) : limit;
   if (rows.length === 0 || (rows.length < pageSize && !result.cursor)) {
    return {count: owners.size, indexedSlot};
   }
   cursor = result.cursor;
   if (cursor && (typeof cursor !== 'string' || cursors.has(cursor))) return null;
   if (cursor) cursors.add(cursor);
  }
  return null;
 }

 async function readBeforeEntry(mint) {
  if (buying.size >= 2 || buying.has(mint)) return null;
  buying.add(mint);
  let timeout;
  const lookup = countOwners({mint,event_at:now()},beforeEntryBudget)
   .then(result => result && {...result,readAt:now()})
   .catch(() => null)
   .finally(() => buying.delete(mint));
  try {
   return await Promise.race([lookup,new Promise(resolve => {
    timeout = setTimeout(resolve,beforeEntryBudget,null);
   })]);
  } finally {
   clearTimeout(timeout);
  }
 }

 function recordBeforeEntry(positionId, sample) {
  finish.run(sample?.readAt ?? now(),sample?.count ?? null,sample?.indexedSlot ?? null,'simulator',positionId);
 }

 async function scan() {
  if (busy) return;
  busy = true;
  try {
   const at = now();
   expire.run(at, at - maxDelay);
   await Promise.all(pending.all().map(async sample => {
    const result = await countOwners(sample).catch(() => null);
    finish.run(now(), result?.count ?? null, result?.indexedSlot ?? null, sample.stage, sample.reference);
   }));
  } finally {
   busy = false;
  }
 }

 function scanSafely() {
  void scan().catch(error => console.warn('walker_holder_sample_error', error.name));
 }

 function forEntry(row) {
  if (row.entryAt < startedAt) return null;
  return {
   central: row.centralAt != null ? read.get('central', row.mint, row.centralAt) ?? null : null,
   simulator: read.get('simulator', row.positionId, row.entryAt) ?? null,
  };
 }

 return {captureCentral, forEntry, readBeforeEntry, recordBeforeEntry, scan, scanSafely, startedAt};
})({db,rpc,addressValid});
state.holders_tracking_started_at = paperEntryHolders.startedAt;
async function refreshPositionQuotes(onlyNearStop=false,scheduledTs=Date.now()){
 const round=newQuoteRound(onlyNearStop?'protection':'general',scheduledTs);
 const positions=db.prepare(`SELECT p.*,d.quote AS execution,d.address AS source_wallet,t.peak,t.diamond
   FROM valid_positions p LEFT JOIN decisions d ON d.position_id=CASE WHEN substr(p.id,1,8)='reserve:' THEN substr(p.id,9) ELSE p.id END
   LEFT JOIN position_tracking t ON t.position_id=p.id WHERE p.closed_at IS NULL`).all();
  const openIds=new Set(positions.map(({id})=>id));
  for (const id of stopProtectionPositions) if (!openIds.has(id)) stopProtectionPositions.delete(id);
  const requestedPositions=positions.filter(({id})=>stopProtectionPositions.has(id)===onlyNearStop);
  if (!requestedPositions.length) return;
  if (!onlyNearStop && refreshingPositionQuotes) {
   for (const position of requestedPositions) {
    logQuoteAttempt(round,position,[newQuoteTrace(null)],newQuoteDecision(),'prior_round_in_progress');
   }
   return;
  }
  if (!onlyNearStop) refreshingPositionQuotes=true;
  try {
  for(const id of appliedQuoteRounds.keys()) if(!openIds.has(id)) appliedQuoteRounds.delete(id);
  for(const id of positionQuotes.keys()) if(!openIds.has(id)) positionQuotes.delete(id);
  for(const id of diamondExitQuotes.keys()) if(!openIds.has(id)) diamondExitQuotes.delete(id);
  const mints=[...new Set(requestedPositions.map(({mint})=>mint).filter(addressValid))];
  for (const position of requestedPositions.filter(({mint})=>!addressValid(mint))) {
   const trace=newQuoteTrace(null);
   trace.discard_reason='invalid_mint';
   logQuoteAttempt(round,position,[trace],newQuoteDecision());
  }
  const batches=[];
  const readBatch=async targets=>{
   const batch=requestedPositions.filter(({mint})=>targets.includes(mint));
   const dexTrace=newQuoteTrace('dexscreener');
   let market;
   try {market=await readQuote(dexTrace,()=>fetchPairs(targets));}
   catch(error){
    for (const position of batch) {
     logQuoteAttempt(round,position,[dexTrace],newQuoteDecision());
    }
    return;
   }
   const {at,pairs}=market;
   const readPosition=async position=>{
    const trace={...dexTrace};
    const traces=[trace];
    const decision=newQuoteDecision();
    try {
    const isCopy=position.id.startsWith('copy:');
    const isReserve=position.id.startsWith('reserve:');
    const execution=isCopy||isReserve?JSON.parse(position.execution??'null'):null;
    for(const pair of pairs){
     if(pair.chainId!=='solana'||pair.baseToken?.address!==position.mint||!addressValid(pair.pairAddress)) continue;
     if(position.pool && pair.pairAddress!==position.pool) continue;
     const liquid=Number(pair.liquidity?.usd)>0;
     if(!liquid && (!(isCopy||isReserve)||pair.dexId!=='pumpfun')) continue;
     const mismatch=execution&&pair.dexId==='pumpfun'&&pair.quoteToken?.address!==execution.paymentMint;
     const simulatedDiamond=(mismatch||position.id.startsWith('copy:manual:'))&&execution?.source==='jupiter'&&execution.paymentMint===USDC;
     paperEntryHistory.capturePeak(position,pair,at);
     observePrice(trace,pair,Number(pair.priceUsd));
     let verified=execution;
     if (mismatch&&!simulatedDiamond) {
      const reconciliation=newQuoteTrace('helius');
      traces.push(reconciliation);
      verified=await readQuote(reconciliation,()=>reconcilePumpQuote(position,execution,pair.quoteToken?.address,reconciliation,onlyNearStop));
      if (!verified) reconciliation.discard_reason ??= 'unverified_payment_asset';
     }
     const jupiterPosition = execution?.source==='jupiter' && execution.paymentMint===USDC;
     const guardSignal = jupiterPosition && nearPaperStop(position,Number(pair.priceUsd));
     if (guardSignal && round.sequence >= (appliedQuoteRounds.get(position.id)??0) &&
         quotePositionStillOpen.get(position.id)) stopProtectionPositions.add(position.id);
     const nearStop = onlyNearStop || stopProtectionPositions.has(position.id);
     let exit=null;
     let exitTrace=null;
     const trailingPeak = jupiterPosition ? paperTrailingPeak.get(position.id)?.price : undefined;
     const trigger = trailingPeak ?? position.entry * (1 + FIXED_PROFIT_PCT / 100);
     const requiresSellQuote = jupiterPosition &&
      (nearStop || Number(pair.priceUsd) >= trigger * (1 - Number.EPSILON));
     if (simulatedDiamond || requiresSellQuote) {
      exitTrace=newQuoteTrace('jupiter');
      traces.push(exitTrace);
      exit=await readQuote(exitTrace,()=>quoteDiamondExit(position,execution,requiresSellQuote,exitTrace));
      if (!exit) exitTrace.discard_reason ??= 'no_exit_route';
     }
     const indicative=!exit && (simulatedDiamond || requiresSellQuote || !liquid || Boolean(mismatch));
     const price=exit?.price??(verified
      ? priceInPaymentAsset(pair,verified)
      : pair.pairAddress===position.pool?Number(pair.priceUsd):NaN);
     if(!Number.isFinite(price)||price<=0){
      trace.discard_reason='invalid_price_or_payment_asset';
      if (mismatch && round.sequence >= (appliedQuoteRounds.get(position.id)??0) &&
          quotePositionStillOpen.get(position.id)) {
       positionQuotes.set(position.id,{at,pair:pair.pairAddress,usd:Number(pair.priceUsd),missing:'base de entrada na moeda do par'});
      }
      continue;
     }
     const used=exit ? exitTrace : trace;
     if (exit) trace.discard_reason='used_jupiter_quote';
     else observePrice(trace,pair,price);
     if (round.sequence < (appliedQuoteRounds.get(position.id)??0) || !quotePositionStillOpen.get(position.id)) {
      used.discard_reason='superseded_or_closed';
      decision.decision_reason=used.discard_reason;
      break;
     }
     const quoteAt=exit?.at??at;
     if (indicative) {
      used.discard_reason='indicative_quote';
      decision.decision_reason=used.discard_reason;
     } else if (!Number.isFinite(quoteAt) || quoteAt<position.at || quoteAt>Date.now() ||
         Date.now()-quoteAt>POSITION_QUOTE_MAX_AGE_MS) {
      used.discard_reason='quote_age_or_timestamp';
      decision.decision_reason=used.discard_reason;
     } else {
      used.discard_reason=null;
      used.quote_used=true;
      appliedQuoteRounds.set(position.id,round.sequence);
      if (nearPaperStop(position,price)) stopProtectionPositions.add(position.id);
      else stopProtectionPositions.delete(position.id);
      applyFixedPaperExit(position,price,quoteAt,decision);
     }
     positionQuotes.set(position.id,{price,at:quoteAt,pair:pair.pairAddress,usd:exit?.price??Number(pair.priceUsd),execution:verified,entryPrice:simulatedDiamond?position.entry:verified?.price,indicative});
     // Capture the first nearby market observation without delaying the paper entry.
     if(!isReserve && at>=position.at && at-position.at<=POSITION_QUOTE_MAX_AGE_MS &&
       Number.isFinite(pair.marketCap) && pair.marketCap>0){
      db.prepare('INSERT OR IGNORE INTO entry_market_caps VALUES(?,?,?)').run(position.id,at,pair.marketCap);
     }
     if(isCopy&&position.name===position.mint){
      const {name,symbol}=pair.baseToken;
      if(name||symbol) db.prepare('UPDATE positions SET name=?,symbol=? WHERE id=?')
       .run(name||position.name,symbol||position.symbol,position.id);
     }
     if(isCopy){
      if(!indicative){
       stopQuotesWaiting.delete(position.id);
       trackCopyPosition(position,price,quoteAt);
      }else if(automaticExitsEnabled&&!stopQuotesWaiting.has(position.id)){
       stopQuotesWaiting.add(position.id);
       if(require.main===module) console.log(JSON.stringify({evento:'walker-stop-aguardando-cotacao',
        posicao_id:position.id,mint:position.mint,cotacao_em:at,preco:price,
        limite:Math.max(position.peak??position.entry,position.entry)*STOP_FACTOR,
        motivo:simulatedDiamond?'rota_de_saida_indisponivel':mismatch?'unidade_indicativa':'liquidez_nao_informada'}));
      }
     }
     break;
    }
    if (decision.decision_reason==='no_quote') trace.discard_reason ??= 'no_matching_pair';
    } catch (error) {
     decision.decision_reason='evaluation_error';
     console.warn(JSON.stringify({evento:'walker-cotacao-posicoes-indisponivel',motivo:error.name}));
    } finally {
     decision.decision_ts ??= Date.now();
     logQuoteAttempt(round,position,traces,decision);
    }
   };
   if (onlyNearStop) await Promise.all(batch.map(readPosition));
   else for (const position of batch) await readPosition(position);
  };
  for(let offset=0;offset<mints.length;offset+=30){
   const targets=mints.slice(offset,offset+30);
   if (onlyNearStop) batches.push(readBatch(targets));
   else await readBatch(targets);
  }
  await Promise.all(batches);
 } finally {
  state.stop_protection_active=stopProtectionPositions.size;
  if (!onlyNearStop) refreshingPositionQuotes=false;
 }
}

const STOP_FACTOR=0.85;
const stopQuotesWaiting=new Set();
db.exec( `CREATE TABLE IF NOT EXISTS paper_stop_exits (position_id TEXT PRIMARY KEY, trigger_at INTEGER NOT NULL, trigger_price REAL NOT NULL, limit_price REAL NOT NULL)`);
const TAKE_PROFIT_FACTOR = 1.10;
db.exec('CREATE TABLE IF NOT EXISTS paper_take_profit_exits (position_id TEXT PRIMARY KEY, trigger_at INTEGER NOT NULL, trigger_price REAL NOT NULL, target_price REAL NOT NULL)');
state.take_profit_pct = 10;
state.stop_loss_pct = 15;
state.simulator_round_started_at = roundStartedAt;
state.previous_round_archived = db.prepare('SELECT count(*) AS count FROM paper_archived_positions WHERE archived_at=?').get(roundStartedAt).count;
const automaticExitsEnabled = false;
state.automatic_exits_enabled = automaticExitsEnabled;
state.take_profit_pct = null;
const FIXED_STOP_PCT = quoteSetting('WALKER_STOP_LOSS_PCT',12,0.01,99.99);
if (STOP_PROTECTION_AT_PCT >= FIXED_STOP_PCT) throw Error('Walker: proteção deve começar antes do stop-loss');
state.stop_loss_pct = FIXED_STOP_PCT;
const PAPER_TRAILING_STOP_PCT = 5;
state.stop_loss_basis = 'entry';
db.exec('CREATE TABLE IF NOT EXISTS paper_trailing_peaks (position_id TEXT PRIMARY KEY, price REAL NOT NULL, quote_at INTEGER NOT NULL)');
const paperTrailingPeak = db.prepare('SELECT price, quote_at FROM paper_trailing_peaks WHERE position_id=?');
const savePaperTrailingPeak = db.prepare(`INSERT INTO paper_trailing_peaks VALUES (?,?,?)
 ON CONFLICT(position_id) DO UPDATE SET price=max(price,excluded.price), quote_at=excluded.quote_at
 WHERE excluded.quote_at>quote_at`);

function paperTrailingLimit(peak) {
 return peak * (1 - PAPER_TRAILING_STOP_PCT / 100);
}
state.stop_protection_at_pct = STOP_PROTECTION_AT_PCT;
const FIXED_PROFIT_PCT = 20;
state.take_profit_pct = null;
state.trailing_stop_start_pct = FIXED_PROFIT_PCT;
state.trailing_stop_pct = PAPER_TRAILING_STOP_PCT;
state.take_profit_basis = null;
const PAPER_MIN_LIQUIDITY_USD = 5_000;
const PAPER_SELL_SLIPPAGE_BPS = 1_000;
state.min_liquidity_usd = PAPER_MIN_LIQUIDITY_USD;
state.sell_slippage_bps = PAPER_SELL_SLIPPAGE_BPS;
if (require.main === module) console.log(JSON.stringify({evento:'walker-risco-simulador-ativo',
 stop_loss_pct:FIXED_STOP_PCT,take_profit_pct:FIXED_PROFIT_PCT,
 liquidez_min_usd:PAPER_MIN_LIQUIDITY_USD,slippage_venda_bps:PAPER_SELL_SLIPPAGE_BPS}));
state.automatic_exits_enabled = true;

function applyFixedPaperExit(position, price, at, decision) {
 const now = Date.now();
 decision.decision_ts=now;
 decision.decision_reason='ineligible_position_or_quote';
 if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(at) ||
     at > now || now - at > POSITION_QUOTE_MAX_AGE_MS || at < position.at ||
     position.at < simulatorResultsSince || !(position.entry > 0)) return;
 let limit = position.entry * (1 - FIXED_STOP_PCT / 100);
 const target = position.entry * (1 + FIXED_PROFIT_PCT / 100);
 const previous = paperTrailingPeak.get(position.id);
 if (previous && at <= previous.quote_at) {
  decision.decision_reason = 'superseded_trailing_quote';
  return;
 }
 if (previous || price >= target - Number.EPSILON * target) {
  const peak = Math.max(previous?.price ?? price, price);
  savePaperTrailingPeak.run(position.id, peak, at);
  limit = Math.max(limit, paperTrailingLimit(peak));
 }
 const takeProfit = false;
 if (!takeProfit && price > limit + Number.EPSILON * limit) {
  decision.decision_reason='above_stop';
  return;
 }
 decision.stop_decision=takeProfit?'not_triggered':'triggered';
 decision.decision_reason=takeProfit?'take_profit':'stop_loss';

 db.exec('BEGIN IMMEDIATE');
 try {
  const exit = db.prepare(`UPDATE positions SET exit=?,closed_at=?,pnl=size*(?/entry-1)
   WHERE id=? AND entry=? AND at>=? AND closed_at IS NULL`).run(
    price, at, price, position.id, position.entry, simulatorResultsSince);
  if (exit.changes) {
   if (takeProfit) {
    db.prepare('INSERT INTO paper_take_profit_exits VALUES(?,?,?,?)').run(position.id, at, price, target);
   } else {
    db.prepare('INSERT INTO paper_stop_exits VALUES(?,?,?,?)').run(position.id, at, price, limit);
   }
  }
  db.exec('COMMIT');
  if (exit.changes) {
   decision.db_confirmed_ts=Date.now();
   decision.exit_recorded_ts=decision.db_confirmed_ts;
   decision.quote_to_exit_ms=decision.db_confirmed_ts-at;
   stopProtectionPositions.delete(position.id);
   if (!takeProfit && price < limit) {
    console.log(JSON.stringify({evento:'walker-stop-ultrapassado',posicao_id:position.id,
     cotacao_em:at,preco_saida:price,preco_limite:limit,perda_pct:(1-price/position.entry)*100,
     excesso_pp:(limit-price)/position.entry*100}));
   }
  }
 } catch (error) {
  if (db.isTransaction) db.exec('ROLLBACK');
  throw error;
 }
}

if (require.main === module) {
 console.log(JSON.stringify({evento:'walker-saidas-fixas-ativas',stop_loss_pct:FIXED_STOP_PCT,take_profit_pct:FIXED_PROFIT_PCT,
  base:state.stop_loss_basis,rodada:simulatorResultsSince}));
}
if (require.main === module) {
 console.log(JSON.stringify({evento:'walker-politica-saida',automatic_exits_enabled:state.automatic_exits_enabled,stop_loss_pct:state.stop_loss_pct}));
}
function trackCopyPosition(position,price,at){
 if (!automaticExitsEnabled) return;
 if(position.id.startsWith('copy:manual:')) return;
 const peak=Math.max(position.peak??position.entry,price);
 const diamond=Boolean(position.diamond)||peak>=position.entry*3;
 db.exec('BEGIN IMMEDIATE');
 try{
  const current=db.prepare('SELECT size,entry,at FROM valid_positions WHERE id=? AND closed_at IS NULL').get(position.id);
  if(!current){
   db.exec('COMMIT');
   return;
  }
  db.prepare(`INSERT INTO position_tracking(position_id,peak,diamond) VALUES(?,?,?)
   ON CONFLICT(position_id) DO UPDATE SET peak=excluded.peak,diamond=excluded.diamond`)
   .run(position.id,peak,Number(diamond));
  let stopExit;
  const usesTakeProfit = current.at >= roundStartedAt;
  const target = current.entry * TAKE_PROFIT_FACTOR;
  if(usesTakeProfit && Number.isFinite(price) && current.entry>0 &&
     price >= target - Number.EPSILON * target){
   const result=db.prepare('UPDATE positions SET exit=?,closed_at=?,pnl=? WHERE id=? AND closed_at IS NULL')
    .run(price,at,current.size*(price/current.entry-1),position.id);
   if(result.changes) db.prepare('INSERT INTO paper_take_profit_exits VALUES(?,?,?,?)').run(position.id,at,price,target);
  }else if(price<=peak*STOP_FACTOR){
   const reserveSize=diamond?current.size*0.20:0;
   const closedSize=current.size-reserveSize;
   db.prepare('UPDATE positions SET size=?,exit=?,closed_at=?,pnl=? WHERE id=? AND closed_at IS NULL')
    .run(closedSize,price,at,closedSize*(price/position.entry-1),position.id);
   db.prepare('INSERT INTO paper_stop_exits VALUES(?,?,?,?)').run(position.id,at,price,peak*STOP_FACTOR);
   stopExit={evento:'walker-stop-loss',posicao_id:position.id,mint:position.mint,
    motivo:'Stop-loss',cotacao_em:at,saida_em:at,preco_saida:price,limite:peak*STOP_FACTOR};
   if(reserveSize){
    const reserveId='reserve:'+position.id;
    db.prepare('INSERT INTO positions(id,mint,name,symbol,pool,entry,at,size) VALUES(?,?,?,?,?,?,?,?)')
     .run(reserveId,position.mint,position.name,position.symbol,position.pool,position.entry,position.at,reserveSize);
    positionQuotes.set(reserveId,{price,at});
   }
  } else if (!usesTakeProfit) {
   const multiplier=price/position.entry;
   const value=current.size*multiplier;
   const initialEntryUsd=db.prepare("SELECT json_extract(quote,'$.initialEntryUsd') AS usd FROM decisions WHERE position_id=?").get(position.id)?.usd??PAPER_ENTRY_USD;
   const count=Math.floor((value-initialEntryUsd+1e-9)/withdrawalUsd);
   if(count>0){
    const gross=count*withdrawalUsd;
    const fee=count*withdrawalFeeUsd;
    const cost=gross/multiplier;
    db.prepare('UPDATE positions SET size=? WHERE id=?').run(current.size-cost,position.id);
    db.prepare('INSERT INTO paper_withdrawals(position_id,at,count,gross_usd,fee_usd,pnl_usd) VALUES(?,?,?,?,?,?)')
     .run(position.id,at,count,gross,fee,gross-fee-cost);
   }
  }
  db.exec('COMMIT');
  if(stopExit&&require.main===module) console.log(JSON.stringify(stopExit));
 }catch(error){if(db.isTransaction)db.exec('ROLLBACK');throw error;}
}

function tradesWithPositionValues(){
 const now=Date.now();
 const trades=db.prepare(`SELECT id,mint,name,symbol,entry AS entryPrice,
  at AS entryAt,closed_at AS exitAt,exit AS exitPrice,size AS sizeUsd,pnl AS pnlUsd,
  coalesce((SELECT 'Take-profit' FROM paper_take_profit_exits WHERE position_id=valid_positions.id),
   (SELECT 'Stop-loss' FROM paper_stop_exits WHERE position_id=valid_positions.id)) AS exitReason,
  (SELECT quote FROM decisions WHERE position_id=CASE
   WHEN substr(valid_positions.id,1,8)='reserve:' THEN substr(valid_positions.id,9) ELSE valid_positions.id END) AS execution,
  (SELECT address FROM decisions WHERE position_id=CASE
   WHEN substr(valid_positions.id,1,8)='reserve:' THEN substr(valid_positions.id,9) ELSE valid_positions.id END) AS sourceWallet,
  CASE WHEN closed_at IS NULL THEN 'open' ELSE 'closed' END AS state,
  (SELECT cap_usd FROM entry_market_caps WHERE position_id=CASE
   WHEN substr(valid_positions.id,1,8)='reserve:' THEN substr(valid_positions.id,9) ELSE valid_positions.id END) AS entryMarketCapUsd,
  (SELECT json_extract(quote,'$.initialEntryUsd') FROM decisions WHERE position_id=valid_positions.id) AS initialEntryUsd,
  1 AS entryMarketCapEstimated
  FROM valid_positions
  WHERE (at>=? OR ?=0) AND (closed_at IS NULL OR id IN (
   SELECT id FROM valid_positions WHERE closed_at IS NOT NULL AND (at>=? OR ?=0)
   ORDER BY closed_at DESC, id DESC LIMIT 30
  ))
  ORDER BY closed_at IS NOT NULL, coalesce(closed_at, at) DESC, id DESC`).all(
   simulatorResultsSince,simulatorResultsSince,simulatorResultsSince,simulatorResultsSince);
 for(const trade of trades){
  const execution=JSON.parse(trade.execution??'null');
  delete trade.execution;
  if(trade.state!=='open') continue;
  const quote=positionQuotes.get(trade.id);
  const entry=quote?.entryPrice??trade.entryPrice;
  const tracking=db.prepare('SELECT diamond FROM position_tracking WHERE position_id=?').get(trade.id);
  const fresh=quote&&now-quote.at<=POSITION_QUOTE_MAX_AGE_MS;
  const value=fresh&&Number.isFinite(quote.price)&&entry>0?trade.sizeUsd*(quote.price/entry):null;
  const estimated=Boolean(quote?.indicative);
  const quantity=Number.isFinite(value)&&quote?.usd>0?value/quote.usd:null;
  Object.assign(trade,{
   diamond:Boolean(tracking?.diamond)||trade.id.startsWith('reserve:'),
   reserve:trade.id.startsWith('reserve:'),
   quoteAt:quote?.at??null,
   quoteStale:!fresh||estimated,
   stopAwaitingQuote:automaticExitsEnabled&&trade.id.startsWith('copy:')&&(!fresh||estimated||!Number.isFinite(quote?.price)),
   pool:quote?.pair??null,
   quotePriceUsd:Number.isFinite(quote?.usd)?quote.usd:null,
   quotePriceInPayment:quote?.price??null,
   paymentMint:quote?.execution?.paymentMint??execution?.paymentMint??null,
   copiedTokenAmount:execution?.tokenAmount??null,
   estimatedTokenAmount:quantity,
   valuationMissing:quote?.missing??(!fresh?'cotação recente compatível com o ativo de pagamento':value===null?'preço de entrada':null),
   indicativeMarketValueUsd:estimated&&Number.isFinite(value)?value:null,
   indicativeUnrealizedPnlUsd:estimated&&Number.isFinite(value)?value-trade.sizeUsd:null,
   marketValueUsd:!estimated&&Number.isFinite(value)?value:null,
   unrealizedPnlUsd:!estimated&&Number.isFinite(value)?value-trade.sizeUsd:null,
  });
 }
 return {summary:summary(),trades};
}

const auth=req=>{
 const supplied=Buffer.from(req.headers.authorization??''), expected=Buffer.from('Bearer '+bearer);
 return Boolean(bearer)&&supplied.length===expected.length&&timingSafeEqual(supplied,expected);
};
async function handler(req,res){
 const send=(code,body)=>{res.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(body));};
 const path=new URL(req.url,'http://localhost').pathname;
 if(path==='/health')return send(200,{ok:true});
 if(!auth(req))return send(401,{erro:'Não autorizado.'});
 try{
  if(path==='/creator-launches'&&req.method==='GET')return send(200,{launches:creatorLaunchMarketCaps.withMarketCaps(readApprovedLaunches()),watches:approvedAlerts.withWatches(creatorWatches.read()),launchStats:approvedAlerts.launchStats(),simulation:creatorLaunchSimulation.results()});
  if(path==='/pump-bubblemaps'&&req.method==='GET'){
   const mints=new URL(req.url,'http://localhost').searchParams.get('mints')?.split(',')??[];
   return send(200,pumpBubbleMaps.read(mints));
  }
  if(path==='/status'&&req.method==='GET')return send(200,state);
  if(path==='/trades'&&req.method==='GET'){
   const data=tradesWithPositionValues();
   for(const trade of data.trades) trade.entryAlert=paperDevSaleAlert.atEntry(trade.mint,trade.entryAt);
   return send(200,data);
  }
  if(path==='/trades/manual-results'&&req.method==='GET'){
   const cursor=new URL(req.url,'http://localhost').searchParams.get('cursor');
   const results=manualResults(cursor);
   return results ? send(200,results) : send(422,{erro:'Página de resultados inválida.'});
  }
  if(path==='/trades/entry-alerts'&&req.method==='GET'){
   const mints=(new URL(req.url,'http://localhost').searchParams.get('mints')??'').split(',').filter(addressValid).slice(0,20);
   return send(200,{alerts:paperDevSaleAlert.forCandidates(mints)});
  }
  if(path==='/trades/entry-history'&&req.method==='GET'){
   const cursor=new URL(req.url,'http://localhost').searchParams.get('cursor');
   const page=paperEntryHistory.page(cursor);
   if(page) for(const entry of page.entries) entry.entryAlert=paperDevSaleAlert.atEntry(entry.mint,entry.entryAt);
   return page ? send(200,page) : send(422,{erro:'Página do histórico inválida.'});
  }
  if(path==='/wallets'&&req.method==='GET')return send(200,wallets());
  const parts=[];let size=0;
  for await(const chunk of req){size+=chunk.length;if(size>16384)return send(413,{erro:'Requisição grande demais.'});parts.push(chunk);}
  const body=JSON.parse(Buffer.concat(parts).toString()||'{}');
  if(path==='/approved-launch-watches'&&req.method==='POST'){
   const watch=approvedAlerts.register(body);
   return watch ? send(200,{watch}) : send(422,{erro:'Carteira inválida.'});
  }
  if(path==='/trades/paper-automatic'&&req.method==='GET')return send(200,paperAutomatic.settings());
  if(path==='/trades/pump-buy-signals'&&req.method==='GET'){
   const now = Date.now();
   return send(200,{signals:[...pumpPurchaseSignals].flatMap(([mint])=>{
    const signal = pumpPurchaseSignal(mint,now);
    return signal ? [signal] : [];
   })});
  }
  if(path==='/trades/paper-automatic'&&req.method==='POST')return paperAutomatic.save(body,send);
  if(path==='/trades/manual-buy'&&req.method==='POST') return await manualBuy(body,send);
  if((path==='/trades/close'||path==='/trades/reserve/close')&&req.method==='POST'){
   const id=body?.id;
   if(typeof id!=='string'||!id||(path==='/trades/reserve/close'&&!id.startsWith('reserve:')))
    return send(422,{erro:'Posição inválida.'});
   const position=db.prepare('SELECT * FROM valid_positions WHERE id=? AND closed_at IS NULL').get(id);
   if(!position)return send(409,{erro:'Posição já encerrada ou inexistente.'});
   const decisionId=id.startsWith('reserve:') ? id.slice('reserve:'.length) : id;
   const decision=db.prepare('SELECT quote FROM decisions WHERE position_id=?').get(decisionId);
   const execution=JSON.parse(decision?.quote ?? 'null');
   let quote=positionQuotes.get(id);
   if (execution?.source==='jupiter' && execution.paymentMint===USDC) {
    const trace=newQuoteTrace('jupiter');
    quote=await readQuote(trace,()=>quoteDiamondExit(position,execution,true,trace));
   }
   const now=Date.now();
   if(!quote||quote.indicative||now-quote.at>POSITION_QUOTE_MAX_AGE_MS)
    return send(409,{erro:'Aguardando cotação atualizada para encerrar a posição.'});
   const pnl=position.size*(quote.price/position.entry-1);
   if(!Number.isFinite(pnl))return send(409,{erro:'Posição sem preço de entrada válido.'});
   const result=db.prepare('UPDATE positions SET exit=?,closed_at=?,pnl=? WHERE id=? AND closed_at IS NULL AND size=?')
    .run(quote.price,now,pnl,id,position.size);
   if(!result.changes)return send(409,{erro:'A posição mudou. Atualize antes de tentar novamente.'});
   positionQuotes.delete(id);
   return send(200,tradesWithPositionValues());
  }
  if(path==='/wallets'&&req.method==='POST'){
   if(Object.hasOwn(body,'importar'))return send(403,{erro:'A importação automática está desativada. Use o formulário para cadastrar as carteiras escolhidas.'});
   const requested=String(body.enderecos??'').split(/\r?\n/).map(x=>x.trim()).filter(Boolean).map(carteira=>({carteira,ativa:true}));
   if(!requested.length||!requested.every(item=>addressValid(item?.carteira)&&typeof item.ativa==='boolean'))return send(422,{erro:'Informe endereços públicos válidos da Solana, um por linha.'});
   if(body.grupo!=null&&!['1','2'].includes(body.grupo))return send(422,{erro:'Grupo inválido.'});
   const existing=new Set(db.prepare('SELECT address FROM wallets').all().map(w=>w.address));
   const additions=new Map();
   for(const {carteira,ativa} of requested)if(!existing.has(carteira)&&!additions.has(carteira))additions.set(carteira,ativa);
   if(existing.size+additions.size>MAX_WALLETS)return send(422,{erro:`A lista excede o limite de ${MAX_WALLETS} carteiras da prévia.`});
   const insert=db.prepare('INSERT INTO wallets(address,active) VALUES(?,?)');
   db.exec('BEGIN');
   try{
    for(const [address,active] of additions)insert.run(address,Number(active && !researchWalletPaused.get(address)));
    if(body.grupo) for(const {carteira} of requested) setWalletGroup.run(carteira,body.grupo);
    db.exec('COMMIT');
   }catch(error){db.exec('ROLLBACK');throw error;}
   approvedAlerts.syncWallets();
   return send(200,{...wallets(),adicionadas:additions.size});
  }
  if(path==='/wallets'&&req.method==='PATCH'){
   if(Object.hasOwn(body,'grupos')){
    const entries=Object.entries(body.grupos??{});
    if(entries.length>MAX_WALLETS||entries.some(([address,group])=>!addressValid(address)||!['1','2'].includes(group)))return send(422,{erro:'Grupo inválido.'});
    db.exec('BEGIN IMMEDIATE');
    try{
     const registered=db.prepare('SELECT 1 FROM wallets WHERE address=?');
     const migrate=db.prepare('INSERT OR IGNORE INTO wallet_groups VALUES(?,?)');
     for(const [address,group] of entries) if(registered.get(address)) migrate.run(address,group);
     db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}
    return send(200,wallets());
   }
   if(Object.hasOwn(body,'grupo')){
    if(!addressValid(body.carteira)||!['1','2'].includes(body.grupo))return send(422,{erro:'Grupo inválido.'});
    if(!db.prepare('SELECT 1 FROM wallets WHERE address=?').get(body.carteira))return send(404,{erro:'Carteira não encontrada.'});
    setWalletGroup.run(body.carteira,body.grupo);
    return send(200,wallets());
   }
   if(!addressValid(body.carteira)||typeof body.ativa!=='boolean')return send(422,{erro:'Carteira ou estado inválido.'});

   db.exec('BEGIN IMMEDIATE');
   try {
    const registered = db.prepare('SELECT 1 FROM wallets WHERE address=?').get(body.carteira);
    if (!registered && body.varredura === true && !body.ativa) {
     db.prepare('INSERT OR IGNORE INTO research_wallet_pauses VALUES (?)').run(body.carteira);
    }
    if (body.ativa) db.prepare('DELETE FROM research_wallet_pauses WHERE address=?').run(body.carteira);
    db.prepare('DELETE FROM wallet_scans WHERE address=?').run(body.carteira);
   db.prepare('DELETE FROM chronological_wallet_scans WHERE address=?').run(body.carteira);
   db.prepare('DELETE FROM chronological_wallet_pages WHERE address=?').run(body.carteira);
    db.prepare('UPDATE wallets SET active=?,cursor=NULL WHERE address=?').run(Number(body.ativa),body.carteira);
    db.exec('COMMIT');
   } catch (error) {
    db.exec('ROLLBACK');
    throw error;
   }
   return send(200,wallets());
  }
  if(path==='/replay'&&req.method==='POST'){
   if(!addressValid(body.address)||!/^[1-9A-HJ-NP-Za-km-z]{86,88}$/.test(body.signature??''))return send(422,{erro:'Prova inválida.'});
   if(!db.prepare('SELECT active FROM wallets WHERE address=?').get(body.address)?.active)return send(409,{erro:'Carteira não acompanhada.'});
   return send(200,{decisao:await processSignature(body.signature,body.address)});
  }
  return send(404,{erro:'Rota inexistente.'});
 }catch(e){return send(503,{erro:/^(helius_|transacao_|carteira_)/.test(e.message)?e.message:'Serviço indisponível.'});}
}
if(require.main===module){
 console.log(JSON.stringify({evento:'walker-preview-monitor',revisao:'copia-direta-30k-100k',capitalizacao_minima_usd:MIN_COPY_MARKET_CAP_USD,
  valor_usd:PAPER_ENTRY_USD,abaixo_de_usd:LOW_CAP_THRESHOLD_USD,valor_abaixo_usd:LOW_CAP_ENTRY_USD,
  prazo_entrada_ms:ENTRY_WINDOW_MS}));
 console.log(JSON.stringify({evento:'walker-preview-carteiras',limite:MAX_WALLETS,consultas_simultaneas:WALLET_SCAN_CONCURRENCY}));
 const server = createServer(handler);
 server.listen(Number(process.env.PORT || 3000), process.env.WALKER_BIND_HOST || '127.0.0.1', () => {
  process.send?.({port:server.address().port});
 });
 const runDiamondChecks=()=>checkDiamondEntries().catch(error=>console.error('walker_diamond_check',error.message));
 void runDiamondChecks();
 setInterval(runDiamondChecks,1000);
 const reportQuoteRoundError=error=>console.warn(JSON.stringify({evento:'walker-cotacao-posicoes-indisponivel',motivo:error.name}));
 void refreshPositionQuotes().catch(reportQuoteRoundError);
 scheduleQuoteRounds(POSITION_QUOTE_INTERVAL_MS,ts=>refreshPositionQuotes(false,ts).catch(reportQuoteRoundError));
 scheduleQuoteRounds(STOP_PROTECTION_INTERVAL_MS,ts=>stopProtectionPositions.size
  ? refreshPositionQuotes(true,ts).catch(reportQuoteRoundError) : undefined);
 console.log(JSON.stringify({evento:'walker-monitoramento-stop-ativo',
  consulta_geral_ms:POSITION_QUOTE_INTERVAL_MS,protecao_ms:STOP_PROTECTION_INTERVAL_MS,
  protecao_perda_pct:STOP_PROTECTION_AT_PCT,stop_loss_pct:FIXED_STOP_PCT}));
 const startPolling=()=>{
  void tick();
  setInterval(tick,Number(process.env.WALKER_POLL_MS||60000));
 };
 const verificationDelay=Math.max(0,roundStartedAt+180_000-Date.now());
 if(verificationDelay) setTimeout(startPolling,verificationDelay);
 else startPolling();
}
module.exports={db,buyFrom,classifyBuy,registerBuy,processSignature,summary,handler,recentSignatures,scanWallets,refreshPositionQuotes,tradesWithPositionValues,trackCopyPosition,marketCapForEntry,checkDiamondEntries,captureDiamondPrice,diamondQuote,scanWallet};

const pumpBubbleMaps = (function createPumpBubblemaps(db,key) {
  const validMint = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
  const inFlight = new Set();
  db.exec('CREATE TABLE IF NOT EXISTS pump_bubblemaps (mint TEXT PRIMARY KEY, next_check INTEGER NOT NULL, payload TEXT NOT NULL)');
  const find = db.prepare('SELECT next_check,payload FROM pump_bubblemaps WHERE mint=?');
  const save = db.prepare(`INSERT INTO pump_bubblemaps(mint,next_check,payload) VALUES(?,?,?)
   ON CONFLICT(mint) DO UPDATE SET next_check=excluded.next_check,payload=excluded.payload`);
  const prune = db.prepare('DELETE FROM pump_bubblemaps WHERE next_check<?');
  const share = value => Number.isFinite(value) && value>=0 && value<=1 ? value : null;

  async function refresh(mint) {
   if (!key || !validMint.test(mint) || inFlight.has(mint) || find.get(mint)?.next_check>Date.now()) return;
   inFlight.add(mint);
   try {
    let result = {status:'unavailable'};
    const url = new URL('https://api.bubblemaps.io/v0/tokens/map/solana/' + mint);
    url.searchParams.set('return_clusters','true');
    try {
     const response = await fetch(url,{headers:{'X-ApiKey':key},signal:AbortSignal.timeout(5000),redirect:'error'});
     if (response.status===200) {
      const data = await response.json();
      if (data.metrics && Array.isArray(data.clusters)) {
       const largest = data.clusters.filter(cluster => share(cluster.share)!==null)
        .reduce((top, cluster) => !top || cluster.share>top.share ? cluster : top, null);
       result = {status:'available',top10Share:share(data.metrics.supply_stats?.top_10_adjusted),
        clusterShare:largest?.share??null};
      }
     } else if (response.status===202 || response.status===404) {
      result = {status:'pending'};
     }
    } catch {}
    const now = Date.now();
    save.run(mint,now + (result.status==='available' ? 5*60_000 : 60_000),JSON.stringify(result));
    prune.run(now-24*3_600_000);
   } finally {
    inFlight.delete(mint);
   }
  }

  function read(mints) {
   if (!key) return {state:'not-configured',maps:{}};
   const requested = [...new Set(mints.filter(mint=>validMint.test(mint)))].slice(0,5);
   return {state:'configured',maps:Object.fromEntries(requested.map(mint=>{
    const cached = find.get(mint);
    return [mint,cached ? JSON.parse(cached.payload) : {status:'pending'}];
   }))};
  }
  return {refresh,read};
 })(db,process.env.WALKER_PUMP_MAP_ENABLED==='1' ? process.env.BUBBLEMAPS_API_KEY : undefined);
const pumpPurchaseSignals = new Map();
const paperAutomatic = (function createPaperAutomatic({db, summary, signals, buy, now = Date.now, log = console.log}) {
 const {createHash} = require('node:crypto');
 const percentages = [1, 5, 10, 20, 25];
 db.exec(`CREATE TABLE IF NOT EXISTS paper_automatic_settings (
  id INTEGER PRIMARY KEY CHECK (id=1), enabled INTEGER NOT NULL CHECK (enabled IN (0,1)),
  percent INTEGER NOT NULL CHECK (percent IN (1,5,10,20,25)), revision INTEGER NOT NULL
 );
 INSERT OR IGNORE INTO paper_automatic_settings VALUES (1,0,1,0);`);
 const read = db.prepare('SELECT enabled,percent,revision FROM paper_automatic_settings WHERE id=1');
 const update = db.prepare('UPDATE paper_automatic_settings SET enabled=?,percent=?,revision=revision+1 WHERE id=1 AND revision=?');
 const attempted = new Map();
 let running = false;

 function settings() {
  const row = read.get();
  return {...row,enabled:Boolean(row.enabled)};
 }

 function save(body, send) {
  if (typeof body?.enabled !== 'boolean' || !percentages.includes(body.percent) ||
      !Number.isSafeInteger(body.revision) || body.revision < 0) {
   return send(422,{erro:'Configuração do automático inválida.'});
  }
  const result = update.run(Number(body.enabled),body.percent,body.revision);
  if (!result.changes) return send(409,{erro:'A configuração foi atualizada em outra aba.',...settings()});
  return send(200,settings());
 }

 async function run() {
  if (running) return;
  const setting = settings();
  if (!setting.enabled) return;
  const portfolio = summary();
  if (portfolio.open !== 0 || !Number.isFinite(portfolio.availableUsd)) return;
  const cents = Math.min(Math.round(portfolio.availableUsd * setting.percent),
   Math.floor((portfolio.availableUsd + 1e-9) * 100));
  if (cents < 100) return;
  const at = now();
  for (const [key, expiresAt] of attempted) {
   if (expiresAt <= at) attempted.delete(key);
  }
  const signal = [...signals.values()].find(item => item.expiresAt > at &&
   !attempted.has(`${item.mint}:${item.observedAt}`));
  if (!signal) return;

  const key = `${signal.mint}:${signal.observedAt}`;
  const hash = createHash('sha256').update(`walker:paper-auto:${key}`).digest('hex');
  const requestId = `${hash.slice(0,8)}-${hash.slice(8,12)}-4${hash.slice(13,16)}-8${hash.slice(17,20)}-${hash.slice(20,32)}`;
  const canCommit = () => {
   const current = settings();
   return current.enabled && current.revision === setting.revision &&
    signals.get(signal.mint) === signal && signal.expiresAt > now() && summary().open === 0;
  };
  attempted.set(key,signal.expiresAt);
  running = true;
  try {
   await buy({mint:signal.mint,sizeUsd:cents / 100,requestId},(code,result) => {
    if (code === 200 && result.automaticPositionId) {
     log(JSON.stringify({evento:'walker-compra-automatica-simulada',mint:signal.mint,
      posicao_id:result.automaticPositionId,sinal_em:signal.observedAt,valor_usd:cents / 100}));
    }
   },canCommit);
  } catch (error) {
   log(JSON.stringify({evento:'walker-compra-automatica-simulada-falha',erro:error.name}));
  } finally {
   running = false;
  }
 }

 return {settings,save,run};
})({db,summary,signals:pumpPurchaseSignals,buy:manualBuy});
function pumpPurchaseSignal(mint, now = Date.now()) {
 const signal = pumpPurchaseSignals.get(mint);
 return signal?.expiresAt > now ? signal : null;
}
const creatorLaunchSimulation = (function createCreatorLaunchSimulation({db, fetchPairs, rpc, quote, summary, sizeUsd, usdc, roundStartedAt, pausedCreator, readPumpWatch, now = Date.now}) {
 const windowMs = 5 * 60_000;
 const intervalMs = 10_000;
 const origin = 'lancamento_carteira_criadora';
 db.exec(`CREATE TABLE IF NOT EXISTS creator_simulation_start (
  id INTEGER PRIMARY KEY CHECK(id=1), started_at INTEGER NOT NULL
 );
 CREATE TABLE IF NOT EXISTS creator_panel_pauses (address TEXT PRIMARY KEY);
 CREATE TABLE IF NOT EXISTS research_wallet_pauses (address TEXT PRIMARY KEY);
 CREATE TABLE IF NOT EXISTS pump_watch_simulation_start (id INTEGER PRIMARY KEY CHECK(id=1), started_at INTEGER NOT NULL)`);
 if (pausedCreator) {
  db.exec('BEGIN IMMEDIATE');
  try {
   const added = db.prepare('INSERT OR IGNORE INTO creator_panel_pauses VALUES (?)').run(pausedCreator);
   if (added.changes) db.prepare('UPDATE wallets SET active=0 WHERE address=?').run(pausedCreator);
   db.exec('COMMIT');
  } catch (error) {
   db.exec('ROLLBACK');
   throw error;
  }
 }
 db.prepare('INSERT OR IGNORE INTO creator_simulation_start VALUES (1, ?)').run(now());
 const enabledAt = Math.max(roundStartedAt, db.prepare('SELECT started_at FROM creator_simulation_start WHERE id=1').get().started_at);
 db.prepare('INSERT OR IGNORE INTO pump_watch_simulation_start VALUES (1, ?)').run(now());
 const pumpEnabledAt = Math.max(roundStartedAt, db.prepare('SELECT started_at FROM pump_watch_simulation_start WHERE id=1').get().started_at);
 const blockedByWallet = db.prepare(`SELECT 1 FROM wallets WHERE address=? AND active=0
  UNION ALL SELECT 1 FROM research_wallet_pauses WHERE address=? LIMIT 1`);
 const watchCounts = db.prepare(`SELECT status,count(*) AS total FROM decisions
  WHERE signature GLOB 'pump-watch:*' AND at>=? GROUP BY status`);
 const discover = db.prepare(`INSERT OR IGNORE INTO decisions(signature,address,mint,at,status,reason,quote,position_id)
  SELECT 'creator-launch:' || l.mint,l.creator,l.mint,l.at,'pendente','lancamento_aguardando_verificacao',
   json_object('origin',?,'creationSignature',l.signature,'checkDueAt',l.at+?),NULL
  FROM creator_launches l LEFT JOIN wallets w ON w.address=l.creator
  WHERE l.test=0 AND l.platform<>'Pump.fun' AND l.creator IS NOT NULL AND coalesce(w.active,1)=1 AND l.at>=? AND l.at<=?
   AND NOT EXISTS (SELECT 1 FROM research_wallet_pauses p WHERE p.address=l.creator)
   AND (w.address IS NOT NULL OR EXISTS (SELECT 1 FROM creator_watches c WHERE c.address=l.creator))`);
 const discoverPumpAlerts = db.prepare(`INSERT OR IGNORE INTO decisions(signature,address,mint,at,status,reason,quote,position_id)
  SELECT 'creator-launch:' || a.mint,a.creator,a.mint,a.detected_at,'pendente','lancamento_aguardando_verificacao',
   json_object('origin',?,'creationSignature',a.signature,'launchAt',a.at,'name',a.name,
    'checkDueAt',a.detected_at+?, 'viaLaunchAlert',1),NULL
  FROM approved_launch_alerts a LEFT JOIN wallets w ON w.address=a.creator
  WHERE a.platform='Pump.fun' AND a.at>=? AND a.detected_at>=? AND a.detected_at<=?
   AND coalesce(w.active,1)=1
   AND NOT EXISTS (SELECT 1 FROM research_wallet_pauses p WHERE p.address=a.creator)`);
 const expire = db.prepare(`UPDATE decisions SET status='reprovada',reason='lancamento_prazo_expirado',
  quote=json_set(quote,'$.lastReason',reason,'$.checkedAt',?)
  WHERE status='pendente' AND (signature GLOB 'creator-launch:*' AND (at<=? OR at<?)
   OR signature GLOB 'pump-watch:*' AND (at<=? OR at<?))`);
 const pending = db.prepare(`SELECT d.signature,d.mint,d.address,d.at,d.quote,
   coalesce(l.name,json_extract(d.quote,'$.name')) AS name,json_extract(d.quote,'$.pool') AS watchPool
  FROM decisions d LEFT JOIN creator_launches l ON l.mint=d.mint
  WHERE d.status='pendente' AND d.signature GLOB 'creator-launch:*'
  ORDER BY coalesce(json_extract(d.quote,'$.checkedAt'),0),d.at LIMIT 4`);
 const recordAttempt = db.prepare(`UPDATE decisions SET reason=?,quote=json_set(quote,'$.checkedAt',?)
  WHERE signature=? AND status='pendente'`);
 const current = db.prepare('SELECT status FROM decisions WHERE signature=?');
 const panelPaused = db.prepare(`SELECT p.address FROM creator_panel_pauses p
  LEFT JOIN wallets w ON w.address=p.address WHERE coalesce(w.active,0)=0`);
 const openPosition = db.prepare('SELECT 1 FROM positions WHERE mint=? AND closed_at IS NULL LIMIT 1');
 const insertPosition = db.prepare('INSERT INTO positions(id,mint,name,symbol,pool,entry,at,size) VALUES(?,?,?,?,?,?,?,?)');
 const saveCap = db.prepare('INSERT INTO entry_market_caps(position_id,observed_at,cap_usd) VALUES(?,?,?)');
 const finalize = db.prepare('UPDATE decisions SET status=?,reason=?,quote=?,position_id=? WHERE signature=?');
 const counts = db.prepare(`SELECT status,count(*) AS total FROM decisions
  WHERE signature GLOB 'creator-launch:*' AND at>=? GROUP BY status`);
 const results = db.prepare(`SELECT mint,status,reason,at,json_extract(quote,'$.lastReason') AS lastReason,
  json_extract(quote,'$.checkedAt') AS checkedAt,position_id AS positionId
  FROM decisions WHERE signature GLOB 'creator-launch:*' AND at>=? ORDER BY at DESC LIMIT 20`);
 const positive = value => Number.isFinite(Number(value)) && Number(value) > 0;
 const address = value => typeof value === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value);
 const rawPositive = value => typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value);
 let running = false;
 let nextWatchPoll = 0;
 let watchError = null;

 const watchDecision = db.prepare('SELECT position_id AS positionId FROM decisions WHERE signature=?');
 let lastWatchSnapshot;

 async function assessWatchSignal(candidate,pairs,observedAt,signals) {
  const {mint,pair:pool} = candidate;
  const pair = pairs.find(row=>row.chainId==='solana' && row.dexId==='pumpswap' && row.pairAddress===pool &&
   row.baseToken?.address===mint && positive(row.priceUsd) && Number(row.liquidity?.usd)>=10_000);
  if (!pair) return 'sem_preco_ou_liquidez';
  const [{value:supply} = {},{value:largest} = {}] = await Promise.all([
   rpc('getTokenSupply',[mint,{commitment:'finalized'}]),
   rpc('getTokenLargestAccounts',[mint,{commitment:'finalized'}]),
  ]);
  const total = Number(supply?.amount);
  if (!positive(total) || !Number.isInteger(supply?.decimals) || supply.decimals<0 || supply.decimals>255 ||
      !Array.isArray(largest) || !largest.length ||
      largest.some(account=>!address(account?.address) || !rawPositive(account.amount))) return 'sem_dados_de_carteiras';
  const {value:accounts} = await rpc('getMultipleAccounts',[largest.map(account=>account.address),
   {commitment:'finalized',encoding:'jsonParsed'}]) ?? {};
  if (!Array.isArray(accounts) || accounts.length !== largest.length) return 'sem_dados_de_carteiras';
  const balances = new Map();
  for (const [index, account] of accounts.entries()) {
   const info = account?.data?.parsed?.info;
   if (!address(info?.owner) || info.mint!==mint || !rawPositive(info.tokenAmount?.amount)) return 'sem_dados_de_carteiras';
   if (info.owner===pool) continue;
   balances.set(info.owner,(balances.get(info.owner)??0)+Number(info.tokenAmount.amount));
  }
  if (!balances.size || Math.max(...balances.values()) / total >= 0.20) return 'concentracao_alta';
  const input = Math.round(sizeUsd*1_000_000);
  const bought = await quote(usdc,mint,String(input));
  const boughtUnits = Number(bought) / 10**supply.decimals;
  if (!rawPositive(bought) || !positive(boughtUnits) ||
      Math.abs(sizeUsd / boughtUnits / Number(pair.priceUsd) - 1) > 0.05) return 'sem_cotacao_de_entrada';
  const sold = await quote(mint,usdc,bought);
  if (!rawPositive(sold) || Number(sold) < input * 0.90) return 'sem_cotacao_de_saida';
  const expiresAt = Math.min(observedAt+3*60_000,now()+60_000);
  if (expiresAt <= now()) return 'lista_desatualizada';
  signals.set(mint,{mint,pair:pool,expiresAt,observedAt});
  return 'sinal_liberado';
 }

 async function pollWatch(timestamp) {
  if (!readPumpWatch || timestamp < nextWatchPoll) return;
  nextWatchPoll = timestamp + intervalMs;
  try {
   const snapshot = await readPumpWatch();
   const observedAt = Date.parse(snapshot?.checkedAt);
   const receivedAt = now();
   if (!Array.isArray(snapshot?.candidates) || !Number.isSafeInteger(observedAt)) {
    pumpPurchaseSignals.clear();
   watchError = 'lista_indisponivel';
    return;
   }
   if (observedAt>receivedAt || observedAt<roundStartedAt || receivedAt-observedAt>3*60_000) {
    pumpPurchaseSignals.clear();
    watchError = 'lista_desatualizada';
    return;
   }
   watchError = null;
   if (lastWatchSnapshot === observedAt) return;
   const signals = new Map();
   paperEntryHistory.captureCentral(snapshot,observedAt);
   try { paperEntryHolders.captureCentral(snapshot,observedAt); }
   catch (error) { console.warn('walker_holder_central_error', error.name); }
   paperDevSaleAlert.enqueueCentral(snapshot);
   const candidates = [];
   const counts = {};
   const seen = new Set();
   for (const candidate of snapshot.candidates.slice(0,5)) {
    const {mint,pair,creator} = candidate??{};
    if (!address(mint) || !address(pair) || seen.has(mint) || (creator && !address(creator))) continue;
    seen.add(mint);
    void pumpBubbleMaps.refresh(mint).catch(error=>console.warn('Walker Bubblemaps:',error.name));
    if (watchDecision.get('pump-watch:'+mint)?.positionId || openPosition.get(mint)) {
     counts.ja_registrada = (counts.ja_registrada??0)+1;
    } else if (creator && blockedByWallet.get(creator,creator)) {
     counts.carteira_inativa = (counts.carteira_inativa??0)+1;
    } else {
     candidates.push(candidate);
    }
   }
   if (candidates.length) {
    const {pairs} = await fetchPairs(candidates.map(({mint})=>mint));
    const outcomes = await Promise.allSettled(candidates.map(candidate=>assessWatchSignal(candidate,pairs,observedAt,signals)));
    for (const outcome of outcomes) {
     const status = outcome.status==='fulfilled' ? outcome.value : 'entrada_indisponivel';
     counts[status] = (counts[status]??0)+1;
    }
   }
   if (lastWatchSnapshot!==observedAt || counts.aberta) {
    console.log(JSON.stringify({evento:'walker-pump-sinais-manuais',observado_em:observedAt,candidatas:seen.size,...counts}));
    pumpPurchaseSignals.clear();
    for (const [mint,signal] of signals) pumpPurchaseSignals.set(mint,signal);
    lastWatchSnapshot = observedAt;
   }
  } catch {
   pumpPurchaseSignals.clear();
   watchError = 'lista_indisponivel';
  }
 }

 async function assess(launch, pairs) {
  const pair = pairs.find(p => p.chainId === 'solana' && p.baseToken?.address === launch.mint &&
   p.pairAddress && positive(p.priceUsd) && positive(p.liquidity?.usd) &&
   (!launch.watchPool || p.pairAddress === launch.watchPool && p.dexId === 'pumpswap' &&
    Number(p.liquidity.usd) >= 10_000 && p.txns?.m5?.buys > 0 && p.txns?.m5?.sells > 0));
  if (!pair) return {reason:'lancamento_sem_liquidez_ou_preco'};
  const {value} = await rpc('getTokenSupply', [launch.mint, {commitment:'finalized'}]) ?? {};
  const decimals = value?.decimals;
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 255) return {reason:'diamante_quantidade_indeterminada'};
  const bought = await quote(usdc,launch.mint,String(sizeUsd * 1_000_000));
  if (!rawPositive(bought)) return {reason:'diamante_sem_cotacao_compra'};
  const sold = await quote(launch.mint,usdc,bought);
  if (!rawPositive(sold)) return {reason:'diamante_sem_cotacao_venda'};
  const price = sizeUsd / (Number(bought) / 10 ** decimals);
  if (!positive(price) || Math.abs(price / Number(pair.priceUsd) - 1) > 0.05) return {reason:'diamante_preco_fora_da_faixa'};
  return {pair,bought,sold,price,decimals};
 }

 function approve(launch, assessment) {
  if (launch.signature?.startsWith('creator-launch:')) return;
  db.exec('BEGIN IMMEDIATE');
  try {
   if (current.get(launch.signature)?.status === 'pendente') {
    const checkedAt = now();
    const {pair,bought,sold,price,decimals} = assessment;
    let reason;
    if (checkedAt >= launch.at + windowMs) reason = 'lancamento_prazo_expirado';
    else if (launch.address && blockedByWallet.get(launch.address,launch.address)) reason = 'carteira_inativa';
    else if (!JSON.parse(launch.quote).viaLaunchAlert && walletHasOpenPosition(launch.address)) reason = 'posicao_aberta_na_carteira';
    else if (openPosition.get(launch.mint)) reason = 'posicao_aberta_no_token';
    else if (!(summary().availableUsd >= sizeUsd)) reason = 'saldo_ficticio_insuficiente_ou_indeterminado';
    const id = reason ? null : 'copy:' + launch.signature;
    if (id) {
     insertPosition.run(id,launch.mint,pair.baseToken.name || launch.name || launch.mint,
      pair.baseToken.symbol || launch.mint.slice(0,8),pair.pairAddress,price,checkedAt,sizeUsd);
     if (positive(pair.marketCap)) saveCap.run(id,checkedAt,Number(pair.marketCap));
    }
    finalize.run(id ? 'aprovada' : 'reprovada',reason ?? 'diamante_entrada_simulada',JSON.stringify({
     ...JSON.parse(launch.quote),source:'jupiter',price,paymentMint:usdc,tokenDecimals:decimals,
     paidAmount:sizeUsd,tokenRaw:bought,sellUsdcRaw:sold,initialEntryUsd:id ? sizeUsd : null,
     liquidityUsd:Number(pair.liquidity.usd),alertPriceUsd:Number(pair.priceUsd),alertAt:launch.at,checkedAt,
    }),id,launch.signature);
   }
   db.exec('COMMIT');
  } catch (error) {
   db.exec('ROLLBACK');
   throw error;
  }
 }

 async function check(launch, pairs) {
  if (now() >= launch.at + windowMs) return;
  let assessment;
  try {
   assessment = await assess(launch,pairs);
  } catch {
   assessment = {reason:'lancamento_verificacao_indisponivel'};
  }
  if (assessment.reason) recordAttempt.run(assessment.reason,now(),launch.signature);
  else approve(launch,assessment);
 }

 async function tick() {
  if (running) return;
  running = true;
  try {
   const timestamp = now();
   if (state.dev_wallet_copy_mode !== 'disabled') discover.run(origin,windowMs,enabledAt,timestamp);
   discoverPumpAlerts.run(origin,windowMs,enabledAt,enabledAt,timestamp);
   await pollWatch(timestamp);
   expire.run(now(),now()-windowMs,enabledAt,now()-windowMs,pumpEnabledAt);
   const due = pending.all();
   if (due.length) {
    let pairs;
    try {
     ({pairs} = await fetchPairs(due.map(launch => launch.mint)));
    } catch {
     for (const launch of due) recordAttempt.run('lancamento_verificacao_indisponivel',now(),launch.signature);
     return;
    }
    const outcomes = await Promise.allSettled(due.map(launch => check(launch,pairs)));
    const failure = outcomes.find(outcome => outcome.status === 'rejected');
    if (failure) throw failure.reason;
   }
  } finally {
   running = false;
  }
 }

 function visibleLaunches(launches) {
  const hidden = new Set(panelPaused.all().map(row => row.address));
  return launches.filter(launch => !hidden.has(launch.creator));
 }

 return {tick,intervalMs,visibleLaunches,pumpStatus:()=>({enabledAt:pumpEnabledAt,modo:'somente_sinal',ultima_lista_em:lastWatchSnapshot,windowMs,error:watchError,
  decisions:Object.fromEntries(watchCounts.all(pumpEnabledAt).map(row => [row.status,row.total])),
 }),results:()=>results.all(enabledAt),status:()=>({
  enabledAt,windowMs,decisions:Object.fromEntries(counts.all(enabledAt).map(row => [row.status,row.total])),
 })};
})({
 db,fetchPairs,rpc,quote:diamondQuote,summary,sizeUsd:DIAMOND_ENTRY_USD,usdc:USDC,roundStartedAt,
 pausedCreator:process.env.WALKER_PAUSED_CREATOR,
 readPumpWatch: process.env.WALKER_SIMULATION_READ_ORIGIN && process.env.WALKER_SIMULATION_READ_TOKEN
  ? async () => {
    const url = new URL('/simulation-candidates',process.env.WALKER_SIMULATION_READ_ORIGIN);
    const response = await fetch(url,{headers:{Authorization:'Bearer '+process.env.WALKER_SIMULATION_READ_TOKEN},
     signal:AbortSignal.timeout(5000),redirect:'error'});
    if (!response.ok) throw new Error('Pump.fun em observação indisponível');
    return (await response.json()).pumpWatch;
   } : undefined,
});
module.exports.creatorLaunchSimulation = creatorLaunchSimulation;
if (require.main === module) {
 const runCreatorSimulation = async () => {
  try {
   await creatorLaunchSimulation.tick();
   state.lancamentos_simulador = creatorLaunchSimulation.status();
   state.pump_observacao_simulador = creatorLaunchSimulation.pumpStatus();
  } catch (error) {
   state.lancamentos_simulador = {...creatorLaunchSimulation.status(),erro:'ciclo_falhou'};
   console.warn('Walker: falha na simulação de lançamentos',error.name);
  }
 };
 console.log(JSON.stringify({evento:'walker-simulacao-lancamentos-ativa',...creatorLaunchSimulation.status()}));
 void runCreatorSimulation();
 setInterval(runCreatorSimulation,creatorLaunchSimulation.intervalMs);
}


async function manualBuy(body,send,automaticGuard) {
 const {mint,sizeUsd,requestId} = body ?? {};
 if (!addressValid(mint) || typeof requestId !== 'string' ||
     !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId) ||
     typeof sizeUsd !== 'number' || !Number.isSafeInteger(Math.round(sizeUsd*100)) || sizeUsd < 1 ||
     Math.abs(sizeUsd*100-Math.round(sizeUsd*100)) > 0.000001) {
  return send(422,{erro:'Informe o endereço do token na Solana e um valor válido a partir de US$ 1.'});
 }
 const signature = 'manual:'+requestId;
 const replay = () => db.prepare("SELECT mint,json_extract(quote,'$.initialEntryUsd') AS size FROM decisions WHERE signature=?").get(signature);
 const replayResult = prior => prior.mint===mint&&prior.size===sizeUsd
  ? send(200,tradesWithPositionValues()) : send(409,{erro:'Esse pedido já foi usado em outra compra.'});
 const prior = replay();
 if (prior) return replayResult(prior);
 const directManual = !automaticGuard && body.manualPanel === true;
 const approved = directManual ? null : pumpPurchaseSignal(mint);
 if (!directManual && !approved) return send(409,{erro:'A compra fictícia exige um sinal de compra válido do Radar.'});
 const open = db.prepare('SELECT 1 FROM positions WHERE mint=? AND closed_at IS NULL LIMIT 1');
 const conflict = () => open.get(mint) ? 'Já existe uma posição aberta nesse token.'
  : !(summary().availableUsd>=sizeUsd) ? 'Saldo fictício insuficiente.' : null;
 let problem = conflict();
 if (problem) return send(409,{erro:problem});
 let pair, decimals, bought, sold, price, creatorEntrySnapshot;
 try {
  const [market,supply] = await Promise.all([fetchPairs([mint]),rpc('getTokenSupply',[mint,{commitment:'finalized'}])]);
  pair = market.pairs.filter(row=>row.chainId==='solana' && row.baseToken?.address===mint &&
   (directManual || row.pairAddress===approved.pair) && row.dexId==='pumpswap' &&
   addressValid(row.pairAddress) && Number.isFinite(Number(row.priceUsd)) && Number(row.priceUsd)>0 && Number(row.liquidity?.usd)>=PAPER_MIN_LIQUIDITY_USD)
   .sort((a,b)=>Number(b.liquidity.usd)-Number(a.liquidity.usd))[0];
  decimals = supply?.value?.decimals;
  if (!pair || !Number.isInteger(decimals) || decimals<0 || decimals>255) throw Error('indisponível');
  bought = await diamondQuote(USDC,mint,String(Math.round(sizeUsd*1_000_000)));
  if (bought) [sold,creatorEntrySnapshot] = await Promise.all([
   diamondQuote(mint,USDC,bought),readEntryCreatorBalance(mint),
  ]);
  price = sizeUsd/(Number(bought)/10**decimals);
  if (!sold || Number(sold) < sizeUsd*1_000_000*0.90 || !Number.isFinite(price) || !(price>0) || Math.abs(price/Number(pair.priceUsd)-1)>0.05) throw Error('indisponível');
 } catch {
  return send(409,{erro:'A compra simulada precisa de preço, liquidez e cotações válidas de entrada e saída.'});
 }
 const holderSample = await paperEntryHolders.readBeforeEntry(mint);
 db.exec('BEGIN IMMEDIATE');
 try {
  const duplicate = replay();
  problem = duplicate ? null : conflict();
  if (!duplicate && automaticGuard && !automaticGuard()) {
   db.exec('ROLLBACK');
   return send(409,{erro:'O automático foi pausado ou já há uma posição aberta.'});
  }
  if (!duplicate && !directManual && pumpPurchaseSignal(mint)?.pair!==approved.pair) {
   db.exec('ROLLBACK');
   return send(409,{erro:'O sinal de compra expirou. Aguarde uma nova análise.'});
  }
  if (duplicate || problem) {
   db.exec('ROLLBACK');
   return duplicate ? replayResult(duplicate) : send(409,{erro:problem});
  }
  const at = Date.now();
  const id = 'copy:'+signature;
  db.prepare('INSERT INTO positions(id,mint,name,symbol,pool,entry,at,size) VALUES(?,?,?,?,?,?,?,?)')
   .run(id,mint,pair.baseToken.name||mint,pair.baseToken.symbol||mint.slice(0,8),pair.pairAddress,price,at,sizeUsd);
  paperEntryHolders.recordBeforeEntry(id,holderSample);
  db.prepare('INSERT INTO decisions VALUES (?,?,?,?,?,?,?,?)').run(signature,null,mint,at,'aprovada','compra_manual_simulada',
   JSON.stringify({origin:'simulacao_manual',source:'jupiter',price,paymentMint:USDC,tokenDecimals:decimals,
    automatic:Boolean(automaticGuard),
    paidAmount:sizeUsd,tokenRaw:bought,sellUsdcRaw:sold,initialEntryUsd:sizeUsd,
    liquidityUsd:Number(pair.liquidity.usd),creatorEntrySnapshot}),id);
  if (Number(pair.marketCap)>0) db.prepare('INSERT INTO entry_market_caps(position_id,observed_at,cap_usd) VALUES(?,?,?)')
   .run(id,at,Number(pair.marketCap));
  db.exec('COMMIT');
 } catch (error) {
  if (db.isTransaction) db.exec('ROLLBACK');
  throw error;
 }
 if (automaticGuard) return send(200,{automaticPositionId:'copy:'+signature});
 return send(200,tradesWithPositionValues());
}

function walletHasOpenPosition(address) {
 return Boolean(address && db.prepare(`
  SELECT 1 FROM decisions d
  JOIN valid_positions p ON p.id IN (d.position_id, 'reserve:' || d.position_id)
  WHERE d.address = ? AND d.status = 'aprovada' AND p.at >= ? AND p.closed_at IS NULL
  LIMIT 1
 `).get(address, simulatorResultsSince));
}

if (require.main === module) {
 console.log(JSON.stringify({evento:'walker-limite-carteira-ativo',posicoes_abertas_por_carteira:1}));
}

if (require.main===module) {
 const scanApprovedAlerts=()=>approvedAlerts.scan(recentSignatures,finalizedTransaction).catch(error=>{
  console.warn(JSON.stringify({evento:'walker-alerta-dev-falha',erro:error.name}));
 });
 void scanApprovedAlerts();
 setInterval(scanApprovedAlerts,Number(process.env.WALKER_APPROVED_ALERTS_POLL_MS||process.env.WALKER_POLL_MS||60000));
 const refreshLaunchMarketCaps=()=>creatorLaunchMarketCaps.refresh().catch(error=>{
  console.warn(JSON.stringify({evento:'walker-lancamento-market-cap-indisponivel',erro:error.name}));
 });
 void refreshLaunchMarketCaps();
 setInterval(refreshLaunchMarketCaps,60000);
 console.log(JSON.stringify({evento:'walker-alerta-dev-automatico-ativo'}));
}

if (require.main === module) {
 const report = summary();
 console.log(JSON.stringify({evento:'walker-configuracao-simulador',rodada:simulatorResultsSince,
  saldo_ficticio_usd:report.balanceUsd,
  disponivel_usd:Math.round(report.availableUsd*100)/100, posicoes_abertas:report.open,
  stop_loss_pct:state.stop_loss_pct,take_profit_pct:state.take_profit_pct,
  stop_protection_at_pct:state.stop_protection_at_pct}));
}

const dailyClosureCSV = require('./daily-closures.cjs');
const readEntryCreatorBalance = dailyClosureCSV.createEntryAuditor({db,rpc,addressValid,
 identifyLaunches:require('./creator-launches.cjs').identifyLaunches});
if (require.main === module) {
 const exportDailyClosures = dailyClosureCSV.createDailyClosures(db,process.cwd(),[]);
 const updateExitCaps = require('./exit-market-cap.cjs').createExitCapAuditor(db,rpc);
 let announced = false;
 const tickDailyClosures = () => {
  try {
   const {todayPath,written} = exportDailyClosures();
   if (!announced) {
    console.log(JSON.stringify({evento:'walker-csv-fechamentos-ativo',arquivo:todayPath,fuso:'America/New_York',market_cap_saida:true,oferta:'total'}));
    announced = true;
   }
   for (const file of written) {
    console.log(JSON.stringify({evento:'walker-csv-fechamentos-gravado',arquivo:file.path,posicoes:file.rows}));
   }
  } catch (error) {
   console.error(JSON.stringify({evento:'walker-csv-fechamentos-falhou',motivo:error.code??error.name}));
  }
 };
 tickDailyClosures();
 setInterval(tickDailyClosures,15_000).unref();
 const auditExitCaps = () => updateExitCaps().catch(error=>{
  console.error(JSON.stringify({evento:'walker-csv-market-cap-falhou',motivo:error.code??error.name}));
 });
 void auditExitCaps();
 setInterval(auditExitCaps,15_000).unref();
}

if (require.main === module) {
 const report = summary();
 console.log(JSON.stringify({evento:'walker-stop-movel-ativo', base:'peak',
  trailing_stop_start_pct:FIXED_PROFIT_PCT, trailing_stop_pct:PAPER_TRAILING_STOP_PCT,
  saldo_ficticio_usd:report.balanceUsd, disponivel_usd:report.availableUsd}));
}

if(require.main===module){
 const runDevSaleAudit=()=>paperDevSaleAlert.scan().catch(error=>console.warn('Walker: alerta de entrada indisponível',error.name));
 void runDevSaleAudit();
 setInterval(runDevSaleAudit,6000).unref();
 setInterval(paperEntryHolders.scanSafely,1000).unref();
 setInterval(() => void paperAutomatic.run().catch(error => {
  console.warn(JSON.stringify({evento:'walker-automatico-simulado-falha',erro:error.name}));
 }),5000).unref();
}

function manualResults(cursor) {
 let lastExit = Number.MAX_SAFE_INTEGER;
 let lastId = '';
 if (cursor !== null) {
  if (!/^[\w-]{1,400}$/.test(cursor)) return null;
  try {
   const [exitAt, id] = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
   if (!Number.isSafeInteger(exitAt) || exitAt <= 0 || typeof id !== 'string' || !id || id.length > 160) return null;
   lastExit = exitAt;
   lastId = id;
  } catch {
   return null;
  }
 }
 const pageSize = 30;
 const trades = db.prepare(`
  SELECT p.id,p.mint,p.name,p.symbol,p.closed_at AS exitAt,p.pnl AS pnlUsd
  FROM positions p
  WHERE p.at >= ? AND p.closed_at IS NOT NULL AND p.exit > 0 AND p.pnl IS NOT NULL
    AND (p.id GLOB 'copy:manual:*' OR EXISTS (
     SELECT 1 FROM decisions d WHERE d.position_id=p.id AND d.reason='compra_manual_simulada'
    ))
    AND (p.closed_at,p.id) < (?,?)
  ORDER BY p.closed_at DESC,p.id DESC
  LIMIT ?
 `).all(simulatorResultsSince, lastExit, lastId, pageSize + 1);
 const hasMore = trades.length > pageSize;
 if (hasMore) trades.pop();
 const last = trades.at(-1);
 const nextCursor = hasMore ? Buffer.from(JSON.stringify([last.exitAt,last.id])).toString('base64url') : null;
 return {trades,nextCursor};
}
