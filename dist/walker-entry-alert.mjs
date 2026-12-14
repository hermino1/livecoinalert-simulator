const endpoint='/api/walker/configuracao-alerta-entrada';
const percent=new Intl.NumberFormat('pt-BR',{style:'percent',maximumFractionDigits:2});
let setting;
let pending;

export async function loadEntryAlertSetting() {
 if (pending) return pending;
 pending = fetch(endpoint,{cache:'no-store',signal:AbortSignal.timeout(6000)})
  .then(async response=>{
   if (!response.ok) throw new Error('Não foi possível ler a configuração do alerta.');
   setting=await response.json();
   return setting;
  }).finally(()=>{pending=undefined;});
 return pending;
}

export function entryAlertText(alert) {
 if (!setting || !setting.enabled || alert?.state!=='checked' || !Number.isFinite(alert.soldFraction) ||
     alert.soldFraction<setting.thresholdPct/100) return '';
 return `Alerta na entrada · dev vendeu ${percent.format(alert.soldFraction)} da oferta nos primeiros 10 s`;
}

export function startEntryAlertForm(onUpdate) {
 const form=document.getElementById('entry-alert-form');
 if (!form) return;
 const toggle=form.elements.operating;
 const threshold=form.elements.threshold;
 const button=form.querySelector('button');
 const status=document.getElementById('entry-alert-setting-status');
 function display(value) {
  toggle.checked=value.enabled;
  threshold.value=value.thresholdPct;
  button.disabled=false;
  toggle.disabled=false;
  threshold.disabled=false;
 }
 loadEntryAlertSetting().then(value=>{display(value);onUpdate();},error=>{status.textContent=error.message;});
 form.addEventListener('submit',async event=>{
  event.preventDefault();
  button.disabled=true;
  toggle.disabled=true;
  threshold.disabled=true;
  status.textContent='Salvando…';
  try {
   const response=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({enabled:toggle.checked,thresholdPct:threshold.valueAsNumber}),signal:AbortSignal.timeout(6000)});
   const data=await response.json();
   if (!response.ok) throw new Error(data.erro||'Não foi possível salvar o alerta.');
   setting=data;
   status.textContent=setting.enabled ? 'Alerta ativado.' : 'Alerta desativado.';
   onUpdate();
  } catch (error) {
   status.textContent=error.message;
  } finally {
   display(setting);
  }
 });
}
