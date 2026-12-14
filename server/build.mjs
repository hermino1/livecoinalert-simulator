import {readFileSync,readdirSync,mkdirSync,writeFileSync} from 'node:fs';
const mime={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.mjs':'application/javascript; charset=utf-8','.png':'image/png','.webmanifest':'application/manifest+json'};
const assets=Object.fromEntries(readdirSync('dist',{withFileTypes:true}).filter(x=>x.isFile()).map(({name})=>{
 const extension=name.slice(name.lastIndexOf('.'));
 const binary=extension==='.png';
 return ['/'+name,{type:mime[extension],binary,body:readFileSync('dist/'+name,binary?'base64':'utf8')}];
}));
mkdirSync('build',{recursive:true});
const prefix='const assets='+JSON.stringify(assets)+';\n';
const serve=`function serve(url,request) {
 const pageRoutes={'/':'/index.html','/simulador':'/walker-saldo.html','/simulador/':'/walker-saldo.html',
  '/devs-diamante':'/devs-diamante.html','/devs-diamante/':'/devs-diamante.html',
  '/carteiras-de-dev':'/walker-carteiras.html','/carteiras-de-dev/':'/walker-carteiras.html',
  '/alerta-de-lancamento':'/alerta-de-lancamento.html','/alerta-de-lancamento/':'/alerta-de-lancamento.html',
  '/inteligencia':'/inteligencia.html','/inteligencia/':'/inteligencia.html',
  '/historico':'/historico.html','/historico/':'/historico.html',
  '/historico-entradas':'/walker-historico-entradas.html','/historico-entradas/':'/walker-historico-entradas.html',
  '/resultados':'/walker-resultados.html','/resultados/':'/walker-resultados.html',
  '/carteira-do-dev':'/carteira-do-dev.html','/carteira-do-dev/':'/carteira-do-dev.html',
  '/moedas':'/walker-moedas.html','/moedas/':'/walker-moedas.html'};
 const path=pageRoutes[url.pathname]??url.pathname;
 const item=assets[path];
 if(!item)return new Response(null,{status:404});
 const body=request.method==='HEAD'?null:item.binary?Uint8Array.from(atob(item.body),c=>c.charCodeAt(0)):item.body;
 const policy="default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";
 const marketConnection="; connect-src 'self' https://api.dexscreener.com";
 const marketImages="; img-src 'self' https://cdn.dexscreener.com https://dd.dexscreener.com";
 const marketPolicy=marketConnection+marketImages;
 const pagePolicy=path==='/walker-moedas.html' ? policy+marketPolicy+" https://images.pump.fun; frame-src https://dexscreener.com" :
  ['/index.html','/walker-saldo.html'].includes(path) ? policy+marketConnection+marketImages+" https://images.pump.fun" :
  path==='/walker-resultados.html' ? policy+marketPolicy+" https://images.pump.fun" :
  path==='/walker-historico-entradas.html' ? policy+marketConnection :
  path==='/inteligencia.html' ? policy+"; connect-src 'self' https://pumpdata.fun https://api.dexscreener.com" : policy;
 return new Response(body,{headers:{'Content-Type':item.type,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',
 'Content-Security-Policy':pagePolicy}});
}\n`;
const research=readFileSync('server/diamond-research.mjs','utf8');
const devMarkets=readFileSync('server/dev-markets.mjs','utf8');
const devWallet=readFileSync('server/carteira-do-dev.mjs','utf8');
const entryAlertSettings=readFileSync('server/entry-alert-settings.mjs','utf8');
const guestSimulator=readFileSync('server/walker-guest.mjs','utf8');
writeFileSync('build/worker.mjs',prefix+serve+research+'\n'+devMarkets+'\n'+devWallet+'\n'+entryAlertSettings+'\n'+guestSimulator+'\n'+readFileSync('server/worker.mjs','utf8').replace('env.ASSETS.fetch(request)','serve(url,request)'));
