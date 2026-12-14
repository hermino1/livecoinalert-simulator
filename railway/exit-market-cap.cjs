'use strict';

const tokenPrograms = new Set([
 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
]);
const supplyChange = new Map([
 ['mintTo', 1n], ['mintToChecked', 1n], ['burn', -1n], ['burnChecked', -1n],
 ['permissionedBurn', -1n], ['permissionedBurnChecked', -1n],
]);

function transactionSupplyChange(tx, mint) {
 if (tx.meta?.err !== null || !Array.isArray(tx.transaction?.message?.instructions)) {
  throw Error('historico_de_oferta_incompleto');
 }
 let net = 0n;
 const inner = tx.meta.innerInstructions ?? [];
 for (const instruction of [...tx.transaction.message.instructions, ...inner.flatMap(group => group.instructions)]) {
  if (!tokenPrograms.has(instruction.programId)) continue;
  const { type, info } = instruction.parsed ?? {};
  if (info?.mint !== mint || !supplyChange.has(type)) continue;
  const amount = info.amount ?? info.tokenAmount?.amount;
  if (typeof amount !== 'string' || !/^\d+$/.test(amount)) throw Error('quantidade_de_tokens_invalida');
  net += supplyChange.get(type) * BigInt(amount);
 }
 return net;
}

async function totalSupplyAtExit(rpc, mint, exitAt) {
 const snapshot = await rpc('getTokenSupply', [mint, { commitment: 'finalized' }]);
 const slot = snapshot?.context?.slot;
 const {amount,decimals} = snapshot?.value ?? {};
 if (!Number.isSafeInteger(slot) || typeof amount !== 'string' || !/^\d+$/.test(amount) ||
     !Number.isInteger(decimals) || decimals < 0 || decimals > 255) throw Error('oferta_indisponivel');
 const closedSecond = Math.floor(exitAt / 1000);
 const snapshotTime = await rpc('getBlockTime', [slot]);
 if (!Number.isInteger(snapshotTime) || snapshotTime <= closedSecond) throw Error('aguardando_slot_finalizado');

 let raw = BigInt(amount);
 const seen = new Set();
 let paginationToken;
 for (let page = 0; page < 40; page++) {
  const history = await rpc('getTransactionsForAddress', [mint, {
   commitment: 'finalized', transactionDetails: 'full', encoding: 'jsonParsed', maxSupportedTransactionVersion: 1,
   limit: 150, sortOrder: 'desc', filters: { slot: { lte: slot }, blockTime: { gt: closedSecond }, status: 'succeeded' },
   ...(paginationToken ? {paginationToken} : {}),
  }]);
  if (!Array.isArray(history?.data)) throw Error('historico_de_oferta_indisponivel');
  for (const tx of history.data) {
   const signature = tx.transaction?.signatures?.[0];
   if (!signature || !Number.isSafeInteger(tx.slot) || tx.slot > slot || !Number.isInteger(tx.blockTime) ||
       tx.blockTime <= closedSecond) throw Error('historico_fora_da_janela');
   if (seen.has(signature)) continue;
   seen.add(signature);
   raw -= transactionSupplyChange(tx, mint);
  }
  if (!history.paginationToken) {
   if (raw < 0n) throw Error('oferta_historica_invalida');
   return {raw:raw.toString(),decimals};
  }
  if (history.paginationToken === paginationToken) throw Error('paginacao_de_oferta_interrompida');
  paginationToken = history.paginationToken;
 }
 throw Error('historico_de_oferta_incompleto');
}

function createExitCapAuditor(db, rpc) {
 const outstanding = db.prepare(`SELECT c.position_id,c.mint,c.exit_price,c.exit_at FROM paper_csv_closures c
  WHERE c.exit_market_cap_usd IS NULL AND c.exit_supply_retry_at<=? AND c.exit_price>0
  ORDER BY c.exit_at,c.position_id LIMIT 6`);
 const store = db.prepare(`UPDATE paper_csv_closures SET exit_market_cap_usd=?,exported=0
  WHERE position_id=? AND exit_market_cap_usd IS NULL`);
 const defer = db.prepare('UPDATE paper_csv_closures SET exit_supply_retry_at=? WHERE position_id=?');
 let running = false;
 return async function updateExitCaps() {
  if (running) return;
  running = true;
  try {
   await Promise.all(outstanding.all(Date.now()).map(async row => {
    try {
     const {raw,decimals} = await totalSupplyAtExit(rpc,row.mint,row.exit_at);
     const cap = row.exit_price * (Number(raw) / 10 ** decimals);
     if (!Number.isFinite(cap) || cap<0) throw Error('market_cap_invalido');
     if (store.run(cap,row.position_id).changes) {
      console.log(JSON.stringify({evento:'walker-csv-market-cap-saida',mint:row.mint,saida:row.exit_at,
       preco_saida_usd:row.exit_price,oferta:'total',oferta_raw:raw,decimais:decimals,market_cap_saida_usd:cap}));
     }
    } catch (error) {
     const delay = error.message==='aguardando_slot_finalizado' ? 30_000 : 300_000;
     defer.run(Date.now()+delay,row.position_id);
     console.warn(JSON.stringify({evento:'walker-csv-market-cap-pendente',mint:row.mint,saida:row.exit_at,motivo:error.name}));
    }
   }));
  } finally {
   running = false;
  }
 };
}

module.exports = { createExitCapAuditor, totalSupplyAtExit };
