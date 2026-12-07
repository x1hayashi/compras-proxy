// Roda com: node --test. Sem rede e sem chaves.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const {
  GRUPOS_FORA_DE_USO, IDS_GRUPOS_FORA_DE_USO, DIAS_CONSUMO,
  enriquecerSaldos, chaveItem, criarCacheSaldos, validarParamsExtrato,
  GRUPOS_INSUMO, IDS_GRUPOS_INSUMO, ehInsumo, rotuloLocal, aplicarSiglasLocais,
  chaveFilialProduto, metricasConsumo, resumirConsumoPorFilial, aplicarConsumoPorFilial, fonteConsumo,
} = require("../lib/estoque");

function linha(extra = {}) {
  return {
    filial: 1, filialSigla: "HGO", idLocal: 10, local: "ALMOX", idProduto: 500, produto: "OLEO 15W40",
    unidade: "LT", idGrupo: 17, grupo: "COMBUST /LUBRIFICANTES", saldo: 100, custoMedio: 20, valor: 2000,
    ultMov: "2026-10-01T10:00:00", ultEntrada: "2026-09-01T10:00:00", ultSaida: "2026-10-01T10:00:00",
    consumo: 365, diasConsumo: 365, ...extra,
  };
}

// ── constantes ──
test("GRUPOS_FORA_DE_USO tem os 12 ids e nomes combinados", () => {
  const esperado = {
    86: "PRODUC AGRIC", 110: "DESCARTE PRODUC AGRIC", 102: "PECUARIA", 104: "AVES", 88: "SERVICOS",
    118: "IMPOSTOS", 107: "COMPRA IMOVEIS", 100: "MAQUINAS", 116: "MOVEIS", 12: "SEMENTES / MUDAS",
    14: "MEDICAMENTOS", 15: "RACOES/FARELO/SUBPRODUTO",
  };
  assert.strictEqual(GRUPOS_FORA_DE_USO.length, 12);
  assert.deepStrictEqual(Object.fromEntries(GRUPOS_FORA_DE_USO.map((g) => [g.id, g.nome])), esperado);
  assert.deepStrictEqual([...IDS_GRUPOS_FORA_DE_USO].sort((a, b) => a - b), Object.keys(esperado).map(Number).sort((a, b) => a - b));
  assert.strictEqual(new Set(IDS_GRUPOS_FORA_DE_USO).size, 12);
  assert.strictEqual(DIAS_CONSUMO, 365);
});

// ── insumos ──
test("GRUPOS_INSUMO: exatamente os 4 ids de insumo agrícola", () => {
  assert.deepStrictEqual(Object.fromEntries(GRUPOS_INSUMO.map((g) => [g.id, g.nome])), {
    2: "DEFENSIVOS", 3: "ADUBOS / FERTILIZANTES", 13: "CORRETIVOS DE SOLO", 18: "OUTROS INSUMOS AGRICOLAS",
  });
  assert.deepStrictEqual([...IDS_GRUPOS_INSUMO].sort((a, b) => a - b), [2, 3, 13, 18]);
  assert.ok(Object.isFrozen(GRUPOS_INSUMO) && Object.isFrozen(GRUPOS_INSUMO[0]));
  // nenhum insumo está fora do painel
  for (const id of IDS_GRUPOS_INSUMO) assert.ok(!IDS_GRUPOS_FORA_DE_USO.includes(id));
});

test("ehInsumo: 2, 3, 13, 18 sim; demais não; string numérica conta; ausente não", () => {
  for (const id of [2, 3, 13, 18, "2", " 18 "]) assert.strictEqual(ehInsumo(id), true, String(id));
  for (const id of [1, 5, 12, 16, 17, 127, 0, -2, 2.5, null, undefined, "", "abc", "2a", NaN, {}]) {
    assert.strictEqual(ehInsumo(id), false, String(id));
  }
});

