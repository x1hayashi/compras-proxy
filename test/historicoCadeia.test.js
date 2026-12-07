// Roda com: node --test. Sem rede: `lerTabela` é um mock que filtra linhas por `_ref` (DDMMYYYY).
const test = require("node:test");
const assert = require("node:assert");
const {
  completarCadeia, criarEstado, resumoFaltas, mesclarFatia, cruzaSemente, diaDeParam,
} = require("../lib/historicoCadeia");

// "banco" fake: { tabela: [linhas com _ref "YYYY-MM-DD"] }; lerTabela devolve as do intervalo
function criarBanco(banco) {
  const chamadas = [];
  const lerTabela = async (nome, dIni, dFim, dIniDw, dFimDw) => {
    chamadas.push({ nome, dIni, dFim, dIniDw, dFimDw });
    const ini = diaDeParam(dIniDw || dIni), fim = diaDeParam(dFimDw || dFim);
    return (banco[nome] || []).filter((l) => { const d = diaDeParam(l._ref); return d >= ini && d <= fim; });
  };
  const semente = (dIni, dFim) => {
    const out = {};
    const ini = diaDeParam(dIni), fim = diaDeParam(dFim);
    Object.keys(banco).forEach((t) => { out[t] = banco[t].filter((l) => { const d = diaDeParam(l._ref); return d >= ini && d <= fim; }); });
    return out;
  };
  return { lerTabela, chamadas, semente };
}
const ids = (linhas, campo) => linhas.map((l) => String(l[campo])).sort();

// Caso real: Solicitação 49101 (out/2026) → Cotação 6630 (out/2026) → Pedido 42706 (19/11/2026)
function bancoCasoReal() {
  return {
    solicitacoescompras: [
      { _ref: "2026-10-01", idSolicitacaoCompra: 49101, numeroSolicitacao: 49101, dataSolicitacao: "2026-10-22" },
      { _ref: "2026-10-01", idSolicitacaoCompra: 49999, numeroSolicitacao: 49999 }, // fora da cadeia
    ],
    solicitacoescomprasitens: [
      { _ref: "2026-10-01", idSolicitacaoCompraItem: 1, idSolicitacaoCompra: 49101, status: "Aprovado" },
      { _ref: "2026-10-01", idSolicitacaoCompraItem: 2, idSolicitacaoCompra: 49101, status: "Aprovado" },
      { _ref: "2026-10-01", idSolicitacaoCompraItem: 3, idSolicitacaoCompra: 49101, status: "Aprovado" },
      { _ref: "2026-10-01", idSolicitacaoCompraItem: 4, idSolicitacaoCompra: 49101, status: "Aprovado" },
      { _ref: "2026-10-01", idSolicitacaoCompraItem: 5, idSolicitacaoCompra: 49101, status: "Aguardando aprovação" }, // irmão sem pedido
      { _ref: "2026-10-01", idSolicitacaoCompraItem: 99, idSolicitacaoCompra: 49999, status: "Aprovado" }, // fora
    ],
    cotacoes: [
      { _ref: "2026-10-22", idCotacao: 6630, numeroCotacao: 6630, status: "Aprovada" },
      { _ref: "2026-10-22", idCotacao: 7777, status: "Aprovada" }, // fora
    ],
    cotacoeslistas: [1, 2, 3, 4, 5].map((n) => ({ _ref: "2026-10-22", idCotacaoLista: 100 + n, idCotacao: 6630, idSolicitacaoCompraItem: n }))
      .concat([{ _ref: "2026-10-22", idCotacaoLista: 900, idCotacao: 7777, idSolicitacaoCompraItem: 99 }]),
    cotacoesfornecedores: [
      { _ref: "2026-10-22", idCotacaoFornecedor: 201, idCotacao: 6630, idFicha: 1 },
      { _ref: "2026-10-22", idCotacaoFornecedor: 202, idCotacao: 6630, idFicha: 2 },
      { _ref: "2026-10-22", idCotacaoFornecedor: 999, idCotacao: 7777, idFicha: 3 }, // fora
    ],
    cotacoesprodutos: [
      { _ref: "2026-10-22", idCotacaoProduto: 301, idCotacaoFornecedor: 201 },
      { _ref: "2026-10-22", idCotacaoProduto: 302, idCotacaoFornecedor: 202 },
      { _ref: "2026-10-22", idCotacaoProduto: 399, idCotacaoFornecedor: 999 }, // fora
    ],
    pedidoscompras: [
      { _ref: "2026-11-19", idPedidoCompra: 42706, numeroPedido: 42706, idCotacao: 6630, dataPedido: "2026-11-19 00:00:00" },
    ],
    pedidoscomprasitens: [1, 2, 3, 4].map((n) => ({ _ref: "2026-11-19", idPedidoCompraItem: 400 + n, idPedidoCompra: 42706, idSolicitacaoCompraItem: n, idCotacaoLista: 100 + n })),
    pedidoscomprasdestinacoes: [1, 2, 3, 4].map((n) => ({ _ref: "2026-11-19", idPedidoCompraDestinacao: 500 + n, idPedidoCompraItem: 400 + n, idLocalEstoque: 1 })),
    pagamentos: [],
    notascomprasitens: [],
  };
}

