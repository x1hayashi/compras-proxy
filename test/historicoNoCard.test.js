// Roda com: node --test. Sem rede e sem chaves. Não importa o index.js (só lê o texto).
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const h = require("../lib/historicoNoCard");
const { validarIdApp } = require("../lib/vinculoGsb");
const { ROTAS_ESSENCIAIS, descreverRota } = require("../lib/rotasEssenciais");
const fonte = fs.readFileSync(path.join(__dirname, "..", "index.js"), "utf8");
// a montagem dos cards do buscarHistorico foi extraída (mesmo texto) para lib/montarHistorico.js
const fonteMontagem = fs.readFileSync(path.join(__dirname, "..", "lib", "montarHistorico.js"), "utf8");

function card(id, extra = {}) {
  return {
    idSolicitacaoCompra: id, numeroSolicitacao: "4567", dataSolicitacao: "2026-11-10", solicitante: "ANA",
    filialSigla: "HGO", grupo: "aberto", avulso: false, itens: [{ produto: "Cimento", quantidade: "10", unidade: "SC",
      propostasCotacao: [{ x: 1 }] }],
    ...extra,
  };
}
function itemPed(qtd, entregue, valor) {
  return { produto: "Cimento", quantidade: String(qtd), unidade: "SC", idPedidoCompra: "1",
    pedidoQuantidadePedida: String(qtd), pedidoQuantidadeEntregue: String(entregue), valorTotal: valor, valorUnitario: "10" };
}
const app = (extra = {}) => ({ id: 101, status: "lançada", filial_sigla: "HGO", data_solicitacao: "2026-11-10",
  numero_solicitacao_gsb: "4567", id_solicitacao_compra_gsb: "123", ...extra });

test("casa pelo id base (123 e 123-pX) e ignora avulsos/outra solicitação", () => {
  const cards = [card("123"), card("123-p9"), card("124"), card("pedido-123"), card("cotacao-123")];
  const achados = h.cardsDoVinculo(cards, app());
  assert.deepStrictEqual(achados.map((c) => c.idSolicitacaoCompra), ["123", "123-p9"]);
});

test("sem id: casa por número + filial; outra filial nunca", () => {
  const linha = app({ id_solicitacao_compra_gsb: null });
  const cards = [card("200"), card("201", { filialSigla: "HBA" }), card("202", { numeroSolicitacao: "1" })];
  assert.deepStrictEqual(h.cardsDoVinculo(cards, linha).map((c) => c.idSolicitacaoCompra), ["200"]);
  // por id também não vaza filial diferente
  assert.deepStrictEqual(h.cardsDoVinculo([card("123", { filialSigla: "HBA" })], app()), []);
  assert.deepStrictEqual(h.cardsDoVinculo([card("123")], app({ numero_solicitacao_gsb: null, id_solicitacao_compra_gsb: null })), []);
});

test("agrupa 123-pX: etapa mais adiantada, pedidos listados, valores somados, % entregue", () => {
  const r = h.resumirCards([
    card("123-p1", { grupo: "pedido_aprovado_aberto", numeroPedido: "77", dataPedido: "2026-11-15", fornecedorPedido: "Forn A",
      numeroCotacao: "55", dataCotacao: "2026-11-12", fornecedorCotacao: "Forn A", pagamentoPago: false, pagamentoValorAberto: 100,
      itens: [itemPed(10, 5, "1.000,50")] }),
    card("123-p2", { grupo: "pedido_aprovado_concluido", numeroPedido: "78", dataPedido: "2026-11-14", fornecedorPedido: "Forn B",
      pagamentoPago: true, pagamentoValorAberto: 0, itens: [itemPed(10, 10, "200")] }),
  ]);
  assert.strictEqual(r.idSolicitacaoCompra, "123");
  assert.strictEqual(r.grupo, "pedido_aprovado_concluido");
  assert.strictEqual(r.rotuloEtapa, "Concluído");
  assert.deepStrictEqual(r.pedidos.map((p) => p.numeroPedido), ["78", "77"]); // por data do pedido
  assert.strictEqual(r.pedidos[1].rotuloEtapa, "Aguardando entrega");
  assert.strictEqual(r.valorTotal, 1200.5);
  assert.strictEqual(r.pedidos[1].percentualEntrega, 50);
  assert.strictEqual(r.percentualEntrega, 75);
  assert.strictEqual(r.pagamentoPago, false);
  assert.strictEqual(r.pagamentoValorAberto, 100);
  assert.strictEqual(r.numeroCotacao, "55");
  assert.strictEqual(r.itens.length, 2);
  assert.ok(!JSON.stringify(r).includes("propostasCotacao"));
});