// ── rótulo do local ──
test("rotuloLocal: SIGLA - Nome e casos sem hífen solto", () => {
  assert.strictEqual(rotuloLocal("ALMX", "Almoxarifado Central"), "ALMX - Almoxarifado Central");
  assert.strictEqual(rotuloLocal("ALMOX", "almox"), "almox");
  assert.strictEqual(rotuloLocal("  ALMOX ", " ALMOX  "), "ALMOX");
  assert.strictEqual(rotuloLocal(null, "Almoxarifado"), "Almoxarifado");
  assert.strictEqual(rotuloLocal("", "Almoxarifado"), "Almoxarifado");
  assert.strictEqual(rotuloLocal("   ", "Almoxarifado"), "Almoxarifado");
  assert.strictEqual(rotuloLocal("ALMX", null), "ALMX");
  assert.strictEqual(rotuloLocal("ALMX", "  "), "ALMX");
  assert.strictEqual(rotuloLocal("", ""), "");
  assert.strictEqual(rotuloLocal(null, undefined), "");
  assert.strictEqual(rotuloLocal("  OF ", "  Oficina  "), "OF - Oficina");
  for (const [s, n] of [["A", ""], ["", "B"], ["", ""], [" ", " "], [null, "X"], ["X", undefined]]) {
    const r = rotuloLocal(s, n);
    assert.doesNotMatch(r, /^\s*-|-\s*$/, JSON.stringify([s, n, r]));
  }
});

// ── siglas dos locais ──
test("aplicarSiglasLocais: junta por id (número × string) sem mutar", () => {
  const itens = [linha({ idLocal: 10 }), linha({ idLocal: "11" }), linha({ idLocal: 12 })];
  const copia = JSON.parse(JSON.stringify(itens));
  const locais = [
    { idLocalEstoque: "10", siglaLocal: "ALMX", local: "ALMOX" },
    { idLocalEstoque: 11, siglaLocal: " OF ", local: "Oficina" },
    { idLocalEstoque: 12, siglaLocal: "", local: "Sem sigla" },
  ];
  const r = aplicarSiglasLocais(itens, locais);
  assert.deepStrictEqual(itens, copia, "não muta a entrada");
  assert.notStrictEqual(r, itens);
  r.forEach((x, i) => assert.notStrictEqual(x, itens[i]));
  assert.strictEqual(r[0].siglaLocal, "ALMX");
  assert.strictEqual(r[1].siglaLocal, "OF");
  assert.strictEqual(r[2].siglaLocal, null);
  assert.strictEqual(r[0].local, "ALMOX");
});

test("aplicarSiglasLocais: preserva sigla existente, miss e cadastro vazio", () => {
  const itens = [linha({ idLocal: 10, siglaLocal: "XX" }), linha({ idLocal: 99 })];
  const r = aplicarSiglasLocais(itens, [{ idLocalEstoque: 10, siglaLocal: "ALMX" }]);
  assert.strictEqual(r[0].siglaLocal, "XX");
  assert.strictEqual(r[1].siglaLocal, null);
  for (const vazio of [[], null, undefined]) {
    const v = aplicarSiglasLocais(itens.slice(1), vazio);
    assert.strictEqual(v.length, 1);
    assert.strictEqual(v[0].siglaLocal, null);
    assert.strictEqual(v[0].idProduto, 500);
  }
  assert.deepStrictEqual(aplicarSiglasLocais(null, []), []);
});

// ── enriquecimento ──
test("enriquecerSaldos: insumo → consumo médio anual", () => {
  const [i] = enriquecerSaldos([linha({ idGrupo: 3, grupo: "ADUBOS / FERTILIZANTES" })]);
  assert.strictEqual(i.consumoAnual, 365);
  assert.strictEqual(i.consumoMedio, 365);
  assert.strictEqual(i.baseConsumo, "ano");
  assert.strictEqual(i.consumoMensal, 30);
  assert.strictEqual(i.coberturaDias, 100);
});

test("enriquecerSaldos: não-insumo → consumo médio mensal", () => {
  const [i] = enriquecerSaldos([linha({ idGrupo: 17 })]);
  assert.strictEqual(i.consumoMensal, 30);
  assert.strictEqual(i.consumoMedio, 30);
  assert.strictEqual(i.baseConsumo, "mes");
  assert.strictEqual(i.consumoAnual, 365);
  assert.strictEqual(i.coberturaDias, 100);
});

