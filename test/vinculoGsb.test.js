// Roda com: node --test. Sem rede e sem chaves. Não importa o index.js (só lê o texto).
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const v = require("../lib/vinculoGsb");
const { ROTAS_ESSENCIAIS, rotasFaltando, descreverRota } = require("../lib/rotasEssenciais");

function app(extra = {}) {
  return {
    id: 10, status: "lançada", filial_sigla: "HGO", filial_nome: "Hayashi HGO",
    data_solicitacao: "2026-11-10", criado_em: "2026-11-10T13:00:00Z",
    itens: [
      { descricao_produto: "Cimento CP II 50kg", quantidade: 10, unidade: "SC" },
      { descricao_produto: "Luva PVC 1/2", quantidade: "4", unidade: "UN" },
    ],
    ...extra,
  };
}
function card(id, numero, data, itens, extra = {}) {
  return { idSolicitacaoCompra: id, numeroSolicitacao: numero, dataSolicitacao: data, solicitante: "Ana", filialSigla: "HGO", itens, avulso: false, grupo: "aberto", ...extra };
}
const itensBons = [{ produto: "CIMENTO CP-II 50 KG", quantidade: 10, unidade: "SC" }, { produto: "Luva de PVC 1/2\"", quantidade: 4, unidade: "UN" }];

test("normalizarTexto: minúsculas, sem acento, pontuação, stopwords; números ficam", () => {
  assert.strictEqual(v.normalizarTexto("Pá de Bico C/ Cabo"), "pa bico cabo");
  assert.strictEqual(v.normalizarTexto("LUVA  PVC 1/2\""), "luva pvc 1/2");
  assert.strictEqual(v.normalizarTexto("Galão 20 L, un"), "galao 20 l");
  assert.strictEqual(v.normalizarTexto("Óleo 2,5 L"), "oleo 2.5 l");
  assert.strictEqual(v.normalizarTexto(null), "");
});

test("similaridade: iguais=1, parecidos ≥ limiar, diferentes baixo, vazio=0", () => {
  assert.strictEqual(v.similaridade("Cimento CP II", "cimento cp ii"), 1);
  assert.ok(v.similaridade("Cimento CP II 50kg", "CIMENTO CP-II 50 KG") >= v.LIMIAR_ITEM);
  assert.ok(v.similaridade("Luva PVC 1/2", "Luva de PVC 1/2\"") >= v.LIMIAR_ITEM);
  assert.ok(v.similaridade("Cimento", "Cimento CP II 50kg") >= 0.9 - 1e-9); // contenção
  assert.ok(v.similaridade("Parafuso sextavado", "Tinta acrílica branca") < v.LIMIAR_ITEM);
  assert.strictEqual(v.similaridade("", "x"), 0);
  assert.strictEqual(v.similaridade("de da", "cimento"), 0);
});

test("quantidade exata: 3 ≠ 3,5; '3,0' = 3; vazio não casa", () => {
  assert.ok(!v.quantidadeIgual(3, "3,5"));
  assert.ok(v.quantidadeIgual("3,0", 3));
  assert.ok(v.quantidadeIgual("10", 10));
  assert.ok(!v.quantidadeIgual("", 0));
  assert.ok(!v.quantidadeIgual(null, 0));
});

test("janela de datas: −2 ok, −3 fora, +10 ok, +11 fora, sem data fora", () => {
  const ok = (d) => v.candidatasParaApp(app(), [card("1", "100", d, itensBons)]).length === 1;
  assert.ok(ok("2026-11-08"));
  assert.ok(!ok("2026-11-07"));
  assert.ok(ok("20/11/2026"));
  assert.ok(!ok("2026-11-21"));
  assert.ok(!ok(null));
  assert.deepStrictEqual(v.candidatasParaApp(app({ data_solicitacao: null, criado_em: null }), [card("1", "100", "2026-11-10", itensBons)]), []);
});

test("data de referência: data_solicitacao, senão criado_em no dia civil de São Paulo", () => {
  assert.strictEqual(v.dataReferenciaApp({ data_solicitacao: "", criado_em: "2026-11-11T01:30:00Z" }), v.diaApp("2026-11-10"));
  assert.strictEqual(v.dataReferenciaApp({ data_solicitacao: "2026-11-12", criado_em: "2026-11-11T01:30:00Z" }), v.diaApp("2026-11-12"));
});

test("filial diferente/ausente fica fora; app sem filial resolvida → nada; fallback no filial_nome", () => {
  assert.deepStrictEqual(v.candidatasParaApp(app(), [card("1", "100", "2026-11-10", itensBons, { filialSigla: "HBA" })]), []);
  assert.deepStrictEqual(v.candidatasParaApp(app(), [card("1", "100", "2026-11-10", itensBons, { filialSigla: null })]), []);
  assert.deepStrictEqual(v.candidatasParaApp(app({ filial_sigla: null, filial_nome: "Fazenda" }), [card("1", "100", "2026-11-10", itensBons)]), []);
  assert.strictEqual(v.candidatasParaApp(app({ filial_sigla: null, filial_nome: "Hayashi HGO" }), [card("1", "100", "2026-11-10", itensBons)]).length, 1);
});

