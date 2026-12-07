// Roda com: node --test. Sem rede e sem chaves. Os estáticos leem o index.js como TEXTO (não importam,
// pois importar sobe o servidor) e nunca imprimem o fonte: em falha mostram só o nome da rota.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const G = require("../lib/gruposEstoque");
const { ROTAS_ESSENCIAIS, rotasFaltando, descreverRota } = require("../lib/rotasEssenciais");

// ── nome ──
test("validarNome: apara, junta espaços e respeita 2–80 caracteres", () => {
  assert.deepStrictEqual(G.validarNome("  Fungicida   clorotalonil  "), { ok: true, nome: "Fungicida clorotalonil" });
  assert.strictEqual(G.validarNome("ab").ok, true);
  assert.strictEqual(G.validarNome(" a ").ok, false);
  assert.strictEqual(G.validarNome("   ").ok, false);
  assert.strictEqual(G.validarNome("").ok, false);
  assert.strictEqual(G.validarNome(null).ok, false);
  assert.strictEqual(G.validarNome(123).ok, false);
  assert.strictEqual(G.validarNome("x".repeat(80)).ok, true);
  assert.strictEqual(G.validarNome("x".repeat(81)).ok, false);
  assert.match(G.validarNome("x".repeat(81)).erro, /80/);
  assert.match(G.validarNome("a").erro, /2/);
  assert.strictEqual(G.validarNome("Óleo 15W40 ção").ok, true);
  assert.strictEqual(G.validarNome("ab\u0007cd").ok, false);
});

test("chaveNome: compara sem diferenciar maiúsculas nem espaços", () => {
  assert.strictEqual(G.chaveNome(" Fungicida  CLOROTALONIL "), G.chaveNome("fungicida clorotalonil"));
  assert.notStrictEqual(G.chaveNome("Óleo"), G.chaveNome("Oleo")); // acento conta (igual ao banco)
});

// ── produtos ──
test("validarId: só dígitos, até 12 caracteres, > 0", () => {
  assert.strictEqual(G.validarId(15), 15);
  assert.strictEqual(G.validarId("0015"), 15);
  assert.strictEqual(G.validarId(" 42 "), 42);
  assert.strictEqual(G.validarId("123456789012"), 123456789012);
  for (const v of ["1234567890123", "12a", "-3", "1.5", 1.5, -1, 0, "0", "", null, undefined, {}, [], "1e3", NaN]) {
    assert.strictEqual(G.validarId(v), null, JSON.stringify(v));
  }
});

test("validarListaProdutos: dedupe na ordem, inválido derruba, mínimo e máximo", () => {
  assert.deepStrictEqual(G.validarListaProdutos([3, "1", 3, "01"], { minimo: 2 }), { ok: true, produtos: [3, 1] });
  assert.strictEqual(G.validarListaProdutos([3, 3], { minimo: 2 }).ok, false);
  assert.match(G.validarListaProdutos([3], { minimo: 2 }).erro, /pelo menos 2/);
  assert.strictEqual(G.validarListaProdutos([1, "x"]).ok, false);
  assert.strictEqual(G.validarListaProdutos("1,2").ok, false);
  assert.deepStrictEqual(G.validarListaProdutos(undefined), { ok: true, produtos: [] });
  const cinquenta = Array.from({ length: 50 }, (_, i) => i + 1);
  assert.strictEqual(G.validarListaProdutos(cinquenta, { minimo: 2 }).ok, true);
  const r = G.validarListaProdutos([...cinquenta, 51], { minimo: 2 });
  assert.strictEqual(r.ok, false);
  assert.match(r.erro, /50/);
  assert.strictEqual(G.validarListaProdutos(Array(1000).fill(1)).ok, false); // lista absurda
});

test("validarCriacao: exige nome e 2+ produtos distintos", () => {
  assert.deepStrictEqual(G.validarCriacao({ nome: " Fungicida ", produtos: [10, "20"] }),
    { ok: true, nome: "Fungicida", produtos: [10, 20] });
  assert.strictEqual(G.validarCriacao({ nome: "Fungicida", produtos: [10] }).ok, false);
  assert.strictEqual(G.validarCriacao({ nome: "Fungicida", produtos: [10, 10] }).ok, false);
  assert.strictEqual(G.validarCriacao({ produtos: [10, 20] }).ok, false);
  assert.strictEqual(G.validarCriacao(null).ok, false);
  assert.strictEqual(G.validarCriacao([1, 2]).ok, false);
});

