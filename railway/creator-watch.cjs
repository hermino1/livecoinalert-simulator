const requestedWatches=[];

function creatorWatchStore(db,launches,pageSize){
 db.exec(`CREATE TABLE IF NOT EXISTS creator_watches (
  address TEXT PRIMARY KEY, label TEXT NOT NULL, registered_at INTEGER NOT NULL,
  checked_at INTEGER, error TEXT, cursor TEXT, before_signature TEXT, head TEXT
 )`);
 const add=db.prepare('INSERT OR IGNORE INTO creator_watches(address,label,registered_at) VALUES(?,?,?)');
 for(const [label,address] of requestedWatches)add.run(address,label,Date.now());
 const read=db.prepare('SELECT address,label,checked_at,error FROM creator_watches ORDER BY rowid');
 const pending=db.prepare('SELECT * FROM creator_watches ORDER BY rowid');
 const progress=db.prepare(`UPDATE creator_watches SET checked_at=?, error=NULL, cursor=?,
  before_signature=?,head=? WHERE address=?`);
 const fail=db.prepare('UPDATE creator_watches SET error=? WHERE address=?');
 async function poll(watch,readSignatures,readTransaction){
  const {address,cursor,before_signature:before,head}=watch;
  try{
   const entries=await readSignatures(address,cursor,before);
   if(!Array.isArray(entries))throw Error('resposta_de_assinaturas_invalida');
   const first=entries[0]?.signature;
   const last=entries.at(-1)?.signature;
   if(last&&last===before)throw Error('pagina_sem_progresso');
   const relevant=cursor?entries:entries.filter(entry=>entry.blockTime==null||entry.blockTime*1000>=watch.registered_at);
   for(const entry of relevant){
    if(entry.err)continue;
    const tx=await readTransaction(entry.signature);
    if(tx.transaction.signatures[0]!==entry.signature)throw Error('assinatura_divergente');
    if(tx.blockTime*1000>=watch.registered_at)launches.recordCreatorWatch(tx,address);
   }
   const more=entries.length===pageSize&&entries.length===relevant.length;
   const nextHead=head??first??null;
   const checked=Date.now();
   progress.run(checked,more?cursor:nextHead??cursor,more?last:null,more?nextHead:null,address);
   if(!watch.checked_at)console.log(JSON.stringify({evento:'walker-criadora-helius-ativa',
    carteira:address,rotulo:watch.label,consultada_em:checked}));
  }catch(error){
   const reason=/^helius_|^pagina_|^transacao_|^assinatura_/.test(error.message)?error.message:'consulta_de_lancamentos_falhou';
   fail.run(reason,address);
  }
 }
 return {
  read:()=>read.all(),
  async scan(readSignatures,readTransaction){
   return Promise.all(pending.all().map(watch=>poll(watch,readSignatures,readTransaction)));
  },
 };
}
module.exports={creatorWatchStore};
