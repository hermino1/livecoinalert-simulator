# Migração prévia — 22/12/2026

Projeto `lca-previa`, ambiente `preview`, serviço `lca-analisador-moedas-preview`. Origem GitHub isolada. Volume `/data` 100 MB e origem estão em configuração pendente, sem deploy.

Backup externo privado validado: 23 moedas, 7 posições abertas, 22 observações (API, sem snapshots HTML). Não armazenado no repositório público. Código de restauração autenticada, atomicidade e verificação do volume; inicialização pausada por padrão; novas entradas fictícias só verdes quando ativo.

Bloqueio: limite rígido Railway documentado no workspace compartilhado, não no projeto. Não alterar esse limite nem ativar o serviço até resolver o teto autorizado de US$5. Próximo: configurar SITE_SCORE_TOKEN no novo serviço, deploy isolado, restauração e teste de reinício, congelar compras antigas sem apagar dados, apontar prévia e implementar regra de nota nova. Último erro paper-test relatado pelo proprietário: environment configuration is too large. Nenhuma alteração nesse ambiente.