test("quantidade diferente não pareia; cobertura < 0,5 fica fora", () => {
  const a = app({ itens: [...app().itens, { descricao_produto: "Areia média", quantidade: 2 }] });
  // 1 de 3 pareado → 0,33 → fora
  assert.deepStrictEqual(v.candidatasParaApp(a, [card("1", "100", "2026-11-10", [itensBons[0]])]), []);
  // qtd diferente → 0 pareados
  assert.deepStrictEqual(v.candidatasParaApp(app(), [card("1", "100", "2026-11-10", [{ produto: "Cimento CP II 50kg", quantidade: 11 }, { produto: "Luva PVC 1/2", quantidade: 5 }])]), []);
  const c = v.candidatasParaApp(app(), [card("1", "100", "2026-11-10", [itensBons[0]])])[0];
  assert.strictEqual(c.cobertura, 0.5);
});

test("pareamento 1-para-1: um item do GSB não serve a dois itens do app", () => {
  const a = app({ itens: [{ descricao_produto: "Cimento CP II", quantidade: 5 }, { descricao_produto: "Cimento CP II", quantidade: 5 }] });
  const c = v.candidatasParaApp(a, [card("1", "100", "2026-11-10", [{ produto: "Cimento CP II", quantidade: 5 }])])[0];
  assert.strictEqual(c.itens.length, 1);
  assert.strictEqual(c.cobertura, 0.5);
  assert.strictEqual(c.pontuacao, Math.round(100 * (0.7 * 0.5 + 0.3 * 1)));
});

test("123-pX vira um só candidato com os itens juntos; avulso/pedido-/cotacao-/sem número fora", () => {
  const cards = [
    card("123-p1", "500", "2026-11-11", [itensBons[0]]),
    card("123-p2", "500", "2026-11-11", [itensBons[1]]),
    card("pedido-9", "501", "2026-11-11", itensBons),
    card("cotacao-9", "502", "2026-11-11", itensBons),
    card("124", "503", "2026-11-11", itensBons, { avulso: true }),
    card("125", null, "2026-11-11", itensBons),
  ];
  const out = v.candidatasParaApp(app(), cards);
  assert.strictEqual(out.length, 1);
  assert.strictEqual(out[0].idSolicitacaoCompra, "123");
  assert.strictEqual(out[0].itens.length, 2);
  assert.strictEqual(out[0].totalItensGsb, 2);
  assert.ok(out[0].pontuacao >= 85 && out[0].pontuacao <= 100);
  assert.strictEqual(out[0].diasDiferenca, 1);
  assert.strictEqual(v.idBase("123-p45"), "123");
  assert.strictEqual(v.idBase(123), "123");
});

test("exclui ligados (por id e por número+filial) e descartados", () => {
  const cards = [card("1", "100", "2026-11-10", itensBons), card("2", "200", "2026-11-10", itensBons), card("3", "300", "2026-11-10", itensBons)];
  const ligados = v.ligadosDoApp([
    { id: 1, id_solicitacao_compra_gsb: "1", numero_solicitacao_gsb: "100", filial_sigla: "HGO" },
    { id: 2, numero_solicitacao_gsb: "200", filial_nome: "Hayashi HGO" },
    { id: 3, numero_solicitacao_gsb: "300", filial_sigla: "HBA" },   // outra filial: não exclui o 300 da HGO
  ]);
  const out = v.candidatasParaApp(app(), cards, { ligadosIds: ligados, descartadosIds: new Set() });
  assert.deepStrictEqual(out.map((c) => c.idSolicitacaoCompra), ["3"]);
  assert.deepStrictEqual(v.candidatasParaApp(app(), cards, { ligadosIds: ligados, descartadosIds: new Set(["3"]) }), []);
  assert.deepStrictEqual(v.candidatasParaApp(app(), cards, { ligadosIds: new Set(["1", "2"]) }).map((c) => c.idSolicitacaoCompra), ["3"]);
});

test("ordenação (pontuação, menos dias, maior número) e limite de 3", () => {
  const cards = [
    card("1", "101", "2026-11-14", itensBons),
    card("2", "102", "2026-11-11", itensBons),
    card("3", "103", "2026-11-11", itensBons),
    card("4", "104", "2026-11-10", [itensBons[0]]),   // cobertura menor
    card("5", "105", "2026-11-19", itensBons),
  ];
  const out = v.candidatasParaApp(app(), cards);
  assert.strictEqual(out.length, 3);
  assert.deepStrictEqual(out.map((c) => c.numeroSolicitacao), ["103", "102", "101"]);
  const c = out[0];
  assert.deepStrictEqual(Object.keys(c).sort(), ["cobertura", "dataSolicitacao", "diasDiferenca", "filialSigla", "idSolicitacaoCompra",
    "itens", "numeroSolicitacao", "pontuacao", "solicitante", "totalItensGsb", "similaridadeSolicitante", "solicitanteBate"].sort());
  assert.deepStrictEqual(Object.keys(c.itens[0]).sort(), ["produtoApp", "produtoGsb", "quantidade", "similaridade", "unidade"]);
});

