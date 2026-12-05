// Roda com: node --test.
const test = require("node:test");
const assert = require("node:assert");
const { idsCobrancaCartao, pagamentoCartaoAberto, grupoPedidoEntregue } = require("../lib/cobrancaCartao");

test("idsCobrancaCartao pega descrições com 'cartão' (sem acento/caixa)", () => {
  const ids = idsCobrancaCartao([
    { idTipoCobranca: 1, descricaoCobranca: "Boleto" },
    { idTipoCobranca: 3, descricaoCobranca: "Cartao Cred" },
    { idTipoCobranca: 7, descricaoCobranca: "CARTÃO DÉBITO" },
    { idTipoCobranca: 9, descricaoCobranca: null },
  ]);
  assert.deepStrictEqual([...ids].sort(), ["3", "7"]);
});

test("idsCobrancaCartao: cadastro vazio/nulo cai no id 3", () => {
  assert.deepStrictEqual([...idsCobrancaCartao([])], ["3"]);
  assert.deepStrictEqual([...idsCobrancaCartao(null)], ["3"]);
  assert.deepStrictEqual([...idsCobrancaCartao([{ idTipoCobranca: 1, descricaoCobranca: "Boleto" }])], ["3"]);
});

test("pagamentoCartaoAberto exige valor aberto > 0,01 e tipo cartão", () => {
  const ids = new Set(["3"]);
  assert.strictEqual(pagamentoCartaoAberto(150, 3, ids), true);
  assert.strictEqual(pagamentoCartaoAberto(0.01, "3", ids), false);
  assert.strictEqual(pagamentoCartaoAberto(150, 1, ids), false);
});

test("grupoPedidoEntregue desvia para pedido_aguardando_cartao", () => {
  assert.strictEqual(grupoPedidoEntregue({ pago: true, cartao: true }), "pedido_aprovado_concluido");
  assert.strictEqual(grupoPedidoEntregue({ pago: false, cartao: true }), "pedido_aguardando_cartao");
  assert.strictEqual(grupoPedidoEntregue({ pago: false, cartao: false }), "pedido_aguardando_pagamento");
});