test("pedido no período com solicitação e cotação anteriores: cadeia completa e card cruza a semente", async () => {
  const banco = bancoCasoReal();
  const { lerTabela, chamadas, semente } = criarBanco(banco);
  const dados = semente("01112026", "30112026");
  assert.strictEqual(dados.solicitacoescompras.length, 0, "semente não traz a solicitação");
  assert.strictEqual(dados.pedidoscompras.length, 1);

  const r = await completarCadeia({ lerTabela, dados, dataInicio: "01112026", dataFim: "30112026", hoje: new Date(2026, 11, 1) });

  assert.deepStrictEqual(ids(r.dados.solicitacoescompras, "idSolicitacaoCompra"), ["49101"]);
  assert.deepStrictEqual(ids(r.dados.solicitacoescomprasitens, "idSolicitacaoCompraItem"), ["1", "2", "3", "4", "5"], "traz também o irmão 5");
  assert.deepStrictEqual(ids(r.dados.cotacoes, "idCotacao"), ["6630"]);
  assert.deepStrictEqual(ids(r.dados.cotacoeslistas, "idCotacaoLista"), ["101", "102", "103", "104", "105"]);
  assert.deepStrictEqual(ids(r.dados.cotacoesfornecedores, "idCotacaoFornecedor"), ["201", "202"]);
  assert.deepStrictEqual(ids(r.dados.cotacoesprodutos, "idCotacaoProduto"), ["301", "302"]);
  assert.deepStrictEqual(r.faltas, {});

  // card da solicitação 49101 / pedido 42706 cruza a semente pelo pedido
  assert.ok(cruzaSemente(r.semente, { solicitacoes: [49101], itensSolicitacao: [1, 2, 3, 4], cotacoes: [6630], pedidos: ["42706"] }));
  // mas a solicitação/cotação em si não estão na semente
  assert.ok(!cruzaSemente(r.semente, { solicitacoes: [49101], itensSolicitacao: [5], cotacoes: [6630] }), "grupo sem pedido do mesmo card não cruza");

  // nada de reler o período da semente; nada de ler pagamentos/notas (pedido é da semente)
  chamadas.forEach((c) => {
    assert.ok(diaDeParam(c.dFim) < diaDeParam("01112026") || diaDeParam(c.dIni) > diaDeParam("30112026"), `releu a semente: ${c.nome} ${c.dIni}-${c.dFim}`);
    assert.ok(!["pagamentos", "notascomprasitens"].includes(c.nome));
  });
});