test("sem valores → valorTotal null; sem pedido → % null e pedidos vazio", () => {
  const r = h.resumirCards([card("123")]);
  assert.strictEqual(r.valorTotal, null);
  assert.strictEqual(r.percentualEntrega, null);
  assert.deepStrictEqual(r.pedidos, []);
  assert.strictEqual(r.pagamentoPago, null);
  assert.strictEqual(r.dataCotacao, null);
});

test("linha do tempo: anteriores feitas, atual marcada, futuras não; datas só quando há", () => {
  const r = h.resumirCards([card("123", { grupo: "em_cotacao", numeroCotacao: "55", dataCotacao: "2026-11-12" })]);
  const lt = r.linhaDoTempo;
  assert.deepStrictEqual(lt.map((p) => p.chave), ["solicitacao", "aprovacao", "cotacao", "pedido", "entrega", "pagamento", "concluido"]);
  assert.deepStrictEqual(lt.filter((p) => p.feito).map((p) => p.chave), ["solicitacao", "aprovacao"]);
  assert.deepStrictEqual(lt.filter((p) => p.atual).map((p) => p.chave), ["cotacao"]);
  assert.strictEqual(lt[0].data, "2026-11-10");
  assert.strictEqual(lt[1].data, null); // aprovação: sem data no payload
  assert.strictEqual(lt[2].data, "2026-11-12");
  const aberto = h.resumirCards([card("123")]).linhaDoTempo;
  assert.deepStrictEqual(aberto.filter((p) => p.atual).map((p) => p.chave), ["aprovacao"]);
  const fim = h.resumirCards([card("123", { grupo: "pedido_aprovado_concluido" })]).linhaDoTempo;
  assert.ok(fim.every((p) => p.feito));
});

test("nota fiscal: passo 'nf' só com nota; número/data só se existirem", () => {
  const r = h.resumirCards([card("123-p1", { grupo: "pedido_aguardando_pagamento", numeroPedido: "77", dataPedido: "2026-11-15",
    notasPedido: [{ numero: "9001", data: "2026-11-20" }, { numero: null, data: null }], itens: [itemPed(1, 1, "5")] })]);
  assert.deepStrictEqual(r.pedidos[0].notas, [{ numero: "9001", data: "2026-11-20" }, { numero: null, data: null }]);
  const nf = r.linhaDoTempo.find((p) => p.chave === "nf");
  assert.ok(nf && nf.feito && nf.data === "2026-11-20");
  assert.ok(r.linhaDoTempo.find((p) => p.chave === "pagamento").atual);
});

test("notasPorPedido: liga nota → item de pedido → pedido; sem campos de nº/data → null", () => {
  const mapa = new Map([["11", "1"], ["12", "1"], ["21", "2"]]);
  const notas = h.notasPorPedido([
    { idNotaCompra: "500", idPedidoCompraItem: "11", numeroNota: "9001", dataEmissao: "2026-11-20" },
    { idNotaCompra: "500", idPedidoCompraItem: "12", numeroNota: "9001", dataEmissao: "2026-11-20" },
    { idNotaCompra: "501", idPedidoCompraItem: "21" },
    { idNotaCompra: "502", idPedidoCompraItem: "99" },
  ], mapa);
  assert.deepStrictEqual(notas.get("1"), [{ numero: "9001", data: "2026-11-20" }]);
  assert.deepStrictEqual(notas.get("2"), [{ numero: null, data: null }]);
  assert.strictEqual(notas.size, 2);
});

