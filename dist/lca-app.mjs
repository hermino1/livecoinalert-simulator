import {activeSimulatorPositions,renderPositions,requestBuyPosition,requestClosePosition} from '/walker-posicoes.mjs';
import {mountServerPaperAutomatic} from '/walker-paper-automatic.mjs';
import {showBalance} from '/walker-balance.mjs';
import {descreverMotivoPiloto} from '/diamantes-piloto-ui.mjs';
import {hasPumpPurchaseSignal,placePumpCashFeedback,renderHomePositions,updatePumpPositions} from '/walker-inicio.mjs';

const by = id => document.getElementById(id);
const percent = new Intl.NumberFormat('pt-BR', {style: 'percent', maximumFractionDigits: 2, signDisplay: 'exceptZero'});
const tradeEndpoint = '/api/sniper/sim';
const controlEndpoint = '/api/sniper/sim/control';
const pilotEndpoint = '/api/diamantes/sim-piloto/par';
const pinKey = 'livecoinalert.app.control-pin.v1';
const toggle = by('control-toggle');
const dialog = by('pin-dialog');
const pinField = by('pin-value');
const walker = document.body.dataset.walker;
let control, requested, saving = false, refreshing = false, writeRevision = 0;
let closingPosition = false, positionRevision = 0;

const manualBuy = by('manual-buy');
const manualSell = by('manual-sell');
const manualPosition = by('manual-position');
const pumpCashFeedback = by('home-pump-cash-feedback');
const sellDialog = by('sell-dialog');
let eligiblePositions = [];
let positionsAvailable = false;
let availableUsd = 0;
let enteredRequest;
let preparedPumpMint;
let pendingSale;

function showTrades(data) {
 showBalance(data);
 const {trades} = data;
 if (manualPosition) {
  eligiblePositions = activeSimulatorPositions(trades);
  renderHomePositions(eligiblePositions);
  positionsAvailable = true;
  availableUsd = Math.max(0,Number.isFinite(data.summary.availableUsd) ? data.summary.availableUsd : 0);
  const selected = manualPosition.value;
  const options = eligiblePositions.map(trade => {
   const mint = trade.mint ? ' · '+trade.mint.slice(0,6)+'…'+trade.mint.slice(-4) : '';
   return new Option((trade.name || trade.symbol || 'Token') + mint + (trade.quoteStale ? ' · aguardando cotação' : ''),trade.id);
  });
  manualPosition.replaceChildren(new Option(options.length ? 'Selecione uma posição' : 'Nenhuma posição aberta',''),...options);
  if (eligiblePositions.some(trade => trade.id === selected)) manualPosition.value = selected;
  updateSell();
  by('feed-status').textContent = '';
  return;
 }
 const visible = trades.filter(trade => ['open','closed'].includes(trade.state)).slice(0,10);
 renderPositions(by('trades'),visible,null);
 by('results-count').textContent = visible.length ? String(visible.length) : '';
 by('feed-status').textContent = visible.length ? '' : 'Nenhum resultado registrado.';
}

function updateSell() {
 if (manualSell) manualSell.querySelector('button').disabled = closingPosition ||
  !eligiblePositions.some(trade=>trade.id===manualPosition.value&&!trade.quoteStale);
 if (pumpCashFeedback) updatePumpPositions(eligiblePositions,closingPosition || !positionsAvailable,sellFromPump);
}

function updateBuy() {
 if (!manualBuy) return;
 const mint = by('manual-mint').value.trim();
 const hasSignal = hasPumpPurchaseSignal(mint);
 manualBuy.querySelector('button').disabled = closingPosition || !hasSignal;
 if (!closingPosition && preparedPumpMint && preparedPumpMint === mint && !hasSignal) {
  by('manual-feedback').textContent = 'O sinal dessa moeda venceu. Aguarde uma nova luz verde no Radar.';
  preparedPumpMint = undefined;
 }
}

async function runManual(action,pending,success,feedback = by('manual-feedback')) {
 if (closingPosition) return;
 closingPosition = true;
 positionRevision++;
 manualBuy.querySelector('button').disabled = true;
 updateSell();
 feedback.textContent = pending;
 try {
  showTrades(await action());
  feedback.textContent = success;
 } catch (error) {
  feedback.textContent = error.message || 'Não foi possível confirmar a operação.';
 } finally {
  closingPosition = false;
  updateBuy();
  updateSell();
 }
}

