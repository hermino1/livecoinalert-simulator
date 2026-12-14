const {createHash} = require('node:crypto');

const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const tokenPrograms = new Map([
 ['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'SPL Token'],
 ['TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb', 'Token-2022'],
]);
const platformPrograms = new Map([
 ['6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P', {
  platform:'Pump.fun', methods:['create','create_v2'], mintIndex:0,
 }],
 ['LanMV9sAd7wArD4vJFi2qDdfnVhFxYSUg6eADduJ3uj', {
  platform:'Raydium LaunchLab', methods:['initialize','initialize_v2','initialize_with_token_2022'], mintIndex:6, creatorIndex:1,
 }],
 ['dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN', {
  platform:'Meteora DBC', methods:['initialize_virtual_pool_with_spl_token','initialize_virtual_pool_with_token2022',
   'initialize_virtual_pool_with_token2022_transfer_hook'], mintIndex:3, creatorIndex:2,
 }],
]);
for(const spec of platformPrograms.values()){
 spec.tags = new Set(spec.methods.map(name=>createHash('sha256').update('global:'+name).digest('hex').slice(0,16)));
}
function decode58(value){
 let number=0n;
 if(typeof value!=='string') return Buffer.alloc(0);
 for(const char of value){
  const digit=alphabet.indexOf(char);
  if(digit<0)return Buffer.alloc(0);
  number=number*58n+BigInt(digit);
 }
 const hex=number.toString(16);
 const bytes=number===0n?Buffer.alloc(0):Buffer.from(hex.padStart(hex.length+hex.length%2,'0'),'hex');
 return Buffer.concat([Buffer.alloc(value.match(/^1*/)[0].length),bytes]);
}
function pumpMetadata(data, accountKeys){
 let offset=8;
 const strings=[];
 for(let i=0;i<3;i++){
  if(offset+4>data.length)return {};
  const size=data.readUInt32LE(offset);
  offset+=4;
  if(size>data.length-offset)return {};
  strings.push(data.toString('utf8',offset,offset+size));
  offset+=size;
 }
 if(offset+32>data.length)return {name:strings[0]};
 // The declared Pump creator may be absent from the transaction account list.
 const creatorBytes=data.subarray(offset,offset+32);
 const creator=accountKeys.find(({pubkey,signer})=>signer&&decode58(pubkey).equals(creatorBytes))?.pubkey;
 return {name:strings[0],creator};
}
function identifyLaunches(tx,address,isTracked){
 const message=tx?.transaction?.message;
 if(!message||!tx.meta||tx.meta.err!==null||!Number.isFinite(tx.blockTime))return [];
 const keys=message.accountKeys??[];
 const signers=new Set(keys.filter(key=>key.signer).map(key=>key.pubkey));
 const instructions=[...message.instructions,...(tx.meta.innerInstructions??[]).flatMap(group=>group.instructions)];
 const launches=new Map();
 const names=new Map();
 const fundedMints=new Map();
 for(const ix of instructions){
  const info=ix.parsed?.info;
  if(ix.program==='system'&&['createAccount','createAccountWithSeed'].includes(ix.parsed?.type)){
   fundedMints.set(info.newAccount,info.source);
  }
  if(ix.programId==='TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'&&info?.mint&&typeof info.name==='string')names.set(info.mint,info.name);
 }
 for(const ix of instructions){
  const platform=tokenPrograms.get(ix.programId);
  const info=ix.parsed?.info;
  if(!platform||!['initializeMint','initializeMint2'].includes(ix.parsed?.type)||!info?.mint)continue;
  const authority=info.mintAuthority;
  const funder=fundedMints.get(info.mint);
  const creator=authority===funder&&signers.has(authority)?authority:null;
  launches.set(info.mint,{platform,creator,candidate:authority===address||funder===address,name:names.get(info.mint),priority:1});
 }
 for(const ix of instructions){
  const spec=platformPrograms.get(ix.programId);
  if(!spec)continue;
  const data=decode58(ix.data);
  if(!spec.tags.has(data.subarray(0,8).toString('hex')))continue;
  const mint=ix.accounts?.[spec.mintIndex];
  if(!mint)continue;
  const metadata=spec.platform==='Pump.fun'?pumpMetadata(data,keys):{creator:ix.accounts[spec.creatorIndex]};
  const creator=signers.has(metadata.creator)?metadata.creator:null;
  const participant=spec.platform==='Pump.fun'?ix.accounts[data[0]===24?7:5]:metadata.creator;
  const prior=launches.get(mint);
  launches.set(mint,{platform:spec.platform,creator,candidate:participant===address,
   name:metadata.name||prior?.name,priority:2});
 }
 return Array.from(launches,([mint,launch])=>({
  mint,...launch,at:tx.blockTime*1000,signature:tx.transaction.signatures[0],
 })).filter(launch=>launch.creator?isTracked(launch.creator):launch.candidate);
}
function creatorLaunchStore(db){
 db.exec(`CREATE TABLE IF NOT EXISTS creator_launches (
  mint TEXT PRIMARY KEY, name TEXT, creator TEXT, platform TEXT NOT NULL,
  signature TEXT NOT NULL, at INTEGER NOT NULL, priority INTEGER NOT NULL,
  market TEXT, checked_at INTEGER NOT NULL DEFAULT 0, test INTEGER NOT NULL DEFAULT 0
 )`);
 if(!db.prepare('PRAGMA table_info(creator_launches)').all().some(column=>column.name==='test')){
  db.exec('ALTER TABLE creator_launches ADD COLUMN test INTEGER NOT NULL DEFAULT 0');
 }
 const upsert=db.prepare(`INSERT INTO creator_launches(mint,name,creator,platform,signature,at,priority,test)
  VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(mint) DO UPDATE SET
  creator=CASE WHEN excluded.test<creator_launches.test OR excluded.priority>creator_launches.priority THEN excluded.creator ELSE coalesce(excluded.creator,creator_launches.creator) END,
  platform=excluded.platform, priority=excluded.priority, test=excluded.test,
  name=coalesce(excluded.name,creator_launches.name), at=min(excluded.at,creator_launches.at)
  WHERE excluded.test<creator_launches.test OR
   (excluded.test=creator_launches.test AND excluded.priority>=creator_launches.priority)`);
 const read=db.prepare('SELECT mint,name,creator,platform,signature,at,market,test FROM creator_launches ORDER BY test,at DESC,mint LIMIT 100');
 const pending=db.prepare('SELECT mint FROM creator_launches WHERE market IS NULL ORDER BY checked_at,at DESC LIMIT 30');
 const checked=db.prepare('UPDATE creator_launches SET market=?,name=coalesce(name,?),checked_at=? WHERE mint=?');
 const tracked=db.prepare('SELECT 1 FROM wallets WHERE address=? AND active=1');
 const find=db.prepare('SELECT mint,creator,test FROM creator_launches WHERE mint=?');
 function save(launch,test){
  upsert.run(launch.mint,launch.name||null,launch.creator,launch.platform,launch.signature,launch.at,launch.priority,test);
 }
 return {
  record(tx,address){
   if(!tracked.get(address))return;
   for(const launch of identifyLaunches(tx,address,creator=>Boolean(tracked.get(creator)))){
    save(launch,0);
   }
  },
  recordCreatorWatch(tx,address){
   for(const launch of identifyLaunches(tx,address,creator=>creator===address))save(launch,0);
  },
  async validate(readSignatures,readTransaction,samples){
   for(const sample of samples){
    const existing=find.get(sample.mint);
    if(existing)continue;
    const history=await readSignatures(sample.address,null,sample.before);
    const entry=history.find(item=>item.signature===sample.signature&&!item.err);
    if(!entry)throw Error('assinatura_de_teste_ausente');
    const tx=await readTransaction(entry.signature);
    if(tx.transaction.signatures[0]!==entry.signature)throw Error('assinatura_de_teste_divergente');
    const launch=identifyLaunches(tx,sample.address,creator=>creator===sample.address)
     .find(candidate=>candidate.mint===sample.mint);
    if(!launch||Boolean(launch.creator)!==sample.confirmed)throw Error('autoria_de_teste_divergente');
    save(launch,1);
    console.log(JSON.stringify({evento:'walker-validacao-lancamento',fonte:'helius_rpc',
     assinatura:entry.signature,mint:launch.mint,criador_confirmado:Boolean(launch.creator),teste:true}));
   }
  },
  read:()=>read.all(),
  async refresh(fetchPairs){
   const targets=pending.all().map(row=>row.mint);
   if(!targets.length)return;
   const {pairs,at}=await fetchPairs(targets);
   for(const mint of targets){
    const pair=pairs.find(pair=>pair.chainId==='solana'&&pair.baseToken?.address===mint&&pair.pairAddress&&
     Number(pair.priceUsd)>0&&Number(pair.liquidity?.usd)>0&&
     Number(pair.txns?.h24?.buys)>0&&Number(pair.txns?.h24?.sells)>0);
    checked.run(pair?.pairAddress??null,pair?.baseToken?.name??null,at,mint);
   }
  },
 };
}
module.exports={identifyLaunches,creatorLaunchStore};
