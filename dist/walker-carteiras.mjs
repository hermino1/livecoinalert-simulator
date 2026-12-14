import {montarCarteiras} from '/carteiras-acompanhadas.mjs';
import {activeSimulatorPositions} from '/walker-posicoes.mjs';
import {monitorCreatorLaunches} from '/creator-launches.mjs';

const panel = document.getElementById('walker-wallets');
const carteiras = montarCarteiras(panel);
monitorCreatorLaunches(carteiras.showLaunches);
let refreshing = false;

async function refresh() {
 if (refreshing || document.hidden) return;
 refreshing = true;
 const wallets = panel.contains(document.activeElement) ? null : carteiras.refresh();
 try {
  const response = await fetch('/api/sniper/sim',{cache:'no-store',signal:AbortSignal.timeout(8000)});
  if (!response.ok) throw Error('Simulador indisponível');
  const {trades} = await response.json();
  carteiras.showOpenPositions(activeSimulatorPositions(trades));
 } catch {
  carteiras.showOpenPositions([]);
 } finally {
  await wallets;
  refreshing = false;
 }
}

void refresh();
setInterval(refresh, 5000);
document.addEventListener('visibilitychange', refresh);
