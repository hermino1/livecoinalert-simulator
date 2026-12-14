const guestUsdc = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const guestRawAmount = value => typeof value==='string' && /^[1-9]\d{0,19}$/.test(value);

async function guestMarketData(url, options) {
 const response = await fetch(url,{...options,signal:AbortSignal.timeout(5000),redirect:'error'});
 if (!response.ok) throw Error('Cotação indisponível.');
 return response.json();
}

async function guestSwapQuote(env,inputMint,outputMint,amount) {
 const url = new URL('https://api.jup.ag/swap/v2/order');
 url.search = new URLSearchParams({inputMint,outputMint,amount});
 const headers = env.JUPITER_API_KEY ? {'x-api-key':env.JUPITER_API_KEY} : {};
 const quote = await guestMarketData(url.href,{headers});
 if (quote.inputMint!==inputMint || quote.outputMint!==outputMint ||
     quote.inAmount!==amount || !quote.routePlan?.length || !guestRawAmount(quote.outAmount)) {
  throw Error('Sem rota de cotação válida.');
 }
 return quote.outAmount;
}

let guestSignals = [];
let guestSignalExpires = 0;

async function readGuestSignals(env) {
 if (Date.now()<guestSignalExpires) return guestSignals;
 const url = new URL('/trades/pump-buy-signals',env.WALKER_RAILWAY_ORIGIN);
 const response = await fetch(url.href,{
  headers:{Authorization:'Bearer '+env.WALKER_BRIDGE_TOKEN,'Content-Type':'application/json'},
  signal:AbortSignal.timeout(5000),redirect:'manual',
 });
 if (!response.ok) throw Error('Serviço de sinais retornou HTTP '+response.status+'.');
 const data = await response.json();
 if (!Array.isArray(data?.signals)) throw Error('Resposta inválida do serviço de sinais.');
 const now = Date.now();
 guestSignals = data.signals.filter(signal=>
  validResearchAddress(signal?.mint) && validResearchAddress(signal?.pair) &&
  Number.isFinite(signal.expiresAt) && signal.expiresAt>now
 ).map(({mint,pair,expiresAt})=>({mint,pair,expiresAt}));
 guestSignalExpires = Date.now()+3500;
 return guestSignals;
}

async function serveGuestSimulator(request,env,url) {
 const path = url.pathname.split('/').at(-1);
 if (path==='radar') return serveHomePumpWatch(request,env);
 if (path==='sinais' && request.method==='GET') {
  try { return researchResponse({signals:await readGuestSignals(env)}); }
  catch (error) {
   console.warn('Falha ao carregar sinais do simulador visitante',error.name,error.message);
   return researchResponse({erro:'Sinais do radar indisponíveis.'},503);
  }
 }
 if (path!=='cotacao' || request.method!=='POST') return researchResponse({erro:'Método não permitido.'},405);
 if (request.headers.get('Origin')!==url.origin) return researchResponse({erro:'Origem não autorizada.'},403);
 const order = await request.json().catch(()=>null);
 if (!validResearchAddress(order?.mint) || order.mint===guestUsdc) return researchResponse({erro:'Moeda inválida.'},422);
 const {mint} = order;
 try {
  if (order.action==='sell' && guestRawAmount(order.units)) {
   const gross = await guestSwapQuote(env,mint,guestUsdc,order.units);
   return researchResponse({marketValueUsd:Number(gross)/1_000_000});
  }
  if (order.action!=='buy' || !Number.isInteger(order.cents) || order.cents<100 || order.cents>100_000_000) {
   return researchResponse({erro:'Selecione um valor válido a partir de US$ 1.'},422);
  }
  const signal = (await readGuestSignals(env)).find(item=>item.mint===mint && item.expiresAt>Date.now());
  if (!signal) return researchResponse({erro:'O sinal do radar venceu. Aguarde uma nova análise.'},409);
  const [market,supply] = await Promise.all([
   guestMarketData('https://api.dexscreener.com/latest/dex/pairs/solana/'+signal.pair),
   guestMarketData('https://api.mainnet.solana.com',{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({
     jsonrpc:'2.0',id:1,method:'getTokenSupply',params:[mint,{commitment:'finalized'}],
    }),
   }),
  ]);
  const pair = market.pairs?.find(item=>item.dexId==='pumpswap' && item.pairAddress===signal.pair && item.baseToken?.address===mint);
  const reference = Number(pair?.priceUsd);
  const liquidity = Number(pair?.liquidity?.usd);
  const decimals = supply.result?.value?.decimals;
  if (!(reference>0 && Number.isFinite(reference) && liquidity>=10_000 && Number.isInteger(decimals) && decimals>=0 && decimals<=20)) {
   return researchResponse({erro:'Preço ou liquidez insuficiente para confirmar a compra.'},409);
  }
  const units = await guestSwapQuote(env,guestUsdc,mint,String(order.cents*10_000));
  const price = order.cents/100/(Number(units)/10**decimals);
  if (!Number.isFinite(price) || Math.abs(price/reference-1)>0.05) {
   return researchResponse({erro:'A cotação de compra ficou fora da faixa aceita para esse valor.'},409);
  }
  const sellQuote = Number(await guestSwapQuote(env,mint,guestUsdc,units))/1_000_000;
  if (sellQuote<order.cents/100*0.90) return researchResponse({erro:'A cotação de saída ficou abaixo do limite para esse valor.'},409);
  if (signal.expiresAt<=Date.now()) return researchResponse({erro:'O sinal do radar venceu durante a cotação.'},409);
  return researchResponse({units,price,marketValueUsd:sellQuote});
 } catch {
  return researchResponse({erro:'Não foi possível validar as cotações de compra e venda.'},409);
 }
}