test("aplicarVinculosApp: não muta, marca por id base e por número+filial", () => {
  const cards = [
    card("1-p7", "100", "2026-11-10", []),
    card("2", "200", "2026-11-10", []),
    card("3", "200", "2026-11-10", [], { filialSigla: "HBA" }),
    card("pedido-4", "100", "2026-11-10", []),
  ];
  const copia = JSON.parse(JSON.stringify(cards));
  const indice = v.vinculosParaHistorico([
    { id: 55, status: "lançada", solicitante_nome: "João", id_solicitacao_compra_gsb: 1, numero_solicitacao_gsb: "100", filial_sigla: "HGO" },
    { id: 56, status: "lançada", numero_solicitacao_gsb: "200", filial_sigla: "HGO" },
    { id: 57, status: "lançada" },
  ]);
  const out = v.aplicarVinculosApp(cards, indice);
  assert.deepStrictEqual(cards, copia);
  assert.deepStrictEqual(out[0].vinculoApp, { idApp: "55", numeroApp: 55, solicitanteApp: "João" });
  assert.strictEqual(out[0].grupo, "aberto");
  assert.strictEqual(out[1].vinculoApp.idApp, "56");
  assert.ok(!("vinculoApp" in out[2]));
  assert.ok(!("vinculoApp" in out[3]));
  assert.notStrictEqual(out, cards);
  assert.deepStrictEqual(v.aplicarVinculosApp(cards, v.vinculosParaHistorico([])), cards);
  assert.strictEqual(v.pedidoLigadoAoGsb([{ id: 9, numero_solicitacao_gsb: "100", filial_sigla: "HGO" }],
    { idSolicitacaoCompra: "1", numeroSolicitacao: "100", filialSigla: "HGO" }).numeroApp, 9);
});

test("chaveVinculoGsb e validações de id", () => {
  assert.strictEqual(v.chaveVinculoGsb({ idSolicitacaoCompra: "12-p3" }), "id:12");
  assert.strictEqual(v.chaveVinculoGsb({ numeroSolicitacao: 5, filialSigla: "hgo" }), "nf:5\u0000HGO");
  assert.strictEqual(v.chaveVinculoGsb({}), null);
  assert.strictEqual(v.validarIdApp("12"), "12");
  assert.strictEqual(v.validarIdApp("1;drop"), null);
  assert.strictEqual(v.validarIdGsb("12-p4"), "12");
  assert.strictEqual(v.validarIdGsb("x&y"), null);
});

test("rotas novas estão no index.js e em ROTAS_ESSENCIAIS", () => {
  const novas = ["GET /gsb/vinculo-candidatas", "PUT /gsb/vinculo-solicitacao", "DELETE /gsb/vinculo-solicitacao",
    "PUT /gsb/vinculo-descarte", "DELETE /gsb/vinculo-descarte"];
  const nomes = ROTAS_ESSENCIAIS.map(descreverRota);
  novas.forEach((r) => assert.ok(nomes.includes(r), r));
  const fonte = fs.readFileSync(path.join(__dirname, "..", "index.js"), "utf8");
  assert.deepStrictEqual(rotasFaltando(fonte).map(descreverRota), []);
  assert.ok(fonte.includes("aplicarVinculosHistorico("), "histórico aplica vínculos");
});

test("normalizarNumeroSolicitacao: tira zeros à esquerda só de número puro", () => {
  const n = v.normalizarNumeroSolicitacao;
  assert.strictEqual(n("049489"), "49489");
  assert.strictEqual(n(" 049489 "), "49489");
  assert.strictEqual(n("49489"), "49489");
  assert.strictEqual(n(49489), "49489");
  assert.strictEqual(n("0"), "0");
  assert.strictEqual(n("00"), "0");
  assert.strictEqual(n("ABC-049"), "ABC-049");
  assert.strictEqual(n(" 0A1 "), "0A1");
  assert.strictEqual(n(""), "");
  assert.strictEqual(n("   "), "");
  assert.strictEqual(n(null), "");
  assert.strictEqual(n(undefined), "");
});

test("chaveNumeroFilial: \"049489\" e \"49489\" na mesma filial são a mesma chave; filial/número diferente não", () => {
  assert.strictEqual(v.chaveNumeroFilial("049489", "HBA"), v.chaveNumeroFilial("49489", "HBA"));
  assert.strictEqual(v.chaveNumeroFilial("049481", "hgo"), v.chaveNumeroFilial("49481", "HGO"));
  assert.notStrictEqual(v.chaveNumeroFilial("49489", "HBA"), v.chaveNumeroFilial("49489", "HGO"));
  assert.notStrictEqual(v.chaveNumeroFilial("049489", "HBA"), v.chaveNumeroFilial("49488", "HBA"));
  assert.strictEqual(v.chaveNumeroFilial("", "HBA"), null);
  // ids não passam pela normalização do número
  assert.strictEqual(v.idBase("0123-p4"), "0123");
});

