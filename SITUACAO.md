# Situação do analisador da prévia

Atualizado em: 22/12/2026 10:25 (Nova York)

## O que está rodando

- Analisador determinístico de sites da página `Não graduado`.
- Fonte de moedas e mercado: somente DexScreener.
- Simulador separado e exclusivamente fictício; dinheiro real permanece desligado.

## Railway

- Projeto: `LCA-COPY-TRADING-SOLANA-PILOTO`.
- Ambiente: `paper-test`.
- Serviço ativo: `lca-analisador-moedas-preview` (`707b0535-31ee-40a3-83ca-6dc78780e454`).
- Região: `sfo`, uma réplica.
- Repositório: `hermino1/livecoinalert-simulator`.
- Branch: `site-score-preview-20261222`.

## Dados

- Persistência: volume `lca-analisador-moedas-preview-data` montado em `/data`.
- Arquivo: `/data/site-scores.json`.
- Contém moedas, notas, histórico de market cap, observações e operações fictícias.

## Último erro

- O serviço antigo `lca-analisador-moedas` existe no projeto, mas não possui instância no `paper-test`.
- O pedido com limites fracionários (`memoryGB: 0.5`, `vCPUs: 0.25`) retornou `INVALID_ARGUMENT`.
- A criação mínima do serviço novo funcionou quando a origem foi conectada diretamente, sem o campo `limits`.

## Próximo passo

- Confirmar o redeploy com volume e variáveis.
- Criar domínio do serviço e ligar a prévia.
- Verificar moedas na página antes de declarar publicação.