test("removerDadosFinanceirosDoResumo tira valores e pagamento (resumo, pedidos, itens)", () => {
  const r = h.resumirCards([card("123-p1", { grupo: "pedido_aprovado_aberto", numeroPedido: "77", pagamentoPago: true,
    pagamentoValorAberto: 0, itens: [itemPed(1, 0, "50")] })]);
  const sem = h.removerDadosFinanceirosDoResumo(r, false);
  const txt = JSON.stringify(sem);
  for (const k of ["valorTotal", "valorUnitario", "pagamentoPago", "pagamentoValorAberto"]) assert.ok(!txt.includes(`"${k}"`), k);
  assert.strictEqual(sem.pedidos[0].numeroPedido, "77");
  assert.strictEqual(h.removerDadosFinanceirosDoResumo(r, true), r);
  assert.strictEqual(r.valorTotal, 50); // original intacto
});

test("janelaFallback: só para quem está fora dos 90 dias; −30/+120, até hoje, máx. ~18 meses", () => {
  assert.strictEqual(h.janelaFallback([app({ data_solicitacao: "2026-11-10" })], "2026-12-05"), null);
  const j = h.janelaFallback([app({ data_solicitacao: "2026-03-01" })], "2026-12-05");
  assert.deepStrictEqual({ inicio: j.inicio, fim: j.fim }, { inicio: "2026-01-30", fim: "2026-06-29" });
  const recente = h.janelaFallback([app({ data_solicitacao: "2026-08-01" })], "2026-12-05");
  assert.strictEqual(recente.fim, "2026-11-29");
  const longe = h.janelaFallback([app({ id: 1, data_solicitacao: "2022-01-01" }), app({ id: 2, data_solicitacao: "2026-06-01" })], "2026-12-05");
  assert.strictEqual(longe.fim, "2026-09-29");
  assert.strictEqual(longe.linhas.length, 1); // a de 2022 ficou fora do limite
  assert.strictEqual(h.janelaFallback([app({ data_solicitacao: null, criado_em: null })], "2026-12-05"), null);
});

test("montarHistoricoVinculos: cache + fallback (uma busca) + naoEncontrados; sem vínculo some", async () => {
  const linhas = [
    app({ id: 101 }),
    app({ id: 102, id_solicitacao_compra_gsb: "300", numero_solicitacao_gsb: "9", data_solicitacao: "2026-02-01" }),
    app({ id: 103, id_solicitacao_compra_gsb: "400", numero_solicitacao_gsb: "8", data_solicitacao: "2026-02-10" }),
    app({ id: 104, id_solicitacao_compra_gsb: null, numero_solicitacao_gsb: null }),
  ];
  const chamadas = [];
  const r = await h.montarHistoricoVinculos({
    linhasApp: linhas, cards: [card("123")], cacheCarregado: true, hojeIso: "2026-12-05", podeVerFinanceiro: true,
    buscarJanela: async (ini, fim) => { chamadas.push([ini, fim]); return [card("300", { numeroSolicitacao: "9" })]; },
  });
  assert.deepStrictEqual(Object.keys(r.resumos).sort(), ["101", "102"]);
  assert.deepStrictEqual(r.naoEncontrados, ["103"]);
  assert.strictEqual(r.carregando, false);
  assert.strictEqual(chamadas.length, 1);
});

test("montarHistoricoVinculos: cache vazio → carregando só para quem falta; fallback com erro → naoEncontrados", async () => {
  const r = await h.montarHistoricoVinculos({ linhasApp: [app()], cards: [], cacheCarregado: false, hojeIso: "2026-12-05",
    buscarJanela: async () => { throw new Error("não devia chamar"); } });
  assert.strictEqual(r.carregando, true);
  assert.deepStrictEqual(r.pendentes, ["101"]);
  assert.deepStrictEqual(r.resumos, {});
  const r2 = await h.montarHistoricoVinculos({ linhasApp: [app({ data_solicitacao: "2025-01-01" })], cards: [], cacheCarregado: true,
    hojeIso: "2026-12-05", buscarJanela: async () => { throw new Error("DW fora"); } });
  assert.deepStrictEqual(r2.naoEncontrados, ["101"]);
  assert.strictEqual(r2.carregando, false);
});

