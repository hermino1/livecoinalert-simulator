import {createScanSourceList} from './scan-sources.mjs';

const scanTime = new Intl.DateTimeFormat('pt-BR', {
 dateStyle: 'medium',
 timeStyle: 'short',
 timeZone: 'America/New_York',
});
const mintLink = 'https://solscan.io/token/';
const walletLink = 'https://solscan.io/account/';
const researchEndpoint = '/api/walker/pesquisa-diamante';
const approvedFinds = new Set();
const pendingApprovals = new Set();
const marketUsd = new Intl.NumberFormat('pt-BR', {style: 'currency', currency: 'USD', maximumFractionDigits: 0});
const latestRefreshMs = 15_000;
const findingsRefreshMs = 60_000;
const developerReasons = {
 creation_history_unavailable:'Histórico de criação indisponível',
 creation_signature_unavailable:'Assinatura de criação indisponível',
 creation_transaction_unavailable:'Transação de criação indisponível',
 creation_signature_mismatch:'A carteira não assinou a criação',
 creator_not_identified:'Carteira criadora sem identificação',
 history_window_exhausted:'A criação ficou fora da janela consultada',
};

function element(tag, text, className) {
 const node = document.createElement(tag);
 if (text) node.textContent = text;
 if (className) node.className = className;
 return node;
}

function externalLink(url, label) {
 const node = element('a', label);
 node.href = url;
 node.target = '_blank';
 node.rel = 'noopener noreferrer';
 return node;
}

function updateApprovalControl(control) {
 const id = control.dataset.diamondApproval;
 if (approvedFinds.has(id)) {
  if (control.querySelector('a')) return;
  const link = element('a', 'Ver em Devs Diamante');
  link.href = '/devs-diamante#aprovados';
  control.replaceChildren(element('span', 'Aprovado', 'diamond-status'), link);
  return;
 }
 const button = control.querySelector('button');
 button.disabled = pendingApprovals.has(id);
 button.textContent = button.disabled ? 'Aprovando…' : 'Aprovar como Diamante';
}

async function approveFind(id) {
 if (pendingApprovals.has(id) || approvedFinds.has(id)) return;
 const feedback = document.getElementById('diamond-approval-feedback');
 const refreshControls = () => document.querySelectorAll('[data-diamond-approval]').forEach(control => {
  if (control.dataset.diamondApproval === id) updateApprovalControl(control);
 });
 pendingApprovals.add(id);
 feedback.textContent = '';
 refreshControls();
 try {
  const response = await fetch(researchEndpoint, {method:'POST', headers:{'Content-Type':'application/json'},
   body:JSON.stringify({id})});
  const data = await response.json().catch(() => null);
  if (!response.ok || !data?.record) {
   throw new Error(data?.erro ?? 'Não foi possível registrar a aprovação. Tente novamente.');
  }
  approvedFinds.add(id);
  feedback.textContent = `${data.record.title} entrou em Devs Diamante com o selo “Veio da varredura”.`;
 } catch (error) {
  feedback.textContent = error.message || 'Não foi possível registrar a aprovação. Tente novamente.';
 } finally {
  pendingApprovals.delete(id);
  refreshControls();
 }
}

function approvalControl(id, title) {
 const control = element('div', null, 'diamond-approval');
 control.dataset.diamondApproval = id;
 const button = element('button');
 button.type = 'button';
 button.setAttribute('aria-label', 'Aprovar como Diamante: ' + title);
 button.addEventListener('click', () => approveFind(id));
 control.append(button);
 updateApprovalControl(control);
 return control;
}

function scanRecord(record, change, canApprove = false) {
 const item = element('li', null, 'scan-record');
 const title = element('h4', record.title);
 if (change) title.append(element('span', change === 'new' ? 'Novo' : 'Atualizado', 'diamond-status'));
 const kind = record.stage === 'prelaunch' ? 'Pré-lançamento'
  : record.category === 'moedas-em-ascensao' ? 'Moedas em ascensão' : 'Dev em análise';
 title.append(element('span', kind, 'diamond-status'));
 item.append(title, element('p', record.detail));
 const links = element('div', null, 'diamond-links');
 const shown = new Set([record.source]);
 links.append(externalLink(record.source, 'Fonte do achado'));
 for (const [address, base, label] of [
  [record.tokenMint, mintLink, 'Token no Solscan'],
  [record.creatorAddress, walletLink, 'Conta criadora no Solscan'],
 ]) {
  if (!address) continue;
  const url = base + address;
  if (!shown.has(url)) links.append(externalLink(url, label));
  shown.add(url);
 }
 item.append(links);
 if (canApprove) item.append(approvalControl(record.id, record.title));
 return item;
}

