// Roda com: node --test. Sem rede e sem chaves.
// Caminho alternativo do alerta de duplicidade: mesmo idProduto com valor unitário parecido.
const test = require("node:test");
const assert = require("node:assert");
const dup = require("../lib/duplicatas");
const { marcarDuplicatas, TOLERANCIA_VALOR_UNITARIO_REL, precoDoItem, formatarReais } = dup;
const { aplicarDecisoes } = require("../lib/decisoesDuplicidade");

// Fornecedor padrão dos cards de teste: o mesmo fornecedor agora é OBRIGATÓRIO para sinalizar.
const FORN = "FORNECEDOR PADRÃO LTDA";
// itens: [{ produto, idProduto, quantidade, valorUnitario, cotacaoValorUnitario }]
function solic(num, data, itens, extra = {}) {
  return {
    idSolicitacaoCompra: String(num), numeroSolicitacao: num, grupo: "aberto",
    filialSigla: "BA", setorNome: "SETOR X", dataSolicitacao: data, dataCotacao: null, dataPedido: null,
    itens, fornecedorPedido: FORN, ...extra,
  };
}
function pedido(num, data, itens, extra = {}) {
  return {
    idSolicitacaoCompra: `pedido-${num}`, numeroSolicitacao: null, numeroPedido: num, idPedidoCompra: num,
    grupo: "pedido_aprovado_concluido", filialSigla: "BA", setorNome: "SETOR Y",
    dataSolicitacao: null, dataPedido: data, itens, fornecedorPedido: FORN, ...extra,
  };
}
const item = (produto, idProduto, quantidade, valorUnitario, extra = {}) => ({ produto, idProduto, quantidade, valorUnitario, ...extra });
const alertaDe = (lista, id) => lista.find((c) => c.idSolicitacaoCompra === id).alertaDuplicata;
const motivoValor = (al) => al && al.motivos.find((m) => m.startsWith("mesmo produto com valor unitário parecido"));

test("constante: TOLERANCIA_VALOR_UNITARIO_REL === 0.05", () => {
  assert.strictEqual(TOLERANCIA_VALOR_UNITARIO_REL, 0.05);
});

test("precoDoItem: valorUnitario do pedido, senão cotacaoValorUnitario; só finito e > 0", () => {
  assert.strictEqual(precoDoItem({ valorUnitario: 10, cotacaoValorUnitario: 9 }), 10);
  assert.strictEqual(precoDoItem({ valorUnitario: null, cotacaoValorUnitario: 9 }), 9);
  assert.strictEqual(precoDoItem({ valorUnitario: "12.5" }), 12.5);
  assert.strictEqual(precoDoItem({ valorUnitario: 0, cotacaoValorUnitario: 0 }), null);
  assert.strictEqual(precoDoItem({ valorUnitario: -3 }), null);
  assert.strictEqual(precoDoItem({ valorUnitario: "abc" }), null);
  assert.strictEqual(precoDoItem({}), null);
  assert.strictEqual(formatarReais(10), "R$ 10,00");
  assert.strictEqual(formatarReais(10.4), "R$ 10,40");
  assert.strictEqual(formatarReais(1234.5), "R$ 1.234,50");
});

test("mesmo idProduto, preço igual, 15 dias, mesma filial → sinaliza com o motivo do valor", () => {
  // nomes diferentes (Jaccard 0) e quantidades bem diferentes: só o caminho novo
  const a = solic(1, "2026-11-01", [item("PARAFUSO SEXTAVADO 1/2", 77, 10, 10)]);
  const b = pedido(900, "2026-11-16", [item("PARAF. SEXT. 1/2 POL", 77, 500, 10)]);
  const out = marcarDuplicatas([a, b]);
  const al = alertaDe(out, "1");
  assert.ok(al, "deveria sinalizar");
  assert.strictEqual(al.idPar, "pedido-900");
  assert.deepStrictEqual(al.motivos, ["mesmo fornecedor", "mesmo produto com valor unitário parecido: R$ 10,00 vs R$ 10,00", "15 dias de diferença"]);
  assert.strictEqual(al.mensagem, "Possível duplicidade com Pedido nº 900: mesmo fornecedor, mesmo produto com valor unitário parecido: R$ 10,00 vs R$ 10,00, 15 dias de diferença");
  assert.strictEqual(alertaDe(out, "pedido-900").idPar, "1");
});

test("5% de diferença sinaliza; 5,1% não", () => {
  const cinco = marcarDuplicatas([
    solic(1, "2026-11-01", [item("A", 5, 1, 100)]),
    solic(2, "2026-11-02", [item("B", 5, 99, 95)]),
  ]);
  assert.ok(alertaDe(cinco, "1"));
  assert.strictEqual(motivoValor(alertaDe(cinco, "1")), "mesmo produto com valor unitário parecido: R$ 100,00 vs R$ 95,00");
  const cincoVirgulaUm = marcarDuplicatas([
    solic(1, "2026-11-01", [item("A", 5, 1, 100)]),
    solic(2, "2026-11-02", [item("B", 5, 99, 94.9)]),
  ]);
  assert.strictEqual(alertaDe(cincoVirgulaUm, "1"), null);
  assert.strictEqual(alertaDe(cincoVirgulaUm, "2"), null);
});

