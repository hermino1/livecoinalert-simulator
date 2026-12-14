'use strict';

const { randomUUID } = require('node:crypto');
const { existsSync, readFileSync, renameSync, rmSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');

const columns = 'mint,horario_entrada,preco_entrada_usd,horario_saida,preco_saida_usd,motivo_fechamento,saldo_criador_entrada_tokens,liquidez_entrada_usd,market_cap_saida_usd';
const ny = new Intl.DateTimeFormat('en-US', {
 timeZone: 'America/New_York', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
 hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3, timeZoneName: 'longOffset',
});

function nyTime(at) {
 const t = Object.fromEntries(ny.formatToParts(at).map(({ type, value }) => [type, value]));
 return `${t.year}-${t.month}-${t.day}T${t.hour}:${t.minute}:${t.second}.${t.fractionalSecond}${t.timeZoneName.slice(3)}`;
}

function csvCell(value) {
 const text = String(value ?? '');
 return /[",\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
}

function decimalBalance(accounts, mint, creator) {
 if (!Array.isArray(accounts)) return null;
 let raw = 0n;
 let decimals = null;
 for (const account of accounts) {
  const info = account?.account?.data?.parsed?.info;
  const amount = info?.tokenAmount;
  if (info?.mint !== mint || info.owner !== creator || !amount || !/^\d+$/.test(amount.amount) ||
      !Number.isInteger(amount.decimals) || amount.decimals < 0 || amount.decimals > 255 ||
      (decimals !== null && decimals !== amount.decimals)) return null;
  raw += BigInt(amount.amount);
  decimals = amount.decimals;
 }
 if (!decimals) return raw.toString();
 const digits = raw.toString().padStart(decimals + 1, '0');
 const frac = digits.slice(-decimals).replace(/0+$/, '');
 return digits.slice(0, -decimals) + (frac ? '.' + frac : '');
}

function createEntryAuditor({ db, rpc, addressValid, identifyLaunches }) {
 const knownCreator = db.prepare('SELECT creator FROM creator_launches WHERE mint=? AND test=0');
 const limitMs = 2_000;

 async function observe(mint, reportedCreator, deadline) {
  let creator = knownCreator.get(mint)?.creator ?? reportedCreator;
  if (!addressValid(creator)) {
   const history = await rpc('getTransactionsForAddress', [mint, {
    transactionDetails: 'full', encoding: 'jsonParsed', maxSupportedTransactionVersion: 1,
    sortOrder: 'asc', limit: 5, filters: { status: 'succeeded' },
   }]);
   for (const transaction of history?.data ?? []) {
    const launch = identifyLaunches(transaction, null, () => true).find(row => row.mint === mint && row.creator);
    if (launch) { creator = launch.creator; break; }
   }
  }
  if (!addressValid(creator) || Date.now() >= deadline) return null;
  const accounts = await rpc('getTokenAccountsByOwner', [creator, { mint }, { encoding: 'jsonParsed', commitment: 'confirmed' }]);
  if (!Number.isSafeInteger(accounts?.context?.slot)) return null;
  const balance = decimalBalance(accounts.value, mint, creator);
  return balance === null ? null : { balance, slot: accounts.context.slot, creator, observedAt: Date.now() };
 }

 return async function readEntryCreatorBalance(mint, reportedCreator) {
  const deadline = Date.now() + limitMs;
  let timeout;
  try {
   return await Promise.race([
    observe(mint, reportedCreator, deadline),
    new Promise(resolve => { timeout = setTimeout(resolve, limitMs, null); timeout.unref(); }),
   ]);
  } catch {
   return null;
  } finally {
   clearTimeout(timeout);
  }
 };
}

function createDailyClosures(db, directory, historicClosures = []) {
 db.function('walker_csv_ny_day', { deterministic: true }, at => nyTime(at).slice(0, 10));
 db.exec(`
  CREATE TABLE IF NOT EXISTS paper_csv_closures (
   position_id TEXT PRIMARY KEY, close_day TEXT NOT NULL, mint TEXT, entry_at INTEGER, entry_price REAL,
   exit_at INTEGER, exit_price REAL, creator_balance TEXT, liquidity_usd REAL, exported INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS paper_csv_closures_day ON paper_csv_closures(close_day, exit_at, position_id);
  CREATE INDEX IF NOT EXISTS paper_csv_closures_pending ON paper_csv_closures(close_day) WHERE exported=0;
  CREATE TEMP TRIGGER IF NOT EXISTS paper_csv_capture_close AFTER UPDATE OF closed_at ON main.positions
  WHEN OLD.closed_at IS NULL AND NEW.closed_at IS NOT NULL AND NEW.exit IS NOT NULL
  BEGIN
   INSERT OR IGNORE INTO paper_csv_closures
     (position_id,close_day,mint,entry_at,entry_price,exit_at,exit_price,creator_balance,liquidity_usd)
   SELECT NEW.id,walker_csv_ny_day(NEW.closed_at),NEW.mint,NEW.at,NEW.entry,NEW.closed_at,NEW.exit,
     CASE WHEN json_valid(d.quote) THEN json_extract(d.quote,'$.creatorEntrySnapshot.balance') END,
     CASE WHEN json_valid(d.quote) THEN json_extract(d.quote,'$.liquidityUsd') END
   FROM (SELECT 1) LEFT JOIN decisions d ON d.position_id=CASE
    WHEN NEW.id GLOB 'reserve:*' THEN substr(NEW.id,9) ELSE NEW.id END;
  END;
 `);
 const schema = new Set(db.prepare('PRAGMA table_info(paper_csv_closures)').all().map(row => row.name));
 if (!schema.has('exit_market_cap_usd') || !schema.has('exit_supply_retry_at')) {
  db.exec('BEGIN IMMEDIATE');
  try {
   if (!schema.has('exit_market_cap_usd')) {
    db.exec('ALTER TABLE paper_csv_closures ADD COLUMN exit_market_cap_usd REAL');
    db.exec('UPDATE paper_csv_closures SET exported=0');
   }
   if (!schema.has('exit_supply_retry_at')) {
    db.exec('ALTER TABLE paper_csv_closures ADD COLUMN exit_supply_retry_at INTEGER NOT NULL DEFAULT 0');
   }
   db.exec('COMMIT');
  } finally {
   if (db.isTransaction) db.exec('ROLLBACK');
  }
 }
 if (historicClosures.length) {
  const insertHistoricClosure = db.prepare(`INSERT OR IGNORE INTO paper_csv_closures
    (position_id,close_day,mint,entry_at,entry_price,exit_at,exit_price,creator_balance,liquidity_usd)
   SELECT p.id,walker_csv_ny_day(p.closed_at),p.mint,p.at,p.entry,p.closed_at,p.exit,
    CASE WHEN json_valid(d.quote) THEN json_extract(d.quote,'$.creatorEntrySnapshot.balance') END,
    CASE WHEN json_valid(d.quote) THEN json_extract(d.quote,'$.liquidityUsd') END
   FROM positions p JOIN paper_stop_exits s ON s.position_id=p.id
   LEFT JOIN decisions d ON d.position_id=p.id
   WHERE p.mint=? AND p.closed_at=? AND p.exit=? AND p.id GLOB 'copy:pump-watch:*'`);
  let added = 0;
  db.exec('BEGIN IMMEDIATE');
  try {
   for (const row of historicClosures) added += insertHistoricClosure.run(row.mint,row.closedAt,row.exit).changes;
   db.exec('COMMIT');
  } finally {
   if (db.isTransaction) db.exec('ROLLBACK');
  }
  if (added) console.log(JSON.stringify({evento:'walker-csv-fechamentos-historicos',posicoes:added}));
 }
 const pending = db.prepare('SELECT DISTINCT close_day FROM paper_csv_closures WHERE exported=0 ORDER BY close_day');
 const rowsForDay = db.prepare(`SELECT c.*,
  CASE WHEN t.position_id IS NOT NULL THEN 'take_profit'
       WHEN s.position_id IS NOT NULL THEN 'stop_loss' ELSE 'manual' END AS reason
  FROM paper_csv_closures c
  LEFT JOIN paper_take_profit_exits t ON t.position_id=c.position_id
  LEFT JOIN paper_stop_exits s ON s.position_id=c.position_id
  WHERE c.close_day=? ORDER BY c.exit_at,c.position_id`);
 const markExported = db.prepare('UPDATE paper_csv_closures SET exported=1 WHERE close_day=? AND exported=0');
 const dailyFile = day => join(directory, `fechamentos-${day}.csv`);

 function writeDay(day) {
  const path = dailyFile(day);
  const tmp = `${path}.${randomUUID()}.tmp`;
  db.exec('BEGIN IMMEDIATE');
  try {
   const rows = rowsForDay.all(day);
   const lines = rows.map(row => [row.mint, nyTime(row.entry_at), row.entry_price, nyTime(row.exit_at), row.exit_price,
    row.reason, row.creator_balance, row.liquidity_usd, row.exit_market_cap_usd].map(csvCell).join(','));
   writeFileSync(tmp, [columns, ...lines, ''].join('\r\n'), { mode: 0o600, flag: 'wx', flush: true });
   renameSync(tmp, path);
   markExported.run(day);
   db.exec('COMMIT');
   return { path, rows: rows.length };
  } finally {
   if (db.isTransaction) db.exec('ROLLBACK');
   rmSync(tmp, { force: true });
  }
 }

 function exportPending(now = Date.now()) {
  const today = nyTime(now).slice(0, 10);
  const days = new Set(pending.all().map(row => row.close_day));
  if (!existsSync(dailyFile(today)) || !readFileSync(dailyFile(today),'utf8').startsWith(columns+'\r\n')) days.add(today);
  return { todayPath: dailyFile(today), written: [...days].map(writeDay) };
 }
 return exportPending;
}

module.exports = { createDailyClosures, createEntryAuditor };
