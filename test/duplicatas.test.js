// Roda com: node --test.
const test = require("node:test");
const assert = require("node:assert");
const { marcarDuplicatas, montarMensagem, normalizarTexto, rotuloDoCard } = require("../lib/duplicatas");

const SETOR_BA = "DEP. COMPRA - BA";
// Fornecedor padrão dos cards de teste: o mesmo fornecedor agora é OBRIGATÓRIO para sinalizar.
const FORN = "FORNECEDOR PADRÃO LTDA";

// Card de solicitação simplificado. itens: [[produto, qtd], ...]
function solic(num, data, itens, extra = {}) {
  return {
    idSolicitacaoCompra: String(num),
    numeroSolicitacao: num,
    grupo: "aberto",
    filialSigla: "BA",
    setorNome: SETOR_BA,
    dataSolicitacao: data,
    dataCotacao: null,
    dataPedido: null,
    itens: itens.map(([produto, quantidade, more]) => ({ produto, quantidade, ...(more || {}) })),
    fornecedorPedido: FORN,
    ...extra,
  };
}
function pedido(numPed, data, itens, extra = {}) {
  return {
    idSolicitacaoCompra: `pedido-${numPed}`,
    numeroSolicitacao: null,
    numeroPedido: numPed,
    idPedidoCompra: numPed,
    grupo: "pedido_aprovado_concluido",
    filialSigla: "BA",
    setorNome: SETOR_BA,
    dataSolicitacao: null,
    dataPedido: data,
    itens: itens.map(([produto, quantidade, more]) => ({ produto, quantidade, ...(more || {}) })),
    fornecedorPedido: FORN,
    ...extra,
  };
}
const alertaDe = (lista, id) => lista.find((c) => c.idSolicitacaoCompra === id).alertaDuplicata;

const SEIS_PRODUTOS = ["ÓLEO HIDRÁULICO 68", "FILTRO DE AR", "FILTRO DE ÓLEO", "GRAXA AZUL", "ÓLEO 15W40", "ARRUELA 1/2"];

test("49196 × 49233: mesmos 6 itens, uma qty 30 vs 50, mesmo setor, 3 dias → sinaliza", () => {
  const a = solic(49196, "2026-11-03", SEIS_PRODUTOS.map((p, i) => [p, [50, 30, 10, 10, 50, 20][i]]));
  const b = solic(49233, "2026-11-06", SEIS_PRODUTOS.map((p, i) => [p, [50, 50, 10, 10, 50, 20][i]]));
  const out = marcarDuplicatas([a, b]);
  const al = alertaDe(out, "49196");
  assert.ok(al, "49196 deveria ter alerta");
  assert.strictEqual(al.idPar, "49233");
  assert.strictEqual(al.rotuloPar, "Solicitação Nº 49233");
  assert.deepStrictEqual(al.motivos, ["mesmos 6 itens", "quantidades parecidas", "mesmo setor", "mesmo fornecedor", "3 dias de diferença"]);
  assert.strictEqual(al.mensagem, "Possível duplicidade com Solicitação Nº 49233: mesmos 6 itens, quantidades parecidas, mesmo setor, mesmo fornecedor, 3 dias de diferença");
  assert.strictEqual(alertaDe(out, "49233").rotuloPar, "Solicitação Nº 49196");
});

test("49291 × 49391: mesmos 3 lubrificantes, 100/200/300 vs 100/200/100 (2 de 3 parecidas), 13 dias → sinaliza", () => {
  const prods = ["LUBRIFICANTE A", "LUBRIFICANTE B", "LUBRIFICANTE C"];
  const a = solic(49291, "2026-11-13", prods.map((p, i) => [p, [100, 200, 300][i]]));
  const b = solic(49391, "2026-11-26", prods.map((p, i) => [p, [100, 200, 100][i]]));
  const out = marcarDuplicatas([a, b]);
  const al = alertaDe(out, "49391");
  assert.ok(al);
  assert.strictEqual(al.mensagem, "Possível duplicidade com Solicitação Nº 49291: mesmos 3 itens, quantidades parecidas, mesmo setor, mesmo fornecedor, 13 dias de diferença");
});