test("solicitação no período com pedido posterior: segue para frente", async () => {
  const banco = {
    solicitacoescompras: [{ _ref: "2026-03-10", idSolicitacaoCompra: 10 }],
    solicitacoescomprasitens: [
      { _ref: "2026-03-10", idSolicitacaoCompraItem: 11, idSolicitacaoCompra: 10, status: "Aprovado" },
      { _ref: "2026-03-10", idSolicitacaoCompraItem: 12, idSolicitacaoCompra: 10, status: "Aprovado" },
    ],
    cotacoes: [{ _ref: "2026-05-02", idCotacao: 20, status: "Aprovada" }],
    cotacoeslistas: [
      { _ref: "2026-05-02", idCotacaoLista: 21, idCotacao: 20, idSolicitacaoCompraItem: 11 },
      { _ref: "2026-05-02", idCotacaoLista: 22, idCotacao: 20, idSolicitacaoCompraItem: 12 },
    ],
    cotacoesfornecedores: [{ _ref: "2026-05-02", idCotacaoFornecedor: 23, idCotacao: 20 }],
    cotacoesprodutos: [{ _ref: "2026-05-02", idCotacaoProduto: 24, idCotacaoFornecedor: 23 }],
    pedidoscompras: [
      { _ref: "2026-07-15", idPedidoCompra: 30, idCotacao: 20, dataPedido: "2026-07-15" },
      { _ref: "2026-07-15", idPedidoCompra: 39 }, // fora da cadeia
    ],
    pedidoscomprasitens: [
      { _ref: "2026-07-15", idPedidoCompraItem: 31, idPedidoCompra: 30, idSolicitacaoCompraItem: 11, idCotacaoLista: 21 },
      { _ref: "2026-07-15", idPedidoCompraItem: 32, idPedidoCompra: 30, idSolicitacaoCompraItem: 12, idCotacaoLista: 22 },
      { _ref: "2026-07-15", idPedidoCompraItem: 391, idPedidoCompra: 39 },
    ],
    pedidoscomprasdestinacoes: [{ _ref: "2026-07-15", idPedidoCompraDestinacao: 33, idPedidoCompraItem: 31 }],
    // DW: pagamentos/notas filtrados pela data do PEDIDO (o mock usa _ref = data do pedido)
    pagamentos: [
      { _ref: "2026-07-15", idPagamento: 40, idPedidoCompra: 30, valor: "10,00", valorAberto: "0,00" },
      { _ref: "2026-07-15", idPagamento: 41, idNotaCompra: 50, valor: "5,00", valorAberto: "0,00" },
      { _ref: "2026-07-15", idPagamento: 49, idPedidoCompra: 39 }, // fora
    ],
    notascomprasitens: [
      { _ref: "2026-07-15", idNotaCompraItem: 51, idNotaCompra: 50, idPedidoCompraItem: 32 },
      { _ref: "2026-07-15", idNotaCompraItem: 59, idNotaCompra: 58, idPedidoCompraItem: 391 }, // fora
    ],
  };
  const { lerTabela, semente } = criarBanco(banco);
  const dados = semente("01032026", "31032026");
  const r = await completarCadeia({ lerTabela, dados, dataInicio: "01032026", dataFim: "31032026", hoje: new Date(2026, 11, 1) });

  assert.deepStrictEqual(ids(r.dados.pedidoscompras, "idPedidoCompra"), ["30"]);
  assert.deepStrictEqual(ids(r.dados.pedidoscomprasitens, "idPedidoCompraItem"), ["31", "32"]);
  assert.deepStrictEqual(ids(r.dados.pedidoscomprasdestinacoes, "idPedidoCompraDestinacao"), ["33"]);
  assert.deepStrictEqual(ids(r.dados.cotacoes, "idCotacao"), ["20"]);
  assert.deepStrictEqual(ids(r.dados.cotacoesprodutos, "idCotacaoProduto"), ["24"]);
  assert.deepStrictEqual(ids(r.dados.notascomprasitens, "idNotaCompraItem"), ["51"]);
  assert.deepStrictEqual(ids(r.dados.pagamentos, "idPagamento"), ["40", "41"], "pagamento direto e via nota");
  assert.ok(cruzaSemente(r.semente, { solicitacoes: [10], pedidos: [30] }));
  assert.ok(!cruzaSemente(r.semente, { pedidos: [30], cotacoes: [20] }), "pedido/cotação de fora não são semente");
});

