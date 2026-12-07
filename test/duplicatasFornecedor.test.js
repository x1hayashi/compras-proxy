// Roda com: node --test. Sem rede e sem chaves.
// Possível duplicidade EXIGE o mesmo fornecedor nos dois cards (nos dois caminhos: Jaccard e valor unitário).
const test = require("node:test");
const assert = require("node:assert");
const { marcarDuplicatas, mesmoFornecedorCards } = require("../lib/duplicatas");

// Card base: tudo bate (mesmos 2 itens, mesmas qtds, mesmo setor, mesmo destino, obs igual, mesmo
// idProduto com o mesmo preço, mesmo dia). Só o fornecedor varia entre os testes.
function card(num, forn = {}) {
  return {
    idSolicitacaoCompra: String(num), numeroSolicitacao: num, grupo: "aberto",
    filialSigla: "BA", setorNome: "DEP. COMPRA - BA", dataSolicitacao: "2026-11-10",
    destinosPedido: "🚜 TRATOR 12", obs: "filtros do trator 12",
    itens: [
      { produto: "FILTRO DE AR", idProduto: 10, quantidade: 2, valorUnitario: 50 },
      { produto: "FILTRO DE ÓLEO", idProduto: 11, quantidade: 2, valorUnitario: 30 },
    ],
    fornecedorPedido: null, fornecedorCotacao: null, idFichaPedido: null, idFichaCotacao: null,
    ...forn,
  };
}
// Só o caminho do valor unitário: nomes e quantidades diferentes, sem setor/destino/obs em comum.
function cardSoPreco(num, forn = {}) {
  return {
    idSolicitacaoCompra: String(num), numeroSolicitacao: num, grupo: "aberto",
    filialSigla: "BA", setorNome: `SETOR ${num}`, dataSolicitacao: "2026-11-10",
    itens: [{ produto: `NOME ${num}`, idProduto: 77, quantidade: num * 7, valorUnitario: 10 }],
    fornecedorPedido: null, fornecedorCotacao: null, idFichaPedido: null, idFichaCotacao: null,
    ...forn,
  };
}
const alertaDe = (lista, id) => lista.find((c) => c.idSolicitacaoCompra === id).alertaDuplicata;
const nenhum = (lista) => lista.every((c) => c.alertaDuplicata == null);

test("mesmo fornecedor por nome normalizado ('Loja A' × 'LOJA A') → sinaliza com 'mesmo fornecedor'", () => {
  const out = marcarDuplicatas([card(1, { fornecedorPedido: "Loja A" }), card(2, { fornecedorPedido: "LOJA  A." })]);
  const al = alertaDe(out, "1");
  assert.ok(al);
  assert.ok(al.motivos.includes("mesmo fornecedor"));
  assert.ok(al.motivos.includes("mesmos 2 itens"));
});

test("mesmo fornecedor por nome: fornecedorPedido × fornecedorCotacao → sinaliza", () => {
  const out = marcarDuplicatas([card(1, { fornecedorPedido: "Loja A" }), card(2, { fornecedorCotacao: "LOJA A" })]);
  assert.ok(alertaDe(out, "1").motivos.includes("mesmo fornecedor"));
});

test("mesmo fornecedor por id (idFichaPedido × idFichaCotacao), mesmo com nomes diferentes → sinaliza", () => {
  const out = marcarDuplicatas([
    card(1, { idFichaPedido: 555, fornecedorPedido: "LOJA A LTDA" }),
    card(2, { idFichaCotacao: "555", fornecedorCotacao: "Loja A (filial centro)" }),
  ]);
  assert.ok(alertaDe(out, "1").motivos.includes("mesmo fornecedor"));
  // idFichaPedido × idFichaPedido também
  const out2 = marcarDuplicatas([card(1, { idFichaPedido: 9 }), card(2, { idFichaPedido: 9 })]);
  assert.ok(alertaDe(out2, "2"));
});

test("os dois com id: ids diferentes → NÃO sinaliza, mesmo com o mesmo nome", () => {
  const out = marcarDuplicatas([
    card(1, { idFichaPedido: 1, fornecedorPedido: "LOJA A" }),
    card(2, { idFichaPedido: 2, fornecedorPedido: "LOJA A" }),
  ]);
  assert.ok(nenhum(out));
});

test("fornecedores diferentes por nome → NUNCA sinaliza, mesmo com Jaccard 1, mesmo destino, setor, obs e preço", () => {
  const out = marcarDuplicatas([card(1, { fornecedorPedido: "LOJA A" }), card(2, { fornecedorPedido: "LOJA B" })]);
  assert.ok(nenhum(out));
});

