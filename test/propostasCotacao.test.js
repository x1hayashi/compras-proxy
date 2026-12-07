// Roda com: node --test. Sem rede; não imprime o fonte do index.js.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const {
  montarColunas, propostaDaColuna, menorUnitario, totalDaColuna, menorTotal,
} = require("../lib/propostasCotacao");

const prop = (idCotacaoFornecedor, fornecedor, valorUnitario, valorTotal, marcaObservacao, extra = {}) => ({
  idCotacaoFornecedor, idFicha: extra.idFicha != null ? extra.idFicha : null, fornecedor,
  valorUnitario, valorTotal, aprovado: false, observacao: null, marcaObservacao: marcaObservacao || null, ...extra,
});

const CURINGA = "Curinga Pneumaticos Ltda";
const MR = "Mr Felipe E Eugenio Ltda";
const MSC = "Msc Comercio De Pneus E Servicos Ltda";

// Cotação nº 6330 — item 17506, qtd 1.
const cot6330 = [{
  idProduto: 17506, quantidade: 1, produto: "PNEU PARA COLHEITADEIRA DE BATATA",
  propostasCotacao: [
    prop(16601, CURINGA, 6350, 6350, "TIANLI", { idFicha: 1 }),
    prop(16602, MR, 8290, 8290, "ADVANCE", { idFicha: 2 }),
    prop(16603, MSC, 12990, 12990, "TRELLEBORG", { idFicha: 3 }),
    prop(16604, MSC, 8900, 8900, "TIANLI", { idFicha: 3 }),
    prop(16605, CURINGA, 4850, 4850, "CEAT", { idFicha: 1 }),
  ],
}];

const resumo = (itens) => montarColunas(itens).map((c) => {
  const p = propostaDaColuna(itens[0], c);
  return { rotulo: c.rotulo, id: c.idCotacaoFornecedor, unit: p && p.valorUnitario, total: p && p.valorTotal, soma: totalDaColuna(itens, c) };
});

test("6330: 5 colunas, uma por proposta, unitário e total da mesma linha", () => {
  assert.deepStrictEqual(resumo(cot6330), [
    { rotulo: `${CURINGA} — CEAT`, id: 16605, unit: 4850, total: 4850, soma: 4850 },
    { rotulo: `${CURINGA} — TIANLI`, id: 16601, unit: 6350, total: 6350, soma: 6350 },
    { rotulo: `${MR} — ADVANCE`, id: 16602, unit: 8290, total: 8290, soma: 8290 },
    { rotulo: `${MSC} — TIANLI`, id: 16604, unit: 8900, total: 8900, soma: 8900 },
    { rotulo: `${MSC} — TRELLEBORG`, id: 16603, unit: 12990, total: 12990, soma: 12990 },
  ]);
});

test("6330: menor unitário é 4.850 (Curinga — CEAT) e menor total também", () => {
  assert.strictEqual(menorUnitario(cot6330[0]), 4850);
  const colunas = montarColunas(cot6330);
  const totais = colunas.map((c) => totalDaColuna(cot6330, c));
  const mt = menorTotal(totais);
  assert.strictEqual(mt, 4850);
  assert.strictEqual(colunas[totais.indexOf(mt)].rotulo, `${CURINGA} — CEAT`);
});

// Cotação nº 6875 — produto 21193, qtd 4.
const DIAMANTINA = "Diamantina Veiculos Ltda";
const HC = "HC Pneus S.A";
const cot6875 = [{
  idProduto: 21193, quantidade: 4, produto: "PNEU",
  propostasCotacao: [
    prop(17071, DIAMANTINA, 1584, 6336, "ICHELIN / LTX TRAIL", { idFicha: 10 }),
    prop(17070, DIAMANTINA, 1120, 4480, "DUNLOP / GRANTECH AT", { idFicha: 10 }),
    prop(17080, HC, 1090, 4360, "GODDYEAR / ATR", { idFicha: 11 }),
  ],
}];

