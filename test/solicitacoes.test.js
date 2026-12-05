// Roda com: node --test. Não bate no Supabase: GET falso que imita o PostgREST (filtro, order, limit/offset, teto de 1000).
const test = require("node:test");
const assert = require("node:assert");
const { buscarCabecalhosSolicitacoes } = require("../lib/solicitacoes");

function fakeGet(linhas, maxRows = 1000) {
  const chamadas = [];
  const get = async (table, query) => {
    chamadas.push({ table, query });
    const qs = new URLSearchParams(query);
    let res = linhas;
    const uid = qs.get("user_id");
    if (uid) res = res.filter((r) => `eq.${r.user_id}` === uid);
    const ordem = (qs.get("order") || "").split(",").filter(Boolean).map((o) => o.split("."));
    res = [...res].sort((a, b) => {
      for (const [col, dir] of ordem) {
        if (a[col] === b[col]) continue;
        const cmp = a[col] < b[col] ? -1 : 1;
        return dir === "desc" ? -cmp : cmp;
      }
      return 0;
    });
    const offset = Number(qs.get("offset") || 0);
    const limit = Math.min(Number(qs.get("limit") || maxRows), maxRows);
    return res.slice(offset, offset + limit);
  };
  return { get, chamadas };
}

// 2350 cabeçalhos; vários com o mesmo criado_em (empates) para exercitar o desempate por id.
const N = 2350;
const cabecalhos = Array.from({ length: N }, (_, i) => ({
  id: i + 1,
  user_id: (i % 3) + 1,
  criado_em: new Date(Date.UTC(2026, 0, 1) + Math.floor(i / 4) * 60000).toISOString(),
}));
const ordemEsperada = (lst) => [...lst].sort((a, b) => (a.criado_em === b.criado_em ? b.id - a.id : a.criado_em < b.criado_em ? 1 : -1)).map((c) => c.id);

test("cabeçalhos: sem paginação o PostgREST cortaria em 1000 (reproduz o risco)", async () => {
  const { get } = fakeGet(cabecalhos);
  const r = await get("solicitacoescompras", "select=*&order=criado_em.desc");
  assert.strictEqual(r.length, 1000);
});

test("cabeçalhos: paginação preserva order=criado_em.desc e não acrescenta order=id.asc", async () => {
  const { get, chamadas } = fakeGet(cabecalhos);
  await buscarCabecalhosSolicitacoes(get);
  assert.ok(chamadas.length > 0);
  for (const c of chamadas) {
    assert.strictEqual(c.table, "solicitacoescompras");
    assert.strictEqual(new URLSearchParams(c.query).get("order"), "criado_em.desc,id.desc");
    assert.ok(!/order=id\.asc/.test(c.query));
    assert.ok(!/user_id=/.test(c.query)); // sem userId, sem filtro
  }
  assert.match(chamadas[0].query, /^select=\*&order=criado_em\.desc,id\.desc&limit=1000&offset=0$/);
});

test("cabeçalhos: com mais de 1000, todas as páginas são unidas na ordem criado_em desc", async () => {
  const { get, chamadas } = fakeGet(cabecalhos);
  const r = await buscarCabecalhosSolicitacoes(get);
  assert.strictEqual(r.length, N);
  assert.strictEqual(new Set(r.map((c) => c.id)).size, N); // sem duplicados entre páginas
  assert.deepStrictEqual(r.map((c) => c.id), ordemEsperada(cabecalhos));
  assert.deepStrictEqual(chamadas.map((c) => new URLSearchParams(c.query).get("offset")), ["0", "1000", "2000", "3000", "4000"]); // 1ª sozinha + lote paralelo de 4
});

test("cabeçalhos: filtro do usuário (escopo 'Minhas') vai em todas as páginas", async () => {
  const { get, chamadas } = fakeGet(cabecalhos, 300);
  const r = await buscarCabecalhosSolicitacoes(get, { userId: 2 }, { pageSize: 300 });
  const doUsuario = cabecalhos.filter((c) => c.user_id === 2);
  assert.ok(doUsuario.length > 300);
  assert.strictEqual(r.length, doUsuario.length);
  assert.deepStrictEqual(r.map((c) => c.id), ordemEsperada(doUsuario));
  assert.ok(chamadas.length > 1);
  chamadas.forEach((c) => assert.match(c.query, /^select=\*&user_id=eq\.2&order=criado_em\.desc,id\.desc&/));
});

test("cabeçalhos: tabela vazia devolve lista vazia com um único request", async () => {
  const { get, chamadas } = fakeGet([]);
  assert.deepStrictEqual(await buscarCabecalhosSolicitacoes(get), []);
  assert.strictEqual(chamadas.length, 1);
});