test("aplicarVinculosApp / pedidoLigadoAoGsb: app \"049489\"/HBA liga o card do Histórico \"49489\"/HBA", () => {
  const linhas = [
    { id: 900, status: "lançada", solicitante_nome: "Bia", filial_sigla: "HBA", numero_solicitacao_gsb: "049489", id_solicitacao_compra_gsb: null },
    { id: 901, status: "lançada", filial_sigla: "HGO", numero_solicitacao_gsb: "49481", id_solicitacao_compra_gsb: null },
  ];
  const indice = v.vinculosParaHistorico(linhas);
  const cards = [
    card("46549", "49489", "2026-11-20", [], { filialSigla: "HBA" }),
    card("46541", "49481", "2026-11-20", []),
    card("46542", "049481", "2026-11-20", []),            // HGO com zero também casa
    card("46560", "49489", "2026-11-20", []),             // mesmo nº, outra filial (HGO): não casa
    card("46561", "49488", "2026-11-20", [], { filialSigla: "HBA" }), // outro nº: não casa
  ];
  const out = v.aplicarVinculosApp(cards, indice);
  assert.deepStrictEqual(out.map((c) => c.vinculoApp ? c.vinculoApp.idApp : null), ["900", "901", "901", null, null]);
  const g = { idSolicitacaoCompra: "46549", numeroSolicitacao: "49489", filialSigla: "HBA" };
  assert.strictEqual(v.pedidoLigadoAoGsb(linhas, g).idApp, "900");
  assert.strictEqual(v.pedidoLigadoAoGsb(linhas, { ...g, filialSigla: "HGO" }), null);
  // candidatas: card já ligado por "049489" fica de fora
  const ligados = v.ligadosDoApp(linhas);
  assert.ok(ligados.numerosFilial.has(v.chaveNumeroFilial("49489", "HBA")));
});

test("gravação do vínculo normaliza o nº (PUT /solicitacoes/… e PUT /gsb/vinculo-solicitacao)", () => {
  const fonte = fs.readFileSync(path.join(__dirname, "..", "index.js"), "utf8");
  assert.match(fonte, /numero_solicitacao_gsb: vinculoGsb\.normalizarNumeroSolicitacao\(g\.numeroSolicitacao\)/);
  assert.match(fonte, /vinculoGsb\.normalizarNumeroSolicitacao\(body\.numero_solicitacao_gsb\)/);
  assert.doesNotMatch(fonte, /upd\.numero_solicitacao_gsb = body\.numero_solicitacao_gsb/);
});

// ── nº da solicitação GSB: validação, classificação, diagnóstico, duplicidade ──
const SOL = (numero, data, extra = {}) => ({ idSolicitacaoCompra: `s${numero}`, numeroSolicitacao: numero, filialSigla: "HGO", dataSolicitacao: data, ...extra });
const PED = (numero, data, extra = {}) => ({ idPedidoCompra: `p${numero}`, numeroPedido: numero, filialSigla: "HGO", dataPedido: data, ...extra });
const classif = (numero, { sols = [], peds = [], dataApp = "2026-11-10", filial = "HGO" } = {}) =>
  v.classificarVinculoGsb({ numero, filialSigla: filial, dataApp, solicitacoesGsb: sols, pedidosGsb: peds });

test("validarNumeroSolicitacaoGsb: só dígitos; zeros à esquerda saem; texto e datas recusados", () => {
  assert.deepStrictEqual(v.validarNumeroSolicitacaoGsb("49608"), { ok: true, numero: "49608" });
  assert.strictEqual(v.validarNumeroSolicitacaoGsb(" 049608 ").numero, "49608");
  ["PEDIDO 43317", "cotacao: 6889", "João da Silva", "49608a", "0"].forEach((x) =>
    assert.strictEqual(v.validarNumeroSolicitacaoGsb(x).motivo, "texto_invalido", x));
  ["26102026", "01122026", "1111202026", "031126", "20261026"].forEach((x) =>
    assert.strictEqual(v.validarNumeroSolicitacaoGsb(x).motivo, "data_invalida", x));
  assert.strictEqual(v.validarNumeroSolicitacaoGsb("").motivo, "vazio");
  assert.strictEqual(v.validarNumeroSolicitacaoGsb("1234567").motivo, "texto_invalido");   // longo demais, não é data
});

test("classificar: solicitação válida (mesma filial; outra filial não conta)", () => {
  const c = classif("049608", { sols: [SOL("49608", "08112026")] });
  assert.strictEqual(c.tipo, "solicitacao");
  assert.strictEqual(c.idSolicitacaoCompra, "s49608");
  assert.strictEqual(classif("49608", { sols: [SOL("49608", "08112026", { filialSigla: "HBA" })] }).tipo, "nao_encontrado");
});