test("enriquecerSaldos: insumo com janela de 180 dias → consumo anualizado", () => {
  const [i] = enriquecerSaldos([linha({ idGrupo: "2", consumo: 90, diasConsumo: 180 })]);
  assert.strictEqual(i.idGrupo, 2);
  // fórmula obrigatória: consumo × (365 / diasConsumo) = 90 × 365/180 = 182,5
  assert.strictEqual(i.consumoAnual, 182.5);
  assert.strictEqual(i.consumoMedio, 182.5);
  assert.strictEqual(i.consumoMensal, 15);
  assert.strictEqual(i.coberturaDias, 200);
});

test("enriquecerSaldos: sem consumo → médio 0, cobertura null, base do grupo", () => {
  const [a, b] = enriquecerSaldos([linha({ idGrupo: 13, consumo: 0 }), linha({ idGrupo: 5, consumo: null })]);
  assert.strictEqual(a.consumoMedio, 0); assert.strictEqual(a.consumoAnual, 0); assert.strictEqual(a.baseConsumo, "ano");
  assert.strictEqual(a.coberturaDias, null);
  assert.strictEqual(b.consumoMedio, 0); assert.strictEqual(b.consumoMensal, 0); assert.strictEqual(b.baseConsumo, "mes");
  assert.strictEqual(b.coberturaDias, null);
  const [c] = enriquecerSaldos([linha({ idGrupo: null })]);
  assert.strictEqual(c.baseConsumo, "mes");
});

test("enriquecerSaldos: consumo mensal e cobertura", () => {
  const [i] = enriquecerSaldos([linha()]);
  assert.strictEqual(i.consumoMensal, 30);           // 365 / (365/30)
  assert.strictEqual(i.coberturaDias, 100);          // 100 / (365/365)
  assert.strictEqual(i.produto, "OLEO 15W40");
  assert.strictEqual(i.grupo, "COMBUST /LUBRIFICANTES");
});

test("enriquecerSaldos: sem consumo → consumoMensal 0 e cobertura null", () => {
  // produtos diferentes: o consumo agora é agrupado por filial + produto
  const [a, b, c] = enriquecerSaldos([linha({ consumo: 0 }), linha({ idProduto: 501, consumo: null }), linha({ idProduto: 502, saldo: 0, consumo: 50 })]);
  assert.strictEqual(a.consumoMensal, 0); assert.strictEqual(a.coberturaDias, null);
  assert.strictEqual(b.consumoMensal, 0); assert.strictEqual(b.coberturaDias, null);
  assert.ok(c.consumoMensal > 0);         assert.strictEqual(c.coberturaDias, null);
});

test("enriquecerSaldos: converte strings numéricas e não altera a entrada", () => {
  const orig = linha({ filial: "2", idLocal: "11", idProduto: "501", saldo: "10.5", consumo: "73", diasConsumo: "365", valor: "105", custoMedio: "10" });
  const copia = JSON.parse(JSON.stringify(orig));
  const [i] = enriquecerSaldos([orig]);
  assert.deepStrictEqual(orig, copia);
  assert.strictEqual(i.filial, 2); assert.strictEqual(i.idLocal, 11); assert.strictEqual(i.idProduto, 501);
  assert.strictEqual(i.saldo, 10.5); assert.strictEqual(i.valor, 105); assert.strictEqual(i.custoMedio, 10);
  assert.ok(Math.abs(i.consumoMensal - 6) < 1e-9);
  assert.ok(Math.abs(i.coberturaDias - 52.5) < 1e-9);
});

test("enriquecerSaldos: descarta linhas inválidas", () => {
  const r = enriquecerSaldos([
    linha(), null, "x", linha({ idProduto: null }), linha({ idLocal: undefined }), linha({ filial: "abc" }), {},
  ]);
  assert.strictEqual(r.length, 1);
  assert.deepStrictEqual(enriquecerSaldos(null), []);
});

test("chaveItem normaliza números", () => {
  assert.strictEqual(chaveItem("1", "10", "500"), chaveItem(1, 10, 500));
  assert.notStrictEqual(chaveItem(1, 10, 500), chaveItem(1, 105, 0));
});