function confirmSell(id,feedback = by('manual-feedback'),coinName) {
 const trade = eligiblePositions.find(item=>item.id===id);
 if (!trade || trade.quoteStale || closingPosition || !positionsAvailable || sellDialog.open) return;
 const subject = trade.reserve || trade.id.startsWith('reserve:') ? 'a reserva fictícia' : 'a posição fictícia';
 const name = coinName || trade.name || trade.symbol || trade.mint;
 if (feedback === pumpCashFeedback) placePumpCashFeedback(trade.mint);
 feedback.textContent = '';
 by('sell-dialog-description').textContent = 'Vender '+subject+' de '+name+'?';
 pendingSale = {id,feedback,name};
 sellDialog.showModal();
}

function sellFromPump(id,coinName) {
 confirmSell(id,pumpCashFeedback,coinName);
}

if (manualBuy && manualSell) {
 by('manual-mint').addEventListener('input',()=>{
  if (preparedPumpMint) {
   preparedPumpMint = undefined;
   by('manual-feedback').textContent = '';
  }
  updateBuy();
 });
 document.addEventListener('walker-purchase-signals',updateBuy);
 updateBuy();
 by('home-pump-watch-coins').addEventListener('click',event=>{
  const button = event.target.closest('button[data-pump-buy]');
  if (!button || button.disabled || button.hidden) return;
  const {pumpBuy:mint,pumpBuyName:name} = button.dataset;
  if (!hasPumpPurchaseSignal(mint)) {
   placePumpCashFeedback(mint);
   pumpCashFeedback.textContent = 'O sinal dessa moeda venceu. Aguarde uma nova luz verde.';
   return;
  }
  by('manual-mint').value = mint;
  preparedPumpMint = mint;
  updateBuy();
  by('manual-feedback').textContent = name + ' selecionada. Confira o valor e toque em Comprar no simulador.';
  const manual = by('manual');
  manual.scrollIntoView({block:'start'});
  manualBuy.querySelector('button').focus({preventScroll:true});
 });
 by('sell-cancel').addEventListener('click',()=>sellDialog.close());
 sellDialog.addEventListener('close',()=>{
  if (!sellDialog.open) pendingSale = undefined;
 });
 by('sell-confirm').addEventListener('submit',event=>{
  event.preventDefault();
  if (!pendingSale) return;
  const {id,feedback,name} = pendingSale;
  pendingSale = undefined;
  sellDialog.close();
  if (!positionsAvailable) {
   feedback.textContent = 'Não foi possível atualizar as posições. Tente novamente.';
   return;
  }
  const trade = eligiblePositions.find(item=>item.id===id);
  if (!trade) {
   feedback.textContent = 'A posição já foi encerrada ou não está disponível.';
   return;
  }
  if (trade.quoteStale) {
   feedback.textContent = 'Aguardando cotação atualizada para vender '+name+'.';
   return;
  }
  void runManual(async()=>{
   const next = await requestClosePosition(id);
   if (!Array.isArray(next.trades) || next.trades.some(item=>item.id===id && item.state==='open')) {
    throw Error('Não foi possível confirmar a venda de '+name+'.');
   }
   return next;
  },'Vendendo '+name+' no simulador…','Venda simulada de '+name+' registrada.',feedback);
 });
 manualPosition.addEventListener('change',updateSell);
 manualBuy.addEventListener('submit',event=>{
  event.preventDefault();
  if (!hasPumpPurchaseSignal(by('manual-mint').value.trim())) {
   by('manual-feedback').textContent = 'Aguarde um sinal de compra válido do Radar.';
   return;
  }
  const mint = by('manual-mint').value.trim();
  const sizeUsd = by('manual-size').valueAsNumber;
  if (!enteredRequest || enteredRequest.mint!==mint || enteredRequest.sizeUsd!==sizeUsd) {
   enteredRequest = {mint,sizeUsd,requestId:crypto.randomUUID()};
  }
  void runManual(async()=>{
   const data = await requestBuyPosition(enteredRequest);
   enteredRequest = undefined;
   preparedPumpMint = undefined;
   return data;
  },'Buscando cotação…','Compra simulada registrada.');
 });
 manualSell.addEventListener('submit',event=>{
  event.preventDefault();
  confirmSell(manualPosition.value);
 });
}