test("classificar: pedido sem origem e pedido com solicitação de origem", () => {
  const sem = classif("43317", { peds: [PED("43317", "05112026")] });
  assert.strictEqual(sem.tipo, "pedido");
  assert.deepStrictEqual(sem.solicitacoesOrigem, []);
  assert.match(sem.mensagem, /pedido de compra/);
  const com = classif("43317", { peds: [PED("43317", "05112026", { solicitacoesOrigem: ["049500"] })] });
  assert.deepStrictEqual(com.solicitacoesOrigem, ["49500"]);
  assert.match(com.mensagem, /nº 49500/);
  // origem descoberta depois (RPC/Histórico) entra na mensagem
  const depois = v.comOrigens(sem, ["49501", "49502"]);
  assert.deepStrictEqual(depois.solicitacoesOrigem, ["49501", "49502"]);
  assert.match(depois.mensagem, /49501, 49502/);
});

test("classificar: ambíguo — pedido recente de 2026 × solicitação antiga de 2025 com o mesmo nº", () => {
  const c = classif("6889", { sols: [SOL("6889", "2025-02-10")], peds: [PED("6889", "05112026", { solicitacoesOrigem: ["49700"] })] });
  assert.strictEqual(c.tipo, "ambiguo");
  assert.strictEqual(c.numeroPedido, "6889");
  assert.strictEqual(c.solicitacao.idSolicitacaoCompra, "s6889");
  assert.deepStrictEqual(c.solicitacoesOrigem, ["49700"]);
  // solicitação recente + pedido recente → é a solicitação
  assert.strictEqual(classif("6889", { sols: [SOL("6889", "2026-11-09")], peds: [PED("6889", "05112026")] }).tipo, "solicitacao");
});

test("classificar: excluída, não encontrada, texto e data", () => {
  assert.strictEqual(classif("49610", { sols: [SOL("49610", "2026-11-09", { deleted_at: "2026-11-11" })] }).tipo, "excluida");
  assert.strictEqual(classif("49611", { sols: [SOL("49610", "2026-11-09")] }).tipo, "nao_encontrado");
  assert.strictEqual(classif("PEDIDO 43317").tipo, "texto_invalido");
  assert.strictEqual(classif("cotacao: 6889").tipo, "texto_invalido");
  assert.strictEqual(classif("26102026").tipo, "data_invalida");
  assert.strictEqual(classif("01122026").tipo, "data_invalida");
  assert.strictEqual(classif("1111202026").tipo, "data_invalida");
  // índice como Map (formato do indiceDeCabecalhos)
  const idx = v.indiceDeCabecalhos({
    solicitacoes: [{ idSolicitacaoCompra: 9, numeroSolicitacao: "049612", idFilial: 1, dataSolicitacao: "09112026" }],
    pedidos: [{ idPedidoCompra: 8, numeroPedido: "777", idFilial: 2, dataPedido: "09112026" }],
    filialPorId: new Map([["1", "HGO"], ["2", "HBA"]]),
  });
  assert.strictEqual(v.classificarVinculoGsb({ numero: "49612", filialSigla: "HGO", dataApp: "2026-11-10", ...idx }).tipo, "solicitacao");
  assert.strictEqual(v.classificarVinculoGsb({ numero: "777", filialSigla: "HGO", dataApp: "2026-11-10", ...idx }).tipo, "nao_encontrado");
  assert.strictEqual(v.classificarVinculoGsb({ numero: "777", filialSigla: "HBA", dataApp: "2026-11-10", ...idx }).tipo, "pedido");
});

test("diagnosticarVinculoLegado: null quando OK ou com id; erro/alerta/info nos demais", () => {
  const linha = { id: 1, filial_sigla: "HGO", numero_solicitacao_gsb: "43317" };
  const ped = classif("43317", { peds: [PED("43317", "05112026", { solicitacoesOrigem: ["49500"] })] });
  const d = v.diagnosticarVinculoLegado(linha, ped);
  assert.strictEqual(d.tipo, "pedido");
  assert.strictEqual(d.severidade, "erro");
  assert.deepStrictEqual(d.solicitacoesOrigem, ["49500"]);
  assert.strictEqual(d.idPedidoCompra, "p43317");
  assert.strictEqual(v.diagnosticarVinculoLegado({ ...linha, id_solicitacao_compra_gsb: "123" }, ped), null);
  assert.strictEqual(v.diagnosticarVinculoLegado(linha, classif("49608", { sols: [SOL("49608", "08112026")] })), null);
  assert.strictEqual(v.diagnosticarVinculoLegado(linha, classif("26102026")).severidade, "erro");
  assert.strictEqual(v.diagnosticarVinculoLegado(linha, classif("49611")).severidade, "info");
});

