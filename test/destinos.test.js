// Roda com: node --test.
const test = require("node:test");
const assert = require("node:assert");
const { destinosDoPedido } = require("../lib/destinos");

// a montagem dos cards fica em lib/montarHistorico.js (extraída do buscarHistorico): lê os dois
const fonteIndex = () => ["index.js", "lib/montarHistorico.js"].map((f) => require("node:fs").readFileSync(require("node:path").join(__dirname, "..", f), "utf8")).join("\n");
// Asserts sem despejar o fonte do index.js na saída em caso de falha.
const temNoIndex = (fonte, re) => assert.ok(re.test(fonte), "padrão não encontrado em index.js: " + re.source);
const naoTemNoIndex = (fonte, re) => assert.ok(!re.test(fonte), "padrão indevido em index.js: " + re.source);

test("destinosDoPedido: um destino só", () => {
  assert.strictEqual(destinosDoPedido([["📦 ALM"]]), "📦 ALM");
  assert.strictEqual(destinosDoPedido([["📦 ALM"], ["📦 ALM"], ["📦 ALM"]]), "📦 ALM");
  assert.strictEqual(destinosDoPedido(["📦 ALM"]), "📦 ALM"); // texto solto no item
});

test("destinosDoPedido: ordena pela quantidade de itens (desc)", () => {
  assert.strictEqual(destinosDoPedido([["A"], ["A"], ["B"]]), "A, B");
  assert.strictEqual(destinosDoPedido([["B"], ["A"], ["A"]]), "A, B");
  assert.strictEqual(destinosDoPedido([["C"], ["B"], ["A"], ["B"], ["A"], ["A"]]), "A, B, C");
});

test("destinosDoPedido: empate preserva a ordem de aparição", () => {
  assert.strictEqual(destinosDoPedido([["B"], ["A"], ["B"], ["A"]]), "B, A");
  assert.strictEqual(destinosDoPedido([["X"], ["Y"], ["Z"]]), "X, Y, Z");
});

test("destinosDoPedido: item com dois destinos distintos conta os dois", () => {
  assert.strictEqual(destinosDoPedido([["A", "B"], ["A"]]), "A, B");
  assert.strictEqual(destinosDoPedido([["A", "B"], ["B"]]), "B, A");
});

test("destinosDoPedido: destino repetido no mesmo item conta 1", () => {
  assert.strictEqual(destinosDoPedido([["A", "A"]]), "A");
  // A repetido no item 1 não vence B presente em dois itens
  assert.strictEqual(destinosDoPedido([["A", "A", "A"], ["B"], ["B"]]), "B, A");
});

test("destinosDoPedido: vazio, só espaços, nulo, ausente ou não-array → null", () => {
  assert.strictEqual(destinosDoPedido([]), null);
  assert.strictEqual(destinosDoPedido([[]]), null);
  assert.strictEqual(destinosDoPedido([[""], ["   "], [null], [undefined]]), null);
  assert.strictEqual(destinosDoPedido([null, undefined, "  "]), null);
  assert.strictEqual(destinosDoPedido(null), null);
  assert.strictEqual(destinosDoPedido(undefined), null);
  assert.strictEqual(destinosDoPedido("A"), null);
  assert.strictEqual(destinosDoPedido({ 0: ["A"] }), null);
});

test("destinosDoPedido: apara os textos e ignora vazios no meio", () => {
  assert.strictEqual(destinosDoPedido([["  A  "], ["A"], [" B", ""]]), "A, B");
  assert.strictEqual(destinosDoPedido([["A ", " A"]]), "A");
});

test("index.js importa lib/destinos", () => {
  temNoIndex(fonteIndex(), /const \{ destinosDoPedido \} = require\("\.\/(lib\/)?destinos"\)/);
});

test("index.js: destinos agrupados por item do pedido a partir de destinoPorItemPedido", () => {
  const fonte = fonteIndex();
  temNoIndex(fonte, /destinoPorItemPedido\.get\(String\(pi\.idPedidoCompraItem\)\)/);
  temNoIndex(fonte, /function destinosTextoDoPedido\(idPedidoCompra\) \{\n\s*return destinosDoPedido\(/);
});

test("index.js: pedidoInfoMap guarda destinos", () => {
  temNoIndex(fonteIndex(), /const pedidoInfoMap = new Map\([^]*?destinos: destinosTextoDoPedido\(p\.idPedidoCompra\),[^]*?\}\];\n\s*\}\)\);/);
});

test("index.js: card de solicitação que virou pedido envia destinosPedido", () => {
  temNoIndex(fonteIndex(), /destinosPedido: pedInfo \? pedInfo\.destinos : null,\n\s*avulso: false,/);
});

test("index.js: card de pedido avulso envia destinosPedido", () => {
  temNoIndex(fonteIndex(), /destinosPedido: destinosTextoDoPedido\(p\.idPedidoCompra\),\n\s*avulso: true,/);
});

test("index.js: destinosPedido não vem de obs da solicitação/cotação/pedido", () => {
  const fonte = fonteIndex();
  naoTemNoIndex(fonte, /destinosPedido: [^\n]*(h\.obs|obs\b|cotInfo|obsDaCotacao|obsDoPedido|observacao)/);
  naoTemNoIndex(fonte, /destinos: [^\n]*(obs|observacao)/);
  naoTemNoIndex(fonte, /obsPedido: [^\n]*destino/);
});
