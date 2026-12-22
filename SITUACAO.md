# Situação — lca-previa

- Projeto Railway: `lca-previa`
- Ambiente: `preview`
- Serviço: `lca-analisador-moedas-preview`
- Banco persistente: `/data/site-scores.json`
- Análise do site: uma única tentativa quando a moeda entra; se não abrir, fica `sem nota` e não tenta novamente.
- Limite diário da análise do site: 600 execuções.
- Análise do dev: MadeOnSol, uma vez por contrato, com contador separado e interrupção desta análise em erro de plano/limite. SLOP e Loom têm prioridade.
- Simulador novo: saldo fictício separado de US$ 100, compras de US$ 10, regra `nao-graduado-filtro-v2-2026-12-22`; posições anteriores ficam fora do saldo com a marca `regra antiga`.
- Compras: só podem ser ligadas depois de SLOP e Loom aparecerem vermelhas pelos dados reais.
- Última mudança: regra `site-v5-pagina-inicial-unica-2026-12-22`, referências Solana Classic 8/10 e SlopTok 4/10, e posições abertas compactas ao lado do simulador.
- MadeOnSol: `MADEONSOL_API_KEY` foi encontrada como alteração `STAGED` no serviço correto; precisa entrar no mesmo deploy do código, sem revelar o valor.
- Próximo passo: publicar com compras desligadas, confirmar SLOP/Loom vermelhas nos logs e somente depois definir `PURCHASES_ENABLED=true`.