test("alertaDaLinha: fallback seguro (índice parcial ou ausente por erro de banco/GSB) não afirma 'não encontrado'", () => {
  const linha = { id: 1, filial_sigla: "HGO", data_solicitacao: "2026-11-10", numero_solicitacao_gsb: "49611" };
  const idx = { solicitacoesGsb: new Map(), pedidosGsb: new Map() };
  assert.strictEqual(v.alertaDaLinha(linha, idx).tipo, "nao_encontrado");
  assert.strictEqual(v.alertaDaLinha(linha, idx, { parcial: true }), null);
  assert.strictEqual(v.alertaDaLinha(linha, null), null);
  // formato errado é conferido mesmo sem índice
  assert.strictEqual(v.alertaDaLinha({ ...linha, numero_solicitacao_gsb: "PEDIDO 43317" }, null).tipo, "texto_invalido");
  assert.strictEqual(v.alertaDaLinha({ ...linha, numero_solicitacao_gsb: "26102026" }, null).tipo, "data_invalida");
  // vínculo com id: nada a alertar
  assert.strictEqual(v.alertaDaLinha({ ...linha, id_solicitacao_compra_gsb: "5" }, idx), null);
  // reserva com os cards do Histórico: pedido reconhecido com a solicitação de origem
  const cards = [card("pedido-77", "49500", "2026-11-05", [], { numeroPedido: "43317", dataPedido: "05112026" }),
    card("500-p77", "49500", "2026-11-01", [{ produto: "X", quantidade: 1, idPedidoCompra: "77" }])];
  const reserva = v.indiceDosCards(cards);
  const a = v.alertaDaLinha({ ...linha, numero_solicitacao_gsb: "43317" }, reserva, { parcial: true });
  assert.strictEqual(a.tipo, "pedido");
  assert.deepStrictEqual(a.solicitacoesOrigem, ["49500"]);
});

test("encontrarDuplicidadesVinculo: mesmo nº (ou id) em várias solicitações do app, mesma filial", () => {
  const linhas = [
    { id: 1, filial_sigla: "HGO", numero_solicitacao_gsb: "49608" },
    { id: 2, filial_sigla: "HGO", numero_solicitacao_gsb: "049608" },
    { id: 3, filial_nome: "Hayashi HGO", numero_solicitacao_gsb: "49608" },
    { id: 4, filial_sigla: "HBA", numero_solicitacao_gsb: "49608" },
    { id: 5, filial_sigla: "HGO", numero_solicitacao_gsb: "49609", id_solicitacao_compra_gsb: "900" },
  ];
  assert.deepStrictEqual(v.encontrarDuplicidadesVinculo(linhas, { idAppAtual: 1, numeroSolicitacao: "49608", filialSigla: "HGO" }), ["2", "3"]);
  assert.deepStrictEqual(v.encontrarDuplicidadesVinculo(linhas, { idAppAtual: 9, numeroSolicitacao: "1", idSolicitacaoCompra: "900-p3", filialSigla: "HGO" }), ["5"]);
  assert.deepStrictEqual(v.encontrarDuplicidadesVinculo(linhas, { idAppAtual: 1, numeroSolicitacao: "", filialSigla: "HGO" }), []);
  assert.match(v.mensagemDuplicidade("049608", ["2", "3"]), /49608.*2 outras solicitações.*2, 3/);
});

// ── solicitante, candidatas do modal e auto-vínculo ──
const appPend = (extra = {}) => app({ id: 10, status: "pendente", solicitante_nome: "Ana Souza", ...extra });
const cardS = (id, numero, data, solicitante, itens = itensBons, extra = {}) => card(id, numero, data, itens, { solicitante, ...extra });

test("similaridadeSolicitante: id GSB, nome sem acento/preposição, primeiro+último, contenção; outro nome baixo; vazio null", () => {
  const s = (a, b) => v.similaridadeSolicitante({ solicitante_nome: a }, { solicitante: b });
  assert.strictEqual(v.similaridadeSolicitante({ id_funcionario_gsb: 77, solicitante_nome: "Outro" }, { idSolicitante: "77", solicitante: "Ana" }), 1);
  assert.strictEqual(v.similaridadeSolicitante({ id_solicitante: "77" }, { idSolicitante: 77 }), 1);
  assert.strictEqual(s("João da Silva", "JOAO SILVA"), 1);
  assert.strictEqual(s("Ricardo Borges", "RICARDO GOMES BORGES"), 1);
  assert.strictEqual(s("Ana", "ANA PAULA SOUZA"), 0.7);
  assert.ok(s("João Silva", "Maria Souza") < v.SOLICITANTE_OUTRO);
  assert.ok(s("João Silva", "João Pereira") < v.SOLICITANTE_BATE);
  assert.strictEqual(s("Ana", "Func. 12"), null);
  assert.strictEqual(s("", "Ana"), null);
  assert.strictEqual(s("Ana", null), null);
});

