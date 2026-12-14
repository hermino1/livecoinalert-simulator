import {createScanSourceList} from './scan-sources.mjs';
import {montarCadastroCarteiras} from './carteiras-acompanhadas.mjs';

montarCadastroCarteiras(document.getElementById('walker-wallet-registration'));

const dateFormat = new Intl.DateTimeFormat('pt-BR', {
 dateStyle: 'medium',
 timeStyle: 'short',
 timeZone: 'America/New_York',
});

const approvedStatus = document.getElementById('diamond-approved-status');

function approvedCard({record, approvedAt}) {
 const card = document.createElement('li');
 card.className = 'diamond-card';
 const header = document.createElement('header');
 header.className = 'diamond-card-heading';
 const heading = document.createElement('h3');
 heading.textContent = record.title;
 const badge = document.createElement('span');
 badge.className = 'diamond-status';
 badge.textContent = 'Veio da varredura';
 header.append(heading, badge);
 const isToken = record.category === 'moedas-em-ascensao';
 const detail = document.createElement('p');
 detail.textContent = (isToken ? 'Moeda' : 'Carteira criadora') + ' · Aprovada em ' + dateFormat.format(new Date(approvedAt));
 const links = document.createElement('div');
 links.className = 'diamond-links';
 const evidence = document.createElement('a');
 evidence.href = record.source;
 evidence.textContent = 'Ver fonte da varredura';
 links.append(evidence);
 const address = isToken ? record.tokenMint : record.creatorAddress;
 if (address) {
  const explorer = document.createElement('a');
  explorer.href = 'https://solscan.io/' + (isToken ? 'token/' : 'account/') + address;
  explorer.textContent = isToken ? 'Ver contrato' : 'Ver carteira';
  if (explorer.href !== evidence.href) links.append(explorer);
 }
 card.append(header, detail, links);
 if (!isToken&&address) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = 'Ativar alerta de lançamento';
  const status = document.createElement('p');
  status.setAttribute('role','status');
  card.dataset.approvedAddress = address;
  button.addEventListener('click',async()=>{
   button.disabled = true;
   try {
    const response = await fetch('/api/walker/pesquisa-diamante',{
     method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:record.id}),
     signal:AbortSignal.timeout(10_000),
    });
    const result = await response.json();
    if (!response.ok||!result.launchWatch) throw Error(result.erro||'Não foi possível ativar o alerta.');
    button.hidden = true;
    status.textContent = 'Alerta de lançamento ativo.';
   } catch (error) {
    status.textContent = error.message;
    button.disabled = false;
   }
  });
  card.append(button,status);
 }
 return card;
}

async function showResearch() {
 const response = await fetch('/api/walker/pesquisa-diamante');
 if (!response.ok) throw new Error('Pesquisa indisponível.');
 const {checkedAt, records, excludedWallets = [], approved = []} = await response.json();
 document.getElementById('diamond-approved-list').replaceChildren(...approved.map(approvedCard));
 approvedStatus.textContent = approved.length ? '' : 'Nenhuma aprovação registrada.';
 if (!checkedAt) return;

 const review = document.getElementById('diamond-review');
 const time = review.querySelector('time');
 time.dateTime = checkedAt;
 time.textContent = dateFormat.format(new Date(checkedAt));
 review.hidden = false;

 const savedCards = new Map([...document.querySelectorAll('[data-research-address]')]
  .map(card => [card.dataset.researchAddress, card]));
 const approvedIds = new Set(approved.map(({record}) => record.id));
 for (const {record} of approved) {
  const address = record.category === 'moedas-em-ascensao' ? record.tokenMint : record.creatorAddress;
  savedCards.get(address)?.remove();
 }
 for (const wallet of excludedWallets) {
  document.querySelectorAll('#melhores-devs [data-research-address], #devs-frequentes [data-research-address]')
   .forEach(card => { if (card.dataset.researchAddress === wallet) card.remove(); });
 }
 const lists = new Map();
 for (const record of records) {
  if (approvedIds.has(record.id)) continue;
  const section = document.getElementById(record.category);
  if (!section) continue;
  if (!lists.has(section)) {
   const list = document.createElement('ul');
   list.className = 'diamond-grid';
   section.append(list);
   lists.set(section, list);
  }
  const card = document.createElement('li');
  card.className = 'diamond-card';
  const heading = document.createElement('h3');
  heading.textContent = record.title;
  if (record.stage === 'prelaunch') {
   const stage = document.createElement('span');
   stage.className = 'diamond-status';
   stage.textContent = 'Pré-lançamento confirmado';
   heading.append(' ', stage);
  }
  const detail = document.createElement('p');
  detail.textContent = record.detail;
  const links = document.createElement('div');
  links.className = 'diamond-links';
  const source = document.createElement('a');
  source.href = record.source;
  source.textContent = record.stage === 'prelaunch' ? 'Ver anúncio oficial' : 'Ver fonte';
  links.append(source);
  if (record.stage === 'launched' && record.tokenMint) {
   const mint = document.createElement('a');
   mint.href = 'https://solscan.io/token/' + record.tokenMint;
   mint.textContent = 'Ver contrato';
   if (mint.href !== source.href) links.append(mint);
  }
  card.append(heading, detail, links);
  lists.get(section).append(card);
  const address = record.category === 'moedas-em-ascensao' ? record.tokenMint : record.creatorAddress;
  if (address) savedCards.get(address)?.remove();
 }
}

async function showScanSources() {
 const status = document.getElementById('diamond-scan-status');
 try {
  const response = await fetch('/api/walker/varreduras?limit=1');
  if (!response.ok) throw new Error('Varredura indisponível');
  const {scans: [scan]} = await response.json();
  if (!scan) {
   status.textContent = 'Aguardando o primeiro registro de varredura.';
   return;
  }

  const sources = createScanSourceList(scan);
  if (sources) document.getElementById('diamond-scan-sources').replaceChildren(sources);
  const result = scan.status === 'partial' ? 'Varredura parcial' : 'Varredura concluída';
  status.textContent = `${result} · ${dateFormat.format(new Date(scan.checkedAt))} · Nova York`;
  if (!sources) status.textContent += ' · Sem fontes registradas';
 } catch {
  status.textContent = 'Não foi possível carregar a checagem das fontes.';
 }
}

showResearch().catch(() => { approvedStatus.textContent = 'Não foi possível carregar as aprovações.'; });
showScanSources();
