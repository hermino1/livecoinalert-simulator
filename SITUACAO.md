# Situação — lca-previa

- Projeto Railway: `lca-previa`
- Ambiente: `preview`
- Serviço: `lca-analisador-moedas-preview`
- Banco persistente: `/data/site-scores.json`
- Análise do site: uma vez quando a moeda entra; uma única nova tentativa no ciclo seguinte somente quando o site não abre.
- Limite diário da análise do site: 300 execuções.
- Compras: pausadas com `PURCHASES_ENABLED=false`; as 7 posições anteriores foram preservadas.
- Última mudança: regra `site-v5-pagina-inicial-unica-2026-12-22`, referências Solana Classic 8/10 e SlopTok 4/10, e posições abertas compactas ao lado do simulador.
- MadeOnSol: `MADEONSOL_API_KEY` ainda não aparece entre as variáveis do serviço no ambiente `preview`; análise de SLOP, Loom e demais devs não iniciada.
- Próximo passo: colocar `MADEONSOL_API_KEY` no serviço correto e executar SLOP/Loom primeiro, respeitando 300 consultas/dia.
