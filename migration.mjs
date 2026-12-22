import { mkdir, readFile, writeFile, rename, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash, timingSafeEqual } from 'node:crypto';
export const validMint = s => typeof s === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s);
export function checkBackup(b) {
 if (!b || !Array.isArray(b.rows) || !Array.isArray(b.sim?.trades) || !b.sim.observed || typeof b.sim.observed !== 'object') throw Error('Backup inválido');
 if (b.rows.some(r=>!validMint(r.mint)) || new Set(b.rows.map(r=>r.mint)).size!==b.rows.length) throw Error('Contratos inválidos ou repetidos');
 if (b.sim.trades.some(t=>!validMint(t.mint)||!['open','closed'].includes(t.status)||!Number.isFinite(t.invested)||!Number.isFinite(t.units))) throw Error('Posições inválidas');
 return b;
}
export function proof(b) {return {coins:b.rows.length,positions:b.sim.trades.length,open:b.sim.trades.filter(t=>t.status==='open').length,observed:Object.keys(b.sim.observed).length,sha256:createHash('sha256').update(JSON.stringify(b)).digest('hex')}}
export async function mounted(dir) {const mountinfo=await readFile('/proc/self/mountinfo','utf8');return mountinfo.split('\n').some(line=>line.split(' ')[4]===dir);}
export async function persist(dir,b) {await mkdir(dir,{recursive:true});const p=join(dir,'site-scores.json'),tmp=p+'.tmp';await writeFile(tmp,JSON.stringify(b),{mode:0o600});await rename(tmp,p)}
export async function restore(dir,b) {checkBackup(b);if(!await mounted(dir))throw Error('Volume não montado');try{await stat(join(dir,'site-scores.json'));throw Error('Arquivo existente: restauração recusada')}catch(e){if(e.code!=='ENOENT')throw e}await persist(dir,b);return proof(b)}
export function authorized(header,token){if(!token||typeof header!=='string')return false;const a=Buffer.from(header),b=Buffer.from('Bearer '+token);return a.length===b.length&&timingSafeEqual(a,b)}