function savedPin() {
 try { return localStorage.getItem(pinKey); }
 catch { return null; }
}
function storePin(pin) {
 try {
  if (pin) localStorage.setItem(pinKey, pin);
  else localStorage.removeItem(pinKey);
  return true;
 } catch { return false; }
 finally { by('control-forget').hidden = !savedPin(); }
}

function showControl(next) {
 control = next;
 toggle.dataset.enabled = String(next.autoEnabled);
 toggle.setAttribute('aria-pressed', String(next.autoEnabled));
 by('control-label').textContent = next.autoEnabled ? 'AUTOMÁTICO LIGADO' : 'PARADO';
 toggle.disabled = saving;
}

async function read(endpoint) {
 const response = await fetch(endpoint, {signal: AbortSignal.timeout(8000), cache: 'no-store'});
 if (!response.ok) throw Error('Falha de leitura');
 return response.json();
}


function mostrarDadosPiloto({carteira,mint,motivo,historico,investigacao}) {
 const moeda = by('dna-pilot-mint');
 moeda.hidden = !mint;
 moeda.querySelector('code').textContent = mint??'';
 by('dna-pilot-decision').textContent = carteira
  ? descreverMotivoPiloto(motivo)
  : 'Cadastre uma carteira para acompanhar compras.';
 const metricas = [];
 if (Number.isFinite(historico?.operacoes_fechadas)) metricas.push(historico.operacoes_fechadas+' fechamentos');
 if (Number.isFinite(historico?.acerto_pct)) metricas.push(percent.format(historico.acerto_pct/100)+' de acerto');
 if (Number.isFinite(historico?.rentabilidade_pct)) metricas.push(percent.format(historico.rentabilidade_pct/100)+' de rentabilidade');
 if (Number.isFinite(historico?.lucro_liquido_usd)) metricas.push(money.format(historico.lucro_liquido_usd)+' de lucro líquido');
 by('dna-pilot-history').textContent = carteira ? [metricas.length?metricas.join(' · '):'Sem métricas de desempenho registradas.',investigacao].filter(Boolean).join(' ') : '';
}

async function showLocalPilot() {
 const dados = await read(pilotEndpoint);
 const form = by('dna-pilot-form');
 form.elements.namedItem('carteira').value = dados.carteira??'';
 by('dna-pilot').hidden = false;
 by('pilot-available-row').hidden = false;
 mostrarDadosPiloto(dados);
 form.addEventListener('submit',async event=>{
  event.preventDefault();
  const submit = form.querySelector('button');
  submit.disabled = true;
  try {
   const response = await fetch(pilotEndpoint,{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify(Object.fromEntries(new FormData(form))),signal:AbortSignal.timeout(8000)});
   const data = await response.json();
   if (!response.ok) throw Error(data.erro);
   mostrarDadosPiloto(data);
   by('dna-pilot-status').textContent = 'Carteira cadastrada para acompanhamento.';
  } catch (error) {
   by('dna-pilot-status').textContent = error.message || 'Falha ao cadastrar o par.';
  } finally {
   submit.disabled = false;
  }
 });
 setInterval(async()=>{
  if (document.hidden || form.querySelector('button').disabled) return;
  try {mostrarDadosPiloto(await read(pilotEndpoint));}
  catch {by('dna-pilot-decision').textContent='Não foi possível atualizar a decisão do DNA.';}
 },5000);
}

if (walker) {
 by('pilot-available-row').hidden = false;
 if (walker==='previa') {
  toggle.closest('.control').hidden = true;
 }
} else if (['localhost','127.0.0.1','[::1]'].includes(location.hostname)) showLocalPilot().catch(()=>{});

