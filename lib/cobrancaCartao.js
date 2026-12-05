// ── ETAPA "AGUARDANDO CARTÃO DE CRÉDITO" ─────────────────────
// Um pedido aprovado e todo entregue, mas ainda não pago, vai para
// `pedido_aguardando_cartao` quando o valor em aberto é de um título cujo tipo de
// cobrança (cadastro GSB `tiposcobrancas`) é cartão; senão, `pedido_aguardando_pagamento`.
// Fica fora do index.js para ser testável sem subir o servidor.

// minúsculas e sem acento
function semAcento(v) {
  return String(v == null ? "" : v).toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
}

// Set com os idTipoCobranca cuja descrição contém "cartao". Cadastro vazio → id conhecido "3" ("Cartao Cred").
function idsCobrancaCartao(tiposCobranca) {
  const ids = new Set((tiposCobranca || [])
    .filter((t) => t && semAcento(t.descricaoCobranca).includes("cartao"))
    .map((t) => String(t.idTipoCobranca)));
  if (!ids.size) ids.add("3");
  return ids;
}

// true se o pagamento ainda tem valor em aberto e é de um tipo de cobrança de cartão
function pagamentoCartaoAberto(valorAberto, idTipoCobranca, cobrancaCartao) {
  return valorAberto > 0.01 && cobrancaCartao.has(String(idTipoCobranca));
}

// grupo do pedido aprovado com tudo entregue
function grupoPedidoEntregue(statusPg) {
  if (statusPg.pago) return "pedido_aprovado_concluido";
  return statusPg.cartao ? "pedido_aguardando_cartao" : "pedido_aguardando_pagamento";
}

module.exports = { idsCobrancaCartao, pagamentoCartaoAberto, grupoPedidoEntregue };