test("candidatasParaApp: mesmo solicitante sobe, outra pessoa é penalizada; sem nome continua neutro", () => {
  const cards = [cardS("2", "200", "2026-11-11", "CARLOS LIMA"), cardS("1", "100", "2026-11-11", "ANA SOUZA")];
  const out = v.candidatasParaApp(appPend(), cards);
  assert.deepStrictEqual(out.map((c) => c.idSolicitacaoCompra), ["1", "2"]);
  assert.strictEqual(out[0].solicitanteBate, true);
  assert.strictEqual(out[1].solicitanteBate, false);
  assert.ok(out[0].pontuacao - out[1].pontuacao >= 20);
  const neutro = v.candidatasParaApp(appPend({ solicitante_nome: null }), cards);
  assert.ok(neutro.every((c) => c.solicitanteBate === null && c.similaridadeSolicitante === null));
  assert.strictEqual(neutro[0].pontuacao, neutro[1].pontuacao);
  // vinculosApp: não exclui, anota
  const anot = v.candidatasParaApp(appPend(), cards, { vinculosApp: [{ id: 55, filial_sigla: "HGO", id_solicitacao_compra_gsb: "1", numero_solicitacao_gsb: "100" }] });
  assert.deepStrictEqual(anot.find((c) => c.idSolicitacaoCompra === "1").jaVinculadaAosApps, ["55"]);
  assert.deepStrictEqual(anot.find((c) => c.idSolicitacaoCompra === "2").jaVinculadaAosApps, []);
});

test("escolherAutoVinculo: alta confiança → auto-vincula (e o index marca 'lançada')", () => {
  const a = appPend();
  const cands = v.candidatasParaApp(a, [cardS("1", "100", "2026-11-11", "ANA SOUZA")], { vinculosApp: [] });
  const c = v.escolherAutoVinculo(a, cands);
  assert.ok(c);
  assert.strictEqual(c.idSolicitacaoCompra, "1");
  assert.strictEqual(c.cobertura, 1);
  assert.ok(c.pontuacao >= v.AUTO_PONTUACAO_MIN);
  // sem nome do solicitante (neutro) também pode
  assert.ok(v.escolherAutoVinculo(appPend({ solicitante_nome: null }), v.candidatasParaApp(appPend({ solicitante_nome: null }), [cardS("1", "100", "2026-11-11", "ANA SOUZA")])));
  // folga ≥ 15 sobre a 2ª: ainda auto-vincula
  const comSegunda = v.candidatasParaApp(a, [cardS("1", "100", "2026-11-11", "ANA SOUZA"), cardS("2", "200", "2026-11-11", "CARLOS LIMA")]);
  assert.strictEqual(v.escolherAutoVinculo(a, comSegunda).idSolicitacaoCompra, "1");
});

test("escolherAutoVinculo: confiança média → null, mas a candidata fica para 1 clique", () => {
  const a = appPend();
  const cands = v.candidatasParaApp(a, [cardS("1", "100", "2026-11-11", "ANA SOUZA", [itensBons[0]])]);   // 1 de 2 itens
  assert.strictEqual(cands.length, 1);
  assert.strictEqual(cands[0].cobertura, 0.5);
  assert.strictEqual(v.escolherAutoVinculo(a, cands), null);
  // pontuação abaixo do mínimo, mesmo com cobertura 1
  assert.strictEqual(v.escolherAutoVinculo(a, [{ ...cands[0], cobertura: 1, pontuacao: 80 }]), null);
});

test("escolherAutoVinculo: duas candidatas próximas (ambíguo) → não auto-vincula", () => {
  const a = appPend();
  const cands = v.candidatasParaApp(a, [cardS("1", "100", "2026-11-11", "ANA SOUZA"), cardS("2", "200", "2026-11-12", "ANA SOUZA")]);
  assert.strictEqual(cands.length, 2);
  assert.ok(cands[0].pontuacao - cands[1].pontuacao < v.AUTO_FOLGA_MIN);
  assert.strictEqual(v.escolherAutoVinculo(a, cands), null);
});

test("escolherAutoVinculo: outra pessoa, já vinculada, não pendente ou já com vínculo → null", () => {
  const a = appPend({ solicitante_nome: "Carlos Lima" });
  const outra = v.candidatasParaApp(a, [cardS("1", "100", "2026-11-11", "ANA SOUZA")]);
  assert.strictEqual(outra[0].solicitanteBate, false);
  assert.strictEqual(v.escolherAutoVinculo(a, outra), null);
  const b = appPend();
  const ja = v.candidatasParaApp(b, [cardS("1", "100", "2026-11-11", "ANA SOUZA")],
    { vinculosApp: [{ id: 77, filial_sigla: "HGO", numero_solicitacao_gsb: "100" }] });
  assert.deepStrictEqual(ja[0].jaVinculadaAosApps, ["77"]);
  assert.strictEqual(v.escolherAutoVinculo(b, ja), null);
  const boas = v.candidatasParaApp(b, [cardS("1", "100", "2026-11-11", "ANA SOUZA")]);
  assert.strictEqual(v.escolherAutoVinculo({ ...b, status: "lançada" }, boas), null);
  assert.strictEqual(v.escolherAutoVinculo({ ...b, status: "cancelada" }, boas), null);
  assert.strictEqual(v.escolherAutoVinculo({ ...b, numero_solicitacao_gsb: "5" }, boas), null);
  assert.strictEqual(v.escolherAutoVinculo(b, []), null);
});

