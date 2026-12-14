async function serveEntryAlertSettings(request,env,url) {
 const account=request.headers.get('oai-authenticated-user-id');
 if (!account) return researchResponse({erro:'Entre no Walker para configurar o alerta.'},401);
 if (!['GET','POST'].includes(request.method)) return researchResponse({erro:'Método não permitido.'},405);
 if (request.method==='POST' && request.headers.get('Origin')!==url.origin) {
  return researchResponse({erro:'Origem não autorizada.'},403);
 }
 if (!env.RESEARCH_DB) return researchResponse({erro:'Configuração temporariamente indisponível.'},503);
 try {
  await env.RESEARCH_DB.prepare(`CREATE TABLE IF NOT EXISTS walker_entry_alert_settings (
   account_id TEXT PRIMARY KEY, enabled INTEGER NOT NULL, threshold_pct REAL NOT NULL
  )`).run();
  if (request.method==='POST') {
   const body=await request.json().catch(()=>null);
   if (typeof body?.enabled!=='boolean' || !Number.isFinite(body.thresholdPct) ||
       body.thresholdPct<0.1 || body.thresholdPct>100) {
    return researchResponse({erro:'Informe um percentual entre 0,1% e 100%.'},422);
   }
   await env.RESEARCH_DB.prepare(`INSERT INTO walker_entry_alert_settings VALUES (?,?,?)
    ON CONFLICT(account_id) DO UPDATE SET enabled=excluded.enabled,threshold_pct=excluded.threshold_pct`)
    .bind(account,Number(body.enabled),body.thresholdPct).run();
  }
  const setting=await env.RESEARCH_DB.prepare('SELECT enabled,threshold_pct FROM walker_entry_alert_settings WHERE account_id=?').bind(account).first();
  return researchResponse(setting ? {enabled:Boolean(setting.enabled),thresholdPct:setting.threshold_pct} : {enabled:true,thresholdPct:5});
 } catch (error) {
  console.warn('walker_entry_alert_settings_unavailable',error?.name);
  return researchResponse({erro:'Configuração temporariamente indisponível.'},503);
 }
}
