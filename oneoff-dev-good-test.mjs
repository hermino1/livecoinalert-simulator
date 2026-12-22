import {chromium} from 'playwright';
import {auditSimple,auditV3} from './scorer-v3.mjs';

const MOS='https://madeonsol.com/api/v1',DEX='https://api.dexscreener.com';
const LIMIT=100; let calls=0;
const coins=[
 {group:'boa',expected:'Solana Classic',mint:'9Dhqtqn6CbMobNBcEZVDD6MUNJjsxdx4RNrtKWAUSoLC'},
 {group:'boa',expected:'Pilly',mint:'5b5prUum7FHfEhbsAkv2Y5SLxNu8xsg9p6PNhJ2kpump'},
 {group:'boa',expected:'ZOGE',mint:'61ZExsqwkQdbSBDjkPYya4UFHGvCtDCTAzz34iYuf4A4'},
 {group:'ruim',expected:'Solana Cash',mint:'7Ss8wpsgMk9963sgtdRsSUfV4KorpNsR4g3rxkbnpump'},
 {group:'ruim',expected:'USERZERO',mint:'5zqj7o6umSxDA5DK9UZGed66W63hgtwMEVGNM8Ykpump'},
 {group:'ruim',expected:'Santa Grinch',mint:'49sSnc4B2HmctxLyo4jtZApEgXiwYYAeDwXYjhK4pump'},
 {group:'ruim',expected:'Assthropic',mint:'27nLfGABFMut3wPXQqJoBcqRRvaP2jqzorWfuZxzpump'}
];
const valid=s=>typeof s==='string'&&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s);
const walletKeys=['creator_wallet','deployer_wallet','creator','deployer','wallet_address','creator_address','deployer_address','launch_creator','deployer_wallet_address','wallet'];
const deep=(o,names)=>{if(!o||typeof o!=='object')return null;for(const [k,v] of Object.entries(o))if(names.includes(k.toLowerCase())&&valid(v))return v;for(const v of Object.values(o)){const x=deep(v,names);if(x)return x}return null};
async function made(path){if(++calls>LIMIT)throw Error('limite de 100 consultas atingido');const r=await fetch(MOS+path,{headers:{Authorization:'Bearer '+process.env.MADEONSOL_API_KEY},redirect:'error',signal:AbortSignal.timeout(15000)});if(!r.ok)throw Error('MadeOnSol HTTP '+r.status+' em '+path);return r.json()}
async function meta(mint){let last=null,data=null;for(const p of ['/tokens/'+mint,'/token/'+mint,'/deployer-hunter/token/'+mint,'/tokens/'+mint+'/creator'])try{data=await made(p);const wallet=deep(data,walletKeys);if(wallet)return {wallet,data}}catch(e){last=e;if(!/HTTP 404/.test(e.message))throw e}if(data)return {wallet:null,data};throw last||Error('metadados ausentes')}
const locked=e=>e?.is_lock===true||e?.locked===true||/\b(lock|locked|locker|vesting|token lock)\b/i.test(String(e?.destination_type||e?.destination_label||e?.reason||''));
async function auditDev(mint){const m=await meta(mint);if(!m.wallet)throw Error('carteira do dev ausente');let all=[],cursor=null,covered=false;
 for(let i=0;i<8;i++){const q='/deployer-hunter/'+m.wallet+'/activity?limit=100&types=launch,dev_buy,dev_sell,dev_token_transfer_out,dev_token_transfer_in,creator_transferred'+(cursor?'&cursor='+encodeURIComponent(cursor):'');const d=await made(q);const page=Array.isArray(d.events)?d.events:[];all.push(...page);const relevant=all.filter(e=>e.mint===mint),launch=relevant.find(e=>e.type==='launch'),la=Date.parse(launch?.at),oldest=Math.min(...page.map(e=>Date.parse(e.at)).filter(Number.isFinite));if(Number.isFinite(la)&&Number.isFinite(oldest)&&oldest<=la){covered=true;break}if(d.pagination?.has_more!==true){covered=true;break}const next=d.pagination?.next_cursor;if(!next||next===cursor)break;cursor=next}
 all=[...new Map(all.map((e,i)=>[e.id||i,e])).values()].filter(e=>e.mint===mint&&(!e.actor_wallet||e.actor_wallet===m.wallet));
 const launch=all.find(e=>e.type==='launch'),launchAt=Date.parse(launch?.at);if(!Number.isFinite(launchAt))throw Error('hora de lançamento ausente');
 const buys=all.filter(e=>e.type==='dev_buy'&&e.own_token!==false),bought=Math.max(Number(launch?.dev_buy_tokens||0),buys.reduce((a,e)=>a+Number(e.tokens||0),0));
 if(!(bought>0))throw Error('compra inicial ausente');
 const outEvents=all.filter(e=>(e.type==='dev_sell'||e.type==='dev_token_transfer_out'&&!locked(e))&&e.own_token!==false);
 const sum=ms=>outEvents.filter(e=>{const t=Date.parse(e.at);return Number.isFinite(t)&&t<=launchAt+ms}).reduce((a,e)=>a+Number(e.tokens||0),0);
 const out1m=sum(60000),out1h=sum(3600000),outToday=outEvents.reduce((a,e)=>a+Number(e.tokens||0),0);
 return {wallet:m.wallet,launchAt:new Date(launchAt).toISOString(),bought,out1m,out1h,outToday,pct1m:100*out1m/bought,pct1h:100*out1h/bought,pctToday:100*outToday/bought,covered,events:all.length};
}
async function dex(mint){const r=await fetch(DEX+'/tokens/v1/solana/'+mint,{signal:AbortSignal.timeout(12000)});if(!r.ok)throw Error('Dex HTTP '+r.status);const rows=await r.json();const pairs=rows.filter(p=>p.baseToken?.address===mint).sort((a,b)=>(b.liquidity?.usd||0)-(a.liquidity?.usd||0));return pairs[0]||null}
async function score(pair,mint,name){const site=pair?.info?.websites?.[0]?.url;if(!site)return {score:null,reason:'sem site',site:null};const row={mint,name,site};let browser;try{let x=await auditSimple(row,[]);if(!x){browser=await chromium.launch({headless:true,args:['--disable-dev-shm-usage','--single-process']});x=await auditV3(browser,row,[])}return {score:x.score,reason:x.reason,site}}catch(e){return {score:null,reason:'sem nota: '+e.message,site}}finally{await browser?.close().catch(()=>{})}}
const results=[];
for(const coin of coins){const before=calls;let pair=null,dev=null,site={score:null,reason:'sem dado',site:null},error=[];
 try{pair=await dex(coin.mint)}catch(e){error.push(e.message)}
 const name=pair?.baseToken?.name||coin.expected,contractConfirmed=pair?.baseToken?.address===coin.mint;
 try{dev=await auditDev(coin.mint)}catch(e){error.push(e.message)}
 try{site=await score(pair,coin.mint,name)}catch(e){error.push(e.message)}
 const liq=pair?.liquidity?.usd??null,buys=pair?.txns?.m5?.buys??null,sells=pair?.txns?.m5?.sells??null;
 const blockers=[];if(!(liq>=10000))blockers.push('liquidez');if(!(buys>0&&sells>0))blockers.push('negociação 5 min');if(!(site.score>=6))blockers.push('nota do site');if(!dev)blockers.push('dev sem dado');else if(dev.pctToday>=50)blockers.push('dev saiu 50% ou mais');blockers.push('luz completa não comprovada no teste isolado');
 results.push({...coin,name,contractConfirmed,liquidity:liq,buys5m:buys,sells5m:sells,dev,site,calls:calls-before,filter:{passed:blockers.length===0,blockers},error});
}
console.log('TESTE_DEV_BOM_RESULT '+JSON.stringify({calls,limit:LIMIT,finishedAt:new Date().toISOString(),results}));