test("validarRenomear e validarAlteracaoProdutos", () => {
  assert.deepStrictEqual(G.validarRenomear({ nome: "  Novo  nome " }), { ok: true, nome: "Novo nome" });
  assert.strictEqual(G.validarRenomear({ nome: "x" }).ok, false);
  assert.deepStrictEqual(G.validarAlteracaoProdutos({ adicionar: [5, 5, "6"] }), { ok: true, adicionar: [5, 6], remover: [] });
  assert.deepStrictEqual(G.validarAlteracaoProdutos({ remover: [7] }), { ok: true, adicionar: [], remover: [7] });
  assert.strictEqual(G.validarAlteracaoProdutos({}).ok, false);
  assert.strictEqual(G.validarAlteracaoProdutos({ adicionar: [], remover: [] }).ok, false);
  assert.strictEqual(G.validarAlteracaoProdutos({ adicionar: [1], remover: [1] }).ok, false);
  assert.strictEqual(G.validarAlteracaoProdutos({ adicionar: ["x"] }).ok, false);
  assert.strictEqual(G.validarAlteracaoProdutos({ adicionar: 3 }).ok, false);
});

test("parseCorpo: corpo malformado, vazio, não-objeto ou grande → erro", () => {
  assert.deepStrictEqual(G.parseCorpo('{"nome":"a"}'), { ok: true, corpo: { nome: "a" } });
  for (const s of ["", "   ", "{", "[1,2]", "null", '"x"', "42", undefined]) {
    assert.strictEqual(G.parseCorpo(s).ok, false, String(s));
  }
  assert.strictEqual(G.parseCorpo(JSON.stringify({ nome: "x".repeat(40000) })).ok, false);
});

test("rotaGrupo: separa renomear de /produtos por regex", () => {
  assert.deepStrictEqual(G.rotaGrupo("/gsb/estoque/grupos/12"), { id: 12, sub: "" });
  assert.deepStrictEqual(G.rotaGrupo("/gsb/estoque/grupos/12/"), { id: 12, sub: "" });
  assert.deepStrictEqual(G.rotaGrupo("/gsb/estoque/grupos/12/produtos"), { id: 12, sub: "produtos" });
  for (const p of ["/gsb/estoque/grupos/", "/gsb/estoque/grupos/abc", "/gsb/estoque/grupos/0",
    "/gsb/estoque/grupos/12/outra", "/gsb/estoque/grupos/1234567890123", "/gsb/estoque/grupos/12/produtos/3", ""]) {
    assert.strictEqual(G.rotaGrupo(p), null, p);
  }
});

// ── montagem e conflitos ──
const LINHAS_GRUPOS = [
  { id: 2, nome: "óleo hidráulico", criado_por_nome: "Ana", atualizado_em: "2026-12-01T10:00:00Z" },
  { id: "1", nome: "Fungicida clorotalonil", criado_por_nome: "Shizuo", atualizado_em: "2026-12-02T10:00:00Z" },
  { id: 3, nome: "Adubo", criado_por_nome: null, atualizado_em: null },
  { id: 4, nome: "adubo", criado_por_nome: null, atualizado_em: null },
];
const LINHAS_ITENS = [
  { id: 11, id_grupo: 1, id_produto: 500 },
  { id: 10, id_grupo: 1, id_produto: "501" },
  { id: 12, id_grupo: 2, id_produto: 600 },
  { id: 13, id_grupo: 2, id_produto: 601 },
  { id: 14, id_grupo: 99, id_produto: 700 }, // grupo inexistente → ignorado
  { id: 15, id_grupo: 1, id_produto: "x" },  // inválido → ignorado
];

