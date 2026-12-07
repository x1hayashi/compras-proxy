// Roda com: node --test. Sem rede, sem Supabase; não importa o index.js (ele sobe o servidor).
// Detalhe do pedido por id (lib/detalhePedido.js + sql/app_gsb_detalhe_pedido.sql):
//  - equivalência: card pelo caminho por id (subconjunto fechado como a SQL) === card do caminho antigo
//  - rota/reserva: RPC ausente/erro/vazio → janela de datas; RPC ausente memorizado; 400/401/403
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { montarHistorico } = require("../lib/montarHistorico");
const { completarCadeia, diaDeData, diaDeParam, TABELAS } = require("../lib/historicoCadeia");
const { idsCobrancaCartao } = require("../lib/cobrancaCartao");
const {
  fecharCadeiaPorPedido, cardDoPedido, idPedidoValido, ehRpcAusente,
  criarCacheTiposCobranca, criarDetalhePedido,
} = require("../lib/detalhePedido");
const { criarCacheTtl } = require("../lib/cacheTtl");

const raiz = path.join(__dirname, "..");
const ler = (f) => fs.readFileSync(path.join(raiz, f), "utf8");

// ── cadastros (o CACHE do index.js) ──
const cadastros = {
  funcionarios: [{ idFuncionario: "1", nome: "ANA" }, { idFuncionario: "2", nome: "BRUNO" }, { idFuncionario: "3", nome: "CARLA" }],
  filiaisTodas: [{ idFilial: "10", siglaFilial: "HGO" }, { idFilial: "11", siglaFilial: "HBA" }],
  fichas: [{ idFicha: "700", razao: "FORNECEDOR A" }, { idFicha: "701", razao: "FORNECEDOR B" }, { idFicha: "702", razao: "FORNECEDOR C" }],
  unidadesFaturamentos: [
    { idUnidadeFaturamento: "800", idFicha: "700" }, { idUnidadeFaturamento: "801", idFicha: "701" },
    { idUnidadeFaturamento: "802", idFicha: "702" },
  ],
  setores: [{ idSetor: "20", nomeSetor: "OFICINA" }],
  produtos: [
    { idProduto: "900", nome: "PARAFUSO", unidade: "UN" }, { idProduto: "901", nome: "OLEO", unidade: "L" },
    { idProduto: "902", nome: "FILTRO", unidade: "UN" }, { idProduto: "903", nome: "PNEU", unidade: "UN" },
  ],
  locaisEstoque: [{ idLocalEstoque: "30", siglaLocal: "ALM" }],
  imobilizados: [{ idImobilizado: "40", numeroImobilizado: "T-01", marca: "JD", modelo: "6110" }],
  subareas: [{ idSubArea: "50", idArea: "51", subArea: "S1" }],
  areas: [{ idArea: "51", area: "FAZ" }],
  anos: [{ idAno: "52", idSubArea: "50", ano: "2026/27" }],
};
const tiposCobranca = [{ idTipoCobranca: "1", descricaoCobranca: "BOLETO" }, { idTipoCobranca: "3", descricaoCobranca: "Cartão Créd" }];
const cobrancaCartao = idsCobrancaCartao(tiposCobranca);

