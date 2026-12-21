const { createServer } = require("node:http");
const { DatabaseSync } = require("node:sqlite");
const { URL } = require("node:url");

const PORT = Number(process.env.PORT || 3000);
const DB = process.env.MILLION_DB || "/data/million.sqlite";
const db = new DatabaseSync(DB);
db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
CREATE TABLE IF NOT EXISTS seen(mint TEXT PRIMARY KEY,first_seen INTEGER,source TEXT,status TEXT,reason TEXT,snapshot TEXT);
CREATE TABLE IF NOT EXISTS positions(id INTEGER PRIMARY KEY,mint TEXT UNIQUE,name TEXT,symbol TEXT,source TEXT,opened_at INTEGER,entry REAL,size REAL,entry_cap REAL,entry_liquidity REAL,entry_volume REAL,exit REAL,closed_at INTEGER,pnl REAL,exit_reason TEXT);
CREATE TABLE IF NOT EXISTS state(k TEXT PRIMARY KEY,v TEXT);
CREATE TABLE IF NOT EXISTS live_quotes(mint TEXT PRIMARY KEY,price REAL NOT NULL,at INTEGER NOT NULL);`);

const CFG = {
  bankroll: 1000,
  size: 100,
  minCap: 1_000_000,
  maxCap: 10_000_000,
  minLiquidity: 50_000,
  minVolume: 10_000,
  minAge: 86_400_000,
  minHolders: 50,
  stop: 0.12,
  take: 0.2,
};
const up = db.prepare(
  "INSERT INTO state VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v",
);
up.run(
  "started_at",
  db.prepare("SELECT v FROM state WHERE k='started_at'").get()?.v ||
    String(Date.now()),
);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function json(url, timeout = 12000) {
  const c = new AbortController(),
    t = setTimeout(() => c.abort(), timeout);
  try {
    const r = await fetch(url, {
      headers: {
        accept: "application/json",
        "user-agent": "LiveCoinAlert-Paper/1.0",
      },
      signal: c.signal,
    });
    if (!r.ok) throw new Error("HTTP " + r.status);
    return await r.json();
  } finally {
    clearTimeout(t);
  }
}
function sourceOf(x) {
  const p = String(x.launchpad_platform || x.platform || "").toLowerCase();
  if (p.includes("bonk")) return "Bonk.fun";
  if (p.includes("pump")) return "Pump.fun via GMGN";
  return "GMGN";
}
async function candidates() {
  const out = new Map();
  try {
    for (const order of ["marketcap", "liquidity", "volume"]) {
      const u = `https://gmgn.ai/defi/quotation/v1/rank/sol/swaps/24h?orderby=${order}&direction=desc&limit=100`;
      const j = await json(u);
      const rows = j?.data?.rank || j?.data || [];
      for (const x of rows) {
        const mint = x.address || x.token_address || x.mint;
        if (mint)
          out.set(mint, {
            mint,
            source: sourceOf(x),
            holders: Number(x.holder_count || 0),
          });
      }
    }
  } catch (e) {
    console.warn(
      JSON.stringify({
        event: "source_failed",
        source: "GMGN",
        error: e.message,
      }),
    );
  }
  for (const endpoint of [
    "token-profiles/latest/v1",
    "token-boosts/latest/v1",
    "token-boosts/top/v1",
  ]) {
    try {
      for (const x of await json("https://api.dexscreener.com/" + endpoint)) {
        if (
          x.chainId === "solana" &&
          x.tokenAddress &&
          !out.has(x.tokenAddress)
        )
          out.set(x.tokenAddress, {
            mint: x.tokenAddress,
            source: "DexScreener",
            holders: 0,
          });
      }
    } catch (e) {
      console.warn(
        JSON.stringify({
          event: "source_failed",
          source: "DexScreener",
          endpoint,
          error: e.message,
        }),
      );
    }
  }
  return [...out.values()];
}
async function pairs(mints) {
  const result = [];
  for (let i = 0; i < mints.length; i += 30) {
    const j = await json(
      "https://api.dexscreener.com/tokens/v1/solana/" +
        mints.slice(i, i + 30).join(","),
    );
    result.push(...(Array.isArray(j) ? j : []));
    await sleep(250);
  }
  return result;
}
function bestByMint(rows) {
  const m = new Map();
  for (const p of rows) {
    const mint = p.baseToken?.address;
    if (!mint) continue;
    const old = m.get(mint);
    if (!old || Number(p.liquidity?.usd || 0) > Number(old.liquidity?.usd || 0))
      m.set(mint, p);
  }
  return m;
}
function reject(p, c) {
  const cap = Number(p.marketCap || p.fdv || 0),
    liq = Number(p.liquidity?.usd || 0),
    vol = Number(p.volume?.h24 || 0),
    age = Date.now() - Number(p.pairCreatedAt || Date.now()),
    price = Number(p.priceUsd || 0),
    buys = Number(p.txns?.h24?.buys || 0),
    sells = Number(p.txns?.h24?.sells || 0);
  if (!(price > 0)) return "preco_invalido";
  if (cap < CFG.minCap || cap > CFG.maxCap) return "market_cap_fora";
  if (liq < CFG.minLiquidity) return "liquidez_baixa";
  if (vol < CFG.minVolume) return "volume_baixo";
  if (age < CFG.minAge) return "idade_menor_24h";
  if (!buys || !sells) return "sem_compras_ou_vendas";
  if (c.holders && c.holders < CFG.minHolders) return "holders_menor_50";
  return null;
}
function available() {
  const closed = db
      .prepare(
        "SELECT COALESCE(SUM(pnl),0) x FROM positions WHERE closed_at IS NOT NULL",
      )
      .get().x,
    open = db
      .prepare("SELECT COUNT(*) n FROM positions WHERE closed_at IS NULL")
      .get().n;
  return CFG.bankroll + closed - open * CFG.size;
}
async function scan() {
  const list = await candidates(),
    map = bestByMint(await pairs(list.map((x) => x.mint))),
    insSeen = db.prepare("INSERT OR IGNORE INTO seen VALUES(?,?,?,?,?,?)");
  for (const c of list) {
    if (db.prepare("SELECT 1 FROM seen WHERE mint=?").get(c.mint)) continue;
    const p = map.get(c.mint);
    if (!p) continue;
    const reason = reject(p, c),
      snap = JSON.stringify(p);
    insSeen.run(
      c.mint,
      Date.now(),
      c.source,
      reason ? "rejected" : "eligible",
      reason,
      snap,
    );
    if (reason || available() < CFG.size) continue;
    db.prepare(
      "INSERT INTO positions(mint,name,symbol,source,opened_at,entry,size,entry_cap,entry_liquidity,entry_volume) VALUES(?,?,?,?,?,?,?,?,?,?)",
    ).run(
      c.mint,
      p.baseToken?.name || "",
      p.baseToken?.symbol || "",
      c.source,
      Date.now(),
      Number(p.priceUsd),
      CFG.size,
      Number(p.marketCap || p.fdv || 0),
      Number(p.liquidity?.usd || 0),
      Number(p.volume?.h24 || 0),
    );
    console.log(
      JSON.stringify({
        event: "paper_buy",
        mint: c.mint,
        source: c.source,
        price: p.priceUsd,
        size: CFG.size,
      }),
    );
  }
  up.run("last_scan", String(Date.now()));
}
async function exits() {
  const rows = db
    .prepare("SELECT * FROM positions WHERE closed_at IS NULL")
    .all();
  if (!rows.length) return;
  const map = bestByMint(await pairs(rows.map((x) => x.mint)));
  for (const x of rows) {
    const p = map.get(x.mint),
      price = Number(p?.priceUsd || 0);
    if (!price) continue;
    db.prepare(
      "INSERT INTO live_quotes VALUES(?,?,?) ON CONFLICT(mint) DO UPDATE SET price=excluded.price,at=excluded.at",
    ).run(x.mint, price, Date.now());
    const change = price / x.entry - 1,
      reason =
        change <= -CFG.stop ? "stop_12" : change >= CFG.take ? "take_20" : null;
    if (!reason) continue;
    const pnl = x.size * change;
    db.prepare(
      "UPDATE positions SET exit=?,closed_at=?,pnl=?,exit_reason=? WHERE id=?",
    ).run(price, Date.now(), pnl, reason, x.id);
    console.log(
      JSON.stringify({ event: "paper_sell", mint: x.mint, reason, pnl }),
    );
  }
}
async function tick() {
  try {
    await exits();
    await scan();
    up.run("last_error", "");
  } catch (e) {
    up.run("last_error", e.message);
    console.error(JSON.stringify({ event: "tick_failed", error: e.message }));
  }
}

