import {renderWalletStar,walletActivityLabel,walletBuys} from '/creator-launches.mjs';
import {migrationStats,compareWalletRanks,qualifiedMigration} from '/wallet-migration-ranks.mjs';

const watchedEndpoint = '/api/diamantes/sim-piloto/carteiras';
const researchEndpoint = '/api/walker/pesquisa-diamante';
const layoutKey = 'walker:wallet-blocks';
const migrationPercent = new Intl.NumberFormat('pt-BR', {style:'percent',maximumFractionDigits:1});
const blockColors = {blue:'Azul',green:'Verde',purple:'Roxo',orange:'Laranja',red:'Vermelho',gray:'Cinza'};
const creatorRatings = new Map();
const manualCreatorRatings = new Map();

function addOptions(select, options) {
 for (const [value, label] of Object.entries(options)) add(select,'option',label).value = value;
}

export const servidorCarteiras = {
 async read(signal) {
  const response = await fetch(watchedEndpoint,{signal,cache:'no-store'});
  if (!response.ok) throw Error('Não foi possível carregar as carteiras.');
  return response.json();
 },
 async readApprovedCreators(signal) {
  const response = await fetch(researchEndpoint, {
   signal: AbortSignal.any([signal, AbortSignal.timeout(4000)]), cache: 'no-store',
  });
  if (!response.ok) throw Error('Não foi possível carregar as carteiras aprovadas.');
  const {approved} = await response.json();
  return new Set(approved
   .map(({record}) => record)
   .filter(record => record.category !== 'moedas-em-ascensao' && record.creatorAddress)
   .map(record => record.creatorAddress));
 },
 async write(method,body) {
  const response = await fetch(watchedEndpoint,{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const dados = await response.json();
  if (!response.ok) throw Error(dados.erro??'Não foi possível salvar as carteiras.');
  return dados;
 },
};

function add(parent,tag,content,className) {
 const node = document.createElement(tag);
 node.textContent = content;
 if (className) node.className = className;
 parent.append(node);
 return node;
}

export function montarCadastroCarteiras(watchedPanel,watched=servidorCarteiras) {
 const watchedForm = watchedPanel.querySelector('#watched-wallet-form');
 const watchedInput = watchedPanel.querySelector('#watched-wallet-input');
 const watchedStatus = watchedPanel.querySelector('#watched-wallet-status');
 const submit = watchedForm.querySelector('button');
 watchedForm.addEventListener('submit',async event=>{
  event.preventDefault();
  if (submit.disabled) return;
  submit.disabled = true;
  try {
   await watched.write('POST',{enderecos:watchedInput.value,grupo:'1'});
   watchedInput.value = '';
   watchedStatus.textContent = 'Lista de carteiras salva.';
  } catch (error) {
   watchedStatus.textContent = error.message;
  } finally {
   submit.disabled = false;
  }
 });
}

export function montarCarteiras(watchedPanel,watched=servidorCarteiras) {
 const watchedStatus = watchedPanel.querySelector('#watched-wallet-status');
 const watchedList = watchedPanel.querySelector('#watched-wallet-list');

 const block = watchedList.querySelector('[data-wallet-block="1"]');
 const list = block.querySelector('[data-wallet-list]');
 const color = block.querySelector('[data-block-color]');
 addOptions(color,blockColors);
 try {
  const saved = JSON.parse(localStorage.getItem(layoutKey))?.colors?.['1'];
  if (Object.hasOwn(blockColors,saved)) block.dataset.color = saved;
 } catch {}
 color.value = block.dataset.color;
 color.addEventListener('change',()=>{
  block.dataset.color = color.value;
  try {
   localStorage.setItem(layoutKey,JSON.stringify({colors:{'1':color.value}}));
   watchedStatus.textContent = 'Cor atualizada para Diamantes.';
  } catch {
   watchedStatus.textContent = 'A cor só ficará disponível enquanto esta página estiver aberta.';
  }
 });

 let watchedRequest;
 let savingWallets = false;
 let walletData = {carteiras:[]};
 let approvedCreators = new Set();
 let nextApprovalRefresh = 0;
 let walletsWithOpenPositions = new Set();
 let launchesByWallet = new Map();
 let buysByWallet = new Map();

 function updateActivityStars() {
  const now = Date.now();
  for (const card of watchedList.querySelectorAll('[data-wallet-address], [data-creator-address]')) {
   const address = card.dataset.walletAddress ?? card.dataset.creatorAddress;
   renderWalletStar(card.querySelector('[data-wallet-star]'),
    walletActivityLabel(buysByWallet.get(address),launchesByWallet.get(address),now));
  }
 }

 function showLaunches(launches) {
  launchesByWallet = new Map();
  for (const {creator,at} of launches) {
   if (Number.isFinite(at) && at <= Date.now() && at > (launchesByWallet.get(creator) ?? 0)) {
    launchesByWallet.set(creator,at);
   }
  }
  updateActivityStars();
 }

 function updatePositionHighlight(button) {
  const hasOpenPosition = walletsWithOpenPositions.has(button.dataset.carteira);
  button.classList.toggle('wallet-simulator-activity', button.dataset.ativa === 'true' && hasOpenPosition);
  button.title = hasOpenPosition ? 'Carteira com posição aberta no simulador' : '';
 }

 function showOpenPositions(positions) {
  walletsWithOpenPositions = new Set(positions.map(position => position.sourceWallet).filter(Boolean));
  for (const button of list.querySelectorAll('button[data-carteira]')) updatePositionHighlight(button);
 }

 function renderWatchedWallets(data) {
  walletData = data;
  buysByWallet = new Map(walletBuys(data.carteiras).map(wallet => [wallet.carteira,wallet.ocorrido_em]));
  list.replaceChildren();
  const registered = new Map(data.carteiras.map(wallet => [wallet.carteira, wallet]));
  const paused = new Set(data.pausadas_da_varredura);
  const diamonds = new Set(approvedCreators);
  for (const item of data.carteiras) {
   if (item.grupo === '1') diamonds.add(item.carteira);
  }
  const rankedWallets = [...diamonds].map(wallet => {
   const approved = approvedCreators.has(wallet);
   const rating = manualCreatorRatings.get(wallet) ?? (approved ? creatorRatings.get(wallet) : undefined);
   const active = !paused.has(wallet) && (registered.get(wallet)?.ativa ?? true);
   return {wallet, approved, rating, active, migration:migrationStats.get(wallet)};
  });
  rankedWallets.sort(compareWalletRanks);
  for (const {wallet, approved, rating, active, migration} of rankedWallets) {
   const card = add(list,'li','','wallet-heading');
   card.dataset.walletAddress = wallet;
   const heading = add(card,'div','','wallet-address');
   add(heading,'code',wallet);
   const star = add(heading,'span','','wallet-activity-star');
   star.dataset.walletStar = '';
   star.setAttribute('role','img');
   star.hidden = true;
   if (approved) add(heading,'span','Veio da varredura','wallet-research-badge');
   if (active) {
    const detail = migration
     ? migration.launches
       ? `${migration.migrations}/${migration.launches} migraram (${migrationPercent.format(migration.migrations/migration.launches)})`
       : 'Nenhum lançamento na Pump.fun'
     : 'Dados de migração indisponíveis';
    const label = migration && !qualifiedMigration(migration) ? `${detail} · fora do corte` : detail;
    add(heading,'span',label,'wallet-research-badge');
   }
   if (rating !== undefined) {
    const ratingStars = add(heading,'span','★'.repeat(rating),'wallet-rating-stars');
    const label = `Avaliação: ${rating} de 5 estrelas`;
    ratingStars.setAttribute('role','img');
    ratingStars.setAttribute('aria-label',label);
    ratingStars.title = label;
   }
   const action = add(card,'button',active?'Pausar':'Retomar');
   action.type = 'button';
   action.dataset.carteira = wallet;
   action.dataset.ativa = String(active);
   updatePositionHighlight(action);
   action.addEventListener('click',async()=>{
    await salvarCarteiras({carteira:wallet,ativa:!active,varredura:approvedCreators.has(wallet)},
     active?'Carteira pausada.':'Carteira retomada.');
    list.querySelector(`button[data-carteira="${wallet}"]`)?.focus();
   });
  }
  updateActivityStars();
 }

 async function loadWatchedWallets() {
  if (savingWallets) return;
  watchedRequest?.abort();
  const request = new AbortController();
  watchedRequest = request;
  const readApprovals = Date.now() >= nextApprovalRefresh;
  const [wallets, approvals] = await Promise.allSettled([
   watched.read(request.signal),
   readApprovals ? watched.readApprovedCreators(request.signal) : undefined,
  ]);
  if (request.signal.aborted) return;
  const approvalsLoaded = readApprovals && approvals.status === 'fulfilled';
  if (approvalsLoaded) {
   approvedCreators = approvals.value;
   nextApprovalRefresh = Date.now() + 30_000;
  }
  if (wallets.status === 'fulfilled') renderWatchedWallets(wallets.value);
  else {
   if (approvalsLoaded) renderWatchedWallets(walletData);
   watchedStatus.textContent = wallets.reason.message;
  }
 }

 async function salvarCarteiras(body, message) {
  if (savingWallets) return;
  savingWallets = true;
  watchedRequest?.abort();
  for (const button of watchedPanel.querySelectorAll('button')) button.disabled = true;
  try {
   const dados = await watched.write('PATCH',body);
   renderWatchedWallets(dados);
   watchedStatus.textContent = message;
  } catch (error) {
   watchedStatus.textContent = error.message;
  } finally {
   savingWallets = false;
   for (const button of watchedPanel.querySelectorAll('button')) button.disabled = false;
  }
 }

 window.addEventListener('pageshow', event => {
  if (!event.persisted) return;
  nextApprovalRefresh = 0;
  void loadWatchedWallets();
 });
 return {render:renderWatchedWallets,refresh:loadWatchedWallets,showOpenPositions,showLaunches};
}