test("montarGrupos: junta grupos + itens, ordem estável por nome pt-BR", () => {
  const g = G.montarGrupos(LINHAS_GRUPOS, LINHAS_ITENS);
  assert.deepStrictEqual(g.map((x) => x.id), [3, 4, 1, 2]); // Adubo, adubo (desempate id), Fungicida, óleo
  const f = g.find((x) => x.id === 1);
  assert.deepStrictEqual(f, { id: 1, nome: "Fungicida clorotalonil", produtos: [501, 500], criadoPorNome: "Shizuo",
    atualizadoEm: "2026-12-02T10:00:00Z" });
  assert.deepStrictEqual(g.find((x) => x.id === 3).produtos, []);
  assert.deepStrictEqual(G.montarGrupos(null, undefined), []);
});

test("conflitoNome e conflitosProduto", () => {
  const g = G.montarGrupos(LINHAS_GRUPOS, LINHAS_ITENS);
  assert.strictEqual(G.conflitoNome(g, "  FUNGICIDA clorotalonil ").id, 1);
  assert.strictEqual(G.conflitoNome(g, "Fungicida clorotalonil", 1), null); // renomear para o próprio nome
  assert.strictEqual(G.conflitoNome(g, "Outro"), null);
  const c = G.conflitosProduto(g, [999, 600, 500]);
  assert.deepStrictEqual(c.map((x) => [x.idProduto, x.grupo.id]), [[600, 2], [500, 1]]);
  assert.deepStrictEqual(G.conflitosProduto(g, [500], 1), []); // já é do próprio grupo
  const nomes = G.nomesProdutos([{ idProduto: 600, produto: "ÓLEO HIDR 68 MARCA A" }, { idProduto: "600", produto: "dup" }]);
  assert.strictEqual(G.mensagemConflitoProduto(c[0], nomes),
    'O produto "ÓLEO HIDR 68 MARCA A" (cód. 600) já está no grupo "óleo hidráulico".');
  assert.match(G.mensagemConflitoProduto(c[1], nomes), /^O produto cód\. 500 já está no grupo "Fungicida clorotalonil"\.$/);
});

test("produtosInexistentes usa a foto de saldos", () => {
  const nomes = G.nomesProdutos([{ idProduto: 1, produto: "A" }, { idProduto: 2, produto: "B" }, null]);
  assert.deepStrictEqual(G.produtosInexistentes([1, 3, 2, 4], nomes), [3, 4]);
  assert.match(G.mensagemInexistentes([3]), /^Produto 3 não está/);
  assert.match(G.mensagemInexistentes([3, 4]), /^Produtos 3, 4 não estão/);
});

test("tabelaAusente e erroUnicidade reconhecem os erros do PostgREST", () => {
  assert.strictEqual(G.tabelaAusente(new Error('Supabase 404: {"code":"PGRST205","message":"Could not find the table"}')), true);
  assert.strictEqual(G.tabelaAusente(new Error('Supabase 400: {"code":"42P01"}')), true);
  assert.strictEqual(G.tabelaAusente(new Error("Supabase 500: boom")), false);
  assert.strictEqual(G.erroUnicidade(new Error('Supabase 409: {"code":"23505","message":"duplicate key value"}')), true);
  assert.strictEqual(G.erroUnicidade(new Error("Supabase 500: boom")), false);
  assert.strictEqual(G.ERRO_TABELA_AUSENTE.codigo, "TABELA_AUSENTE");
  assert.ok(!/https?:|supabase\.co/i.test(G.ERRO_TABELA_AUSENTE.error));
});

test("autoria grava id como texto e nome", () => {
  assert.deepStrictEqual(G.autoria({ id: 7, nome: "Ana" }, "criado_por"), { criado_por_id: "7", criado_por_nome: "Ana" });
  assert.deepStrictEqual(G.autoria(null, "atualizado_por"), { atualizado_por_id: null, atualizado_por_nome: null });
});

// ── estáticos do index.js (sem imprimir o fonte) ──
const FONTE = fs.readFileSync(path.join(__dirname, "..", "index.js"), "utf8");

function blocoDaRota(metodo, cond) {
  const marca = `if (req.method === "${metodo}" && ${cond}) {`;
  const i = FONTE.indexOf(marca);
  assert.ok(i > 0, `rota ${metodo} ${cond} existe`);
  const fim = FONTE.indexOf("if (req.method ===", i + marca.length);
  return FONTE.slice(i, fim > 0 ? fim : undefined);
}
const ACESSO_BANCO = /\bsb(Get|Insert|Patch|Delete|GetAll)\b|carregarGruposEstoque|ESTOQUE_CACHE|nomesProdutosEstoque|lerCorpoTexto|readBody/;