// ── construtores de linha (formato do app_gsb_tabela: tudo texto; _ref_data = data de referência no DW) ──
const ts = (d) => `${d} 00:00:00`;
const sol = (id, d, o = {}) => ({ idSolicitacaoCompra: id, numeroSolicitacao: "N" + id, dataSolicitacao: ts(d), idSolicitante: o.func || "1", idFilial: o.filial || "10", idSetor: "20", obs: o.obs || null, _ref_data: d });
const si = (id, s, prod, d, o = {}) => ({ idSolicitacaoCompraItem: id, idSolicitacaoCompra: s, idProduto: prod, descricaoProduto: "desc " + prod, status: o.status || "Aprovado", quantidade: o.qtd || "2", quantidadeAprovada: o.qtdAprov || null, _ref_data: d });
const cot = (id, d, o = {}) => ({ idCotacao: id, numeroCotacao: "C" + id, dataCotacao: ts(d), idFuncionarioCotador: "2", idFuncionarioResponsavel: "3", status: o.status || "Aprovada", idFilial: "10", idSetor: "20", observacao: o.obs || null, _ref_data: d });
const cl = (id, c, siId, prod, d) => ({ idCotacaoLista: id, idCotacao: c, idSolicitacaoCompraItem: siId, idProduto: prod, quantidade: "2", _ref_data: d });
const cf = (id, c, ficha, d, obs) => ({ idCotacaoFornecedor: id, idCotacao: c, idFicha: ficha, observacao: obs || null, _ref_data: d });
const cp = (id, cfId, prod, vu, vt, aprovado, d, marca) => ({ idCotacaoProduto: id, idCotacaoFornecedor: cfId, idProduto: prod, valorUnitario: vu, valorProduto: vt, statusAprovado: aprovado ? "Aprovado" : "Reprovado", marcaObservacao: marca || null, _ref_data: d });
const ped = (id, d, status, o = {}) => ({ idPedidoCompra: id, numeroPedido: "P" + id, dataPedido: ts(d), statusPedido: status, idFuncionarioComprador: "2", idFuncionarioResponsavel: "3", idUnidadeFaturamento: o.uf || "800", idFilial: o.filial || "10", idSetor: "20", idCotacao: o.cot || null, observacao: o.obs || null, _ref_data: d });
const pit = (id, p, siId, clId, prod, qtd, entregue, d) => ({ idPedidoCompraItem: id, idPedidoCompra: p, idSolicitacaoCompraItem: siId, idCotacaoLista: clId, idProduto: prod, quantidade: qtd, quantidadeEntregue: entregue, valorUnitario: "10,00", valorProduto: (Number(qtd) * 10) + ",00", _ref_data: d });
const pd = (id, piId, dest, d) => ({ idPedidoCompraDestinacao: id, idPedidoCompraItem: piId, ...dest, _ref_data: d });
const ni = (id, nota, piId, prod, d) => ({ idNotaCompraItem: id, idNotaCompra: nota, idPedidoCompraItem: piId, idProduto: prod, quantidade: "1", _ref_data: d });
const pg = (id, p, nota, aberto, valor, tipo, d) => ({ idPagamento: id, idPedidoCompra: p, idNotaCompra: nota, valorAberto: aberto, valor, idTipoCobranca: tipo, _ref_data: d });

