import {currentPositionValue} from './walker-posicoes.mjs';
const by = id => document.getElementById(id);
const money = new Intl.NumberFormat('pt-BR', {style: 'currency', currency: 'USD'});
const signedMoney = new Intl.NumberFormat('pt-BR', {style: 'currency', currency: 'USD', signDisplay: 'exceptZero'});
const percent = new Intl.NumberFormat('pt-BR', {style: 'percent', maximumFractionDigits: 2, signDisplay: 'exceptZero'});
const trend = value => value > 0 ? 'positive' : value < 0 ? 'negative' : '';

export function showBalance({trades, summary}, {stackCurrency = false} = {}) {
 const bankroll = summary.bankrollUsd ?? 1000;
 const realized = summary.pnlUsd;
 const balance = summary.balanceUsd ?? (bankroll + realized);
 const open = trades.filter(trade => trade.state === 'open');
 const knownSizes = open.filter(trade => Number.isFinite(trade.sizeUsd));
 const partial = knownSizes.length < summary.open;
 const inPosition = knownSizes.reduce((sum, trade) => sum + trade.sizeUsd, 0);
 const quoted = open.map(currentPositionValue).filter(Boolean);
 const marketValue = quoted.reduce((sum, value) => sum + value.amount, 0);
 const marketLabel = by('market-position-label');
 const market = by('balance-market-position');
 const missingQuotes = quoted.length < summary.open;
 const suffix = (missingQuotes ? ' · parcial: falta cotação ou custo' : '') + (quoted.some(value => value.estimated) ? ' · estimado' : '');
 marketLabel.textContent = 'Valor de mercado' + suffix;
 market.textContent = quoted.length || !summary.open ? money.format(marketValue) : 'Sem cotação';
 const unrealized = quoted.reduce((sum, value) => sum + value.pnl, 0);
 const openResult = by('balance-unrealized');
 openResult.textContent = (quoted.length || !summary.open ? signedMoney.format(unrealized) : '—') + suffix;
 openResult.className = trend(unrealized);
 const value = by('balance-value');
 if (stackCurrency) {
  const parts = money.formatToParts(balance);
  const currency = document.createElement('span');
  currency.className = 'balance-currency';
  currency.textContent = parts.find(part => part.type === 'currency').value;
  const amount = parts.filter(part => part.type !== 'currency' && part.type !== 'literal')
   .map(part => part.value).join('');
  value.replaceChildren(currency, amount);
 } else {
  value.textContent = money.format(balance);
 }
 value.className = ['balance-value', trend(realized)].filter(Boolean).join(' ');
 const result = by('balance-result');
 result.textContent = signedMoney.format(realized) + ' · ' + percent.format(realized / bankroll);
 result.className = trend(realized);
 by('position-label').textContent = partial ? 'Aplicado nas posições · parcial' : 'Aplicado nas posições';
 by('balance-position').textContent = partial && !knownSizes.length ? '—' : money.format(inPosition);
 by('pilot-available').textContent = Number.isFinite(summary.availableUsd) ? money.format(summary.availableUsd) : '—';
 const withdrawals = by('paper-withdrawals');
 if (withdrawals && Number.isFinite(summary.withdrawalNetUsd)) {
  withdrawals.parentElement.hidden = false;
  withdrawals.textContent = money.format(summary.withdrawalNetUsd);
 }
}