test("candidatasParaSolicitacaoModal: janela −5…+15, anota já vinculadas, resumo de itens, parciais depois", () => {
  const a = appPend();
  const cards = [
    cardS("1", "100", "2026-11-24", "ANA SOUZA"),                         // +14 dias (fora da lista, dentro do modal)
    cardS("2", "200", "2026-11-11", "ANA SOUZA", [{ produto: "Cimento CP II 50kg", quantidade: 12 }, { produto: "Luva PVC 1/2", quantidade: 5 }]),
    cardS("3", "300", "2026-11-04", "ANA SOUZA"),                         // −6: fora
    cardS("4", "400", "2026-11-26", "ANA SOUZA"),                         // +16: fora
    cardS("5", "500", "2026-11-11", "ANA SOUZA", itensBons, { filialSigla: "HBA" }),
    cardS("6", "600", "2026-11-20", "CARLOS LIMA", [{ produto: "Cimento CP II 50kg", quantidade: 12 }]),   // qtd ≠, outra pessoa: fora
    cardS("7", "700", "2026-11-12", "ANA SOUZA", [1, 2, 3, 4, 5].map((n) => ({ produto: `Item ${n}`, quantidade: 1 })).concat(itensBons)),
  ];
  const vinc = [{ id: 99, filial_sigla: "HGO", id_solicitacao_compra_gsb: "1", numero_solicitacao_gsb: "100" }];
  const out = v.candidatasParaSolicitacaoModal(a, cards, { vinculosApp: vinc });
  assert.deepStrictEqual(out.map((c) => c.idSolicitacaoCompra), ["7", "1", "2"]);   // empate → data mais próxima
  assert.deepStrictEqual(out[1].jaVinculadaAosApps, ["99"]);
  assert.strictEqual(out[1].tipoCorrespondencia, "quantidade_exata");
  assert.strictEqual(out[1].solicitanteBate, true);
  assert.strictEqual(out[0].itensGsbResumo.length, 4);
  assert.strictEqual(out[2].tipoCorrespondencia, "produto_parecido");
  assert.ok(out[2].pontuacao <= 60 && out[2].pontuacao < out[1].pontuacao);
  // o próprio app não conta como "já vinculada"
  assert.deepStrictEqual(v.candidatasParaSolicitacaoModal({ ...a, id: 99 }, cards, { vinculosApp: vinc })
    .find((c) => c.idSolicitacaoCompra === "1").jaVinculadaAosApps, []);
  // descartadas ficam de fora; limite de 5
  assert.ok(!v.candidatasParaSolicitacaoModal(a, cards, { descartadosIds: ["1"] }).some((c) => c.idSolicitacaoCompra === "1"));
  const muitos = Array.from({ length: 8 }, (_, i) => cardS(String(10 + i), String(1000 + i), "2026-11-11", "ANA SOUZA"));
  assert.strictEqual(v.candidatasParaSolicitacaoModal(a, muitos).length, v.MODAL_MAX_CANDIDATAS);
  assert.deepStrictEqual(v.candidatasParaSolicitacaoModal({ ...a, itens: [] }, cards), []);
});

test("index.js: auto-vínculo idempotente, índice do GSB, duplicidade só avisa, rotas abertas a pode_marcar_lancada", () => {
  const fonte = fs.readFileSync(path.join(__dirname, "..", "index.js"), "utf8");
  assert.ok(fonte.includes("async function executarAutoVinculoPendentes()"));
  assert.ok(fonte.includes("&status=eq.pendente&numero_solicitacao_gsb=is.null&id_solicitacao_compra_gsb=is.null`"), "PATCH com filtro idempotente");
  assert.ok(fonte.includes("vinculoGsb.escolherAutoVinculo(app, vinculoGsb.candidatasParaApp("));
  assert.ok(fonte.includes("setImmediate(() => { executarAutoVinculoPendentes()"), "roda depois do atualizarHistorico, sem bloquear");
  assert.ok(fonte.includes('invalidar.push(INDICE_GSB, ORIGENS_PEDIDO)'), "índice limpo em POST /gsb/atualizar-cache");
  assert.ok(fonte.includes('dwRpc("app_gsb_detalhe_pedido", { p_id_pedido: Number(idPedidoCompra) }, 8000)'));
  assert.ok(fonte.includes("p_ini: INDICE_GSB_INICIO") && fonte.includes('const INDICE_GSB_INICIO = "2024-01-01"'));
  assert.doesNotMatch(fonte, /já está vinculada ao pedido nº/, "duplicidade não bloqueia mais (avisoDuplicidade)");
  assert.ok(fonte.includes("vinculoGsb.candidatasParaSolicitacaoModal(app, HIST_CACHE.data"));
  const ini = fonte.indexOf('if (req.method === "DELETE" && p === "/gsb/vinculo-solicitacao")');
  const bloco = fonte.slice(ini, fonte.indexOf('if (req.method === "PUT" && p === "/gsb/vinculo-descarte")'));
  assert.ok(bloco.includes("permissaoLancada.podeAlterarLancada(user, pedido)"));
  assert.ok(bloco.includes("vinculoGsb.COMPRADOR_AUTOMATICO") && bloco.includes("vinculoGsb.TABELA_DESCARTES"));
});