// ── dataset "completo" (ordem por id, como a SQL devolve) ──
// A: solicitação + cotação (2 fornecedores, propostas, marca/obs) + pedido com 2 itens, destinos, notas,
//    pagamento do pedido (cartão em aberto) + pagamento só pela nota
// B: solicitação e cotação MUITO mais antigas (2024) que o pedido (2026-12)
// C: pedido de solicitação sem cotação
// D: pedido avulso (sem solicitação) de cotação avulsa; pagamento SÓ via nota
// E: pedido avulso sem cotação
// F: item de solicitação em dois pedidos (o último vence): 5006 fica só com o item 1032
// G: um pedido com itens de duas solicitações (dois cards; vale o mais novo)
// + ruído: solicitação pendente sem pedido, outro pedido/pagamentos/propostas
function datasetCompleto() {
  return {
    solicitacoescompras: [
      sol("100", "2026-11-20", { obs: "urgente" }), sol("101", "2024-01-10"), sol("102", "2026-11-25"),
      sol("103", "2026-11-01"), sol("104", "2026-11-10"), sol("105", "2026-11-12", { filial: "11" }), sol("106", "2026-11-18"),
    ],
    solicitacoescomprasitens: [
      si("1001", "100", "900", "2026-11-20"), si("1002", "100", "901", "2026-11-20", { qtdAprov: "1" }),
      si("1011", "101", "902", "2024-01-10"), si("1021", "102", "903", "2026-11-25"),
      si("1031", "103", "900", "2026-11-01"), si("1032", "103", "901", "2026-11-01"),
      si("1041", "104", "902", "2026-11-10"), si("1051", "105", "903", "2026-11-12"),
      si("1061", "106", "900", "2026-11-18", { status: "Pendente" }),
    ],
    cotacoes: [
      cot("300", "2026-11-22", { obs: "cotação com frete" }), cot("301", "2024-01-20"), cot("302", "2026-11-15"),
      cot("303", "2026-11-26", { status: "Em cotação" }),
    ],
    cotacoeslistas: [
      cl("3001", "300", "1001", "900", "2026-11-22"), cl("3002", "300", "1002", "901", "2026-11-22"),
      cl("3011", "301", "1011", "902", "2024-01-20"),
      cl("3021", "302", null, "900", "2026-11-15"), cl("3022", "302", null, "901", "2026-11-15"),
      cl("3031", "303", "1061", "900", "2026-11-26"),
    ],
    cotacoesfornecedores: [
      cf("3101", "300", "700", "2026-11-22", "entrega 5 dias"), cf("3102", "300", "701", "2026-11-22"),
      cf("3111", "301", "702", "2024-01-20"), cf("3121", "302", "701", "2026-11-15"), cf("3131", "303", "700", "2026-11-26"),
    ],
    cotacoesprodutos: [
      cp("3201", "3101", "900", "10,00", "100,00", true, "2026-11-22", "GERDAU"), cp("3202", "3102", "900", "11,00", "110,00", false, "2026-11-22"),
      cp("3203", "3101", "901", "5,00", "25,00", true, "2026-11-22"), cp("3204", "3102", "901", "4,50", "22,50", false, "2026-11-22", "SHELL"),
      cp("3205", "3101", "901", "5,10", "25,50", false, "2026-11-22", "MOBIL"), // 2ª marca do mesmo fornecedor
      cp("3211", "3111", "902", "30,00", "120,00", true, "2024-01-20"),
      cp("3221", "3121", "900", "9,00", "27,00", true, "2026-11-15"), cp("3222", "3121", "901", "6,00", "12,00", true, "2026-11-15"),
      cp("3231", "3131", "900", "8,00", "16,00", false, "2026-11-26"),
    ],
    pedidoscompras: [
      ped("5001", "2026-12-04", "Aprovado", { cot: "300", uf: "800", obs: "entregar na sede" }),
      ped("5002", "2026-12-01", "Aprovado", { cot: "301", uf: "802" }),
      ped("5003", "2026-12-02", "Aguardando aprovação", { uf: "801" }),
      ped("5004", "2026-11-30", "Aprovado", { cot: "302", uf: "801" }),
      ped("5005", "2026-12-03", "Aprovado", { uf: "800" }),
      ped("5006", "2026-11-05", "Aprovado", { uf: "800" }),
      ped("5008", "2026-12-05", "Aprovado", { uf: "801" }),
      ped("5009", "2026-11-28", "Aprovado", { uf: "802" }),
      ped("5010", "2026-12-02", "Aprovado", { uf: "800" }),
    ],
    pedidoscomprasitens: [
      pit("50011", "5001", "1001", "3001", "900", "10", "10", "2026-12-04"), pit("50012", "5001", "1002", "3002", "901", "5", "5", "2026-12-04"),
      pit("50021", "5002", "1011", "3011", "902", "4", "2", "2026-12-01"),
      pit("50031", "5003", "1021", null, "903", "1", "0", "2026-12-02"),
      pit("50041", "5004", null, "3021", "900", "3", "3", "2026-11-30"),
      pit("50051", "5005", null, null, "901", "1", "0", "2026-12-03"),
      pit("50061", "5006", "1031", null, "900", "2", "2", "2026-11-05"), pit("50062", "5006", "1032", null, "901", "2", "2", "2026-11-05"),
      pit("50081", "5008", "1031", null, "900", "2", "0", "2026-12-05"),
      pit("50091", "5009", "1041", null, "902", "1", "1", "2026-11-28"), pit("50092", "5009", "1051", null, "903", "1", "1", "2026-11-28"),
      pit("50101", "5010", null, null, "903", "8", "8", "2026-12-02"),
    ],
    pedidoscomprasdestinacoes: [
      pd("60011", "50011", { idLocalEstoque: "30" }, "2026-12-04"), pd("60012", "50012", { idImobilizado: "40" }, "2026-12-04"),
      pd("60013", "50012", { idAno: "52" }, "2026-12-04"), pd("60041", "50041", { idLocalEstoque: "30" }, "2026-11-30"),
      pd("60101", "50101", { idImobilizado: "40" }, "2026-12-02"),
    ],
    notascomprasitens: [
      ni("9001", "90", "50011", "900", "2026-12-04"), ni("9002", "90", "50012", "901", "2026-12-04"),
      ni("9041", "94", "50041", "900", "2026-11-30"), ni("9061", "96", "50061", "900", "2026-11-05"),
      ni("9101", "99", "50101", "903", "2026-12-02"),
    ],
    pagamentos: [
      pg("1", "5001", null, "100,00", "100,00", "3", "2026-12-04"), pg("2", null, "90", "0,00", "50,00", "1", "2026-12-04"),
      pg("3", "5002", null, "0", "80,00", "1", "2026-12-01"),
      pg("4", null, "94", "30,00", "30,00", "1", "2026-11-30"),
      pg("5", "5006", null, "0,00", "40,00", "1", "2026-11-05"),
      pg("6", "5010", null, "80,00", "80,00", "1", "2026-12-02"), pg("7", null, "99", "0,00", "1,00", "1", "2026-12-02"),
    ],
  };
}

const montar = (tabelas, semente = null) => montarHistorico(tabelas, { semente, cobrancaCartao, cadastros });
const porId = (full, id) => {
  const sub = fecharCadeiaPorPedido(full, id);
  return sub ? cardDoPedido(montar(sub), id) : null;
};
const comDadosCompletos = (full, id) => cardDoPedido(montar(full), id);
// cópia profunda (JSON) — compara exatamente o que vai na resposta
const json = (v) => JSON.parse(JSON.stringify(v));

