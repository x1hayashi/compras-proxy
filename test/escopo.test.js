// Roda com: node --test. Minhas/Todas para qualquer sessão autenticada (lib/escopo.js) + checagens estáticas
// no index.js (que sobe o servidor ao ser importado; por isso só lê o texto e nunca despeja o fonte).
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { escopoSomenteMeus } = require("../lib/escopo");

const comum = { id: 7, nome: "Fulano", admin: false };
const fin = { id: 8, nome: "Ciclana", admin: false, acesso_financeiro: true };
const admin = { id: 1, nome: "Admin", admin: true };

test("não-admin: meus=0 → todas (não filtra pelo usuário)", () => {
  assert.strictEqual(escopoSomenteMeus(comum, { meus: "0" }), false);
  assert.strictEqual(escopoSomenteMeus(fin, { meus: "0" }), false);
});

test("não-admin: meus=1, sem meus ou valor inválido → só as dele", () => {
  assert.strictEqual(escopoSomenteMeus(comum, { meus: "1" }), true);
  assert.strictEqual(escopoSomenteMeus(comum, {}), true);
  assert.strictEqual(escopoSomenteMeus(comum, undefined), true);
  assert.strictEqual(escopoSomenteMeus(comum, { meus: "" }), true);
  assert.strictEqual(escopoSomenteMeus(comum, { meus: "todas" }), true);
  assert.strictEqual(escopoSomenteMeus(fin, {}), true);
});

test("admin inalterado: default todas; meus=1 → só as dele; meus=0 → todas", () => {
  assert.strictEqual(escopoSomenteMeus(admin, {}), false);
  assert.strictEqual(escopoSomenteMeus(admin, { meus: "0" }), false);
  assert.strictEqual(escopoSomenteMeus(admin, { meus: "1" }), true);
});

// ── Checagens estáticas do index.js ──
const fonte = () => fs.readFileSync(path.join(__dirname, "..", "index.js"), "utf8");
function trechoRota(src, cabecalho) {
  const i = src.indexOf(cabecalho);
  assert.ok(i >= 0, "rota não encontrada: " + cabecalho);
  const j = src.indexOf("\n    if (req.method", i + cabecalho.length);
  return src.slice(i, j > i ? j : undefined);
}
const temNo = (t, re, msg) => assert.ok(re.test(t), msg || "padrão não encontrado: " + re.source);
const naoTemNo = (t, re, msg) => assert.ok(!re.test(t), msg || "padrão indevido: " + re.source);

test("index.js usa lib/escopo e não redefine a regra antiga (admin-only)", () => {
  const src = fonte();
  temNo(src, /const \{ escopoSomenteMeus \} = require\("\.\/lib\/escopo"\)/);
  naoTemNo(src, /function escopoSomenteMeus/);
  naoTemNo(src, /!user\.admin \|\| String\(query\.meus\)/);
});

test("rotas de leitura de lista/histórico usam escopoSomenteMeus", () => {
  const src = fonte();
  for (const cab of ['p === "/solicitacoes")', 'p === "/gsb/historico-solicitacoes")', 'p === "/gsb/historico-vinculos")']) {
    const t = trechoRota(src, `if (req.method === "GET" && ${cab}`);
    temNo(t, /escopoSomenteMeus\(user, parsed\.query\)/, cab + " deve usar escopoSomenteMeus");
    temNo(t, /if \(!user\) return json\(res, 401/, cab + " exige sessão");
  }
});

test("ocultação financeira do histórico inalterada (admin ou acesso_financeiro)", () => {
  const src = fonte();
  for (const cab of ['p === "/gsb/historico-solicitacoes")', 'p === "/gsb/historico-vinculos")']) {
    const t = trechoRota(src, `if (req.method === "GET" && ${cab}`);
    temNo(t, /const podeVerFinanceiro = !!\(user\.admin \|\| user\.acesso_financeiro\)/, cab);
  }
  const hist = trechoRota(src, 'if (req.method === "GET" && p === "/gsb/historico-solicitacoes")');
  temNo(hist, /delete copia\.pagamentoPago/);
  temNo(hist, /delete copia\.pagamentoValorAberto/);
  // escopo "todas" e financeiro entram na chave de memo: quem não tem financeiro não recebe o cache de quem tem
  temNo(hist, /podeVerFinanceiro \? "fin" : "sem-fin"/);
});

test("GET /anexos/:id/url: qualquer sessão lê (sem checar dono), mas exige sessão", () => {
  const t = trechoRota(fonte(), 'if (req.method === "GET" && p.startsWith("/anexos/") && p.endsWith("/url"))');
  temNo(t, /if \(!user\) return json\(res, 401/);
  naoTemNo(t, /Sem permissão/, "leitura de anexo não deve mais bloquear não-dono");
  naoTemNo(t, /user_id/);
});

test("upload e exclusão de anexo continuam só admin ou dono", () => {
  const src = fonte();
  const up = trechoRota(src, 'if (req.method === "POST" && p === "/anexos/upload-url")');
  temNo(up, /!user\.admin && String\(solic\.user_id\) !== String\(user\.id\)\)\) return json\(res, 403/);
  const del = trechoRota(src, 'if (req.method === "DELETE" && p.startsWith("/anexos/"))');
  temNo(del, /!user\.admin && String\(a\.user_id\) !== String\(user\.id\)\) return json\(res, 403/);
});

test("exclusão de solicitação: não-admin só a própria pendente", () => {
  temNo(fonte(), /user\.admin \? `id=eq\.\$\{id\}` : `id=eq\.\$\{id\}&user_id=eq\.\$\{user\.id\}&status=eq\.pendente`/);
});

test("pagamentos continuam admin ou acesso_financeiro", () => {
  const nIndex = (fonte().match(/if \(!user\.admin && !user\.acesso_financeiro\) return json\(res, 403/g) || []).length;
  const detalhe = fs.readFileSync(path.join(__dirname, "..", "lib", "detalhePedido.js"), "utf8");
  const nDetalhe = (detalhe.match(/!user\.admin && !user\.acesso_financeiro\) return \{ status: 403/g) || []).length;
  assert.ok(nIndex >= 1, "esperado >= 1 checagem de acesso financeiro no index.js, achou " + nIndex);
  assert.ok(nDetalhe >= 1, "esperado >= 1 checagem de acesso financeiro em lib/detalhePedido.js, achou " + nDetalhe);
  const n = nIndex + nDetalhe;
  assert.ok(n >= 2, "esperado >= 2 checagens de acesso financeiro, achou " + n);
});