test("6875: as duas propostas da Diamantina ficam separadas; menor unitário geral é 1.090", () => {
  const r = resumo(cot6875);
  const diam = r.filter((c) => c.rotulo.startsWith(DIAMANTINA));
  assert.deepStrictEqual(diam, [
    { rotulo: `${DIAMANTINA} — DUNLOP / GRANTECH AT`, id: 17070, unit: 1120, total: 4480, soma: 4480 },
    { rotulo: `${DIAMANTINA} — ICHELIN / LTX TRAIL`, id: 17071, unit: 1584, total: 6336, soma: 6336 },
  ]);
  assert.strictEqual(menorUnitario(cot6875[0]), 1090);
  const colunas = montarColunas(cot6875);
  const totais = colunas.map((c) => totalDaColuna(cot6875, c));
  assert.strictEqual(colunas[totais.indexOf(menorTotal(totais))].rotulo, `${HC} — GODDYEAR / ATR`);
});

test("mesmo fornecedor, duas propostas sem marca → (proposta 1) e (proposta 2)", () => {
  const itens = [{ propostasCotacao: [prop(501, "Fornecedor X", 20, 20), prop(500, "Fornecedor X", 10, 10), prop(502, "Outro", 15, 15)] }];
  const colunas = montarColunas(itens);
  assert.deepStrictEqual(colunas.map((c) => c.rotulo), ["Fornecedor X (proposta 1)", "Fornecedor X (proposta 2)", "Outro"]);
  assert.deepStrictEqual(colunas.map((c) => propostaDaColuna(itens[0], c).valorUnitario), [10, 20, 15]);
});

test("uma proposta só, sem marca → só o nome", () => {
  const colunas = montarColunas([{ propostasCotacao: [prop(1, "Fornecedor Único", 5, 5)] }]);
  assert.deepStrictEqual(colunas.map((c) => c.rotulo), ["Fornecedor Único"]);
});

test("totais somam por proposta (coluna), sem misturar linhas do mesmo fornecedor", () => {
  const itens = [
    { quantidade: 2, propostasCotacao: [prop(1, "F", 10, 20, "A"), prop(2, "F", 7, 14, "B")] },
    { quantidade: 1, propostasCotacao: [prop(1, "F", 100, 100, "A"), prop(2, "F", 300, 300, "B")] },
  ];
  const colunas = montarColunas(itens);
  assert.deepStrictEqual(colunas.map((c) => [c.rotulo, totalDaColuna(itens, c)]), [["F — A", 120], ["F — B", 314]]);
  assert.strictEqual(menorTotal(colunas.map((c) => totalDaColuna(itens, c))), 120);
});

test("sem idCotacaoFornecedor (dado antigo): ainda separa as propostas do mesmo fornecedor", () => {
  const itens = [{ propostasCotacao: [
    prop(null, CURINGA, 6350, 6350, "TIANLI", { idFicha: 1 }),
    prop(null, CURINGA, 4850, 4850, "CEAT", { idFicha: 1 }),
    prop(null, "Igual", 1, 1, null, { idFicha: 9 }),
    prop(null, "Igual", 1, 1, null, { idFicha: 9 }),
  ] }];
  const colunas = montarColunas(itens);
  assert.strictEqual(colunas.length, 4);
  assert.deepStrictEqual(colunas.map((c) => [c.rotulo, propostaDaColuna(itens[0], c).valorTotal]), [
    [`${CURINGA} — CEAT`, 4850], [`${CURINGA} — TIANLI`, 6350], ["Igual (proposta 1)", 1], ["Igual (proposta 2)", 1],
  ]);
});

// ---- checagem estática do proxy (nunca imprime o fonte) ----
const temNoIndex = (fonte, re) => assert.ok(re.test(fonte), "padrão não encontrado em index.js: " + re.source);

test("index.js: cada proposta de propostasCotacao leva idCotacaoFornecedor", () => {
  const fonte = fs.readFileSync(path.join(__dirname, "..", "lib", "montarHistorico.js"), "utf8"); // extraído do index.js
  temNoIndex(fonte, /const proposta = \{\s*idCotacaoFornecedor: cp\.idCotacaoFornecedor,[\s\S]{0,400}?marcaObservacao:[^\n]*\n\s*\};\s*const lista = \(itemCotacaoTodasPropostas\.get\(key\)/);
  temNoIndex(fonte, /propostasCotacao: itemCotacaoTodasPropostas\.get\(`\$\{c\.idCotacao\}_\$\{it\.idProduto\}`\) \|\| \[\]/);
});