test("2 produtos em comum numa lista de 8 vs 2 → não sinaliza (Jaccard baixo)", () => {
  const oito = ["P1", "P2", "P3", "P4", "P5", "P6", "P7", "P8"].map((p) => [p, 10]);
  const out = marcarDuplicatas([solic(1, "2026-11-01", oito), solic(2, "2026-11-02", [["P1", 10], ["P2", 10]])]);
  assert.ok(out.every((c) => c.alertaDuplicata == null));
});

test("15 dias sinaliza, 16 dias não", () => {
  const itens = [["P1", 10], ["P2", 10]];
  assert.ok(alertaDe(marcarDuplicatas([solic(1, "2026-11-01", itens), solic(2, "2026-11-16", itens)]), "1"));
  const out = marcarDuplicatas([solic(1, "2026-11-01", itens), solic(2, "2026-11-17", itens)]);
  assert.ok(out.every((c) => c.alertaDuplicata == null));
});

test("sem data em um dos lados → não sinaliza", () => {
  const itens = [["P1", 10], ["P2", 10]];
  const out = marcarDuplicatas([solic(1, null, itens), solic(2, "2026-11-02", itens)]);
  assert.ok(out.every((c) => c.alertaDuplicata == null));
});

test("data do card: dataPedido > dataCotacao > dataSolicitacao (aceita DD/MM/YYYY)", () => {
  const itens = [["P1", 10], ["P2", 10]];
  // dataSolicitacao próxima, mas dataPedido longe → não sinaliza
  const a = solic(1, "2026-11-01", itens, { dataPedido: "30/11/2026" });
  const b = solic(2, "2026-11-02", itens);
  assert.ok(marcarDuplicatas([a, b]).every((c) => c.alertaDuplicata == null));
  const c = solic(3, "2026-10-01", itens, { dataCotacao: "03/11/2026" });
  assert.ok(alertaDe(marcarDuplicatas([b, c]), "3"));
});

test("solicitação e o próprio pedido (mesmo numeroSolicitacao / id com sufixo -p) → não sinaliza", () => {
  const itens = [["P1", 10], ["P2", 10], ["P3", 5]];
  const s = solic(49120, "2026-11-01", itens);
  const pMesmoNum = solic(49120, "2026-11-02", itens, { idSolicitacaoCompra: "49120-p42706", grupo: "pedido_aprovado_aberto", numeroPedido: 42706, dataPedido: "2026-11-02" });
  assert.ok(marcarDuplicatas([s, pMesmoNum]).every((c) => c.alertaDuplicata == null));
  // só o id com sufixo (sem numeroSolicitacao) também é a mesma solicitação
  const pSoId = { ...pMesmoNum, numeroSolicitacao: null };
  assert.ok(marcarDuplicatas([s, pSoId]).every((c) => c.alertaDuplicata == null));
  // "pedido-42706" avulso × "49120-p42706": mesmo pedido → não sinaliza
  const avulso = pedido(42706, "2026-11-02", itens);
  assert.ok(marcarDuplicatas([pSoId, avulso]).every((c) => c.alertaDuplicata == null));
});

test("dois pedidos da mesma cotação com produtos diferentes (rateio) → não sinaliza", () => {
  const a = pedido(500, "2026-11-01", [["P1", 10], ["P2", 10], ["P3", 10]], { numeroCotacao: 77 });
  const b = pedido(501, "2026-11-01", [["P1", 10], ["P2", 10], ["P3", 10], ["P4", 1]], { numeroCotacao: 77 });
  assert.ok(marcarDuplicatas([a, b]).every((c) => c.alertaDuplicata == null));
  // mesma cotação via idCotacao nos itens
  const c = pedido(502, "2026-11-01", [["P1", 10, { idCotacao: 9 }], ["P2", 10, { idCotacao: 9 }], ["P3", 10, { idCotacao: 9 }]]);
  const d = pedido(503, "2026-11-01", [["P1", 10, { idCotacao: 9 }], ["P2", 10, { idCotacao: 9 }], ["P3", 10, { idCotacao: 9 }], ["P4", 1, { idCotacao: 9 }]]);
  assert.ok(marcarDuplicatas([c, d]).every((x) => x.alertaDuplicata == null));
});