const ESCRITAS = [
  ["POST", 'p === "/gsb/estoque/grupos"'],
  ["PUT", 'p.startsWith("/gsb/estoque/grupos/")'],
  ["DELETE", 'p.startsWith("/gsb/estoque/grupos/")'],
];

test("cada rota de escrita de grupos tem sessão e 403 'Somente admin' ANTES de qualquer acesso ao banco", () => {
  for (const [m, c] of ESCRITAS) {
    const b = blocoDaRota(m, c);
    const iSessao = b.indexOf("getSession(req)");
    const i401 = b.indexOf("json(res, 401");
    const i403 = b.indexOf('json(res, 403, { error: "Somente admin" })');
    const mb = ACESSO_BANCO.exec(b);
    assert.ok(iSessao > 0 && i401 > iSessao, `${m}: exige sessão`);
    assert.ok(i403 > i401, `${m}: tem 403 Somente admin`);
    assert.ok(mb && mb.index > i403, `${m}: 403 vem antes do banco`);
  }
});

test("GET /gsb/estoque/grupos exige sessão mas não exige admin; devolve podeEditar e tabelaDisponivel", () => {
  const b = blocoDaRota("GET", 'p === "/gsb/estoque/grupos"');
  assert.ok(/json\(res, 401/.test(b));
  assert.ok(!/403/.test(b));
  assert.ok(/podeEditar:\s*!!user\.admin/.test(b));
  assert.ok(/tabelaDisponivel:\s*!g\.tabelaAusente/.test(b));
});

test("PUT de grupos separa renomear e /produtos por regex (rotaGrupo) e escritas tratam tabela ausente e unicidade", () => {
  const put = blocoDaRota("PUT", 'p.startsWith("/gsb/estoque/grupos/")');
  assert.ok(/gruposEstoque\.rotaGrupo\(p\)/.test(put));
  assert.ok(/rota\.sub === "produtos"/.test(put));
  for (const [m, c] of ESCRITAS) {
    const b = blocoDaRota(m, c);
    assert.ok(/ERRO_TABELA_AUSENTE/.test(b), `${m}: 503 tabela ausente`);
    assert.ok(/invalidarGruposEstoque\(\)/.test(b), `${m}: invalida o cache`);
  }
  assert.ok(/erroUnicidade/.test(blocoDaRota("POST", 'p === "/gsb/estoque/grupos"')));
});

test("código de grupos não traz chave nem URL nova", () => {
  const i = FONTE.indexOf("── GRUPOS DE PRODUTOS EQUIVALENTES DO ESTOQUE");
  const j = FONTE.indexOf("function readBody(req)");
  const k = FONTE.indexOf("── GRUPOS DE PRODUTOS EQUIVALENTES (leitura");
  const l = FONTE.indexOf('if (req.method === "GET" && p === "/gsb/pagamentos-abertos")');
  assert.ok(i > 0 && j > i && k > 0 && l > k);
  const trecho = FONTE.slice(i, j) + FONTE.slice(k, l) + fs.readFileSync(path.join(__dirname, "..", "lib", "gruposEstoque.js"), "utf8");
  assert.ok(!/process\.env|https?:\/\/|eyJ[A-Za-z0-9_-]{10,}|sb_secret|service_role|apikey/i.test(trecho));
});

test("rotas de grupos estão nas rotas essenciais e registradas no index.js", () => {
  const n = ROTAS_ESSENCIAIS.map(descreverRota);
  for (const r of ["GET /gsb/estoque/grupos", "POST /gsb/estoque/grupos", "PUT /gsb/estoque/grupos/…", "DELETE /gsb/estoque/grupos/…"]) {
    assert.ok(n.includes(r), r);
  }
  assert.deepStrictEqual(rotasFaltando(FONTE).map(descreverRota), []);
});

test("CORS já permite os métodos usados", () => {
  const r = fs.readFileSync(path.join(__dirname, "..", "lib", "resposta.js"), "utf8");
  assert.ok(/"Access-Control-Allow-Methods":\s*"GET,POST,PUT,PATCH,DELETE,OPTIONS"/.test(r));
});