test("montarHistoricoVinculos: sem financeiro → resumos sem valores", async () => {
  const r = await h.montarHistoricoVinculos({ linhasApp: [app()], cacheCarregado: true, hojeIso: "2026-12-05", podeVerFinanceiro: false,
    cards: [card("123-p1", { numeroPedido: "1", pagamentoPago: true, itens: [itemPed(1, 1, "9")] })] });
  assert.ok(!/valorTotal|pagamentoPago/.test(JSON.stringify(r.resumos)));
});

test("lerIdsApp: lista, sem repetidos; vazio/inválido/excesso → null", () => {
  assert.deepStrictEqual(h.lerIdsApp("101, 102,101", validarIdApp), ["101", "102"]);
  assert.strictEqual(h.lerIdsApp("", validarIdApp), null);
  assert.strictEqual(h.lerIdsApp(undefined, validarIdApp), null);
  assert.strictEqual(h.lerIdsApp("1,2;drop", validarIdApp), null);
  assert.strictEqual(h.lerIdsApp(Array.from({ length: 101 }, (_, i) => i + 1).join(","), validarIdApp), null);
});

test("chave do cache: ids ordenados; separa usuário, filial, financeiro e versão", () => {
  const base = { ids: ["2", "1"], userId: 7, somenteMeus: true, filial: "hgo", podeVerFinanceiro: false, versao: "v1" };
  assert.strictEqual(h.chaveCacheVinculos(base), h.chaveCacheVinculos({ ...base, ids: ["1", "2"] }));
  for (const mud of [{ userId: 8 }, { filial: "HBA" }, { podeVerFinanceiro: true }, { versao: "v2" }, { somenteMeus: false }]) {
    assert.notStrictEqual(h.chaveCacheVinculos(base), h.chaveCacheVinculos({ ...base, ...mud }));
  }
});