test("linhas de uma fatia larga que não pertencem à cadeia são descartadas", () => {
  const e = criarEstado({
    pedidoscomprasitens: [{ idPedidoCompraItem: 1, idPedidoCompra: 9, idSolicitacaoCompraItem: 7 }],
    pedidoscompras: [{ idPedidoCompra: 9 }],
  }, { ini: diaDeParam("01112026"), fim: diaDeParam("30112026") });
  const faixa = { ini: diaDeParam("01112025"), fim: diaDeParam("31102026") };
  const lixoSI = Array.from({ length: 500 }, (_, i) => ({ idSolicitacaoCompraItem: 1000 + i, idSolicitacaoCompra: 5000 + i }));
  const lixoS = Array.from({ length: 500 }, (_, i) => ({ idSolicitacaoCompra: 5000 + i }));
  const add = mesclarFatia(e, [
    { tabela: "solicitacoescomprasitens", linhas: lixoSI.concat([{ idSolicitacaoCompraItem: 7, idSolicitacaoCompra: 70 }, { idSolicitacaoCompraItem: 8, idSolicitacaoCompra: 70 }]), faixa },
    { tabela: "solicitacoescompras", linhas: lixoS.concat([{ idSolicitacaoCompra: 70 }]), faixa },
  ]);
  assert.deepStrictEqual(add, [2, 1]);
  assert.deepStrictEqual([...e.linhas.solicitacoescomprasitens.keys()].sort(), ["7", "8"]);
  assert.deepStrictEqual([...e.linhas.solicitacoescompras.keys()], ["70"]);
});

test("sem buraco não dispara busca extra", async () => {
  const dados = {
    solicitacoescompras: [{ idSolicitacaoCompra: 1 }],
    solicitacoescomprasitens: [{ idSolicitacaoCompraItem: 2, idSolicitacaoCompra: 1, status: "Aprovado" }],
    cotacoes: [{ idCotacao: 3, status: "Aprovada" }],
    cotacoeslistas: [{ idCotacaoLista: 4, idCotacao: 3, idSolicitacaoCompraItem: 2 }],
    cotacoesfornecedores: [{ idCotacaoFornecedor: 5, idCotacao: 3 }],
    cotacoesprodutos: [{ idCotacaoProduto: 6, idCotacaoFornecedor: 5 }],
    pedidoscompras: [{ idPedidoCompra: 7, idCotacao: 3, dataPedido: "2026-11-10" }],
    pedidoscomprasitens: [{ idPedidoCompraItem: 8, idPedidoCompra: 7, idSolicitacaoCompraItem: 2, idCotacaoLista: 4 }],
    pedidoscomprasdestinacoes: [{ idPedidoCompraDestinacao: 9, idPedidoCompraItem: 8 }],
    pagamentos: [{ idPagamento: 10, idPedidoCompra: 7 }],
    notascomprasitens: [],
  };
  let n = 0;
  const r = await completarCadeia({ lerTabela: async () => { n++; return []; }, dados, dataInicio: "01112026", dataFim: "30112026", hoje: new Date(2026, 11, 1) });
  assert.strictEqual(n, 0);
  assert.deepStrictEqual(r.faltas, {});
  assert.strictEqual(r.dados.pagamentos.length, 1);
});