test("preço da cotação vale quando o pedido não tem; dois zeros não entram", () => {
  const cot = marcarDuplicatas([
    solic(1, "2026-11-01", [item("A", 5, 1, null, { cotacaoValorUnitario: 10 })]),
    solic(2, "2026-11-02", [item("B", 5, 50, null, { cotacaoValorUnitario: 10.4 })]),
  ]);
  assert.strictEqual(motivoValor(alertaDe(cot, "1")), "mesmo produto com valor unitário parecido: R$ 10,00 vs R$ 10,40");
  const zeros = marcarDuplicatas([
    solic(1, "2026-11-01", [item("A", 5, 1, 0)]),
    solic(2, "2026-11-02", [item("B", 5, 50, 0)]),
  ]);
  assert.strictEqual(alertaDe(zeros, "1"), null);
});

test("sem preço ou sem idProduto → o caminho novo não dispara (não casa por nome)", () => {
  const semPreco = marcarDuplicatas([
    solic(1, "2026-11-01", [item("A", 5, 1, 10)]),
    solic(2, "2026-11-02", [item("B", 5, 50, null)]),
  ]);
  assert.strictEqual(alertaDe(semPreco, "1"), null);
  // mesmo nome e mesmo preço, mas sem id e quantidades muito diferentes → nada
  const semId = marcarDuplicatas([
    solic(1, "2026-11-01", [item("PARAFUSO", null, 1, 10)]),
    solic(2, "2026-11-02", [item("PARAFUSO", undefined, 50, 10)]),
  ]);
  assert.strictEqual(alertaDe(semId, "1"), null);
  // ids diferentes com o mesmo preço → nada
  const idsDiferentes = marcarDuplicatas([
    solic(1, "2026-11-01", [item("A", 5, 1, 10)]),
    solic(2, "2026-11-02", [item("B", 6, 50, 10)]),
  ]);
  assert.strictEqual(alertaDe(idsDiferentes, "1"), null);
});

test("Jaccard baixo, mas um idProduto com preço parecido → agora sinaliza", () => {
  const a = solic(1, "2026-11-01", [item("P1", 1, 10, 3), item("P2", 2, 10, 4), item("P3", 3, 10, 50)]);
  const b = solic(2, "2026-11-03", [item("P3", 3, 10, 51), item("Q1", 11, 1, 7), item("Q2", 12, 1, 8)]);
  // Jaccard = 1/5 = 0,2 (o caminho antigo não sinalizaria)
  const out = marcarDuplicatas([a, b]);
  const al = alertaDe(out, "1");
  assert.ok(al);
  assert.deepStrictEqual(al.motivos, ["mesmo fornecedor", "mesmo produto com valor unitário parecido: R$ 50,00 vs R$ 51,00", "2 dias de diferença"]);
});

test("vários preços do mesmo idProduto: qualquer par na tolerância dispara; motivo usa o par mais próximo", () => {
  const a = solic(1, "2026-11-01", [item("A", 5, 1, 100), item("A", 5, 1, 10)]);
  const b = solic(2, "2026-11-02", [item("B", 5, 9, 10.3), item("B", 5, 9, 200), item("B", 5, 9, 10.1)]);
  const out = marcarDuplicatas([a, b]);
  assert.strictEqual(motivoValor(alertaDe(out, "1")), "mesmo produto com valor unitário parecido: R$ 10,00 vs R$ 10,10");
  // e do ponto de vista do outro card, o par aparece na ordem dele
  assert.strictEqual(alertaDe(out, "2").idPar, "1");
});

test("caminho antigo já sinalizava e o preço também bate → acrescenta o motivo sem trocar os outros", () => {
  const itensA = [item("P1", 1, 10, 10), item("P2", 2, 10, 20)];
  const itensB = [item("P1", 1, 10, 10.2), item("P2", 2, 10, 99)];
  const out = marcarDuplicatas([solic(1, "2026-11-01", itensA), solic(2, "2026-11-01", itensB)]);
  assert.deepStrictEqual(alertaDe(out, "1").motivos, [
    "mesmos 2 itens", "mesmas quantidades", "mesmo setor", "mesmo fornecedor",
    "mesmo produto com valor unitário parecido: R$ 10,00 vs R$ 10,20", "mesmo dia",
  ]);
  // sem preço parecido, os motivos antigos ficam exatamente como antes
  const semValor = marcarDuplicatas([
    solic(1, "2026-11-01", [item("P1", 1, 10, 10), item("P2", 2, 10, 20)]),
    solic(2, "2026-11-01", [item("P1", 1, 10, 50), item("P2", 2, 10, 99)]),
  ]);
  assert.deepStrictEqual(alertaDe(semValor, "1").motivos, ["mesmos 2 itens", "mesmas quantidades", "mesmo setor", "mesmo fornecedor", "mesmo dia"]);
});