// ── cache ──
function relogio(t0 = 1_000_000) { let t = t0; return { agora: () => t, avancar: (ms) => { t += ms; } }; }

test("cache: devolve o cache enquanto fresco e busca de novo após o TTL", async () => {
  const r = relogio(); let n = 0;
  const c = criarCacheSaldos({ buscar: async () => { n++; return [linha({ saldo: n })]; }, ttlMs: 1000, agora: r.agora });
  const a = await c.obter();
  assert.strictEqual(n, 1); assert.strictEqual(a.desatualizado, false);
  assert.strictEqual(a.atualizadoEm, new Date(1_000_000).toISOString());
  assert.ok(a.chaves.has(chaveItem(1, 10, 500)));
  r.avancar(999);
  const b = await c.obter();
  assert.strictEqual(n, 1); assert.strictEqual(b.itens[0].saldo, 1);
  r.avancar(1);
  const d = await c.obter();
  assert.strictEqual(n, 2); assert.strictEqual(d.itens[0].saldo, 2);
});

test("cache: 5 chamadas simultâneas = 1 busca", async () => {
  let n = 0; let liberar;
  const trava = new Promise((r) => { liberar = r; });
  const c = criarCacheSaldos({ buscar: async () => { n++; await trava; return [linha()]; } });
  const ps = Array.from({ length: 5 }, () => c.obter());
  liberar();
  const rs = await Promise.all(ps);
  assert.strictEqual(n, 1);
  for (const r of rs) assert.strictEqual(r.itens.length, 1);
});

test("cache: falha com cache antigo → devolve antigo com desatualizado", async () => {
  const r = relogio(); let falhar = false;
  const c = criarCacheSaldos({ buscar: async () => { if (falhar) throw new Error("DW timeout"); return [linha()]; }, ttlMs: 1000, agora: r.agora });
  const a = await c.obter();
  falhar = true; r.avancar(5000);
  const b = await c.obter();
  assert.strictEqual(b.desatualizado, true);
  assert.strictEqual(b.atualizadoEm, a.atualizadoEm);
  assert.strictEqual(b.itens.length, 1);
  falhar = false;
  const d = await c.obter();
  assert.strictEqual(d.desatualizado, false);
});

test("cache: falha sem cache → propaga o erro (e tenta de novo depois)", async () => {
  let n = 0;
  const c = criarCacheSaldos({ buscar: async () => { n++; if (n === 1) throw new Error("DW 500"); return [linha()]; } });
  await assert.rejects(c.obter(), /DW 500/);
  const r = await c.obter();
  assert.strictEqual(r.itens.length, 1);
  assert.strictEqual(n, 2);
});

// ── validarParamsExtrato ──
test("validarParamsExtrato: válidos", () => {
  assert.deepStrictEqual(validarParamsExtrato({ filial: "1", local: "10", produto: "500" }),
    { ok: true, filial: 1, local: 10, produto: 500, inicio: null, fim: null });
  assert.deepStrictEqual(validarParamsExtrato({ filial: "2", local: "3", produto: "4", inicio: "2025-12-04", fim: "2026-12-04" }),
    { ok: true, filial: 2, local: 3, produto: 4, inicio: "2025-12-04", fim: "2026-12-04" });
  assert.strictEqual(validarParamsExtrato({ filial: "1", local: "1", produto: "1", inicio: "", fim: "" }).ok, true);
});

test("validarParamsExtrato: inválidos e tentativas de injeção", () => {
  const base = { filial: "1", local: "10", produto: "500" };
  const casos = [
    {}, { ...base, filial: "" }, { ...base, local: "abc" }, { ...base, produto: "-1" },
    { ...base, produto: "1.5" }, { ...base, local: "1e3" }, { ...base, filial: "1;drop table x" },
    { ...base, produto: "1 OR 1=1" }, { ...base, local: "10'--" }, { ...base, produto: ["1", "2"] },
    { ...base, inicio: "2026-13-01" }, { ...base, inicio: "2026-02-30" }, { ...base, fim: "04/12/2026" },
    { ...base, inicio: "2026-01-01'); --" }, { ...base, inicio: "2026-06-01", fim: "2026-01-01" },
    { ...base, fim: ["2026-01-01"] },
  ];
  for (const q of casos) assert.strictEqual(validarParamsExtrato(q).ok, false, JSON.stringify(q));
});