test("caminho do valor unitário: fornecedor diferente (nome ou id) → não sinaliza; mesmo fornecedor → sinaliza", () => {
  assert.ok(nenhum(marcarDuplicatas([cardSoPreco(1, { fornecedorPedido: "LOJA A" }), cardSoPreco(2, { fornecedorPedido: "LOJA B" })])));
  assert.ok(nenhum(marcarDuplicatas([cardSoPreco(1, { idFichaCotacao: 1 }), cardSoPreco(2, { idFichaCotacao: 2 })])));
  const ok = marcarDuplicatas([cardSoPreco(1, { idFichaCotacao: 3 }), cardSoPreco(2, { idFichaPedido: 3 })]);
  assert.deepStrictEqual(alertaDe(ok, "1").motivos, [
    "mesmo fornecedor", "mesmo produto com valor unitário parecido: R$ 10,00 vs R$ 10,00", "mesmo dia",
  ]);
});

test("um dos lados sem fornecedor (id e nome vazios) → NÃO sinaliza (preferência do pedido)", () => {
  assert.ok(nenhum(marcarDuplicatas([card(1, { fornecedorPedido: "LOJA A", idFichaPedido: 5 }), card(2, { fornecedorPedido: "", idFichaCotacao: "" })])));
  assert.ok(nenhum(marcarDuplicatas([cardSoPreco(1, { fornecedorPedido: "LOJA A" }), cardSoPreco(2)])));
});

test("os dois sem fornecedor → NÃO sinaliza (nos dois caminhos)", () => {
  assert.ok(nenhum(marcarDuplicatas([card(1), card(2)])));
  assert.ok(nenhum(marcarDuplicatas([cardSoPreco(1), cardSoPreco(2)])));
});

test("um lado só com id e o outro só com nome → sem como cruzar → NÃO sinaliza", () => {
  assert.ok(nenhum(marcarDuplicatas([card(1, { idFichaPedido: 5 }), card(2, { fornecedorCotacao: "LOJA A" })])));
  assert.ok(nenhum(marcarDuplicatas([cardSoPreco(1, { idFichaCotacao: 5 }), cardSoPreco(2, { fornecedorPedido: "LOJA A" })])));
});

test("mesmoFornecedorCards: regra pura (id > nome; ausente ou sem cruzamento → false)", () => {
  const f = mesmoFornecedorCards;
  assert.strictEqual(f({ idFichaPedido: 1 }, { idFichaCotacao: "1" }), true);
  assert.strictEqual(f({ idFichaPedido: 1, idFichaCotacao: 2 }, { idFichaCotacao: 2 }), true);
  assert.strictEqual(f({ idFichaPedido: 1, fornecedorPedido: "X" }, { idFichaPedido: 2, fornecedorPedido: "X" }), false);
  // um com id + nome, outro só com nome → os dois têm nome → compara pelo nome
  assert.strictEqual(f({ idFichaPedido: 1, fornecedorPedido: "Ação Ltda" }, { fornecedorCotacao: "ACAO LTDA" }), true);
  assert.strictEqual(f({ fornecedorPedido: "A" }, { fornecedorPedido: "B" }), false);
  assert.strictEqual(f({ idFichaPedido: 1 }, { fornecedorPedido: "A" }), false);
  assert.strictEqual(f({ fornecedorPedido: "A" }, {}), false);
  assert.strictEqual(f({}, {}), false);
  assert.strictEqual(f({ fornecedorPedido: "  ", idFichaPedido: "" }, { fornecedorPedido: "  " }), false);
});

test("index.js: idFichaPedido vai no pedidoInfoMap e nos cards do Histórico", () => {
  const fonte = ["index.js", "lib/montarHistorico.js"].map((f) => require("node:fs").readFileSync(require("node:path").join(__dirname, "..", f), "utf8")).join("\n"); // montagem em lib/montarHistorico.js
  const ini = fonte.indexOf("const pedidoInfoMap = new Map(");
  assert.ok(ini >= 0);
  assert.match(fonte.slice(ini, fonte.indexOf("}));", ini)), /idFicha: idFichaDoPedido\(p\)/);
  assert.match(fonte, /idFichaPedido: pedInfo \? pedInfo\.idFicha : null/);
  assert.match(fonte, /idFichaPedido: idFichaDoPedido\(p\)/);
});
