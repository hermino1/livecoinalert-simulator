export default {
 async fetch(request,env){
  const url=new URL(request.url);
  if(url.pathname.startsWith('/api/walker/visita/')) return serveGuestSimulator(request,env,url);
  if(url.pathname==='/api/walker/configuracao-alerta-entrada') return serveEntryAlertSettings(request,env,url);
  if(url.pathname==='/api/walker/pesquisa-diamante') return serveDiamondResearch(request,env);
  if(url.pathname==='/api/walker/varreduras') return serveResearchScans(request,env,url);
  if(url.pathname==='/api/walker/pump-observacao') {
   if(!request.headers.get('oai-authenticated-user-id'))return researchResponse({erro:'Entre no simulador.'},401);
   return serveHomePumpWatch(request,env);
  }
  if(url.pathname==='/api/walker/carteira-do-dev') return serveDevWallet(request,url);
  if(url.pathname==='/api/walker/dev-da-moeda') return serveDevToken(request,url);
  const routes={
   '/api/diamantes/sim-piloto/carteiras':{path:'/wallets',methods:['GET','POST','PATCH']},
   '/api/sniper/sim':{path:'/trades',methods:['GET']},
   '/api/walker/resultados':{path:'/trades/manual-results',methods:['GET']},
   '/api/walker/historico-entradas':{path:'/trades/entry-history',methods:['GET']},
   '/api/walker/alertas-entrada':{path:'/trades/entry-alerts',methods:['GET']},
   '/api/walker/automatico-simulado':{path:'/trades/paper-automatic',methods:['GET','POST'],ownerOnly:true},
   '/api/walker/sinais-de-compra':{path:'/trades/pump-buy-signals',methods:['GET']},
   '/api/walker/posicoes/comprar':{path:'/trades/manual-buy',methods:['POST']},
   '/api/walker/posicoes/encerrar':{path:'/trades/close',methods:['POST']},
   '/api/walker/reservas/encerrar':{path:'/trades/reserve/close',methods:['POST']},
   '/api/walker/lancamentos':{path:'/creator-launches',methods:['GET']},
   '/api/walker/pump-bubblemaps':{path:'/pump-bubblemaps',methods:['GET']},
   '/api/walker/status':{path:'/status',methods:['GET']},
  };
  const route=routes[url.pathname];
  if(!route) return env.ASSETS.fetch(request);
  const fail=(message,status)=>Response.json({erro:message},{status,headers:{'Cache-Control':'no-store'}});
  if(!request.headers.get('oai-authenticated-user-id'))return fail('Entre no simulador.',401);
  if(route.ownerOnly){
   const owner=env.WALKER_PAPER_OWNER_EMAIL?.trim().toLowerCase();
   const email=request.headers.get('oai-authenticated-user-email')?.trim().toLowerCase();
   if(!owner||email!==owner)return fail('Só o titular pode configurar o automático do simulador.',403);
  }
  if(!route.methods.includes(request.method))return fail('Método não permitido.',405);
  if(request.method!=='GET'&&request.headers.get('Origin')!==url.origin)return fail('Origem não autorizada.',403);
  if(!env.WALKER_RAILWAY_ORIGIN)return fail('Endereço do servidor do simulador não configurado.',503);
  if(!env.WALKER_BRIDGE_TOKEN)return fail('Credencial da ponte local não configurada.',503);
  try{
   const upstreamUrl=new URL(route.path,env.WALKER_RAILWAY_ORIGIN);
   const cursor=url.searchParams.get('cursor');
   if ((route.path==='/trades/manual-results'||route.path==='/trades/entry-history')&&cursor!==null) upstreamUrl.searchParams.set('cursor',cursor);
   if(route.path==='/pump-bubblemaps') upstreamUrl.searchParams.set('mints',url.searchParams.get('mints')??'');
   if(route.path==='/trades/entry-alerts') upstreamUrl.searchParams.set('mints',url.searchParams.get('mints')??'');
   const upstream=await fetch(upstreamUrl.href,{
    method:request.method,headers:{Authorization:'Bearer '+env.WALKER_BRIDGE_TOKEN,'Content-Type':'application/json'},
    ...(request.method==='GET'?{}:{body:await request.text()}),redirect:'manual',
   });
   const headers={'Content-Type':'application/json','Cache-Control':'no-store'};
   if(url.pathname==='/api/walker/lancamentos'&&upstream.ok){
    const data=await upstream.json();
    const launches=data.launches.filter(launch=>!launch.test);
    return Response.json({...data,launches},{headers});
   }
   return new Response(upstream.body,{status:upstream.status,headers});
  }catch(error){
   console.error('Falha na ponte Walker',error.name,error.message);
   return fail('Conexão com o servidor do simulador indisponível.',503);
  }
 },
};
