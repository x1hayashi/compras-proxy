// Roda com: node --test.
const test = require("node:test");
const assert = require("node:assert");
const { normalizarObs } = require("../lib/obs");

test("normalizarObs apara o texto", () => {
  assert.strictEqual(normalizarObs("  trocar pneu do trator  "), "trocar pneu do trator");
  assert.strictEqual(normalizarObs("linha 1\nlinha 2"), "linha 1\nlinha 2");
  assert.strictEqual(normalizarObs(123), "123");
});

test("normalizarObs: vazio, só espaços, nulo ou ausente → null", () => {
  assert.strictEqual(normalizarObs(""), null);
  assert.strictEqual(normalizarObs("   \n\t"), null);
  assert.strictEqual(normalizarObs(null), null);
  assert.strictEqual(normalizarObs(undefined), null);
});

test("index.js inclui obs (h.obs) no card de solicitação do buscarHistorico", () => {
  // checagem estática: index.js sobe o servidor ao ser importado
  const fonte = ["index.js", "lib/montarHistorico.js"].map((f) => require("node:fs").readFileSync(require("node:path").join(__dirname, "..", f), "utf8")).join("\n"); // montagem em lib/montarHistorico.js
  assert.ok(/require\("\.\/(lib\/)?obs"\)/.test(fonte), "index.js deve importar lib/obs");
  assert.ok(/obs: normalizarObs\(h\.obs\),\n(\s*obs(Cotacao|Pedido): [^\n]*\n)*\s*\}, h\.idSetor, nomeDoSetor\)\);/.test(fonte), "card de solicitação deve ter obs: normalizarObs(h.obs)");
});

// ── Observação da cotação ──
const { obsDaCotacao } = require("../lib/obs");
// a montagem dos cards fica em lib/montarHistorico.js (extraída do buscarHistorico): lê os dois
const fonteIndex = () => ["index.js", "lib/montarHistorico.js"].map((f) => require("node:fs").readFileSync(require("node:path").join(__dirname, "..", f), "utf8")).join("\n");
// Asserts sem despejar o fonte do index.js na saída em caso de falha.
const temNoIndex = (fonte, re) => assert.ok(re.test(fonte), "padrão não encontrado em index.js: " + re.source);
const naoTemNoIndex = (fonte, re) => assert.ok(!re.test(fonte), "padrão indevido em index.js: " + re.source);

test("obsDaCotacao lê `observacao` da cotação, não o `obs` da solicitação", () => {
  assert.strictEqual(obsDaCotacao({ observacao: "  urgente p/ colheita  " }), "urgente p/ colheita");
  assert.strictEqual(obsDaCotacao({ obs: "obs da solicitação" }), null);
  assert.strictEqual(obsDaCotacao({ obs: "obs da solicitação", observacao: "obs da cotação" }), "obs da cotação");
});

test("obsDaCotacao: vazio, só espaços, nulo, ausente ou sem cotação → null", () => {
  assert.strictEqual(obsDaCotacao({ observacao: "" }), null);
  assert.strictEqual(obsDaCotacao({ observacao: "  \n " }), null);
  assert.strictEqual(obsDaCotacao({ observacao: null }), null);
  assert.strictEqual(obsDaCotacao({}), null);
  assert.strictEqual(obsDaCotacao(null), null);
  assert.strictEqual(obsDaCotacao(undefined), null);
});

test("index.js: cotacaoInfoMap guarda a observação da cotação via obsDaCotacao", () => {
  const fonte = fonteIndex();
  temNoIndex(fonte, /const \{ normalizarObs, obsDaCotacao(, obsDoPedido)? \} = require\("\.\/(lib\/)?obs"\)/);
  temNoIndex(fonte, /const cotacaoInfoMap = new Map\([^]*?observacao: obsDaCotacao\(c\),\n\s*\}\]\)\);/);
});

test("index.js: card de solicitação com cotação envia obsCotacao (separado de obs)", () => {
  const fonte = fonteIndex();
  temNoIndex(fonte, /obs: normalizarObs\(h\.obs\),\n\s*obsCotacao: cotInfo \? cotInfo\.observacao : null,\n(\s*obsPedido: [^\n]*\n)?\s*\}, h\.idSetor, nomeDoSetor\)\);/);
  naoTemNoIndex(fonte, /obsCotacao: [^\n]*h\.obs/);
});

test("index.js: card de cotação avulsa envia obsCotacao de c.observacao", () => {
  const fonte = fonteIndex();
  temNoIndex(fonte, /grupo: statusAprovado \? "cotacao_aprovada" : "em_cotacao",[^]*?obsCotacao: obsDaCotacao\(c\),\n\s*\}, c\.idSetor, nomeDoSetor\);/);
});

// ── Observação do pedido ──
// `pedidoscompras` hoje não traz observação; o helper lê o que eventualmente vier.
const { obsDoPedido } = require("../lib/obs");

test("obsDoPedido lê `observacao` do pedido, senão `obs`", () => {
  assert.strictEqual(obsDoPedido({ observacao: "  entregar na sede  " }), "entregar na sede");
  assert.strictEqual(obsDoPedido({ obs: "  frete por conta  " }), "frete por conta");
  assert.strictEqual(obsDoPedido({ observacao: "do pedido (observacao)", obs: "do pedido (obs)" }), "do pedido (observacao)");
  assert.strictEqual(obsDoPedido({ observacao: "   ", obs: "cai no obs" }), "cai no obs");
});

test("obsDoPedido: vazio, só espaços, nulo, ausente ou sem pedido → null", () => {
  assert.strictEqual(obsDoPedido({ observacao: "", obs: "  " }), null);
  assert.strictEqual(obsDoPedido({ observacao: null, obs: null }), null);
  assert.strictEqual(obsDoPedido({ idPedidoCompra: 1, numeroPedido: 123 }), null);
  assert.strictEqual(obsDoPedido({}), null);
  assert.strictEqual(obsDoPedido(null), null);
  assert.strictEqual(obsDoPedido(undefined), null);
});

test("obsDoPedido não usa obs da solicitação nem da cotação", () => {
  // campos que o card carrega com outras observações não são lidos do pedido
  assert.strictEqual(obsDoPedido({ obsCotacao: "da cotação", obsSolicitacao: "da solicitação" }), null);
});

test("index.js: pedidoInfoMap guarda a observação do pedido via obsDoPedido", () => {
  const fonte = fonteIndex();
  temNoIndex(fonte, /const \{ normalizarObs, obsDaCotacao, obsDoPedido \} = require\("\.\/(lib\/)?obs"\)/);
  temNoIndex(fonte, /const pedidoInfoMap = new Map\([^]*?observacao: obsDoPedido\(p\),\n\s*\}\];\n\s*\}\)\);/);
});

test("index.js: card de solicitação que virou pedido envia obsPedido (separado de obs e obsCotacao)", () => {
  const fonte = fonteIndex();
  temNoIndex(fonte, /obs: normalizarObs\(h\.obs\),\n\s*obsCotacao: cotInfo \? cotInfo\.observacao : null,\n\s*obsPedido: pedInfo \? pedInfo\.observacao : null,\n\s*\}, h\.idSetor, nomeDoSetor\)\);/);
  naoTemNoIndex(fonte, /obsPedido: [^\n]*(h\.obs|cotInfo|obsDaCotacao)/);
});

test("index.js: card de pedido avulso envia obsPedido de obsDoPedido(p)", () => {
  const fonte = fonteIndex();
  temNoIndex(fonte, /avulso: true,\n\s*obsPedido: obsDoPedido\(p\),\n\s*\}, p\.idSetor, nomeDoSetor\);/);
});