test("dois pedidos da mesma cotação com itens essencialmente iguais → sinaliza", () => {
  const itens = [["P1", 10], ["P2", 10]];
  const out = marcarDuplicatas([pedido(500, "2026-11-01", itens, { numeroCotacao: 77 }), pedido(501, "2026-11-01", itens, { numeroCotacao: 77 })]);
  const al = alertaDe(out, "pedido-500");
  assert.ok(al);
  assert.strictEqual(al.rotuloPar, "Pedido nº 501");
  assert.ok(al.motivos.includes("mesma cotação"));
  assert.ok(al.motivos.includes("mesmo dia"));
});

test("1 produto igual, mesmo setor, obs/destinos/fornecedores diferentes → não sinaliza (diesel)", () => {
  const a = pedido(600, "2026-11-10", [["ÓLEO DIESEL S10", 10000, { destino: "📦 TANQUE SEDE" }]], { fornecedorPedido: "POSTO A", obsPedido: "abastecer sede" });
  const b = pedido(601, "2026-11-12", [["OLEO DIESEL S10", 10000, { destino: "📦 TANQUE RETIRO" }]], { fornecedorPedido: "POSTO B", obsPedido: "tanque do retiro" });
  assert.ok(marcarDuplicatas([a, b]).every((c) => c.alertaDuplicata == null));
});

test("1 produto igual, mesmo dia: 8 vs 4 não passa quantidade; 8 vs 8 com obs parecida sinaliza", () => {
  const obs = "PNEUS 195/65R15 FIAT STRADA 21401";
  const a = solic(700, "2026-11-20", [["PNEU 195/65R15", 8]], { obs });
  const b4 = solic(701, "2026-11-20", [["PNEU 195/65R15", 4]], { obs });
  assert.ok(marcarDuplicatas([a, b4]).every((c) => c.alertaDuplicata == null));
  const b8 = solic(702, "2026-11-20", [["Pneu  195/65R15", 8]], { obs: "Pneus 195/65R15 Fiat Strada 21401." });
  const al = alertaDe(marcarDuplicatas([a, b8]), "700");
  assert.ok(al);
  assert.deepStrictEqual(al.motivos, ["mesmo item", "mesmas quantidades", "mesmo setor", "mesmo fornecedor", "observação parecida", "mesmo dia"]);
  // só mesmo setor, sem obs e sem fornecedor → não sinaliza (falta fornecedor)
  const semObs = solic(703, "2026-11-20", [["PNEU 195/65R15", 8]], { fornecedorPedido: null });
  assert.ok(marcarDuplicatas([{ ...a, obs: null, fornecedorPedido: null }, semObs]).every((c) => c.alertaDuplicata == null));
});

test("1 produto: mesmo destino ou mesmo fornecedor bastam como sinal de apoio", () => {
  const a = pedido(800, "2026-11-01", [["FILTRO X", 2, { destino: "🚜 TRATOR 12" }]], { fornecedorPedido: "LOJA A" });
  const b = pedido(801, "2026-11-03", [["FILTRO X", 2]], { destinosPedido: "🚜 Trator 12, 📦 SEDE", fornecedorPedido: "LOJA A" });
  assert.ok(alertaDe(marcarDuplicatas([a, b]), "pedido-800").motivos.includes("mesmo destino"));
  // mesmo destino, mas fornecedor diferente → não sinaliza
  const bOutro = { ...b, fornecedorPedido: "LOJA B" };
  assert.ok(marcarDuplicatas([a, bOutro]).every((x) => x.alertaDuplicata == null));
  const c = pedido(802, "2026-11-01", [["FILTRO X", 2]], { fornecedorPedido: "Loja A" });
  const d = pedido(803, "2026-11-01", [["FILTRO X", 2]], { fornecedorPedido: null, fornecedorCotacao: "LOJA A" });
  assert.ok(alertaDe(marcarDuplicatas([c, d]), "pedido-802").motivos.includes("mesmo fornecedor"));
});