test("16 dias / mesma cadeia / filial diferente / sem data → continua sem sinalizar", () => {
  const it1 = [item("A", 5, 1, 10)];
  const it2 = [item("B", 5, 9, 10)];
  const dezesseis = marcarDuplicatas([solic(1, "2026-11-01", it1), solic(2, "2026-11-17", it2)]);
  assert.strictEqual(alertaDe(dezesseis, "1"), null);
  const filial = marcarDuplicatas([solic(1, "2026-11-01", it1), solic(2, "2026-11-02", it2, { filialSigla: "SP" })]);
  assert.strictEqual(alertaDe(filial, "1"), null);
  const semData = marcarDuplicatas([solic(1, "2026-11-01", it1), solic(2, null, it2)]);
  assert.strictEqual(alertaDe(semData, "1"), null);
  // mesma solicitação: solicitação 1 e o pedido 900 que nasceu dela (id "1-p900")
  const cadeiaSolic = marcarDuplicatas([
    solic(1, "2026-11-01", it1),
    { ...pedido(900, "2026-11-02", it2), idSolicitacaoCompra: "1-p900", numeroSolicitacao: 1 },
  ]);
  assert.strictEqual(alertaDe(cadeiaSolic, "1"), null);
  // mesmo pedido
  const cadeiaPed = marcarDuplicatas([
    pedido(900, "2026-11-01", it1),
    solic(2, "2026-11-02", [item("B", 5, 9, 10, { idPedidoCompra: 900 })]),
  ]);
  assert.strictEqual(alertaDe(cadeiaPed, "pedido-900"), null);
  // mesma cotação com itens diferentes (rateio) → não sinaliza
  const rateio = marcarDuplicatas([
    solic(1, "2026-11-01", [item("A", 5, 1, null, { idCotacao: 40, cotacaoValorUnitario: 10 })]),
    solic(2, "2026-11-02", [item("A", 5, 9, null, { idCotacao: 40, cotacaoValorUnitario: 10 }), item("C", 8, 1, null, { idCotacao: 40 })]),
  ]);
  assert.strictEqual(alertaDe(rateio, "1"), null);
});

test("decisões gravadas continuam valendo por par (diferentes some; duplicidade confirma)", () => {
  const cards = marcarDuplicatas([
    solic(1, "2026-11-01", [item("A", 5, 1, 10)]),
    solic(2, "2026-11-02", [item("B", 5, 9, 10.2)]),
    solic(3, "2026-11-03", [item("C", 5, 4, 10.1)]),
  ]);
  assert.strictEqual(alertaDe(cards, "1").pares.length, 2);
  const dec = [
    { idA: "1", idB: "2", decisao: "diferentes", decididoPorNome: "Ana", decididoEm: "2026-12-01T10:00:00Z" },
    { idA: "1", idB: "3", decisao: "duplicidade", decididoPorNome: "Ana", decididoEm: "2026-12-01T10:00:00Z" },
  ];
  const out = aplicarDecisoes(cards, dec);
  const c1 = out.find((c) => c.idSolicitacaoCompra === "1");
  assert.deepStrictEqual(c1.alertaDuplicata.pares.map((p) => p.idPar), ["3"]);
  assert.strictEqual(c1.alertaDuplicata.confirmado, true);
  assert.ok(c1.alertaDuplicata.mensagem.startsWith("Duplicidade confirmada com Solicitação Nº 3"));
  assert.deepStrictEqual(c1.registroDuplicidade.diferentes.map((d) => d.idPar), ["2"]);
  const c2 = out.find((c) => c.idSolicitacaoCompra === "2");
  assert.ok(!c2.alertaDuplicata.pares.some((p) => p.idPar === "1"));
});

test("index.js: itens da solicitação e do pedido avulso levam idProduto", () => {
  const fonte = require("fs").readFileSync(require("path").join(__dirname, "..", "lib", "montarHistorico.js"), "utf8"); // extraído do index.js
  const ini = fonte.indexOf("const itemFormatado = {");
  assert.ok(ini >= 0);
  assert.match(fonte.slice(ini, fonte.indexOf("};", ini)), /idProduto: it\.idProduto/);
  const ini2 = fonte.indexOf("const itensFormatados = itensDoPedido.map(");
  assert.ok(ini2 >= 0);
  assert.match(fonte.slice(ini2, fonte.indexOf("});", ini2)), /idProduto: pi\.idProduto/);
});