test("ids referenciados mas ausentes são reportados como falta (e a busca para no limite)", async () => {
  const dados = {
    pedidoscompras: [{ idPedidoCompra: 1, idCotacao: 77 }],
    pedidoscomprasitens: [{ idPedidoCompraItem: 2, idPedidoCompra: 1, idSolicitacaoCompraItem: 55, idCotacaoLista: 66 }],
    pedidoscomprasdestinacoes: [{ idPedidoCompraDestinacao: 3, idPedidoCompraItem: 404 }],
  };
  const e = criarEstado(dados, { ini: diaDeParam("01112026"), fim: diaDeParam("30112026") });
  assert.deepStrictEqual(resumoFaltas(e), {
    solicitacoescomprasitens: ["55"], cotacoes: ["77"], cotacoeslistas: ["66"], pedidoscomprasitens: ["404"],
  });
  const chamadas = [];
  const r = await completarCadeia({ lerTabela: async (nome, a, b) => { chamadas.push({ nome, a, b }); return []; }, dados, dataInicio: "01112026", dataFim: "30112026", hoje: new Date(2026, 11, 1) });
  assert.deepStrictEqual(r.faltas.solicitacoescomprasitens, ["55"]);
  // só tabelas com buraco; nenhuma leitura antes de 2018-01-01
  const tabelas = new Set(chamadas.map((c) => c.nome));
  ["solicitacoescompras", "cotacoesfornecedores", "cotacoesprodutos", "pedidoscompras", "pagamentos"].forEach((t) => assert.ok(!tabelas.has(t), t));
  chamadas.forEach((c) => assert.ok(diaDeParam(c.a) >= diaDeParam("01012018"), `${c.nome} ${c.a}`));
  assert.ok(chamadas.some((c) => c.nome === "solicitacoescomprasitens" && c.a === "01012018"), "vai até o começo dos dados");
});

// ── checagem estática do index.js (sem despejar o fonte) ──
const fonteIndex = () => require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "index.js"), "utf8");
const temNoIndex = (fonte, re) => assert.ok(re.test(fonte), "padrão não encontrado em index.js: " + re.source);
const naoTemNoIndex = (fonte, re) => assert.ok(!re.test(fonte), "padrão indevido em index.js: " + re.source);

test("index.js: buscarHistorico completa a cadeia por ids e filtra pela semente", () => {
  const fonte = fonteIndex();
  // a montagem dos cards (com o filtro cruzaSemente) foi extraída para lib/montarHistorico.js
  const monta = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "lib", "montarHistorico.js"), "utf8");
  temNoIndex(fonte, /const \{ completarCadeia \} = require\("\.\/lib\/historicoCadeia"\)/);
  temNoIndex(monta, /const \{ cruzaSemente \} = require\("\.\/historicoCadeia"\)/);
  temNoIndex(fonte, /async function buscarHistorico\([^]*?await completarCadeia\(\{[^]*?return montarHistorico\(cadeia\.dados, \{ semente: cadeia\.semente,/);
  temNoIndex(monta, /function montarHistorico\([^]*?const funcMap = new Map/);
  temNoIndex(monta, /if \(!cruzaSemente\(semente, \{\n\s*solicitacoes: \[h\.idSolicitacaoCompra\]/);
  temNoIndex(monta, /const pedidosAvulsos = [^]*?cruzaSemente\(semente, \{\n\s*pedidos: \[p\.idPedidoCompra\]/);
  temNoIndex(monta, /const cotacoesAvulsas = [^]*?cruzaSemente\(semente, \{\n\s*cotacoes: \[c\.idCotacao\]/);
  temNoIndex(fonte, /async function atualizarHistorico\(\)[^]*?HIST_CACHE\.data = await buscarHistorico\(/);
});

test("index.js: sem throttle de 6h nem substituição total pela busca ampliada", () => {
  const fonte = fonteIndex();
  naoTemNoIndex(fonte, /ULTIMA_BUSCA_AMPLIADA/);
  naoTemNoIndex(fonte, /INTERVALO_MIN_BUSCA_AMPLIADA/);
  naoTemNoIndex(fonte, /dataInicioAmpliada/);
  naoTemNoIndex(fonte, /busca ampliada/);
});