// caminho antigo de verdade: janela data−90/+15 lida "do DW" (filtro por _ref_data; pagamentos/notas pela janela
// do pedido, como o app_gsb_tabela) + completarCadeia + montagem com semente — igual ao buscarHistorico.
const fmt = (d) => String(d.getDate()).padStart(2, "0") + String(d.getMonth() + 1).padStart(2, "0") + d.getFullYear();
const mais = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
async function caminhoAntigo(full, id, dataPedido) {
  const lidas = [];
  const lerTabela = async (nome, a, b, c, d) => {
    lidas.push(nome);
    const ini = diaDeParam(c || a), fim = diaDeParam(d || b);
    return (full[nome] || []).filter((l) => { const x = diaDeData(l._ref_data); return x >= ini && x <= fim; });
  };
  const ref = new Date(dataPedido + "T00:00:00");
  const dIni = fmt(mais(ref, -90)), dFim = fmt(mais(ref, 15));
  const dIniPg = fmt(mais(ref, -455)), dFimPg = fmt(mais(ref, 75));
  const dados = {};
  for (const t of TABELAS) {
    dados[t] = (t === "pagamentos" || t === "notascomprasitens") ? await lerTabela(t, dIniPg, dFimPg, dIni, dFim) : await lerTabela(t, dIni, dFim);
  }
  const cadeia = await completarCadeia({
    lerTabela, dados, dataInicio: dIni, dataFim: dFim, hoje: new Date(2026, 11, 7), dwAtivo: true,
    faixaPagamentosLida: { ini: dIniPg, fim: dFimPg },
  });
  return cardDoPedido(montar(cadeia.dados, cadeia.semente), id);
}

// ── equivalência ──
const CASOS = [
  ["5001", "2026-12-04", "solicitação + cotação + destinos + notas + pagamentos (pedido e nota)"],
  ["5002", "2026-12-01", "solicitação e cotação de 2024"],
  ["5003", "2026-12-02", "pedido sem cotação"],
  ["5004", "2026-11-30", "avulso de cotação avulsa, pagamento só via nota"],
  ["5005", "2026-12-03", "avulso sem cotação"],
  ["5006", "2026-11-05", "item de solicitação em dois pedidos (o último vence)"],
  ["5008", "2026-12-05", "o pedido que venceu o item"],
  ["5009", "2026-11-28", "pedido com itens de duas solicitações"],
  ["5010", "2026-12-02", "avulso com pagamento do pedido e via nota"],
];

for (const [id, , desc] of CASOS) {
  test(`equivalência ${id} (${desc}): card por id === card com o dataset completo`, () => {
    const full = datasetCompleto();
    const esperado = comDadosCompletos(full, id);
    assert.ok(esperado, "o pedido deveria ter card no dataset completo");
    assert.deepStrictEqual(json(porId(full, id)), json(esperado));
  });
}

for (const [id, data, desc] of CASOS) {
  test(`equivalência ${id} (${desc}): card por id === caminho antigo (janela + completarCadeia)`, async () => {
    const full = datasetCompleto();
    const antigo = await caminhoAntigo(full, id, data);
    assert.ok(antigo, "o caminho antigo deveria achar o pedido");
    assert.deepStrictEqual(json(porId(full, id)), json(antigo));
  });
}

test("5006: o item 1031 foi para o pedido 5008 (o último vence) — por id e no caminho antigo", async () => {
  const full = datasetCompleto();
  const card = porId(full, "5006");
  assert.deepStrictEqual(card.itens.map((it) => it.idPedidoCompra), ["5006"]);
  assert.strictEqual(card.itens.length, 1);
  assert.strictEqual(card.itens[0].produto, "OLEO");
  // o caminho antigo também acha o 50081 (completarCadeia lê "para frente" a partir do item 1031)
  const antigo = await caminhoAntigo(full, "5006", "2026-11-05");
  assert.strictEqual(antigo.itens.length, 1);
});

test("conteúdo do card 5001: grupo, cor, propostas com observacao/marcaObservacao, destinos, notas, pagamento", () => {
  const card = porId(datasetCompleto(), "5001");
  assert.strictEqual(card.idSolicitacaoCompra, "100-p5001");
  assert.strictEqual(card.grupo, "pedido_aguardando_cartao");
  assert.strictEqual(card.cor, "amarelo");
  assert.strictEqual(card.numeroCotacao, "C300");
  assert.strictEqual(card.obsCotacao, "cotação com frete");
  assert.strictEqual(card.obsPedido, "entregar na sede");
  assert.strictEqual(card.obs, "urgente");
  assert.strictEqual(card.fornecedorPedido, "FORNECEDOR A");
  assert.strictEqual(card.pagamentoPago, false);
  assert.strictEqual(card.pagamentoValorAberto, 100);
  assert.deepStrictEqual(card.notasPedido, [{ numero: null, data: "2026-12-04" }]);
  assert.strictEqual(card.destinosPedido, "📦 ALM, 🚜 T-01 — JD 6110, 🌱 FAZ-S1 / 2026/27");
  const oleo = card.itens.find((it) => it.produto === "OLEO");
  assert.deepStrictEqual(oleo.propostasCotacao.map((p) => [p.idCotacaoFornecedor, p.observacao, p.marcaObservacao]), [
    ["3101", "entrega 5 dias", null], ["3102", null, "SHELL"], ["3101", "entrega 5 dias", "MOBIL"],
  ]);
});

