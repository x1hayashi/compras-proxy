// Roda com: node --test   (Node 18+). Não bate no Supabase: usa um GET falso que imita o PostgREST.
const test = require("node:test");
const assert = require("node:assert");
const { sbGetAll, sbGetAllIn } = require("../lib/sbGetAll");

// Simula uma tabela com `linhas` e o limite de 1000 linhas por request do PostgREST.
function fakeGet(linhas, maxRows = 1000) {
  const chamadas = [];
  const get = async (table, query) => {
    chamadas.push({ table, query });
    const qs = new URLSearchParams(query);
    let res = linhas;
    const inFiltro = qs.get("solicitacao_id");
    if (inFiltro) {
      const ids = new Set(inFiltro.replace(/^in\.\(|\)$/g, "").split(",").map(Number));
      res = res.filter((r) => ids.has(r.solicitacao_id));
    }
    res = [...res].sort((a, b) => a.id - b.id);
    const offset = Number(qs.get("offset") || 0);
    const limit = Math.min(Number(qs.get("limit") || maxRows), maxRows);
    return res.slice(offset, offset + limit);
  };
  return { get, chamadas };
}

// 1093 itens distribuídos em 590 solicitações (cenário real de hoje).
const itens = Array.from({ length: 1093 }, (_, i) => ({ id: i + 1, solicitacao_id: (i % 590) + 1 }));
const ids = Array.from({ length: 590 }, (_, i) => i + 1);

test("sem paginação o PostgREST corta em 1000 (reproduz o bug)", async () => {
  const { get } = fakeGet(itens);
  const r = await get("solicitacoescompras_itens", `solicitacao_id=in.(${ids.join(",")})`);
  assert.strictEqual(r.length, 1000);
});

test("sbGetAll junta todas as páginas além de 1000 linhas", async () => {
  const { get, chamadas } = fakeGet(itens);
  const r = await sbGetAll(get, "solicitacoescompras_itens", "select=*");
  assert.strictEqual(r.length, 1093);
  assert.deepStrictEqual(r.map((x) => x.id), itens.map((x) => x.id));
  // 1ª página sozinha; como veio cheia, um lote de 4 páginas em paralelo (offsets consecutivos)
  assert.strictEqual(chamadas.length, 5);
  assert.match(chamadas[0].query, /^select=\*&order=id\.asc&limit=1000&offset=0$/);
  assert.match(chamadas[1].query, /offset=1000$/);
});

test("sbGetAll respeita order= já presente e para quando a página vem cheia exata", async () => {
  const { get, chamadas } = fakeGet(itens.slice(0, 1000));
  const r = await sbGetAll(get, "t", "order=criado_em.desc");
  assert.strictEqual(r.length, 1000);
  assert.strictEqual(chamadas.length, 5); // 1ª cheia → lote de 4; a 2ª página vem vazia e encerra
  assert.ok(!/order=id/.test(chamadas[0].query));
});

test("sbGetAllIn parte os IDs em pedaços, pagina e une tudo", async () => {
  const { get, chamadas } = fakeGet(itens);
  const r = await sbGetAllIn(get, "solicitacoescompras_itens", "solicitacao_id", ids, "select=id,solicitacao_id");
  assert.strictEqual(r.length, 1093);
  assert.deepStrictEqual(new Set(r.map((x) => x.id)).size, 1093);
  // 590 IDs / 200 = 3 pedaços, cada um cabe numa página
  assert.strictEqual(chamadas.length, 3);
  const tamanhos = chamadas.map((c) => new URLSearchParams(c.query).get("solicitacao_id").replace(/^in\.\(|\)$/g, "").split(",").length);
  assert.deepStrictEqual(tamanhos, [200, 200, 190]);
  chamadas.forEach((c) => assert.ok(c.query.includes("select=id,solicitacao_id")));
});

test("sbGetAllIn pagina dentro de um pedaço quando ele passa de pageSize", async () => {
  const { get, chamadas } = fakeGet(itens, 100);
  const r = await sbGetAllIn(get, "solicitacoescompras_itens", "solicitacao_id", ids, null, { pageSize: 100, chunkSize: 300 });
  assert.strictEqual(r.length, 1093);
  assert.ok(chamadas.length > 2);
});

test("sbGetAllIn com lista vazia não faz request", async () => {
  const { get, chamadas } = fakeGet(itens);
  assert.deepStrictEqual(await sbGetAllIn(get, "t", "solicitacao_id", []), []);
  assert.strictEqual(chamadas.length, 0);
});