test("filiais diferentes → não sinaliza; sem setor e sem outros sinais → não sinaliza", () => {
  const itens = [["P1", 10], ["P2", 10]];
  assert.ok(marcarDuplicatas([solic(1, "2026-11-01", itens), solic(2, "2026-11-01", itens, { filialSigla: "GO" })]).every((c) => c.alertaDuplicata == null));
  const semForn = { fornecedorPedido: null };
  assert.ok(marcarDuplicatas([solic(1, "2026-11-01", itens, { setorNome: "A", ...semForn }), solic(2, "2026-11-01", itens, { setorNome: "B", ...semForn })]).every((c) => c.alertaDuplicata == null));
});

test("itens do mesmo produto no mesmo card somam a quantidade", () => {
  const a = solic(1, "2026-11-01", [["P1", 5], ["P1", 5], ["P2", 3]]);
  const b = solic(2, "2026-11-01", [["P1", 10], ["P2", 3]]);
  assert.deepStrictEqual(alertaDe(marcarDuplicatas([a, b]), "1").motivos.slice(0, 2), ["mesmos 2 itens", "mesmas quantidades"]);
});

test("vários pares: fica o mais forte (Jaccard, depois menos dias) e acrescenta 'e mais N'", () => {
  const base = [["P1", 10], ["P2", 10], ["P3", 10]];
  const alvo = solic(10, "2026-11-10", base);
  const longe = solic(11, "2026-11-01", base); // 9 dias
  const perto = solic(12, "2026-11-12", base); // 2 dias
  const parcial = solic(13, "2026-11-10", [...base, ["P4", 1]]); // Jaccard 0,75
  const out = marcarDuplicatas([alvo, longe, perto, parcial]);
  const al = alertaDe(out, "10");
  assert.strictEqual(al.idPar, "12");
  assert.strictEqual(al.mensagem, "Possível duplicidade com Solicitação Nº 12 (e mais 2): mesmos 3 itens, mesmas quantidades, mesmo setor, mesmo fornecedor, 2 dias de diferença");
});

test("rótulo segue o título do card; cotação usa 'Cotação nº'", () => {
  assert.strictEqual(rotuloDoCard({ grupo: "aberto", numeroSolicitacao: 49120 }), "Solicitação Nº 49120");
  assert.strictEqual(rotuloDoCard({ grupo: "em_cotacao", numeroCotacao: 321 }), "Cotação nº 321");
  assert.strictEqual(rotuloDoCard({ grupo: "pedido_aprovado_aberto", numeroPedido: 42706 }), "Pedido nº 42706");
  assert.strictEqual(montarMensagem("Pedido nº 1", ["mesmo item", "mesmo dia"], 0), "Possível duplicidade com Pedido nº 1: mesmo item, mesmo dia");
  assert.strictEqual(normalizarTexto("  Óleo   HIDRÁULICO "), "oleo hidraulico");
});

test("não altera os objetos de entrada (cache compartilhado) e aceita lista vazia/nula", () => {
  const itens = [["P1", 10], ["P2", 10]];
  const a = solic(1, "2026-11-01", itens), b = solic(2, "2026-11-01", itens);
  const out = marcarDuplicatas([a, b]);
  assert.ok(out[0].alertaDuplicata);
  assert.ok(!("alertaDuplicata" in a));
  assert.deepStrictEqual(marcarDuplicatas([]), []);
  assert.deepStrictEqual(marcarDuplicatas(null), []);
});

// ── Checagem estática do endpoint (sem despejar o fonte do index.js) ──
const fonteIndex = () => require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "index.js"), "utf8");
const temNoIndex = (fonte, re) => assert.ok(re.test(fonte), "padrão não encontrado em index.js: " + re.source);
const naoTemNoIndex = (fonte, re) => assert.ok(!re.test(fonte), "padrão indevido em index.js: " + re.source);