test("pedido 5004 (avulso): pagamento só pela nota entra; dados da cotação avulsa entram", () => {
  const card = porId(datasetCompleto(), "5004");
  assert.strictEqual(card.idSolicitacaoCompra, "pedido-5004");
  assert.strictEqual(card.grupo, "pedido_aguardando_pagamento");
  assert.strictEqual(card.pagamentoValorAberto, 30);
  assert.strictEqual(card.numeroCotacao, "C302");
  assert.strictEqual(card.fornecedorCotacao, "FORNECEDOR B");
});

test("fecharCadeiaPorPedido: subconjunto pequeno, só o que a cadeia usa; pedido inexistente → null", () => {
  const full = datasetCompleto();
  const sub = fecharCadeiaPorPedido(full, "5001");
  const ids = (t, k) => sub[t].map((l) => l[k]);
  assert.deepStrictEqual(ids("pedidoscompras", "idPedidoCompra"), ["5001"]);
  assert.deepStrictEqual(ids("pedidoscomprasitens", "idPedidoCompraItem"), ["50011", "50012"]);
  assert.deepStrictEqual(ids("solicitacoescompras", "idSolicitacaoCompra"), ["100"]);
  assert.deepStrictEqual(ids("cotacoes", "idCotacao"), ["300"]);
  assert.deepStrictEqual(ids("cotacoesprodutos", "idCotacaoProduto"), ["3201", "3202", "3203", "3204", "3205"]);
  assert.deepStrictEqual(ids("pagamentos", "idPagamento"), ["1", "2"]);
  assert.deepStrictEqual(ids("notascomprasitens", "idNotaCompraItem"), ["9001", "9002"]);
  assert.deepStrictEqual(ids("pedidoscomprasdestinacoes", "idPedidoCompraDestinacao"), ["60011", "60012", "60013"]);
  // 5006: traz o item de pedido concorrente (50081) para decidir "o último vence", mas não o pedido 5008
  const s6 = fecharCadeiaPorPedido(full, "5006");
  assert.deepStrictEqual(s6.pedidoscomprasitens.map((l) => l.idPedidoCompraItem), ["50061", "50062", "50081"]);
  assert.deepStrictEqual(s6.pedidoscompras.map((l) => l.idPedidoCompra), ["5006"]);
  assert.strictEqual(fecharCadeiaPorPedido(full, "424242"), null);
  assert.deepStrictEqual(Object.keys(sub).sort(), [...TABELAS].sort());
});

// ── validação do id / erro de RPC ausente ──
test("idPedidoValido: só inteiro positivo", () => {
  assert.strictEqual(idPedidoValido("5001"), "5001");
  assert.strictEqual(idPedidoValido(" 42 "), "42");
  ["", "0", "-1", "1.5", "abc", "007", "1e3", "12345678901234567", "5001;drop"].forEach((v) => assert.strictEqual(idPedidoValido(v), null, v));
});

test("ehRpcAusente reconhece função inexistente (PostgREST/Postgres), não outros erros", () => {
  assert.ok(ehRpcAusente(new Error('DW 404: {"code":"PGRST202","message":"Could not find the function public.app_gsb_detalhe_pedido(p_id_pedido) in the schema cache"}')));
  assert.ok(ehRpcAusente(new Error('DW 400: {"code":"42883","message":"function public.app_gsb_detalhe_pedido(bigint) does not exist"}')));
  assert.ok(!ehRpcAusente(new Error("DW timeout")));
  assert.ok(!ehRpcAusente(new Error('DW 500: {"code":"XX000","message":"boom"}')));
});

// ── rota (lib/detalhePedido.criarDetalhePedido com I/O falso) ──
const admin = { id: 1, admin: true };
const fin = { id: 2, admin: false, acesso_financeiro: true };
function montarRota(over = {}) {
  const chamadas = { rpc: [], janela: [], tipos: 0, logs: [] };
  const full = datasetCompleto();
  let relogio = 1000;
  const deps = {
    dwAtivo: true,
    rpcPorPedido: async (id) => { chamadas.rpc.push(id); return fecharCadeiaPorPedido(full, id); },
    montar: (tabelas, opts) => montarHistorico(tabelas, { ...opts, cadastros }),
    tiposCobranca: async () => { chamadas.tipos++; return tiposCobranca; },
    buscarPorJanela: async (dataRef) => { chamadas.janela.push(dataRef); return montar(full); },
    agora: () => relogio,
    log: (m) => chamadas.logs.push(m),
    ...over,
  };
  const rota = criarDetalhePedido(deps);
  return { rota, chamadas, full, avancar: (ms) => { relogio += ms; } };
}