function scanCard(scan, showAllRecords) {
 const card = element('article', null, 'diamond-card scan-card');
 const header = element('header', null, 'diamond-card-heading');
 const date = element('time', scanTime.format(new Date(scan.checkedAt)));
 date.dateTime = scan.checkedAt;
 const title = element('h3');
 title.append(date);
 header.append(title, element('span', scan.status === 'partial' ? 'Parcial' : 'Concluída', 'diamond-status'));
 card.append(header);

 const changes = new Map(scan.changes.map(change => [change.id, change.type]));
 const newCount = scan.changes.filter(change => change.type === 'new').length;
 const updatedCount = changes.size - newCount;
 card.append(element('p', changes.size
  ? `${newCount} novos · ${updatedCount} atualizados`
  : 'Sem mudanças confirmadas nesta varredura.', 'diamond-note'));
 const tracking = scan.diagnostics?.developerTracking;
 if (tracking) {
  card.append(element('p', `${tracking.checked} tokens checados para autoria · ${tracking.confirmed} confirmados · ${tracking.pending} pendentes · ${tracking.discarded} descartados`, 'diamond-note'));
  const reasons = Object.entries(tracking.reasons ?? {}).filter(([reason]) => developerReasons[reason]);
  if (reasons.length) card.append(element('p', reasons.map(([reason, count]) => `${developerReasons[reason]} (${count})`).join(' · '), 'diamond-note'));
 }
 const sources = createScanSourceList(scan);
 if (sources) {
  const block = element('div', null, 'scan-sources');
  block.append(element('h4', 'Fontes da rodada'), sources);
  card.append(block);
 }

 const records = showAllRecords ? scan.records : scan.records.filter(record => changes.has(record.id));
 if (records.length) {
  const details = element('details', null, 'diamond-details');
  details.open = showAllRecords;
  details.append(element('summary', showAllRecords ? 'Achados verificados' : 'Ver mudanças'));
  const list = element('ul', null, 'scan-records');
  for (const record of records) list.append(scanRecord(record, changes.get(record.id)));
  details.append(list);
  card.append(details);
 }
 return card;
}

const message = document.getElementById('scan-message');
const latest = document.getElementById('scan-latest');
const history = document.getElementById('scan-history');
const more = document.getElementById('scan-more');
const findings = document.getElementById('scan-findings');
const findingsMessage = document.getElementById('scan-findings-message');
const recentDevelopers = document.getElementById('recent-developers');
const recentDevelopersMessage = document.getElementById('recent-developers-message');
const pumpWatch = document.getElementById('pump-watch');
const pumpWatchMessage = document.getElementById('pump-watch-message');
let cursor = null;
let latestScanAt = null;
let renderedFindings = null;
let renderedDevelopers = null;

function developerCard(row) {
 const item = element('li', null, 'scan-record');
 const address = `${row.creator.slice(0, 6)}…${row.creator.slice(-6)}`;
 const title = element('h3', address);
 title.append(element('span', row.status === 'confirmed' ? 'Autoria confirmada' : 'Em verificação', 'diamond-status'));
 const time = element('time', scanTime.format(new Date(row.checkedAt)));
 time.dateTime = row.checkedAt;
 const detail = element('p', [row.title || 'Token ' + row.mint.slice(0, 6) + '…', ...row.sources].join(' · '));
 const links = element('div', null, 'diamond-links');
 links.append(externalLink(walletLink + row.creator, 'Carteira'), externalLink(mintLink + row.mint, 'Token'));
 if (row.signature) links.append(externalLink('https://solscan.io/tx/' + row.signature, 'Transação de criação'));
 item.append(title, detail, time, links);
 if (row.status === 'confirmed') item.append(approvalControl('dev:' + row.creator, address));
 if (row.status === 'pending' && developerReasons[row.reason]) item.append(element('p', developerReasons[row.reason], 'diamond-note'));
 return item;
}

