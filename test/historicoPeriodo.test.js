// Roda com: node --test. periodoEhPadrao (janela do HIST_CACHE) e cache curto de períodos customizados.
const test = require("node:test");
const assert = require("node:assert");
const { periodoEhPadrao, hojeSP } = require("../lib/periodoHistorico");
const { criarCacheTtl } = require("../lib/cacheTtl");

// 05/12/2026 15:00 em São Paulo (18:00 UTC)
const AGORA = Date.parse("2026-12-05T18:00:00Z");
const menos = (dias) => new Date(Date.parse("2026-12-05T12:00:00Z") - dias * 86400000).toISOString().slice(0, 10);

test("hoje no fuso de São Paulo (23h em SP ainda é o mesmo dia; UTC já virou)", () => {
  assert.strictEqual(hojeSP(AGORA), "2026-12-05");
  assert.strictEqual(hojeSP(Date.parse("2026-12-06T02:30:00Z")), "2026-12-05");
});

test("início: −89/−90/−91 é padrão; −88 e −92 não", () => {
  for (const d of [89, 90, 91]) assert.strictEqual(periodoEhPadrao(menos(d), menos(0), AGORA), true, String(d));
  for (const d of [88, 92, 30]) assert.strictEqual(periodoEhPadrao(menos(d), menos(0), AGORA), false, String(d));
});

test("fim: hoje, ontem e amanhã (UTC do navegador) são padrão; anteontem/antigo não", () => {
  assert.strictEqual(periodoEhPadrao(menos(90), menos(0), AGORA), true);
  assert.strictEqual(periodoEhPadrao(menos(90), menos(1), AGORA), true);
  assert.strictEqual(periodoEhPadrao(menos(90), menos(-1), AGORA), true);
  assert.strictEqual(periodoEhPadrao(menos(90), menos(2), AGORA), false);
  assert.strictEqual(periodoEhPadrao(menos(90), "2026-01-31", AGORA), false);
});

test("datas ausentes ou inválidas não são padrão", () => {
  assert.strictEqual(periodoEhPadrao(undefined, menos(0), AGORA), false);
  assert.strictEqual(periodoEhPadrao(menos(90), "", AGORA), false);
  assert.strictEqual(periodoEhPadrao("05/09/2026", menos(0), AGORA), false);
});

test("front à noite (navegador em UTC já no dia seguinte) continua padrão", () => {
  const noite = Date.parse("2026-12-06T01:30:00Z"); // 22:30 de 05/12 em SP
  assert.strictEqual(periodoEhPadrao("2026-09-07", "2026-12-06", noite), true);
});

function montarCache() {
  let agora = 0;
  const c = criarCacheTtl({ ttlMs: 5 * 60 * 1000, max: 6, agora: () => agora });
  const chamadas = [];
  const buscar = (k) => async () => { chamadas.push(k); await new Promise((r) => setImmediate(r)); return [{ periodo: k }]; };
  return { c, chamadas, buscar, avancar: (ms) => { agora += ms; } };
}

test("período customizado: guarda por 5 min e busca de novo depois", async () => {
  const { c, chamadas, buscar, avancar } = montarCache();
  const e1 = await c.obterEntrada("2026-01-01|2026-02-01", buscar("a"));
  avancar(4 * 60 * 1000);
  const e2 = await c.obterEntrada("2026-01-01|2026-02-01", buscar("a"));
  assert.strictEqual(e1.id, e2.id);
  assert.strictEqual(e1.valor, e2.valor);
  avancar(61 * 1000);
  const e3 = await c.obterEntrada("2026-01-01|2026-02-01", buscar("a"));
  assert.notStrictEqual(e3.id, e1.id);
  assert.deepStrictEqual(chamadas, ["a", "a"]);
});

test("período customizado: até 6 entradas (a mais antiga sai)", async () => {
  const { c, chamadas, buscar } = montarCache();
  for (let i = 1; i <= 7; i++) await c.obter(`p${i}`, buscar(`p${i}`));
  assert.strictEqual(c.tamanho, 6);
  await c.obter("p7", buscar("p7"));
  await c.obter("p1", buscar("p1"));
  assert.deepStrictEqual(chamadas, ["p1", "p2", "p3", "p4", "p5", "p6", "p7", "p1"]);
});

test("período customizado: cliques simultâneos fazem UMA busca", async () => {
  const { c, chamadas, buscar } = montarCache();
  const r = await Promise.all([1, 2, 3].map(() => c.obterEntrada("x|y", buscar("x"))));
  assert.deepStrictEqual(chamadas, ["x"]);
  assert.ok(r.every((e) => e.id === r[0].id && e.valor === r[0].valor));
});

test("erro não fica em cache; próximo pedido tenta de novo", async () => {
  const { c } = montarCache();
  let n = 0;
  await assert.rejects(c.obter("k", async () => { n++; throw new Error("DW fora"); }), /DW fora/);
  assert.deepStrictEqual(await c.obter("k", async () => { n++; return [1]; }), [1]);
  assert.strictEqual(n, 2);
});

test("produtor que lança na hora (síncrono) também vira erro da promessa, sem travar a chave", async () => {
  const { c } = montarCache();
  await assert.rejects(c.obter("k", () => { throw new Error("sync"); }), /sync/);
  assert.deepStrictEqual(await c.obter("k", async () => [2]), [2]);
});