test("rota: sem login 401, sem acesso financeiro 403, id ausente/inválido 400 (sem tocar no DW)", async () => {
  const { rota, chamadas } = montarRota();
  assert.deepStrictEqual(await rota.responder(null, { id: "5001" }), { status: 401, body: { error: "Não autenticado" } });
  assert.deepStrictEqual(await rota.responder({ id: 3, admin: false, acesso_financeiro: false }, { id: "5001" }), { status: 403, body: { error: "Sem acesso financeiro" } });
  assert.deepStrictEqual(await rota.responder(admin, {}), { status: 400, body: { error: "Informe ?id=" } });
  for (const id of ["abc", "0", "-5", "1.5", "5001 or 1=1"]) {
    const r = await rota.responder(fin, { id });
    assert.strictEqual(r.status, 400, id);
  }
  assert.strictEqual(chamadas.rpc.length + chamadas.janela.length, 0);
});

test("rota: RPC responde → card por id, sem ler a janela de datas; data é ignorada", async () => {
  const { rota, chamadas, full } = montarRota();
  const r = await rota.responder(fin, { id: "5002", data: "2026-12-01" });
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(json(r.body), json(comDadosCompletos(full, "5002")));
  assert.deepStrictEqual(chamadas.rpc, ["5002"]);
  assert.strictEqual(chamadas.janela.length, 0);
  assert.strictEqual(chamadas.tipos, 1);
  assert.strictEqual(rota.stats.porId, 1);
});

test("rota: RPC ausente → reserva (janela) e memoriza por alguns minutos", async () => {
  const erro = new Error('DW 404: {"code":"PGRST202","message":"Could not find the function public.app_gsb_detalhe_pedido"}');
  const { rota, chamadas, full, avancar } = montarRota({ rpcPorPedido: async (id) => { chamadas.rpc.push(id); throw erro; }, ttlAusenteMs: 5 * 60 * 1000 });
  const r1 = await rota.responder(admin, { id: "5001", data: "2026-12-04" });
  assert.strictEqual(r1.status, 200);
  assert.deepStrictEqual(json(r1.body), json(comDadosCompletos(full, "5001")));
  assert.deepStrictEqual(chamadas.janela, ["2026-12-04"]);
  assert.strictEqual(rota.rpcAusente, true);
  await rota.responder(admin, { id: "5002", data: "2026-12-01" });
  assert.strictEqual(chamadas.rpc.length, 1, "não tenta o RPC de novo enquanto memorizado");
  assert.strictEqual(chamadas.janela.length, 2);
  avancar(5 * 60 * 1000 + 1);
  await rota.responder(admin, { id: "5003", data: "2026-12-02" });
  assert.strictEqual(chamadas.rpc.length, 2, "tenta de novo depois do TTL");
  assert.ok(chamadas.logs.some((m) => /ausente/.test(m)));
  assert.ok(chamadas.logs.every((m) => !/eyJ|apikey|Bearer/i.test(m)), "log sem segredo");
});

test("rota: RPC com erro comum / vazio / sem o pedido → reserva, sem memorizar", async () => {
  for (const rpc of [
    async () => { throw new Error("DW timeout"); },
    async () => null,
    async () => ({ pedidoscompras: [] }),
    async () => ({ pedidoscompras: [{ idPedidoCompra: "5001" }] }), // sem itens: card não monta
  ]) {
    const { rota, chamadas } = montarRota({ rpcPorPedido: async (id) => { chamadas.rpc.push(id); return rpc(id); } });
    const r = await rota.responder(admin, { id: "5001", data: "2026-12-04" });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(chamadas.janela.length, 1);
    assert.strictEqual(rota.rpcAusente, false);
    await rota.responder(admin, { id: "5002" });
    assert.strictEqual(chamadas.rpc.length, 2);
  }
});

test("rota: DW inativo → só a janela de datas (como antes)", async () => {
  const { rota, chamadas } = montarRota({ dwAtivo: false });
  const r = await rota.responder(admin, { id: "5005" });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(chamadas.rpc.length, 0);
  assert.deepStrictEqual(chamadas.janela, [""]);
});

test("rota: não achou em lugar nenhum → 404 com a mesma mensagem; erro na reserva → 500", async () => {
  const { rota } = montarRota();
  assert.deepStrictEqual(await rota.responder(admin, { id: "424242" }), { status: 404, body: { error: "Detalhe não encontrado nessa janela de datas" } });
  const { rota: r2 } = montarRota({ rpcPorPedido: async () => null, buscarPorJanela: async () => { throw new Error("GSB fora"); } });
  assert.deepStrictEqual(await r2.responder(admin, { id: "5001" }), { status: 500, body: { error: "Erro ao buscar detalhe: GSB fora" } });
});

