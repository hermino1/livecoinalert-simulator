import {lookup} from 'node:dns/promises';
import {isIP} from 'node:net';
const V='site-v4-funcao-comprovada-2026-12-22';
export {V as VERSION};
const unsafe=/\b(connect|wallet|sign|buy|sell|swap|mint|claim|download|install|login|password|seed|private key|carteira|comprar|vender|assinar)\b/i;
const promise=/\b(coming soon|launching soon|under development|in development|em breve|aguarde|not yet available|work in progress)\b/i;
const utilityWords=/\b(explorer|calculator|converter|simulator|generator|dashboard|game|tool|search|analy[sz]e|track|editor|app|protocol|play|ferramenta|jogo|calculadora|explorar)\b/i;
const genericBuy=/\b(meme|buy now|how to buy|tokenomics|join community|pump.fun|community token|comprar)\b/i;
const unrelated=new Set(['solana.com','phantom.app','apple.com','microsoft.com','google.com','openai.com','visa.com','mastercard.com','america.gov','tiff.no','youtube.com','youtu.be','axiom.trade']);
const normalize=s=>String(s||'').replace(/\s+/g,' ').trim();
const host=u=>new URL(u).hostname.toLowerCase().replace(/^www\./,'');
const short=s=>normalize(s).slice(0,180);
const words=s=>new Set(normalize(s).toLowerCase().replace(/[^a-z0-9 ]/g,' ').split(/\s+/).filter(x=>x.length>4));
function similarity(a,b){const x=words(a),y=words(b);return [...x].filter(v=>y.has(v)).length/Math.max(1,new Set([...x,...y]).size)}
function privateIP(ip){if(ip.includes(':'))return true;const a=ip.split('.').map(Number);return a[0]===0||a[0]===10||a[0]===127||a[0]>=224||a[0]===169&&a[1]===254||a[0]===172&&a[1]>=16&&a[1]<=31||a[0]===192&&a[1]===168||a[0]===100&&a[1]>=64&&a[1]<=127||a[0]===198&&[18,19].includes(a[1]);}
async function publicURL(url,cache){try{const u=new URL(url);if(!['http:','https:'].includes(u.protocol)||u.username||u.password||u.port&&!['80','443'].includes(u.port)||isIP(u.hostname)||!u.hostname.includes('.')||/\.(local|internal|localhost|lan|test|home)$/.test(u.hostname))return false; if(!cache.has(u.hostname))cache.set(u.hostname,lookup(u.hostname,{all:true,family:4}).then(r=>r.length>0&&r.every(x=>!privateIP(x.address))).catch(()=>false));return await cache.get(u.hostname)}catch{return false}}
function classify({row,info,proof,known,activeX}){const text=normalize(info.text),h=host(info.url),contract=info.text.includes(row.mint)||info.contractLinks.some(x=>x.includes(row.mint));const named=Boolean(normalize(row.name)&&!/^moeda não identificada$/i.test(row.name));const p={utility:proof?4:0,explanation:0,durability:0,contract:contract?1:0,x:activeX?1:0};const labeled=[...text.matchAll(/(?:contract|contrato|mint|\bca\b)\s*[:#-]?\s*([1-9A-HJ-NP-Za-km-z]{32,44})/gi)].map(x=>x[1]);const clone=unrelated.has(h)||h.endsWith('.gov')||known.some(k=>k.mint!==row.mint&&text.length>250&&k.text?.length>250&&similarity(text,k.text)>.88);const dangerous=/(enter|submit|provide|paste|digite|informe|cole)\s+(?:your|sua|seu)?\s*(?:seed phrase|recovery phrase|private key|chave privada)/i.test(text);
 const description=info.paragraphs.find(s=>s.length>=45&&utilityWords.test(s)&&!promise.test(s)&&!genericBuy.test(s));if(description)p.explanation=1;if(description&&/\b(by|using|with|via|through|para|usando|com|permite)\b/i.test(description)&&description.length>=90&&!clone)p.explanation=2;
 const docs=info.evidence.filter(s=>/\b(documentation|whitepaper|docs|api reference|technical|developer guide|documentação)\b/i.test(s));const delivery=info.evidence.filter(s=>/\b(github|changelog|release notes|team|contributors|updates|releases|equipe)\b/i.test(s));p.durability=Number(docs.length>0)+Number(delivery.length>0);
 let score=Object.values(p).reduce((a,b)=>a+b,0),tag=contract?'Site confirmado':'Site não confirmado';let reason=proof||description&&'Utilidade declarada: '+short(description)||'Nenhuma utilidade funcional comprovada';
 if(dangerous||labeled.length&&!labeled.includes(row.mint))return {score:0,reason:dangerous?'Pede credencial privada':'Contrato diferente',points:p,tag,alert:'red',test:reason};
 if(clone){score=Math.min(score,2);reason='Site de terceiro ou conteúdo duplicado; '+reason;return {score,reason,points:p,tag,alert:'red',test:reason}}
 if(!proof&&promise.test(text)){score=Math.min(score,5);reason='Promessa ou em breve; sem função testada';}
 else if(!proof&&genericBuy.test(text)&&!description){score=Math.min(score,3);reason='Página de meme/compra sem função comprovada';}
 else if(!proof&&description){return {score:null,reason:'Utilidade alegada, não foi possível testar com segurança',points:p,tag,alert:null,test:reason}}
 else if(!proof){score=Math.min(score,3);reason='Conteúdo estático; nenhuma função testada'}
 if(!named||!contract)score=Math.min(score,6);return {score,reason,points:p,tag,alert:null,test:reason};
}
export {classify};
async function visible(page){return page.evaluate(()=>{
 const attrs=[...document.querySelectorAll('[title],[aria-label],[data-clipboard-text]')].flatMap(x=>[x.getAttribute('title'),x.getAttribute('aria-label'),x.getAttribute('data-clipboard-text')]).filter(Boolean);
 return {url:location.href,title:document.title,text:(document.body?.innerText||'')+' '+attrs.join(' '),paragraphs:[...document.querySelectorAll('p,main h2,main h3')].map(x=>x.innerText).filter(Boolean).slice(0,80),links:[...document.querySelectorAll('a[href]')].map(a=>({text:(a.innerText||a.getAttribute('aria-label')||'').trim(),url:a.href})).slice(0,200),contractLinks:[...document.querySelectorAll('a[href]')].map(a=>a.href).filter(u=>/solscan\.io\/token\/|dexscreener\.com\/solana\/|pump\.fun\/coin\//i.test(u)),evidence:[]};
});}
async function resultLines(page){return page.evaluate(()=>[...document.querySelectorAll('output,[role=status],[aria-live],main p,main td,main dd,main div.result, main section.result')].filter(e=>e.getClientRects().length&&e.innerText?.trim().length>2).map(e=>e.innerText.trim()).slice(0,120));}
async function testResult(page){
 const fields=page.locator('input:not([type=password]):not([type=file]):not([type=hidden]),textarea');
 for(let i=0;i<Math.min(await fields.count(),4);i++){
  const f=fields.nth(i),label=await f.evaluate(x=>[x.placeholder,x.getAttribute('aria-label'),x.name,x.type].filter(Boolean).join(' '));
  if(unsafe.test(label)||!/search|query|calculate|convert|address|token|number|amount|buscar|calcular/i.test(label)||!await f.isVisible())continue;
  const value=/number|amount|calculate|convert|calcular/i.test(label)?'17':'shizukusi';
  try{
   const beforeUrl=page.url(),before=new Set(await resultLines(page));await f.fill(value,{timeout:1000});
   const form=f.locator('xpath=ancestor::form[1]'),scope=(await form.count())?form:page,b=scope.locator('button').filter({hasText:/^(search|calculate|convert|analyze|lookup|check|buscar|calcular|converter)$/i}).first();
   if(await b.count()&&await b.isVisible())await b.click({timeout:1000});else await f.press('Enter',{timeout:1000});
   await page.waitForTimeout(900);const after=(await resultLines(page)).filter(t=>!before.has(t)&&t!==value),body=normalize(await page.locator('body').innerText());
   const result=after.find(t=>t.length>=12&&/result|balance|price|output|converted|total|transaction|resultado|saldo|preço|market cap|latest/i.test(t)&&/\d/.test(t)&&!/(loading|error|not found|connect wallet|failed|invalid)/i.test(t));
   if(result||(page.url()!==beforeUrl&&body.toLowerCase().includes(value)))return 'Busca executada e resultado recebido: '+short(result||body.match(new RegExp('.{0,60}'+value+'.{0,90}','i'))?.[0]||value);
  }catch{}
 }
 const tx=page.locator('a[href*="/explorer/tx/"]').first();
 if(await tx.count()&&await tx.isVisible())try{await tx.click({timeout:1000});await page.waitForTimeout(700);const body=normalize(await page.locator('body').innerText());if(/finalized|validator vote|result|signature|slot/i.test(body))return 'Explorer: transação aberta e resultado confirmado';}catch{}
 const start=page.getByRole('button',{name:/^(play game|start game|jogar|iniciar jogo)$/i}).first();
 if(await start.count()&&await start.isVisible())try{await start.click({timeout:900});await page.waitForTimeout(400);const getScore=async()=>normalize(await page.locator('body').innerText()).match(/(?:score|pontos|pontuação)\s*[:]?\s*(\d+)/i)?.[1],before=await getScore(),canvas=page.locator('canvas').first();if(before!=null&&await canvas.count()&&await canvas.isVisible()){await canvas.click({timeout:800});await page.keyboard.press('ArrowRight');await page.keyboard.press('Space');await page.waitForTimeout(500);const after=await getScore();if(after!=null&&before!==after)return 'Jogo: ação alterou pontuação de '+before+' para '+after;}}catch{}
 return null;
}
export async function auditV3(browser,row,known=[]){const cache=new Map();if(!await publicURL(row.site,cache))throw Error('site URL não pública ou DNS indisponível');const context=await browser.newContext({acceptDownloads:false,permissions:[],serviceWorkers:'block',viewport:{width:390,height:844}});let requests=0;await context.route('**/*',async route=>{try{const req=route.request();if(++requests>100||!['GET','HEAD'].includes(req.method())||['media','font','image'].includes(req.resourceType())||!await publicURL(req.url(),cache))return await route.abort();await route.continue()}catch{try{await route.abort()}catch{}}});const page=await context.newPage();page.setDefaultTimeout(1700);let timer;try{return await Promise.race([(async()=>{await page.goto(row.site,{waitUntil:'domcontentloaded',timeout:8000});await page.waitForTimeout(700);const info=await visible(page);if(normalize(info.text).length<40||/upstream connect error|reset before headers|access denied|verify you are human|just a moment/i.test(info.text.slice(0,300)))throw Error('site indisponível');const proof=await testResult(page);const links=info.links.filter(x=>/^(docs|documentation|whitepaper|github|changelog|release notes|team|about|documentação|equipe)$/i.test(x.text));for(const l of links.slice(0,2)){try{if(!await publicURL(l.url,cache))continue;await page.goto(l.url,{waitUntil:'domcontentloaded',timeout:2500});const p=await visible(page);if(normalize(p.text).length>180&&!/404|not found|coming soon|access denied/i.test(p.text.slice(0,250)))info.evidence.push(l.text+' '+p.title)}catch{}}let activeX=false;const x=info.links.find(l=>{try{return /^(x\.com|twitter\.com)$/.test(host(l.url))&&!/\/intent\/|\/share\b/.test(l.url)}catch{return false}});if(x){try{await page.goto(x.url,{waitUntil:'domcontentloaded',timeout:2500});const dates=await page.locator('article time[datetime]').evaluateAll(a=>a.map(t=>t.getAttribute('datetime')));activeX=dates.some(d=>Date.parse(d)>Date.now()-30*86400000&&Date.parse(d)<=Date.now())}catch{}}return {...classify({row,info,proof,known,activeX}),snapshot:info.text.slice(0,12000),checkedAt:Date.now()}})(),new Promise((_,rej)=>{timer=setTimeout(()=>rej(Error('tempo de teste excedido')),15000)})]);}finally{clearTimeout(timer);await context.close().catch(()=>{})}}