test("rota GET /gsb/historico-vinculos: no index.js, em ROTAS_ESSENCIAIS, com sessão, escopo e cache limpo ao gravar", () => {
  assert.ok(ROTAS_ESSENCIAIS.map(descreverRota).includes("GET /gsb/historico-vinculos"));
  const i = fonte.indexOf('p === "/gsb/historico-vinculos"');
  assert.ok(i > 0);
  const trecho = fonte.slice(i, i + 3000);
  assert.match(trecho, /if \(!user\) return json\(res, 401/);
  assert.match(trecho, /escopoSomenteMeus\(user, parsed\.query\)/);
  assert.match(trecho, /user_id=eq\./);
  assert.match(trecho, /return json\(res, 400/);
  assert.doesNotMatch(trecho, /Somente admin/);
  assert.match(fonte, /invalidar\.push\(CACHE_HIST_VINCULOS\)/);
  assert.match(fonteMontagem, /notasPedido: pedInfo && pedInfo\.notas\.length/);
});

// ── Itens "Pendente" no Histórico (buscarHistorico usa itemEntraNoHistorico/grupoSemCotacaoNemPedido) ──
test("filtro do Histórico: Pendente entra (aguardando aprovação); Aprovado/aguardando/cot/ped seguem; outros não vazam", () => {
  ["Pendente", "PENDENTE", " pendente "].forEach((s) => assert.strictEqual(h.itemEntraNoHistorico(s, null), true, s));
  assert.strictEqual(h.statusAguardaAprovacao("Pendente"), true);
  assert.strictEqual(h.itemEntraNoHistorico("Aprovado", null), true);
  assert.strictEqual(h.itemEntraNoHistorico("Aprovada parcialmente", null), true);
  assert.strictEqual(h.itemEntraNoHistorico("Aguardando aprovação", null), true);
  assert.strictEqual(h.itemEntraNoHistorico("Reprovado", { idCotacao: 1 }), true); // já tem cotação
  assert.strictEqual(h.itemEntraNoHistorico("Cancelado", { idPedidoCompra: 2 }), true); // já tem pedido
  ["Reprovado", "Cancelado", "", null, undefined].forEach((s) => assert.strictEqual(h.itemEntraNoHistorico(s, null), false, String(s)));
});

test("grupo sem cotação nem pedido: Pendente → aberto; todos aprovados → aprovada_sem_cotacao", () => {
  assert.strictEqual(h.grupoSemCotacaoNemPedido([{ status: "Pendente" }, { status: "Pendente" }]), "aberto");
  assert.strictEqual(h.grupoSemCotacaoNemPedido([{ status: "Aprovado" }, { status: "Pendente" }]), "aberto");
  assert.strictEqual(h.grupoSemCotacaoNemPedido([{ status: "Aguardando aprovação" }]), "aberto");
  assert.strictEqual(h.grupoSemCotacaoNemPedido([{ status: "Aprovado" }, { status: "aprovada" }]), "aprovada_sem_cotacao");
  assert.ok(h.GRUPOS.includes("aberto"));
});

test("buscarHistorico usa o filtro/grupo do módulo (Pendente não é mais descartado)", () => {
  assert.match(fonte, /async function buscarHistorico[^]*?return montarHistorico\(/);
  const ini = fonteMontagem.indexOf("function montarHistorico");
  assert.ok(ini > 0);
  const trecho = fonteMontagem.slice(ini, ini + 60000);
  assert.match(trecho, /historicoNoCard\.itemEntraNoHistorico\(it\.status, cot \|\| ped\)/);
  assert.match(trecho, /return historicoNoCard\.grupoSemCotacaoNemPedido\(itensDaSolic\)/);
  assert.doesNotMatch(trecho, /!aprovado && !aguardando && !cot && !ped/);
});

test("historico-vinculos: solicitação só com itens Pendente (grupo aberto) casa por número + filial e gera resumo", async () => {
  // espelha o caso real: app sem id_solicitacao_compra_gsb, só número + filial HGO
  const itens = [{ produto: "Cimento", quantidade: "10", unidade: "SC", status: "Pendente" }];
  assert.ok(itens.every((it) => h.itemEntraNoHistorico(it.status, null)));
  const cards = [
    card("46541", { numeroSolicitacao: "49481", grupo: h.grupoSemCotacaoNemPedido(itens), itens }),
    card("46547", { numeroSolicitacao: "49487", grupo: "aberto", itens, filialSigla: "HBA" }), // outra filial: não casa
  ];
  const linhas = [
    app({ id: 606, numero_solicitacao_gsb: "49481", id_solicitacao_compra_gsb: null }),
    app({ id: 608, numero_solicitacao_gsb: "49487", id_solicitacao_compra_gsb: null, data_solicitacao: "2026-11-20" }),
  ];
  const r = await h.montarHistoricoVinculos({ linhasApp: linhas, cards, cacheCarregado: true, hojeIso: "2026-12-05",
    podeVerFinanceiro: true, buscarJanela: async () => [] });
  assert.deepStrictEqual(Object.keys(r.resumos), ["606"]);
  assert.deepStrictEqual(r.naoEncontrados, ["608"]);
  assert.deepStrictEqual(r.resumos["606"].linhaDoTempo.filter((p) => p.atual).map((p) => p.chave), ["aprovacao"]);
});

test("caso real 49489 HBA: app gravou \"049489\" (sem id) e casa com o card GSB \"49489\"/HBA", () => {
  const linha = app({ id: 700, filial_sigla: "HBA", numero_solicitacao_gsb: "049489", id_solicitacao_compra_gsb: null });
  const cards = [
    card("46549", { numeroSolicitacao: "49489", filialSigla: "HBA" }),
    card("46550", { numeroSolicitacao: "49489", filialSigla: "HGO" }), // mesma numeração, outra filial
    card("46551", { numeroSolicitacao: "49490", filialSigla: "HBA" }), // outro número
  ];
  assert.deepStrictEqual(h.cardsDoVinculo(cards, linha).map((c) => c.idSolicitacaoCompra), ["46549"]);
  // HGO sem zero continua igual
  const hgo = app({ numero_solicitacao_gsb: "49481", id_solicitacao_compra_gsb: null });
  assert.deepStrictEqual(h.cardsDoVinculo([card("46541", { numeroSolicitacao: "49481" })], hgo).map((c) => c.idSolicitacaoCompra), ["46541"]);
});

// ── vínculo sem id: número de solicitação × número de pedido ──
test("sem id, nº de pedido: casa pelo numeroPedido exato (123-pX e pedido-…), não pela solicitação antiga", () => {
  const linha = app({ id: 801, data_solicitacao: "2026-10-02", numero_solicitacao_gsb: "PEDIDO 41450", id_solicitacao_compra_gsb: null });
  const cards = [
    card("39001", { numeroSolicitacao: "41450", dataSolicitacao: "2025-05-10" }),                          // solicitação antiga, mesmo nº
    card("48000-p1", { numeroSolicitacao: "48900", dataSolicitacao: "2026-10-01", numeroPedido: "41450", dataPedido: "2026-10-05" }),
    card("48000-p2", { numeroSolicitacao: "48900", dataSolicitacao: "2026-10-01", numeroPedido: "41451", dataPedido: "2026-10-05" }),
    card("pedido-41450", { avulso: true, numeroSolicitacao: null, numeroPedido: "41450", dataPedido: "2026-10-06" }),
    card("pedido-141450", { avulso: true, numeroSolicitacao: null, numeroPedido: "141450", dataPedido: "2026-10-06" }), // substring
    card("48001-p1", { filialSigla: "HBA", numeroPedido: "41450", dataPedido: "2026-10-05" }),             // outra filial
  ];
  assert.deepStrictEqual(h.cardsDoVinculo(cards, linha).map((c) => c.idSolicitacaoCompra), ["48000-p1", "pedido-41450"]);
  const r = h.resumosParaApp(cards, [linha]);
  assert.strictEqual(r.resumos["801"].tipoNumeroGsb, "pedido");
  assert.deepStrictEqual(r.resumos["801"].pedidos.map((p) => p.numeroPedido), ["41450", "41450"]);
});

test("sem id, nº de solicitação: continua casando por numeroSolicitacao exato; com id não ganha tipo", () => {
  const linha = app({ id: 802, numero_solicitacao_gsb: "49608", id_solicitacao_compra_gsb: null });
  const cards = [card("47000", { numeroSolicitacao: "49608" }), card("47001", { numeroSolicitacao: "149608" }),
    card("47002", { numeroSolicitacao: "4960" }), card("47003-p1", { numeroSolicitacao: "1", numeroPedido: "49608" })];
  assert.deepStrictEqual(h.cardsDoVinculo(cards, linha).map((c) => c.idSolicitacaoCompra), ["47000"]);
  const r = h.resumosParaApp(cards, [linha, app({ id: 803 })]);
  assert.strictEqual(r.resumos["802"].tipoNumeroGsb, "solicitacao");
  assert.strictEqual(r.resumos["803"], undefined); // id 123 não está nos cards
  const comId = h.resumosParaApp([card("123")], [app({ id: 804 })]);
  assert.ok(!("tipoNumeroGsb" in comId.resumos["804"]));
});

test("fallback: nº de pedido fora do cache é identificado e casado com os cards da janela extra", async () => {
  const linha = app({ id: 805, data_solicitacao: "2025-03-01", criado_em: "2025-03-01", numero_solicitacao_gsb: "38000", id_solicitacao_compra_gsb: null });
  const extra = [card("30000", { numeroSolicitacao: "38000", dataSolicitacao: "2023-06-01" }),
    card("36000-p1", { numeroSolicitacao: "40100", dataSolicitacao: "2025-02-27", numeroPedido: "38000", dataPedido: "2025-03-03" })];
  const out = await h.montarHistoricoVinculos({ linhasApp: [linha], cards: [], cacheCarregado: true,
    buscarJanela: async () => extra, hojeIso: "2026-12-18", podeVerFinanceiro: true });
  assert.deepStrictEqual(Object.keys(out.resumos), ["805"]);
  assert.strictEqual(out.resumos["805"].tipoNumeroGsb, "pedido");
  assert.deepStrictEqual(out.resumos["805"].pedidos.map((p) => p.numeroPedido), ["38000"]);
  assert.deepStrictEqual(out.naoEncontrados, []);
});