test("rota com cache: 2º clique (Ver pedido → Ver cotação) não repete a busca; 404 não fica em cache", async () => {
  const { rota, chamadas, avancar } = montarRota({ cache: criarCacheTtl({ ttlMs: 45000, agora: () => 1000 }), cacheTtlMs: 45000 });
  const a = await rota.responder(admin, { id: "5001", data: "2026-12-04" });
  const b = await rota.responder(fin, { id: "5001", data: "2026-12-04" });
  assert.strictEqual(a.status, 200);
  assert.deepStrictEqual(b, a);
  assert.strictEqual(chamadas.rpc.length, 1);
  await rota.responder(admin, { id: "424242" });
  await rota.responder(admin, { id: "424242" });
  assert.strictEqual(chamadas.rpc.filter((x) => x === "424242").length, 2);
  // o acesso continua sendo checado antes do cache
  assert.strictEqual((await rota.responder({ admin: false }, { id: "5001" })).status, 403);
  rota.limpar();
  await rota.responder(admin, { id: "5001" });
  assert.strictEqual(chamadas.rpc.filter((x) => x === "5001").length, 2);
  avancar(0);
});

// ── cache de tipos de cobrança ──
test("criarCacheTiposCobranca: guarda por TTL; falha/vazio → último valor bom (ou []) e espera para tentar de novo", async () => {
  let t = 0, n = 0, modo = "ok";
  const logs = [];
  const c = criarCacheTiposCobranca({
    buscar: async () => { n++; if (modo === "erro") throw new Error("GSB fora"); return modo === "vazio" ? [] : tiposCobranca; },
    ttlMs: 1000, esperaFalhaMs: 100, agora: () => t, log: (m) => logs.push(m),
  });
  modo = "erro";
  assert.deepStrictEqual(await c.obter(), []);
  assert.deepStrictEqual(await c.obter(), []);
  assert.strictEqual(n, 1, "não insiste antes de esperaFalhaMs");
  t = 101; modo = "ok";
  assert.deepStrictEqual(await c.obter(), tiposCobranca);
  t = 500;
  await c.obter();
  assert.strictEqual(n, 2, "dentro do TTL não busca");
  t = 1200; modo = "vazio";
  assert.deepStrictEqual(await c.obter(), tiposCobranca, "vazio não apaga o último valor bom");
  t = 1400; modo = "erro";
  assert.deepStrictEqual(await c.obter(), tiposCobranca);
  assert.strictEqual(logs.length, 3);
  const [x, y] = await Promise.all([(t = 2000, modo = "ok", c.obter()), c.obter()]);
  assert.deepStrictEqual(x, y);
  assert.strictEqual(n, 5, "buscas simultâneas compartilham a mesma promessa");
});

