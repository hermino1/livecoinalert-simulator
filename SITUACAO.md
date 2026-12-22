# Situação do analisador da prévia

Atualizado em: 22/12/2026 10:44 (Nova York)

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

- Persistência solicitada: volume em `/data`.
- Situação atual: o Railway respondeu duas vezes que criou o volume, mas a leitura do ambiente continua retornando `volumeMounts: []` e nenhuma entrada em `volumes`.
- Arquivo em uso: `/data/site-scores.json`; enquanto o mount não for confirmado, ele é efêmero e pode zerar em redeploy.
- Contém moedas, notas, histórico de market cap, observações e operações fictícias.

## Último erro

- O serviço antigo `lca-analisador-moedas` existe no projeto, mas não possui instância no `paper-test`.
- O pedido com limites fracionários (`memoryGB: 0.5`, `vCPUs: 0.25`) retornou `INVALID_ARGUMENT`.
- A criação mínima do serviço novo funcionou quando a origem foi conectada diretamente, sem o campo `limits`.
- O primeiro ciclo com navegador isolado caiu ao cancelar um download depois do fechamento do contexto: `download.cancel: Target page, context or browser has been closed`. O listener foi removido; `acceptDownloads: false` continua impedindo downloads.
- A lista só era persistida depois de terminar todos os sites; agora as moedas são salvas imediatamente como `Sem nota` e cada resultado é persistido separadamente.
- A primeira publicação respondeu 404 na rota do analisador porque o build usa `server/preview-read.mjs`, não `server/worker.mjs`. A rota foi adicionada ao worker realmente implantado.
- `Site`, `Perfil pago` e presença de `X` agora são gravados na entrada do perfil, antes da busca do par; tokens sem par não perdem mais esses dados.
- Último erro de infraestrutura: criação do volume retornou sucesso, porém o recurso não aparece no ambiente após leitura. As três tentativas de implantação terminaram; não haverá nova tentativa automática.

## Próximo passo

- Criar e anexar manualmente um volume ao serviço `lca-analisador-moedas-preview`, mount path `/data`, no ambiente `paper-test`.
- Evitar redeploy até o volume existir, para preservar o teste fictício atual.
