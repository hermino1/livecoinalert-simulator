# Situação — migração prévia 22/12/2026

Projeto Railway `lca-previa`, ambiente `preview`, serviço `lca-analisador-moedas-preview`, origem GitHub branch `lca-previa-migracao-20261222`. Volume 100 MB em /data: live. Backup restaurado com 23 moedas, 7 posições abertas, 22 observações; SHA256 idêntico antes/depois do reinício exclusivo do serviço novo: 367d2f9818b9ee3f197be52ca292db99b05c865945f7e854c4de3aede1d35c80. Snapshot da API, não inclui HTML bruto. 

Prévia Sites v68 aponta exclusivamente para novo serviço. Chave secreta armazenada no Railway e Sites; não divulgada. Teste de página: 25 moedas, 7 abertas; clique na nota mostra explicação.

Serviço legado paper-test não possui endpoint de pausa de compras; não aplicar deploy nem alterar esse ambiente. Novo analisador ativo, novas compras bloqueadas por PURCHASES_ENABLED=false, regra verde estrita já no código. Não há dinheiro real. Saídas normais da carteira fictícia continuam; não misturar com simulador principal.

Nota V3: teste de ação com resultado verificável, documentação/entregas, contrato, X público recente, sem API paga. Se bloqueado ou teste indisponível: sem nota. Guardar antiga, pontos, frase, versão. Backfill sequencial de até 4 por ciclo, 60 testes/dia. Métrica inicial 174,8 MB e CPU 0,00152, estimativa compute+volume US$1,80/mês, tráfego adicional; observar e pausar serviço novo se exceder US$5. Em andamento: reavaliação das moedas restantes e conferência de consumo, compra somente após pausa do legado. Nenhuma alteração em Helius, robô, coletor, devs, produção ou paper-test.

## Fechamento da primeira rodada
- 23 moedas restauradas reavaliadas automaticamente: 8 nota 0, 5 nota 1, 4 nota 2 e 6 sem nota; nenhuma função gerou resultado verificável nos testes seguros. O serviço registra 25 moedas, 7 posições abertas e nenhum erro global. Prévia v68 verificada no navegador (lista, sete posições e clique na nota).
- Medição final inicial: RAM média 183 MB, CPU 0,0227 vCPU, saída 443 B/s. Estimativa US$2,36/mês em recursos, não garantia de cobrança; limite diário 60. Continuar acompanhando; não alterar limite do workspace.
- Compras novas no serviço isolado seguem pausadas por segurança; o legado não possui comando de pausa sem deploy. A regra verde está implementada, mas não deve abrir posição enquanto o legado seguir apto a comprar. Próximo: resolver a pausa do legado sem mexer no paper-test e monitorar consumo; percentual vendido pelo dev e reutilização do simulador convencional permanecem pendentes.
