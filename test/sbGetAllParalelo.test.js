// Roda com: node --test. Paginação em lotes paralelos do sbGetAll / sbGetAllIn.
const test = require("node:test");
const assert = require("node:assert");
const { sbGetAll, sbGetAllIn } = require("../lib/sbGetAll");
const { montarSolicitacoes, chaveCacheSolicitacoes } = require("../lib/solicitacoes");

// GET falso com atraso variável (páginas respondem fora de ordem) e teto de linhas.
function fakeGet(linhas, maxRows) {
  const chamadas = [];
  let simultaneas = 0, picoSimultaneas = 0;
  const get = async (table, query) => {
    chamadas.push({ table, query });
    simultaneas++; picoSimultaneas = Math.max(picoSimultaneas, simultaneas);
    const qs = new URLSearchParams(query);
    const offset = Number(qs.get("offset") || 0);
    await new Promise((r) => setTimeout(r, (7 - (offset / maxRows) % 7) * 2)); // fora de ordem
    simultaneas--;
    const limit = Math.min(Number(qs.get("limit")), maxRows);
    let res = linhas;
    const inF = [...qs.entries()].find(([, v]) => v.startsWith("in.("));
    if (inF) { const ids = new Set(inF[1].slice(4, -1).split(",").map(Number)); res = res.filter((r) => ids.has(r.solicitacao_id)); }
    return res.slice(offset, offset + limit);
  };
  return { get, chamadas, pico: () => picoSimultaneas };
}
const tabela = (n) => Array.from({ length: n }, (_, i) => ({ id: i + 1, solicitacao_id: (i % 50) + 1 }));

for (const [paginas, n, chamadasEsperadas] of [[0, 0, 1], [1, 7, 1], [4, 37, 5], [5, 50, 9], [9, 85, 9]]) {
  test(`${paginas} página(s) (${n} linhas): ordem preservada, sem duplicar/perder, ${chamadasEsperadas} chamadas`, async () => {
    const { get, chamadas } = fakeGet(tabela(n), 10);
    const r = await sbGetAll(get, "t", "select=*&order=criado_em.desc,id.desc", { pageSize: 10 });
    assert.deepStrictEqual(r.map((x) => x.id), tabela(n).map((x) => x.id));
    assert.strictEqual(chamadas.length, chamadasEsperadas);
    const offsets = chamadas.map((c) => Number(new URLSearchParams(c.query).get("offset")));
    assert.deepStrictEqual(offsets, offsets.map((_, i) => i * 10)); // consecutivos, sem pular
    chamadas.forEach((c) => assert.strictEqual(new URLSearchParams(c.query).get("order"), "criado_em.desc,id.desc"));
  });
}

test("página exatamente cheia no fim: para na página vazia seguinte", async () => {
  const { get } = fakeGet(tabela(40), 10);
  const r = await sbGetAll(get, "t", "select=*", { pageSize: 10 });
  assert.strictEqual(r.length, 40);
  assert.strictEqual(new Set(r.map((x) => x.id)).size, 40);
});

test("lote dispara as 4 páginas ao mesmo tempo", async () => {
  const { get, pico } = fakeGet(tabela(85), 10);
  await sbGetAll(get, "t", "select=*", { pageSize: 10 });
  assert.strictEqual(pico(), 4);
});

test("erro numa página propaga", async () => {
  const get = async (t, q) => {
    const off = Number(new URLSearchParams(q).get("offset"));
    if (off === 20) throw new Error("falha página 3");
    return tabela(100).slice(off, off + 10);
  };
  await assert.rejects(sbGetAll(get, "t", "select=*", { pageSize: 10 }), /falha página 3/);
});

test("sbGetAllIn: pedaços em paralelo, resultado na ordem dos pedaços", async () => {
  const { get } = fakeGet(tabela(500), 1000);
  const ids = Array.from({ length: 50 }, (_, i) => 50 - i);
  const r = await sbGetAllIn(get, "t", "solicitacao_id", ids, null, { chunkSize: 5 });
  assert.strictEqual(r.length, 500);
  const esperado = [];
  for (let i = 0; i < ids.length; i += 5) { const s = new Set(ids.slice(i, i + 5)); esperado.push(...tabela(500).filter((x) => s.has(x.solicitacao_id)).map((x) => x.id)); }
  assert.deepStrictEqual(r.map((x) => x.id), esperado);
});

test("cache de /solicitacoes: chave por usuário em 'Minhas' e única em 'todas'", () => {
  assert.strictEqual(chaveCacheSolicitacoes(7), "u:7");
  assert.strictEqual(chaveCacheSolicitacoes("7"), "u:7");
  assert.notStrictEqual(chaveCacheSolicitacoes(7), chaveCacheSolicitacoes(8));
  assert.strictEqual(chaveCacheSolicitacoes(undefined), "todas");
  assert.notStrictEqual(chaveCacheSolicitacoes(undefined), chaveCacheSolicitacoes(0));
});

test("montarSolicitacoes: itens e anexos saem juntos (em paralelo) e são encaixados certo", async () => {
  const chamadas = [];
  let emVoo = 0, pico = 0;
  const dados = {
    solicitacoescompras: [{ id: 2, user_id: 5 }, { id: 1, user_id: 5 }],
    solicitacoescompras_itens: [{ id: 10, solicitacao_id: 1 }, { id: 11, solicitacao_id: 2 }],
    solicitacoescompras_anexos: [{ id: 100, solicitacao_id: 1, item_id: 10 }, { id: 101, solicitacao_id: 2, item_id: null }],
  };
  const get = async (table, query) => {
    chamadas.push({ table, query });
    emVoo++; pico = Math.max(pico, emVoo);
    await new Promise((r) => setTimeout(r, 5));
    emVoo--;
    return dados[table];
  };
  const out = await montarSolicitacoes(get, { userId: 5 });
  assert.strictEqual(chamadas[0].table, "solicitacoescompras");
  assert.match(chamadas[0].query, /user_id=eq\.5&order=criado_em\.desc,id\.desc/);
  assert.strictEqual(pico, 2); // itens ‖ anexos
  assert.deepStrictEqual(out.map((s) => s.id), [2, 1]);
  assert.deepStrictEqual(out[1].itens[0].anexos.map((a) => a.id), [100]);
  assert.deepStrictEqual(out[0].anexos.map((a) => a.id), [101]);
  assert.deepStrictEqual(out[0].itens.map((i) => i.id), [11]);
});

test("montarSolicitacoes: sem cabeçalhos não busca itens/anexos", async () => {
  const chamadas = [];
  const out = await montarSolicitacoes(async (t) => { chamadas.push(t); return []; }, {});
  assert.deepStrictEqual(out, []);
  assert.deepStrictEqual(chamadas, ["solicitacoescompras"]);
});