// ── checagens estáticas (index.js e SQL) ──
test("index.js: rota usa DETALHE_PEDIDO; busca por id via RPC sem lerTabela; tiposcobrancas em cache", () => {
  const fonte = ler("index.js");
  const i = fonte.indexOf('p === "/gsb/detalhe-pedido"');
  assert.ok(i > 0);
  const bloco = fonte.slice(i, fonte.indexOf("if (req.method", i + 10));
  assert.match(bloco, /DETALHE_PEDIDO\.responder\(await getSession\(req\), parsed\.query\)/);
  assert.doesNotMatch(bloco, /buscarHistorico|lerTabela/);
  const f = fonte.indexOf("function carregarTabelasPorPedido(");
  assert.ok(f > 0);
  const corpo = fonte.slice(f, fonte.indexOf("\n}\n", f));
  assert.match(corpo, /dwRpc\("app_gsb_detalhe_pedido", \{ p_id_pedido: Number\(id\) \}/);
  assert.doesNotMatch(corpo, /lerTabela|buscarHistorico|gsbGet/);
  assert.match(fonte, /function buscarDetalhePorJanela\(dataRef\)[^]*?somarDias\(dataValida, -90\)[^]*?somarDias\(dataValida, 15\)[^]*?setDate\(inicio\.getDate\(\) - 730\)[^]*?return buscarHistorico\(dIni, dFim\);/);
  assert.match(fonte, /const tiposCobranca = await TIPOS_COBRANCA\.obter\(\);/);
  assert.doesNotMatch(fonte, /gsbGetSeguro\(gsbGet\("tiposcobrancas"\)/);
  assert.match(fonte, /p === "\/gsb\/atualizar-cache"\) invalidar\.push\(DETALHE_PEDIDO, TIPOS_COBRANCA\)/);
});

test("SQL: função por id no padrão do app_gsb_tabela, só leitura, ACL só service_role", () => {
  const sql = ler("sql/app_gsb_detalhe_pedido.sql");
  const semComentario = sql.split("\n").filter((l) => !/^\s*--/.test(l)).join("\n");
  assert.match(semComentario, /create or replace function public\.app_gsb_detalhe_pedido\(p_id_pedido bigint\)\s*returns jsonb/i);
  assert.match(semComentario, /\bstable\b/i);
  assert.match(semComentario, /security definer/i);
  assert.match(semComentario, /set search_path = dw, etl, pg_temp/i);
  assert.match(semComentario, /from etl\.endpoint/i);
  assert.match(semComentario, /deleted_at is null/i);
  assert.match(semComentario, /revoke all on function public\.app_gsb_detalhe_pedido\(bigint\) from public, anon, authenticated;/i);
  assert.match(semComentario, /grant execute on function public\.app_gsb_detalhe_pedido\(bigint\) to service_role;/i);
  assert.doesNotMatch(semComentario, /\b(insert|update|delete|truncate|drop|alter|create index)\b/i);
  // subconjunto de colunas igual ao do app_gsb_tabela
  assert.match(semComentario, /'idPagamento', 'idPedidoCompra', 'idNotaCompra', 'valorAberto', 'valor', 'idTipoCobranca'/);
  assert.match(semComentario, /'idNotaCompraItem', 'idNotaCompra', 'idPedidoCompraItem', 'idProduto', 'quantidade'/);
  // devolve as 11 tabelas que a montagem usa
  TABELAS.forEach((t) => assert.match(semComentario, new RegExp(`'${t}', v_`), t));
  // comparações em bigint: nenhum WHERE compara coluna da tabela com ::text; ::text só na saída
  // (valores do jsonb) e no parâmetro das buscas pela PK (_chave = $1::text / any($1::text[]))
  const filtros = [...semComentario.matchAll(/execute format\(c_sql,[^;]*?\)\s*into/g)].map((m) => m[0]);
  assert.strictEqual(filtros.length, 12, "12 leituras dinâmicas (pedido, itens 2x, solicitação 2, listas, cotação 3, destinos, notas, pagamentos)");
  filtros.forEach((f) => {
    // o único ::text permitido no filtro é o cast do PARÂMETRO na busca pela PK
    const semPk = f.replace(/'t\._chave = \$1::text'/g, "").replace(/'t\._chave = any\(\$1::text\[\]\)'/g, "");
    assert.doesNotMatch(semPk, /::text/, f);
  });
  ["pedidoscompras", "solicitacoescomprasitens", "solicitacoescompras", "cotacoes"].forEach((t) =>
    assert.match(semComentario, new RegExp(`'\\{${t},rel\\}', 't\\._chave = (\\$1::text|any\\(\\$1::text\\[\\]\\))'`), t));
  assert.match(semComentario, /format\('%L, t\.%I::text', n\.col, n\.col_db\)/, "valores de saída em texto");
  assert.match(semComentario, /a_pi bigint\[\]; a_si bigint\[\]; a_cl bigint\[\]; a_s bigint\[\]; a_c bigint\[\]; a_cf bigint\[\]; a_nf bigint\[\];/);
  assert.match(semComentario, /nullif\(e->>'idSolicitacaoCompraItem', ''\)::bigint/);
  assert.match(semComentario, /esperado bigint/, "falha clara se coluna de ligação não for bigint");
  assert.doesNotMatch(semComentario, /= any\(\$\d\) or t\._chave/, "listas pela coluna bigint, não por _chave::text");
  // índices ficam em arquivo separado, com aviso
  assert.doesNotMatch(sql, /create index/i);
  const idx = ler("sql/app_gsb_detalhe_pedido.indices-opcionais.sql");
  assert.match(idx.slice(0, 800), /ALTERA O SCHEMA `dw`[^]*Shizuo[^]*OPCIONAL/);
  const idxCmd = idx.split("\n").filter((l) => /^create index/i.test(l));
  assert.strictEqual(idxCmd.length, 9);
  idxCmd.forEach((l) => { assert.match(l, /^create index if not exists \w+ +on dw\.\w+ \(\w+\);$/); assert.doesNotMatch(l, /::text/); });
  // validação: só SELECT (fora de comentários)
  const val = ler("sql/app_gsb_detalhe_pedido.validacao-select.sql").split("\n").filter((l) => !/^\s*--/.test(l)).join("\n");
  assert.doesNotMatch(val, /\b(create|insert|update|delete|truncate|drop|alter|grant|revoke)\b/i);
  // cópias para o Boss, se existirem, são idênticas
  const copia = path.join(raiz, "..", "SQL-para-Boss.sql");
  if (fs.existsSync(copia)) assert.strictEqual(fs.readFileSync(copia, "utf8"), sql);
  const copiaIdx = path.join(raiz, "..", "SQL-indices-opcionais.sql");
  if (fs.existsSync(copiaIdx)) assert.strictEqual(fs.readFileSync(copiaIdx, "utf8"), idx);
});
