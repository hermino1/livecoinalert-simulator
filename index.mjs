// Simulador fictício e lista dos devs MadeOnSol, dentro do próprio site. Fonte: serviço devs-madeonsol. Nenhuma compra real.
import {Database} from 'bun:sqlite';
const db=new Database((process.env.DATA_DIR||'/data')+'/made.sqlite',{create:true});
db.exec("CREATE TABLE IF NOT EXISTS paper(mint TEXT PRIMARY KEY,dev TEXT,name TEXT,at INTEGER,cap REAL,entry REAL,price REAL,last INTEGER,sold INTEGER,proceeds REAL);CREATE TABLE IF NOT EXISTS history(wallet TEXT PRIMARY KEY,lastSeen INTEGER,status TEXT);CREATE TABLE IF NOT EXISTS paper_antigas AS SELECT mint,dev,name,at,cap,entry,price,last,sold,proceeds FROM paper WHERE 0;");
for(const c of ['took INTEGER','units REAL'])try{db.exec('ALTER TABLE paper ADD COLUMN '+c)}catch{}
// Dobrou: tira os 10 fictícios e deixa o resto correndo. Depois disso o custo da posição é zero.
const prices=()=>db.query("SELECT *,CASE WHEN took IS NULL THEN 10 ELSE 0 END AS size,10*coalesce(units,1)*price/entry AS mark FROM paper ORDER BY at DESC").all();
const cash=()=>db.query('SELECT 1000+coalesce(sum(coalesce(proceeds,0)-CASE WHEN took IS NULL THEN 10 ELSE 0 END),0) AS usd FROM paper').get().usd;
const dobro=t=>{for(const p of db.query('SELECT mint,name FROM paper WHERE sold IS NULL AND took IS NULL AND price>=2*entry').all()){db.run('UPDATE paper SET took=?,units=1-entry/price WHERE mint=?',t,p.mint);console.log(JSON.stringify({event:'tirou_10',mint:p.mint,nome:p.name}))}};
const ms=(v)=>Number(v)>0?Number(v)*(Number(v)<1e11?1000:1):Date.parse(v);
function record(devs,good,ls){
 const now=Date.now(),allowed=new Set(good.lancamentos.map(l=>l.carteira+':'+l.contrato));
 const run=db.transaction(()=>{
 for(const d of devs)if(d.carteira)db.run('INSERT OR REPLACE INTO history VALUES(?,?,?)',d.carteira,now,d.situacao||'');
 for(const l of ls){
  // Moeda antiga ou de dev tirado nao e compra do simulador: sai da conta e fica guardada em paper_antigas.
  if(l.simular===false){const old=db.query('SELECT 1 FROM paper WHERE mint=?').get(l.contrato);if(old){db.run('INSERT INTO paper_antigas SELECT mint,dev,name,at,cap,entry,price,last,sold,proceeds FROM paper WHERE mint=?',l.contrato);db.run('DELETE FROM paper WHERE mint=?',l.contrato);console.log(JSON.stringify({event:'compra_antiga_retirada',mint:l.contrato}))}continue}
  const price=Number(l.preco),t=ms(l.preco_em);
  if(!(price>0&&Number.isFinite(price)&&t>=now-180000&&t<=now+30000))continue;
  db.run('UPDATE paper SET price=?,last=? WHERE mint=? AND last<? AND sold IS NULL',price,t,l.contrato,t);
  // Regra do Kel: só compra quando a moeda chega a 10 mil de market cap.
  if(!allowed.has(l.carteira+':'+l.contrato)||cash()<10||!(Number(l.market_cap)>=10000))continue;
  db.run('INSERT OR IGNORE INTO paper(mint,dev,name,at,cap,entry,price,last) VALUES(?,?,?,?,?,?,?,?)',l.contrato,l.carteira,l.nome||l.simbolo||l.contrato,now,Number(l.market_cap)||null,price,price,t);
 }
 dobro(now);
 });
 run();
}
function madeList(p,now){
 const addr=x=>typeof x==='string'&&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(x);
 const time=x=>typeof x==='number'?(x<1e11?x*1000:x):Date.parse(x);
 const allowed=new Map(),launch=new Map();
 if(p?.ok!==true||!Array.isArray(p.devs)||!Array.isArray(p.lancamentos))throw Error();
 for(const d of p.devs){
  if(d.situacao!=='aprovado'||d.carteira==='ZXEW1FXj4huSaEBB9syiYkkuDx7U1JxAQCssFfZauGr')continue;
  if(!addr(d.carteira)||!['A','B'].includes(d.nivel))throw Error();
  allowed.set(d.carteira,d);
 }
 for(const l of p.lancamentos){
  if(!allowed.has(l.carteira)||launch.has(l.contrato))continue;
  const t=time(l.lancada)||time(l.visto);
  if(!addr(l.contrato)||!Number.isFinite(t)||t<=0||t>now+60000)continue;
  launch.set(l.contrato,{...l,visto:new Date(t).toISOString()});
 }
 return {devs:[...allowed.values()],lancamentos:[...launch.values()]};
}
import {timingSafeEqual} from 'node:crypto';
const API_TOKEN=process.env.API_TOKEN,ORIGEM=process.env.DEVS_ORIGIN||'https://devs-madeonsol-preview.up.railway.app';
let pending='',snapshot='',running=false;
async function refresh(){
 if(running||!API_TOKEN)return;
 running=true;
 try{
 const r=await fetch(ORIGEM+'/api/devs',{method:'GET',redirect:'error',headers:{Authorization:'Bearer '+API_TOKEN,Accept:'application/json'},signal:AbortSignal.timeout(15000)});
 if(!r.ok){console.warn('upstream',r.status);return}
 const p=await r.json();
 if(p?.ok!==true||!Array.isArray(p.devs)||!Array.isArray(p.lancamentos))throw Error();
 const pick=(x,keys)=>Object.fromEntries(keys.split(' ').filter(k=>['string','number','boolean'].includes(typeof x[k])).map(k=>[k,x[k]]));
 const devs=p.devs.map((d)=>pick(d,'carteira nivel situacao motivo moeda contrato pico lancamentos entrou'));
 const lancamentos=p.lancamentos.map((l)=>pick(l,'carteira contrato nome visto lancada pico preco preco_em market_cap simbolo imagem volume_24h liquidez simular'));
 const good=madeList({ok:true,devs,lancamentos},Date.now());
 const base=new Set(["258ZbnmeeKZ8uSAP2L6UjxG9QZKvMAhSDumXV38CDT5B","2kwRxJ8LWQ7PtRD4U6enuSxDweG191E9xt3fCsLMmGE5","2USRJi3V1Xoa26zvbG7EjuU8dbYyyGVMjabh3af5TiYk","38ESHZoo7GKFRTSE3MkCQVBTeh9WAtoMjNLp9H4BxhaT","39vAZh2XFpWyqycNSSoCuuU7zmuDeVxNgvCvwMYeqDrn","3g5MDfn3XhqXwX6dKLV3PkKtHNLP1AAxkX5ZepBhKhEp","3gY3fAxbtJXnfv1P6Eh91DChffS1em6rwk5KqNHUCrkR","4WGd3cFNeu5YCQFE5bFfwneHfsPn3JqLsRBSg8GexGfk","5P9g75ZKx3FVFsr4NB2i8tNojrbqGNy1fDnY3j3vZ3ro","7rdrmL4wsU8kKSyiAwx8ASejNnfrE1VHNEcmzD4SapTk","ALy35Mp98tVKZgUbcZiMhoagRryQNQGvrs3j8jnUnxKu","BaZaUbiWSkeo8sfwuHzWgX1L8TespvYXfkxhueokWHBL","Bf11fKKRbpQ89HEZYG24MHFvbfqGtrdz2uRsR36KkBAP","Bg8bZ191gZTqZSLQ2N5EWEtJEoQ54tSXU99u2xLPPi6m","DFRsedcvnjjJhXbhnDL1zGS2cJN8fpHqKGReCQHo12Uf","Dt1zt7TEX7eoVUo7G46PKhQKf8GfR1rSVzwM7TghFrpk","DWybquzPqeyd3zZoZTFu5ehViMsG8tpkHtC8toY9UGHw","ETrVsHnxk9Gsd9kq38Ac3XdYf5LfEjnoHRruyCRfjKqr","EzLRh3EcF8g22Bb9zGqcfCQ6BTHKTrKvULYBVK9mBYSL","FQHihsC3eNth69gJ3oTKwo14MFamJfsAHPGwtpXpJcNn","GfpwWHCsZTePGqjJ4YZ7wUSyntRdXGHAziMrcupbmZUJ","HbHVGdknKQZH8xPo1sSdb6DzxVMt6De4yfAtu9h5HjYe","uXXUsyseQ6mxZRF7fTRUkM3sJ8wFuTzcPZ1ucVSNALo","YggWDtd1QmwXGTAekCoPcxQ9oESiMwjBqPTUjdKNr2D","2wjw8vwMFEog6Mvp6552EoibAvt8ZGwMw85Z313eNVpk","39Wsub2UNsn1Jh4z4fM8Es3d23Fb8xhyF99fiXNWCGN3","4wbxLEcLfVYLQmrUyuW1z8ENkz7iVpDZVpqMwTnwLnQg","69V3HkbuJgZwts7LrrexprGAk2hUW31Nh4N98qXd25PS","8rWxSaxVmDGHJMWDXxUkr3nnGkNojeyKW7EU2usSXwKS","8uHPxbN9qjTHWJGNpHH7pAf4LgyawaHDuQkoEzcvPxHV","9An6tLMr3JS349Zq13XYrvN7F1295sjztdPzesxH4rqy","9ez5VwrUGSwpQxgBn7dYgye8eZQqBRb5gh61nw8w6sk5","9S9XktZR67rBxxGrgnwDkyAwasE8z28kKv5wAfcUdBjM","BkJaLZ24V8LXtiHFbHbEW2irmKHD8rS5v1RdNLMF9yZz","BWUZGrS4orCq7sQEF5Kn9wWVEU8CgG9xxs6tjj9WLKqh","CgMuZDRGJTyxgAMDCTUruNJTKLa8f2HLUkfbHfdmZezt","Co3UvQvuzeTGdY2PiLqwve54yWBe8ZXL1uZ447iQcruq","DmMQdoXvruhC9Us5B1Uo43Xho8DuGofabTVbwYzft3Mc","ENkiXJB9YN9aSmaG8dyq2AvUvHjLnJ2Wpez9V1T26UZ7","FdhQgjPScQDpqU8R4ZkWGWsfu27Fdxa1bjTmcTZ2KsdL","FsKGmRTLisSkTZmH5z5LDsjevzootZLyTTi2jPdSe8mA","GSP1gsQasu5UzNpEQ1SZYjjPkQTeQdzimBM9i4AR1Ump","ri9VUThCdmcL8W3uSNwfo54oJFRd54dgPyz2qWsJhYD","8Z98mNxU5K4TnW4Y2gJSHotTtGYKEYPiFuxQLxTTvVMc","wTvx8YNWW3mY3qP9HVm983eLJTe3dqtzYSe3NtEUWYF","FMnsbMPjACEFySV3xLWx2NJemW7X7FgwvonTZj6PFjTQ","JCT9RvXRmxVPcgBvtkVQ7ToLSHxr45rNUm2fBiYSQ5v8"]);
 const observation=devs.filter(d=>d.situacao==='acompanhado sem confirmar');
 record(devs,good,lancamentos);
 console.log(JSON.stringify({event:'paper',observation:observation.length,entries:prices().length,available:cash(),launchStatus:[...new Set(lancamentos.map(l=>devs.find(d=>d.carteira===l.carteira)?.situacao))]}));
 const counts=(k)=>devs.reduce((a,d)=>{const v=String(d[k]);if(/^[a-zA-Z_ -]{1,40}$/.test(v))a[v]=(a[v]||0)+1;return a},{});
 console.log(JSON.stringify({event:'sync',total:devs.length,approved:good.devs.length,extras:good.devs.filter(d=>!base.has(d.carteira)).length,A:good.devs.filter(d=>d.nivel==='A').length,validLaunches:good.lancamentos.length,statuses:counts('situacao'),tiers:counts('nivel'),launches:lancamentos.length,fields:Object.keys(p).filter(k=>/^[a-zA-Z_]{1,24}$/.test(k)),launchFields:Object.keys(p.lancamentos[0]||{}),dateType:typeof lancamentos[0]?.visto,contracts:devs.filter((d)=>!!d.contrato).length}));
 const rows=p.lancamentos.filter((l)=>observation.some(d=>d.carteira===l.carteira)).map((l)=>({
 ...pick(l,'carteira contrato nome nome_moeda visto lancada simbolo imagem preco_em'),market_cap:l.market_cap??null,liquidez:l.liquidez??null,preco:l.preco??null,volume_24h:l.volume_24h??null
 }));
 console.log(JSON.stringify({event:'pending_prices',count:rows.length,nullLiquidity:rows.filter((x)=>x.liquidez==null).length,prices:rows.filter((x)=>x.preco!=null).length,timeType:typeof rows[0]?.preco_em,imageHost:String(rows[0]?.imagem||'').split('/')[2]?.slice(0,60)}));
 pending=JSON.stringify({rows,observation,active:good.devs.map(d=>d.carteira),at:new Date().toISOString()});
 snapshot=JSON.stringify({ok:true,...good,observation,at:new Date().toISOString()});
 }catch(e){console.warn('lista_devs',e.message)}finally{running=false}
}
const READ_KEY=process.env.READ_KEY||'';
Bun.serve({port:Number(process.env.PORT||8080),fetch(req){
 const auth=Buffer.from(req.headers.get('Authorization')||''),key=Buffer.from('Bearer '+READ_KEY);
 if(!READ_KEY||auth.length!==key.length||!timingSafeEqual(auth,key))return new Response(null,{status:404});
 const path=new URL(req.url).pathname;
 const sale=path.match(/^\/paper\/sell\/([1-9A-HJ-NP-Za-km-z]{32,44})$/);
 if(req.method==='POST'&&sale){
 const r=db.run('UPDATE paper SET sold=?,proceeds=10*coalesce(units,1)*price/entry WHERE mint=? AND sold IS NULL AND last>=?',Date.now(),sale[1],Date.now()-180000);
 return Response.json({ok:Number(r.changes)===1},{status:r.changes?200:409});
 }
 if(req.method!=='GET'||!['/api/devs','/pending','/paper'].includes(path))return new Response(null,{status:404});
 if(path==='/paper')return Response.json({mode:'paper',rows:prices()},{headers:{'Cache-Control':'no-store'}});
 const body=new URL(req.url).pathname==='/pending'?pending:snapshot;
 return new Response(body||null,{status:snapshot?200:503,headers:{'Content-Type':'application/json','Cache-Control':'private, no-store'}});
}});
await refresh();setInterval(refresh,60000);