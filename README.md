# LiveCoinAlert Simulator

Simulador de compra e venda fictícias de tokens da Solana. A aplicação inclui o painel web, o radar de observação, as entradas manuais e automáticas simuladas, o acompanhamento de posições, o histórico e os alertas de lançamento. O Helius fornece dados on-chain e a Jupiter fornece cotações para calcular as operações fictícias.

A instalação usa bancos SQLite novos. Cadastre as carteiras públicas que deseja acompanhar no painel. O saldo inicial é fictício e o modo automático começa desativado. Em `/simulador?modo=visita`, a carteira fictícia fica no navegador. As duas telas usam a senha da instalação.

## Rodar localmente

Use Node.js 24 ou superior.

```bash
git clone https://github.com/hermino1/livecoinalert-simulator.git
cd livecoinalert-simulator
cp .env.example .env
```

Crie uma chave no painel da [Helius](https://dashboard.helius.dev/) e coloque o valor em `HELIUS_API_KEY` no arquivo `.env`. Defina também `WALKER_WEB_PASSWORD` com uma senha exclusiva de pelo menos 16 caracteres.

```bash
npm run build
node --env-file=.env server/start.mjs
```

Abra [http://localhost:3000/simulador](http://localhost:3000/simulador). Use o usuário `walker` e a senha definida em `WALKER_WEB_PASSWORD`. Os bancos e os CSVs diários de fechamento ficam em `runtime/`. A página abre com saldo vazio de operações durante a espera pelo primeiro ciclo de observação.

## Implantar em um projeto Railway separado

1. No Railway, crie um **New Project** e escolha **Deploy from GitHub Repo**. Use um fork na sua conta se precisar disponibilizar o repositório à integração do Railway.
2. Selecione o repositório com a raiz padrão e a branch `main`. O Railway usa o `Dockerfile` e publica uma única aplicação web com os processos internos do simulador e da pesquisa.
3. Adicione um **Volume** ao serviço, com ponto de montagem `/data`. Mantenha uma réplica. A aplicação usa o caminho de montagem fornecido pelo Railway para preservar os bancos e CSVs entre implantações.
4. Em **Variables**, configure `HELIUS_API_KEY` com sua chave Helius e `WALKER_WEB_PASSWORD` com sua senha exclusiva. Adicione `JUPITER_API_KEY` se precisar de uma cota maior no provedor de preços. Cadastre as chaves diretamente no Railway. A porta web vem da variável `PORT` atribuída pelo Railway.
5. Implante, gere um domínio HTTPS em **Networking** e verifique se `/health` retorna `{"ok":true}`. Depois, abra `/simulador` e entre como `walker`.

Guias oficiais do [Railway](https://docs.railway.com/quick-start), de [volumes](https://docs.railway.com/storage/volumes) e do [RPC Helius](https://www.helius.dev/docs/api-reference/endpoints).

## Parâmetros da simulação

| Parâmetro | Valor desta versão |
| --- | --- |
| Saldo inicial por instalação | US$ 1.000 fictícios |
| Stop-loss sobre o preço de entrada | 12% |
| Início do monitoramento reforçado do stop | 7% de perda |
| Intervalo de cotação das posições abertas | 10 segundos. 2 segundos no monitoramento reforçado |
| Stop móvel | Ativa a partir de 20% de ganho e segue a máxima com distância de 5% |
| Take-profit fixo | Desativado |
| Liquidez mínima nas entradas | US$ 5.000. O sinal de observação PumpSwap exige US$ 10.000 |
| Slippage configurado para cotação de saída | 1.000 bps (10%) |
| Tamanhos selecionáveis para compra | 1%, 5%, 10%, 20% ou 25% do saldo disponível. Padrão de 1% |
| Carteiras acompanhadas | Até 100 |
| Cópia direta de carteira ou lançamento | Desativada. As entradas usam os sinais de observação ou o formulário manual |

As variáveis de ajuste em `.env.example` controlam os intervalos e os limites de stop. `JUPITER_API_KEY`, `GMGN_API_KEY` e `BUBBLEMAPS_API_KEY` são opcionais. A Jupiter aceita cotações sem chave com uma cota menor. GMGN e Bubblemaps habilitam as respectivas fontes quando configurados. [Jupiter Developer Platform](https://developers.jup.ag/).

## Estrutura

- `dist/` contém as páginas, estilos e módulos JavaScript do front-end.
- `server/` serve o painel, protege as rotas e encaminha as chamadas aos processos locais.
- `railway/` contém o monitor de operações fictícias, a coleta de pesquisa e a geração de CSVs.
- `migrations/` define o esquema SQLite usado pela aplicação web.

O monitor e o coletor se comunicam por loopback com credenciais efêmeras geradas na inicialização. O front-end recebe somente os resultados da consulta. O repositório contém o código e exemplos de configuração com placeholders. O histórico, as carteiras cadastradas e as chaves existentes pertencem a cada instalação.
