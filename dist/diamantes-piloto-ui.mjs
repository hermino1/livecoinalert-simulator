const motivosPiloto = {
 compra_repetida_carteira_token:'Compra repetida da mesma carteira neste token. Sinal ignorado.',
 diamante_aguardando_preco_alerta:'Capturando o preço do alerta.',
 diamante_aguardando_dois_minutos:'Alerta registrado. Aguardando dois minutos para cotar a entrada.',
 diamante_aguardando_cotacao_compra:'Compra da carteira confirmada. Aguardando cotação para a entrada simulada.',
 posicao_aberta_no_token:'Já existe uma posição aberta nesta moeda.',
 diamante_sem_preco_alerta:'Entrada pulada porque faltou o preço no momento do alerta.',
 diamante_sem_cotacao_compra:'Entrada pulada porque faltou cotação para comprar US$ 20.',
 diamante_sem_cotacao_venda:'Entrada pulada porque faltou cotação para vender toda a quantidade.',
 diamante_preco_fora_da_faixa:'Entrada pulada porque o preço ficou fora da faixa de ±5% do alerta.',
 diamante_entrada_simulada:'Entrada simulada de US$ 20 aprovada.',
 diamante_quantidade_indeterminada:'Entrada pulada porque faltou a precisão do token.',

 compra_confirmada_da_carteira_ausente:'Aguardando uma compra finalizada da carteira cadastrada.',
 compra_sem_confirmacao:'Há um registro de compra, mas falta a evidência de confirmação.',
 carteira_sem_prova_de_signatario:'A compra foi recebida. Falta provar que a carteira assinou a transação finalizada.',
 prova_de_carteira_de_outra_transacao:'A prova da carteira tem assinatura ou slot diferente da compra.',
 assinante_diferente_da_carteira_cadastrada:'O signatário da compra difere da carteira cadastrada.',
 endereco_sem_conta_de_carteira_do_sistema:'A conta do signatário não é uma carteira não executável do Sistema Solana.',
 endereco_identificado_como_token_ou_programa:'O endereço foi identificado como token, conta de token ou programa.',
 pagamento_do_swap_sem_prova:'Falta comprovar o débito do ativo usado no swap.',
 transferencia_sem_pagamento_do_swap:'Houve recebimento de tokens sem débito no swap. A transferência foi ignorada.',
 pagamento_do_swap_inconsistente:'O débito comprovado não corresponde ao ativo ou ao valor do swap.',
 carteira_pausada:'A carteira estava pausada quando a compra foi processada.',
 carteira_bloqueada:'A carteira consta no cadastro de risco do DNA.',
 cotacao_ausente:'Falta cotação da moeda no intervalo de entrada.',
 cotacao_fora_da_janela:'A cotação salva está fora dos 60 segundos anteriores à compra.',
 capitalizacao_fora_da_faixa:'A capitalização na entrada ficou fora da faixa usada na análise.',
 liquidez_preco_ou_pool_sem_prova:'Falta liquidez e preço positivos ou um endereço válido de pool.',
 prazo_da_compra_expirado:'Passaram dez minutos desde a compra.',
 compra_no_futuro:'O horário da compra está no futuro.',
 saldo_ficticio_insuficiente_ou_indeterminado:'Saldo fictício insuficiente ou indeterminado.',
 compra_confirmada_cotacao_valida_carteira_verificada:'Compra aprovada. Carteira verificada e cotação de entrada válida.',
};

export function descreverMotivoPiloto(motivo) {
 return motivo.split(':').map(codigo=>motivosPiloto[codigo]??codigo).join(' ');
}