async function loadScans() {
 if (more) more.disabled = true;
 try {
  const params = new URLSearchParams({limit: latest ? '1' : '10'});
  if (cursor) params.set('before', cursor);
  const response = await fetch('/api/walker/varreduras?' + params);
  if (!response.ok) throw new Error('Falha ao consultar varreduras.');
  const {scans, next} = await response.json();
  if (!scans.length && !cursor) {
   message.textContent = 'Aguardando o primeiro registro de varredura.';
   return;
  }
  message.textContent = '';
  if (latest && (!latestScanAt || scans[0].checkedAt > latestScanAt)) {
   latest.replaceChildren(scanCard(scans[0], true));
   latestScanAt = scans[0].checkedAt;
  }
  if (history) {
   for (const scan of scans) {
    const item = element('li');
    item.append(scanCard(scan, false));
    history.append(item);
   }
   cursor = next;
   more.hidden = !cursor;
  }
 } catch {
  message.textContent = 'Não foi possível carregar as varreduras. Tente novamente em instantes.';
 } finally {
  if (more) more.disabled = false;
 }
}

more?.addEventListener('click', loadScans);
async function refreshLatest() {
 if (!document.hidden || !latestScanAt) await loadScans();
 window.setTimeout(refreshLatest, latestRefreshMs);
}

async function refreshFindings() {
 try {
  if (!document.hidden || renderedFindings === null) {
   const response = await fetch(researchEndpoint);
   if (!response.ok) throw new Error('Achados indisponíveis.');
   const {records, developerDiscoveries, developerTrackingAvailable, approved = [], pumpWatch:watch} = await response.json();
   if (pumpWatch) renderPumpWatch(watch);
   for (const {record} of approved) approvedFinds.add(record.id);
   document.querySelectorAll('[data-diamond-approval]').forEach(updateApprovalControl);
   if (recentDevelopers && developerTrackingAvailable) {
    const signature = JSON.stringify(developerDiscoveries);
    if (signature !== renderedDevelopers) {
     recentDevelopers.replaceChildren(...developerDiscoveries.map(developerCard));
     renderedDevelopers = signature;
    }
    recentDevelopersMessage.textContent = developerDiscoveries.length ? '' : 'Nenhuma carteira criadora disponível nesta rodada.';
   } else if (recentDevelopersMessage) {
    recentDevelopersMessage.textContent = 'Rastreamento de carteiras criadoras indisponível nesta rodada.';
   }
   const signature = JSON.stringify(records);
   if (signature !== renderedFindings) {
    findings.replaceChildren(...records.map(record => scanRecord(record, null, true)));
    renderedFindings = signature;
   }
   findingsMessage.textContent = records.length ? '' : 'Nenhum achado registrado até agora.';
  }
 } catch {
  findingsMessage.textContent = 'Não foi possível atualizar os achados registrados.';
  if (recentDevelopersMessage) recentDevelopersMessage.textContent = 'Não foi possível atualizar as carteiras criadoras.';
  if (pumpWatch) renderPumpWatch(null);
 } finally {
  window.setTimeout(refreshFindings, findingsRefreshMs);
 }
}

function renderPumpWatch(snapshot) {
 if (!snapshot) {
  pumpWatch.replaceChildren();
  pumpWatchMessage.textContent = 'Consulta ao PumpSwap indisponível nesta rodada.';
  return;
 }
  const {candidates, sampled, checkedAt} = snapshot;
  pumpWatchMessage.textContent = sampled
   ? `${sampled} migrações verificadas · ${scanTime.format(new Date(checkedAt))}`
   : 'Nenhuma migração recente com tempo suficiente para checagem.';
  if (sampled && !candidates.length) pumpWatchMessage.textContent += ' · Nenhuma passou pela triagem.';
  pumpWatch.replaceChildren(...candidates.map(candidate => {
   const title = candidate.symbol ? `${candidate.name} (${candidate.symbol})` : candidate.name;
   const detail = [`Liquidez ${marketUsd.format(candidate.liquidity)}`,
    `Volume em 5 min ${marketUsd.format(candidate.volume)}`];
   if (candidate.marketCap !== null) detail.push(`Capitalização ${marketUsd.format(candidate.marketCap)}`);
   const item = element('li', null, 'scan-record');
   item.append(element('h3', title), element('p', detail.join(' · ')),
    externalLink('https://dexscreener.com/solana/' + candidate.pair, 'Ver par no PumpSwap'));
   return item;
  }));
}

if (latest) refreshLatest();
else loadScans();
if (findings) refreshFindings();