function report() {
  const positions = db
      .prepare("SELECT * FROM positions ORDER BY opened_at DESC")
      .all()
      .map((p) => {
        try {
          const row = db
              .prepare("SELECT snapshot FROM seen WHERE mint=?")
              .get(p.mint),
            snap = JSON.parse(row?.snapshot || "{}"),
            info = snap.info || {},
            q = db
              .prepare("SELECT price,at FROM live_quotes WHERE mint=?")
              .get(p.mint),
            current = Number(q?.price || p.exit || p.entry),
            changePct = (current / p.entry - 1) * 100,
            livePnl = p.closed_at
              ? Number(p.pnl || 0)
              : (p.size * changePct) / 100;
          return {
            ...p,
            logo: info.imageUrl || "",
            website: info.websites?.[0]?.url || "",
            x: info.socials?.find((s) => s.type === "twitter")?.url || "",
            dexUrl: snap.url || "https://dexscreener.com/solana/" + p.mint,
            current,
            quoteAt: q?.at || null,
            changePct,
            livePnl,
          };
        } catch {
          return p;
        }
      }),
    rejected = db
      .prepare(
        "SELECT mint,first_seen,source,reason FROM seen WHERE status='rejected' ORDER BY first_seen DESC LIMIT 100",
      )
      .all(),
    closed = positions.filter((x) => x.closed_at),
    open = positions.filter((x) => !x.closed_at),
    pnl = closed.reduce((a, x) => a + Number(x.pnl || 0), 0);
  return {
    config: CFG,
    startedAt: Number(
      db.prepare("SELECT v FROM state WHERE k='started_at'").get()?.v,
    ),
    lastScan: Number(
      db.prepare("SELECT v FROM state WHERE k='last_scan'").get()?.v || 0,
    ),
    lastError:
      db.prepare("SELECT v FROM state WHERE k='last_error'").get()?.v || "",
    balance: CFG.bankroll + pnl,
    available: available(),
    open,
    closed,
    rejected,
  };
}
const html = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Simulador 1M+</title><style>body{font-family:system-ui;background:#07111f;color:#eef6ff;margin:0;padding:16px}h1{color:#47e6a8}.cards,.coins{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px}.card,.coin{background:#102238;border:1px solid #24405f;border-radius:12px;padding:12px}.coinhead{display:flex;align-items:center;gap:10px}.logo{width:52px;height:52px;border-radius:50%;object-fit:cover;background:#203b58}.n{font-size:1.35rem;font-weight:700}.green{color:#47e6a8}.red{color:#ff6f7d}.positionValue{color:#47e6a8;font-size:1.35rem;font-weight:800}.links{display:flex;gap:7px;flex-wrap:wrap;margin-top:10px}a{color:#fff;background:#1766a5;text-decoration:none;padding:7px 9px;border-radius:8px;font-weight:700}small{color:#a9bdd1}table{width:100%;border-collapse:collapse;margin-top:12px}td,th{padding:8px;border-bottom:1px solid #24405f;text-align:left}</style></head><body><h1>Simulador 1M+ — fictício</h1><div id="app">Carregando…</div><script>const f=n=>'$'+Number(n||0).toFixed(2),px=n=>'$'+Number(n||0).toFixed(6),d=n=>new Date(n).toLocaleString('pt-BR');async function go(){let r=await fetch('/api');let x=await r.json();app.innerHTML='<div class=cards><div class=card>Saldo<div class=n>'+f(x.balance)+'</div></div><div class=card>Disponível<div class=n>'+f(x.available)+'</div></div><div class=card>Posições abertas<div class=n>'+x.open.length+'</div></div><div class=card>Última busca<div class=n>'+ (x.lastScan?d(x.lastScan):'aguardando')+'</div></div></div><h2>Posições</h2><div class=coins>'+x.open.map(p=>'<div class=coin><div class=coinhead><img class=logo src="'+(p.logo||'')+'"><div><b>'+p.name+' ('+p.symbol+')</b><br><small>'+p.source+'</small></div></div><p>Entrada '+px(p.entry)+' · Valor '+f(p.size)+'</p><p>Market cap '+f(p.entry_cap)+' · Liquidez '+f(p.entry_liquidity)+'</p><div class=links><a target=_blank href="'+p.dexUrl+'">DexScreener</a>'+(p.website?'<a target=_blank href="'+p.website+'">Site</a>':'')+(p.x?'<a target=_blank href="'+p.x+'">X</a>':'')+'</div></div>').join('')+'</div><h2>Histórico</h2><table><tr><th>Moeda</th><th>Entrada</th><th>Resultado</th><th>Saída</th></tr>'+x.closed.map(p=>'<tr><td>'+p.symbol+'</td><td>'+d(p.opened_at)+'</td><td class="'+(p.pnl>=0?'green':'red')+'">'+f(p.pnl)+'</td><td>'+p.exit_reason+'</td></tr>').join('')+'</table>'+(x.lastError?'<p class=red>Último erro: '+x.lastError+'</p>':'')};go();setInterval(go,15000)</script></body></html>`;
const htmlLive = html.replace(
  "Entrada '+px(p.entry)+' · Valor '+f(p.size)+'",
  "Entrada '+px(p.entry)+' · Atual '+px(p.current)+' · Resultado <strong class=\"'+(p.changePct>0?'green':p.changePct<0?'red':'')+'\">'+(p.changePct>=0?'+':'')+p.changePct.toFixed(2)+'%</strong> · Posição <strong class=positionValue>'+f(p.size+p.livePnl)+'</strong>",
);
createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  if (u.pathname === "/health") {
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify({ ok: true, lastScan: report().lastScan }));
  }
  if (u.pathname === "/api") {
    res.writeHead(200, {
      "content-type": "application/json",
      "access-control-allow-origin": "*",
    });
    return res.end(JSON.stringify(report()));
  }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(htmlLive);
}).listen(PORT, () => {
  console.log(
    JSON.stringify({
      event: "million_simulator_started",
      port: PORT,
      config: CFG,
    }),
  );
  void tick();
  setInterval(tick, 60000).unref();
});