test("index.js: /gsb/historico-solicitacoes aplica marcarDuplicatas depois de aplicarEscopo nos dois retornos", () => {
  const fonte = fonteIndex();
  temNoIndex(fonte, /const \{ marcarDuplicatas \} = require\("\.\/lib\/duplicatas"\)/);
  const ini = fonte.indexOf('p === "/gsb/historico-solicitacoes"');
  assert.ok(ini >= 0, "endpoint não encontrado");
  const fim = fonte.indexOf("if (req.method", ini + 10);
  const bloco = fonte.slice(ini, fim > ini ? fim : undefined);
  // decisões aplicadas DEPOIS de marcarDuplicatas, a cada resposta (fora do HIST_CACHE); vínculos do app por último
  // marcarDuplicatas(aplicarEscopo(...)) é memoizado (mesmo resultado); decisões e vínculos a cada resposta
  temNoIndex(bloco, /HIST_MEMO_DUP\.obter\([^\n]*\(\) => marcarDuplicatas\(aplicarEscopo\(dados\)\)\)/);
  temNoIndex(bloco, /Promise\.resolve\(marcarDuplicatas\(aplicarEscopo\(dados\)\)\)/);
  temNoIndex(bloco, /cardsComDuplicatas\(ent\.id != null \? `p\$\{ent\.id\}` : null, ent\.valor\)/);
  temNoIndex(bloco, /const dadosPadrao = HIST_CACHE\.data;/);
  const retornos = bloco.match(/return json\(res, 200, await aplicarVinculosHistorico\(decisoesDup\.aplicarDecisoes\(base, dec\.lista\)\)\);/g) || [];
  assert.strictEqual(retornos.length, 2, "os dois retornos aplicam decisões e vínculos");
  naoTemNoIndex(bloco, /json\(res, 200, aplicarEscopo\(/);
  naoTemNoIndex(bloco, /aplicarEscopo\(marcarDuplicatas\(/);
});

// ── pares: todos os pares do card, do mais forte ao mais fraco ──
test("pares: um par só → lista com 1, igual ao principal", () => {
  const itens = [["P1", 10], ["P2", 10]];
  const out = marcarDuplicatas([solic(1, "2026-11-01", itens), solic(2, "2026-11-02", itens)]);
  const al = alertaDe(out, "1");
  assert.strictEqual(al.pares.length, 1);
  assert.strictEqual(al.pares[0].idPar, al.idPar);
  assert.strictEqual(al.pares[0].rotuloPar, al.rotuloPar);
  assert.deepStrictEqual(al.pares[0].motivos, al.motivos);
  assert.strictEqual(al.pares[0].grupoPar, "aberto");
});

test("pares: vários pares em ordem (Jaccard, depois menos dias); o primeiro é o da mensagem", () => {
  const base = [["P1", 10], ["P2", 10], ["P3", 10]];
  const alvo = solic(10, "2026-11-10", base);
  const longe = solic(11, "2026-11-01", base); // 9 dias
  const perto = solic(12, "2026-11-12", base); // 2 dias
  const parcial = solic(13, "2026-11-10", [...base, ["P4", 1]]); // Jaccard 0,75
  const out = marcarDuplicatas([alvo, longe, perto, parcial]);
  const al = alertaDe(out, "10");
  assert.deepStrictEqual(al.pares.map((p) => p.idPar), ["12", "11", "13"]);
  assert.strictEqual(al.pares[0].idPar, al.idPar);
  assert.ok(al.mensagem.startsWith(`Possível duplicidade com ${al.pares[0].rotuloPar} (e mais 2)`));
  assert.ok(!al.pares[1].mensagem.includes("e mais"));
  // cards sem alerta continuam com null
  const sozinho = marcarDuplicatas([solic(99, "2026-11-10", [["X", 1]])]);
  assert.strictEqual(sozinho[0].alertaDuplicata, null);
});
