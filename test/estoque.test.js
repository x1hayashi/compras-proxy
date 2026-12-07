// Roda com: node --test. Sem rede e sem chaves.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const {
  GRUPOS_FORA_DE_USO, IDS_GRUPOS_FORA_DE_USO, DIAS_CONSUMO,
  enriquecerSaldos, chaveItem, criarCacheSaldos, validarParamsExtrato,
  GRUPOS_INSUMO, IDS_GRUPOS_INSUMO, ehInsumo, rotuloLocal, aplicarSiglasLocais,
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
  const [a, b, c] = enriquecerSaldos([linha({ consumo: 0 }), linha({ consumo: null }), linha({ saldo: 0, consumo: 50 })]);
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
