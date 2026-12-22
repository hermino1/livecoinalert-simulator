const seed=/\b(seed phrase|recovery phrase|private key|secret key|chave privada|frase semente)\b/i;
const famousDomains=new Set(['solana.com','phantom.app','apple.com','microsoft.com','google.com','openai.com','visa.com','mastercard.com']);
const words=s=>new Set(String(s||'').toLowerCase().replace(/[^a-z0-9\s]/g,' ').split(/\s+/).filter(x=>x.length>3));
export function similarity(a,b){const x=words(a),y=words(b),same=[...x].filter(v=>y.has(v)).length;return same/Math.max(1,new Set([...x,...y]).size)}
export function scoreSite({mint,url,title,text,html='',internalPages=0,utilityLevel=0,mobile=true,brokenLinks=0,known=[],xContractConfirmed=false}){
 const body=(text+' '+html).slice(0,250000),host=new URL(url).hostname.replace(/^www\./,'');
 if(seed.test(body))return {score:0,reason:'Site pede seed phrase ou chave privada',alert:'red'};
 const labeled=[...body.matchAll(/(?:contract|contrato|mint|\bca\b)\s*[:#-]?\s*([1-9A-HJ-NP-Za-km-z]{32,44})/gi)].map(x=>x[1]);
 if(labeled.length&&!labeled.includes(mint))return {score:0,reason:'Contrato do site é diferente do contrato da moeda',alert:'red'};
 if(famousDomains.has(host))return {score:0,reason:'Link usa o site oficial de uma marca conhecida',alert:'red'};
 if(known.some(x=>x.mint!==mint&&similarity(text,x.text)>.82))return {score:0,reason:'Conteúdo muito semelhante ao site de outra moeda',alert:'red'};
 const exact=body.includes(mint),contractConfirmed=exact||xContractConfirmed,single=internalPages===0,clear=text.length>500&&/(how|about|como|what|project|protocol|network|tool|app|game|explorer)/i.test(text);
 const utility=utilityLevel>=4?4:utilityLevel>=2?2:0,pages=Math.min(2,internalPages),explain=clear?2:text.length>220?1:0,contract=contractConfirmed?1:0,quality=mobile&&brokenLinks===0?1:0;
 let score=Math.min(10,utility+pages+explain+contract+quality);if(single&&utility===0)score=Math.min(3,score);
 if(!contractConfirmed)score=Math.min(6,score);
 const reason=!contractConfirmed?'Site não confirmado':utility===4?'Ação testada e resposta recebida':utility===2?'Interface carregou; ação completa não comprovada':single?'Página única sem utilidade comprovada':'Conteúdo próprio, mas utilidade não comprovada';
 return {score,reason,tag:!contractConfirmed?'Site não confirmado':null,alert:score<=3?'red':score<=6?'yellow':'none',points:{utility,pages,explanation:explain,contract,quality}};
}
