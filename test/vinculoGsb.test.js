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
    "itens", "numeroSolicitacao", "pontuacao", "solicitante", "totalItensGsb"].sort());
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

// ── nº GSB: extração/validação, lançada sem número e tipo (solicitação × pedido) ──
const { numeroGsbValidoParaLancada } = require("../lib/permissaoLancada");

test("extrairNumeroGsb: só dígitos ou texto com UM grupo de dígitos; zeros à esquerda saem", () => {
  assert.strictEqual(v.extrairNumeroGsb("49608"), "49608");
  assert.strictEqual(v.extrairNumeroGsb("049489"), "49489");
  assert.strictEqual(v.extrairNumeroGsb(" PEDIDO 43317 "), "43317");
  assert.strictEqual(v.extrairNumeroGsb("cotacao: 6889"), "6889");
  assert.strictEqual(v.extrairNumeroGsb("BOVENAU"), "");
  assert.strictEqual(v.extrairNumeroGsb(""), "");
  assert.strictEqual(v.extrairNumeroGsb("   "), "");
  assert.strictEqual(v.extrairNumeroGsb(null), "");
  assert.strictEqual(v.extrairNumeroGsb("PEDIDO 43303 E 43304"), "");
  assert.strictEqual(v.LIMIAR_SOLICITACAO, 43500);
});

test("numeroGsbValidoParaLancada: corpo ou linha precisa ter nº válido", () => {
  const semNumero = { id: 1, numero_solicitacao_gsb: null, id_solicitacao_compra_gsb: null };
  assert.strictEqual(numeroGsbValidoParaLancada(undefined, semNumero), false);
  assert.strictEqual(numeroGsbValidoParaLancada("   ", semNumero), false);
  assert.strictEqual(numeroGsbValidoParaLancada("BOVENAU", { numero_solicitacao_gsb: "BOVENAU" }), false);
  assert.strictEqual(numeroGsbValidoParaLancada("PEDIDO 43303 E 43304", semNumero), false);
  assert.strictEqual(numeroGsbValidoParaLancada(undefined, null), false);
  assert.strictEqual(numeroGsbValidoParaLancada("49608", semNumero), true);
  assert.strictEqual(numeroGsbValidoParaLancada("PEDIDO 43317", null), true);
  assert.strictEqual(numeroGsbValidoParaLancada(undefined, { numero_solicitacao_gsb: "049489" }), true);
  assert.strictEqual(numeroGsbValidoParaLancada(undefined, { id_solicitacao_compra_gsb: "46549" }), true);
});

test("PUT /solicitacoes/:id: 400 sem nº GSB ao marcar lançada, depois do 403 e antes do sbPatch", () => {
  const fonte = fs.readFileSync(path.join(__dirname, "..", "index.js"), "utf8");
  const ini = fonte.indexOf('if (req.method === "PUT" && p.startsWith("/solicitacoes/"))');
  const bloco = fonte.slice(ini, fonte.indexOf('if (req.method === "DELETE" && p.startsWith("/solicitacoes/"))', ini));
  assert.ok(bloco.includes("numero_solicitacao_gsb,id_solicitacao_compra_gsb"));
  const i403 = bloco.indexOf("json(res, 403"), i400 = bloco.indexOf("json(res, 400"), iPatch = bloco.indexOf("sbPatch(");
  assert.ok(i403 > 0 && i400 > i403 && iPatch > i400);
  assert.ok(bloco.includes("numeroGsbValidoParaLancada(body.numero_solicitacao_gsb"));
});

test("identificarTipoNumeroGsb: limiar, cards próximos e padrão pedido", () => {
  assert.strictEqual(v.identificarTipoNumeroGsb("49608", []), "solicitacao");
  assert.strictEqual(v.identificarTipoNumeroGsb("PEDIDO 43317", []), "pedido");
  assert.strictEqual(v.identificarTipoNumeroGsb("BOVENAU", []), null);
  assert.strictEqual(v.identificarTipoNumeroGsb("", []), null);
  // 41450: solicitação antiga (2025) e pedido de 2026; app em 2026 → pedido
  const cards = [
    { idSolicitacaoCompra: "39001", numeroSolicitacao: "41450", dataSolicitacao: "2025-05-10", filialSigla: "HGO" },
    { idSolicitacaoCompra: "48000-p1", numeroSolicitacao: "48900", dataSolicitacao: "2026-10-01",
      numeroPedido: "41450", dataPedido: "2026-10-05", filialSigla: "HGO" },
  ];
  assert.strictEqual(v.identificarTipoNumeroGsb("41450", cards, { filialSigla: "HGO", dataRef: "2026-10-02" }), "pedido");
  // perto da solicitação antiga → solicitação
  assert.strictEqual(v.identificarTipoNumeroGsb("41450", cards, { filialSigla: "HGO", dataRef: "2025-05-09" }), "solicitacao");
  // outra filial: ignora os cards → padrão pedido
  assert.strictEqual(v.identificarTipoNumeroGsb("41450", cards, { filialSigla: "HBA", dataRef: "2025-05-09" }), "pedido");
  // abaixo do limiar sem card próximo → pedido
  assert.strictEqual(v.identificarTipoNumeroGsb("41450", cards, { filialSigla: "HGO", dataRef: "2024-01-01" }), "pedido");
  // substring não conta
  assert.strictEqual(v.identificarTipoNumeroGsb("4145", cards, { filialSigla: "HGO", dataRef: "2025-05-09" }), "pedido");
  // pedido-… avulso conta como pedido; sem dataRef basta existir
  assert.strictEqual(v.identificarTipoNumeroGsb("6889", [{ idSolicitacaoCompra: "pedido-6889", avulso: true, numeroPedido: "6889", filialSigla: "HGO" }]), "pedido");
  assert.strictEqual(v.identificarTipoNumeroGsb("6889", [{ idSolicitacaoCompra: "100", numeroSolicitacao: "6889", filialSigla: "HGO" }]), "solicitacao");
});
