// Roda com: node --test. Sem Supabase: buscarSessao falso e relógio falso.
const test = require("node:test");
const assert = require("node:assert");
const { criarCacheSessao } = require("../lib/cacheSessao");

function montar({ ttlMs = 30000, max = 500 } = {}) {
  let agora = Date.parse("2026-12-05T12:00:00Z");
  const banco = {
    A: { expira_em: "2026-12-06T12:00:00Z", usuarios: { id: 1, nome: "Ana", senha_hash: "h1" } },
    B: { expira_em: "2026-12-06T12:00:00Z", usuarios: { id: 2, nome: "Bia", senha_hash: "h2" } },
    VELHA: { expira_em: "2026-12-01T00:00:00Z", usuarios: { id: 3, nome: "Caio" } },
    QUASE: { expira_em: "2026-12-05T12:00:10Z", usuarios: { id: 4, nome: "Davi" } },
  };
  const chamadas = [];
  const buscarSessao = async (token) => { chamadas.push(token); await new Promise((r) => setImmediate(r)); return banco[token] || null; };
  const c = criarCacheSessao({ buscarSessao, ttlMs, max, agora: () => agora });
  return { c, chamadas, banco, avancar: (ms) => { agora += ms; } };
}

test("sessão válida fica em cache por 30 s e depois busca de novo", async () => {
  const { c, chamadas, avancar } = montar();
  assert.strictEqual((await c.obter("A")).nome, "Ana");
  avancar(29000);
  assert.strictEqual((await c.obter("A")).nome, "Ana");
  assert.deepStrictEqual(chamadas, ["A"]);
  avancar(1500);
  await c.obter("A");
  assert.deepStrictEqual(chamadas, ["A", "A"]);
});

test("sem token / inexistente / expirada → null e nada fica em cache", async () => {
  const { c, chamadas } = montar();
  assert.strictEqual(await c.obter(""), null);
  assert.strictEqual(await c.obter("NADA"), null);
  assert.strictEqual(await c.obter("NADA"), null);
  assert.strictEqual(await c.obter("VELHA"), null);
  assert.deepStrictEqual(chamadas, ["NADA", "NADA", "VELHA"]);
  assert.strictEqual(c.tamanho, 0);
});

test("respeita expira_em mesmo dentro dos 30 s", async () => {
  const { c, avancar } = montar();
  assert.strictEqual((await c.obter("QUASE")).id, 4);
  avancar(11000);
  assert.strictEqual(await c.obter("QUASE"), null);
});

test("invalidação (login / admin altera usuário) limpa tudo", async () => {
  const { c, chamadas, banco } = montar();
  await c.obter("A");
  banco.A.usuarios = { ...banco.A.usuarios, admin: true };
  c.limpar();
  assert.strictEqual((await c.obter("A")).admin, true);
  assert.deepStrictEqual(chamadas, ["A", "A"]);
});

test("limpar durante a busca não grava o resultado antigo", async () => {
  const { c, chamadas } = montar();
  const p = c.obter("A");
  c.limpar();
  await p;
  await c.obter("A");
  assert.deepStrictEqual(chamadas, ["A", "A"]);
});

test("requisições simultâneas do mesmo token fazem UMA busca", async () => {
  const { c, chamadas } = montar();
  const r = await Promise.all([c.obter("A"), c.obter("A"), c.obter("A")]);
  assert.deepStrictEqual(chamadas, ["A"]);
  r.forEach((u) => assert.strictEqual(u.id, 1));
});

test("não vaza entre tokens", async () => {
  const { c } = montar();
  const [a, b] = await Promise.all([c.obter("A"), c.obter("B")]);
  assert.strictEqual(a.id, 1);
  assert.strictEqual(b.id, 2);
  assert.strictEqual((await c.obter("B")).nome, "Bia");
});

test("devolve cópia: apagar senha_hash (como o /me) não afeta a próxima chamada", async () => {
  const { c } = montar();
  const u1 = await c.obter("A");
  delete u1.senha_hash;
  u1.nome = "mudado";
  const u2 = await c.obter("A");
  assert.strictEqual(u2.senha_hash, "h1");
  assert.strictEqual(u2.nome, "Ana");
  assert.notStrictEqual(u1, u2);
});

test("limite de entradas: sai a mais antiga", async () => {
  const { c, chamadas } = montar({ max: 1 });
  await c.obter("A");
  await c.obter("B");
  assert.strictEqual(c.tamanho, 1);
  await c.obter("A");
  assert.deepStrictEqual(chamadas, ["A", "B", "A"]);
});

test("erro na busca propaga e não fica em cache", async () => {
  let falhar = true;
  const c = criarCacheSessao({ buscarSessao: async () => { if (falhar) throw new Error("rede"); return { expira_em: "2999-01-01", usuarios: { id: 9 } }; } });
  await assert.rejects(c.obter("X"), /rede/);
  falhar = false;
  assert.strictEqual((await c.obter("X")).id, 9);
});