// ── testes estáticos leves sobre index.js (não imprime o conteúdo) ──
const SRC = fs.readFileSync(path.join(__dirname, "..", "index.js"), "utf8");
function blocoDaRota(rota) {
  const i = SRC.indexOf(`p === "${rota}"`);
  if (i < 0) return null;
  const fim = SRC.indexOf('if (req.method ===', i + 10);
  return SRC.slice(i, fim < 0 ? undefined : fim);
}

test("index.js: rotas de estoque existem e exigem sessão antes do DW", () => {
  const saldos = blocoDaRota("/gsb/estoque/saldos");
  const extrato = blocoDaRota("/gsb/estoque/extrato");
  assert.ok(saldos, "rota de saldos ausente");
  assert.ok(extrato, "rota de extrato ausente");
  for (const b of [saldos, extrato]) {
    const s = b.indexOf("getSession(req)");
    assert.ok(s >= 0, "sem getSession");
    assert.match(b, /if \(!user\) return json\(res, 401/);
    const d = b.search(/dwRpc\(|ESTOQUE_CACHE\.obter\(/);
    assert.ok(d > s, "DW chamado antes de getSession");
  }
  assert.match(extrato, /dwRpc\("app_estoque_extrato"/);
  assert.match(extrato, /Item não encontrado no estoque de uso/);
  assert.match(saldos, /Base de estoque indisponível/);
  assert.match(SRC, /dwRpc\("app_estoque_saldos",\s*\{[\s\S]{0,200}IDS_GRUPOS_FORA_DE_USO[\s\S]{0,200}\},\s*90000\)/);
  assert.match(SRC, /function dwRpc\(fn, args, timeoutMs = 20000\)/);
});

test("index.js: saldos aplicam a sigla do local na resposta, fora do cache", () => {
  const saldos = blocoDaRota("/gsb/estoque/saldos");
  const o = saldos.indexOf("ESTOQUE_CACHE.obter()");
  const a = saldos.search(/estoque\.aplicarSiglasLocais\(foto\.itens,\s*CACHE\.locaisEstoque\)/);
  assert.ok(o >= 0 && a > o, "aplicarSiglasLocais deve vir depois de sair do cache");
  // o cache de saldos só enriquece: não junta sigla de local
  const ini = SRC.indexOf("const ESTOQUE_CACHE");
  const decl = SRC.slice(ini, SRC.indexOf("});", ini));
  assert.doesNotMatch(decl, /aplicarSiglasLocais|siglaLocal|locaisEstoque/);
  const lib = fs.readFileSync(path.join(__dirname, "..", "lib", "estoque.js"), "utf8");
  const fn = lib.slice(lib.indexOf("function criarCacheSaldos"), lib.indexOf("const RE_DATA"));
  assert.doesNotMatch(fn, /aplicarSiglasLocais|siglaLocal/);
});

test("index.js: nenhum segredo novo nas linhas de estoque", () => {
  const ini = SRC.indexOf("// ── ESTOQUE (itens de uso");
  const blocos = [SRC.slice(ini, SRC.indexOf("function readBody", ini)), blocoDaRota("/gsb/estoque/saldos"), blocoDaRota("/gsb/estoque/extrato")];
  for (const b of blocos) {
    assert.ok(b && b.length > 0);
    assert.doesNotMatch(b, /eyJ[A-Za-z0-9_-]{10,}/, "JWT no código");
    assert.doesNotMatch(b, /sb_(secret|publishable)_/i);
    assert.doesNotMatch(b, /process\.env/);
    assert.doesNotMatch(b, /apikey|Authorization:\s*["'`]Bearer/i);
  }
  const lib = fs.readFileSync(path.join(__dirname, "..", "lib", "estoque.js"), "utf8");
  assert.doesNotMatch(lib, /eyJ[A-Za-z0-9_-]{10,}|process\.env|apikey|https?:\/\//i);
});

// ── consumo e cobertura por FILIAL ──
const perto = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≠ ${b}`);

test("filial (RPC antiga): consumo só num local → todos os locais mostram o consumo da filial", () => {
  const r = enriquecerSaldos([
    linha({ idLocal: 10, saldo: 100, consumo: 365 }),
    linha({ idLocal: 11, local: "OFICINA", saldo: 265, consumo: 0 }),
  ]);
  assert.strictEqual(r.length, 2);
  for (const i of r) {
    assert.strictEqual(i.consumoFilial, 365);
    assert.strictEqual(i.saldoFilial, 365);
    assert.strictEqual(i.fonteConsumoFilial, "kardex");
    assert.strictEqual(i.consumoMensal, 30);
    assert.strictEqual(i.coberturaDias, 365); // saldo somado 365 ÷ (365/365)
  }
  assert.strictEqual(r[0].consumo, 365);      // consumo do local mantido (auditoria)
  assert.strictEqual(r[1].consumo, 0);
  assert.strictEqual(r[1].saldo, 265);        // saldo continua por local
});

test("filial (RPC antiga): soma o F_UTIL de todos os locais da filial", () => {
  const r = enriquecerSaldos([linha({ idLocal: 10, consumo: 100 }), linha({ idLocal: 11, consumo: "265" })]);
  assert.ok(r.every((i) => i.consumoFilial === 365 && i.saldoFilial === 200 && i.coberturaDias === 200));
});

test("filial: filiais diferentes (e produtos diferentes) não se misturam", () => {
  const r = enriquecerSaldos([
    linha({ filial: 1, idLocal: 10, saldo: 50, consumo: 365 }),
    linha({ filial: 2, idLocal: 10, saldo: 70, consumo: 730 }),
    linha({ filial: 1, idLocal: 11, idProduto: 999, saldo: 10, consumo: 0 }),
  ]);
  assert.strictEqual(r[0].consumoFilial, 365); assert.strictEqual(r[0].saldoFilial, 50);
  assert.strictEqual(r[1].consumoFilial, 730); assert.strictEqual(r[1].saldoFilial, 70);
  assert.strictEqual(r[1].coberturaDias, 35);
  assert.strictEqual(r[2].consumoFilial, 0);   assert.strictEqual(r[2].coberturaDias, null);
  assert.notStrictEqual(chaveFilialProduto(1, 500), chaveFilialProduto(2, 500));
  assert.strictEqual(chaveFilialProduto("1", "500"), chaveFilialProduto(1, 500));
});

test("filial (RPC nova): consumoFilial vence a soma de consumo e não é somado por local", () => {
  const r = enriquecerSaldos([
    linha({ idLocal: 10, saldo: 100, consumo: 999, consumoFilial: 365 }),
    linha({ idLocal: 11, saldo: 265, consumo: 999, consumoFilial: "365" }),
  ]);
  for (const i of r) {
    assert.strictEqual(i.consumoFilial, 365);  // não 730, não 1998
    assert.strictEqual(i.fonteConsumoFilial, "rpc");
    assert.strictEqual(i.coberturaDias, 365);
  }
  assert.strictEqual(fonteConsumo(r), "utilizacao-com-destino");
  assert.strictEqual(fonteConsumo(enriquecerSaldos([linha()])), "kardex-f_util");
  assert.strictEqual(fonteConsumo(null), "kardex-f_util");
});

test("filial (RPC nova): consumoFilial = 0 com consumo > 0 (utilização sem destino) → 0 e cobertura null", () => {
  const [i] = enriquecerSaldos([linha({ consumo: 500, consumoFilial: 0, consumoFilialSemDestino: "500" })]);
  assert.strictEqual(i.consumoFilial, 0);
  assert.strictEqual(i.consumoMedio, 0); assert.strictEqual(i.consumoMensal, 0); assert.strictEqual(i.consumoAnual, 0);
  assert.strictEqual(i.coberturaDias, null);
  assert.strictEqual(i.consumoFilialSemDestino, 500);
  assert.strictEqual(i.consumo, 500);
});

test("filial: consumoFilial nulo/vazio na linha → cai na soma do kardex", () => {
  const r = enriquecerSaldos([linha({ idLocal: 10, consumo: 100, consumoFilial: null }), linha({ idLocal: 11, consumo: 265, consumoFilial: "" })]);
  assert.ok(r.every((i) => i.consumoFilial === 365 && i.fonteConsumoFilial === "kardex"));
});

test("filial: insumo → anual e demais → mensal, sobre a base da filial", () => {
  const ins = enriquecerSaldos([
    linha({ idGrupo: 2, idLocal: 10, consumo: 60, diasConsumo: 180 }),
    linha({ idGrupo: 2, idLocal: 11, consumo: 30, diasConsumo: 180 }),
  ]);
  for (const i of ins) {
    assert.strictEqual(i.baseConsumo, "ano");
    assert.strictEqual(i.consumoAnual, 182.5);   // 90 × 365/180
    assert.strictEqual(i.consumoMedio, 182.5);
    assert.strictEqual(i.coberturaDias, 400);    // saldo 200 ÷ (90/180)
  }
  const dem = enriquecerSaldos([linha({ idLocal: 10, consumo: 300 }), linha({ idLocal: 11, consumo: 65 })]);
  for (const i of dem) { assert.strictEqual(i.baseConsumo, "mes"); assert.strictEqual(i.consumoMedio, 30); }
});

test("filial: saldo zero, strings numéricas e linhas inválidas", () => {
  const r = enriquecerSaldos([
    linha({ filial: "1", idLocal: "10", idProduto: "500", saldo: "0", consumo: "73" }),
    linha({ idLocal: 11, saldo: 0, consumo: 0 }),
    null, linha({ idProduto: "x" }), { filial: 1 },
  ]);
  assert.strictEqual(r.length, 2);
  for (const i of r) {
    assert.strictEqual(i.saldoFilial, 0); assert.strictEqual(i.consumoFilial, 73);
    assert.strictEqual(i.coberturaDias, null); perto(i.consumoMensal, 6);
  }
  assert.deepStrictEqual(aplicarConsumoPorFilial(null), []);
  assert.strictEqual(resumirConsumoPorFilial([null, {}, "x"]).size, 0);
});

test("filial: transferências nunca contam — só consumo (F_UTIL) / consumoFilial são lidos", () => {
  // campos que não são consumo (inclusive nomes de transferência) são ignorados
  const [i] = enriquecerSaldos([linha({
    consumo: 0, F_UTIL_TR_SAIDA: 999, F_UTIL_TR_ENTRADA: 999, transferencias: 999, saidas: 999, entradas: 999,
  })]);
  assert.strictEqual(i.consumoFilial, 0);
  assert.strictEqual(i.coberturaDias, null);
  const lib = fs.readFileSync(path.join(__dirname, "..", "lib", "estoque.js"), "utf8");
  const fn = lib.slice(lib.indexOf("function resumirConsumoPorFilial"), lib.indexOf("function aplicarConsumoPorFilial"));
  const lidos = [...fn.matchAll(/\bit\.([A-Za-z_]+)/g)].map((m) => m[1]);
  assert.deepStrictEqual([...new Set(lidos)].sort(), ["consumo", "consumoFilial", "diasConsumo", "filial", "idProduto", "saldo"]);
});

test("metricasConsumo e aplicarConsumoPorFilial: não mutam e são puras", () => {
  assert.deepStrictEqual(metricasConsumo({ consumoJanela: 365, saldo: 100, diasConsumo: 365, idGrupo: 3 }),
    { consumoAnual: 365, consumoMensal: 30, baseConsumo: "ano", consumoMedio: 365, coberturaDias: 100 });
  assert.strictEqual(metricasConsumo({ consumoJanela: 0, saldo: 100 }).coberturaDias, null);
  const ent = [{ filial: 1, idLocal: 1, idProduto: 1, saldo: 5, consumo: 10, diasConsumo: 365 }];
  const copia = JSON.parse(JSON.stringify(ent));
  aplicarConsumoPorFilial(ent);
  assert.deepStrictEqual(ent, copia);
});

test("index.js: saldos devolvem consumoFonte (utilização com destino × kardex)", () => {
  const saldos = blocoDaRota("/gsb/estoque/saldos");
  assert.match(saldos, /consumoFonte:\s*estoque\.fonteConsumo\(foto\.itens\)/);
});