async function refresh() {
 if (refreshing || closingPosition || document.hidden) return;
 if (walker==='previa') {
  refreshing = true;
  const revision = positionRevision;
  try {
   const [trades,status] = await Promise.allSettled([read(tradeEndpoint),read('/api/walker/status')]);
   if (revision === positionRevision && trades.status==='fulfilled') showTrades(trades.value);
   if (revision === positionRevision && trades.status!=='fulfilled') {
    by('market-position-label').textContent='Valor de mercado · atualização indisponível';
    by('feed-status').textContent='Não foi possível atualizar o simulador de teste.';
    positionsAvailable = false;
    renderHomePositions(null);
    updateSell();
   }
   const estado=by('walker-monitor-status');
   if (status.status!=='fulfilled') estado.textContent='Monitoramento indisponível.';
   else if (!status.value.rpc_configurado) estado.textContent='Aguardando a chave Helius na Railway.';
   else if (status.value.erro) estado.textContent='Monitoramento de teste · '+status.value.erro;
   else estado.textContent=status.value.ultimo_rpc?'Monitoramento ativo no servidor.':'Conectando à Helius…';
  } finally {refreshing=false;}
  return;
 }
 refreshing = true;
 const revision = writeRevision;
 try {
  const [trades, state] = await Promise.allSettled([read(tradeEndpoint), read(controlEndpoint)]);
  if (trades.status === 'fulfilled') showTrades(trades.value);
 else by('feed-status').textContent = 'Não foi possível atualizar os resultados.';
  if (revision === writeRevision && !saving && !dialog.open) {
   if (state.status === 'fulfilled') showControl(state.value);
   else {
    control = undefined;
    toggle.disabled = true;
    by('control-feedback').textContent = 'Não foi possível consultar o automático.';
   }
  }
 } finally {
  refreshing = false;
 }
}

function askPin(message = '') {
 pinField.value = '';
 by('pin-error').textContent = message;
 by('pin-remember').checked = false;
 if (!dialog.open) dialog.showModal();
 pinField.focus();
}

async function changeControl(pin, remember) {
 if (saving) return;
 saving = true;
 writeRevision++;
 toggle.disabled = true;
 by('pin-submit').disabled = true;
 by('pin-cancel').disabled = true;
 by('control-feedback').textContent = '';
 by('pin-error').textContent = '';
 try {
  const response = await fetch(controlEndpoint, {
   method: 'POST', headers: {'Content-Type': 'application/json', 'X-Sim-Pin': pin},
   body: JSON.stringify({autoEnabled: requested}), signal: AbortSignal.timeout(8000),
  });
  if (response.status === 401) {
   if (savedPin() === pin) storePin(null);
   askPin('PIN ausente ou incorreto.');
   return;
  }
  if (!response.ok) throw Error('Falha de gravação');
  showControl(await response.json());
  if (remember && !storePin(pin)) by('control-feedback').textContent = 'Alteração confirmada. O navegador não salvou o PIN.';
  if (dialog.open) dialog.close();
 } catch {
  const message = 'Não foi possível confirmar a alteração.';
  if (dialog.open) by('pin-error').textContent = message;
  else by('control-feedback').textContent = message;
 } finally {
  saving = false;
  toggle.disabled = !control;
  by('pin-submit').disabled = false;
  by('pin-cancel').disabled = false;
 }
}

toggle.onclick = () => {
 if (!control || saving) return;
 requested = !control.autoEnabled;
 const pin = savedPin();
 if (pin) void changeControl(pin, false);
 else askPin();
};
by('pin-form').onsubmit = event => {
 event.preventDefault();
 if (saving || !pinField.value) return;
 const pin = pinField.value;
 pinField.value = '';
 void changeControl(pin, by('pin-remember').checked);
};
by('pin-cancel').onclick = () => { if (!saving) dialog.close(); };
dialog.addEventListener('cancel', event => { if (saving) event.preventDefault(); });
dialog.addEventListener('close', () => { pinField.value = ''; });
by('control-forget').onclick = () => {
 by('control-feedback').textContent = storePin(null) ? 'PIN removido deste celular.' : 'Não foi possível remover o PIN.';
};
by('control-forget').hidden = !savedPin();
if (by('home-mode-automatic')) mountServerPaperAutomatic({
 manualMode:by('home-mode-manual'),
 automaticMode:by('home-mode-automatic'),
 automaticSize:by('home-auto-size'),
 modeStatus:by('home-mode-status'),
});
document.addEventListener('visibilitychange', () => { if (!document.hidden) void refresh(); });
setInterval(refresh, walker==='previa'?5_000:30_000);
void refresh();
