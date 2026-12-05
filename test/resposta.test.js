// Roda com: node --test. Sem rede: req/res falsos.
const test = require("node:test");
const assert = require("node:assert");
const zlib = require("node:zlib");
const { enviarJson, aceitaGzip, caminhoSemQuery, LIMITE_LENTA_MS } = require("../lib/resposta");

function fakeRes() {
  const r = { status: null, headers: null, corpo: null, headersSent: false, writableEnded: false };
  r.writeHead = (st, h) => { r.status = st; r.headers = h; r.headersSent = true; };
  r.end = (b) => { r.corpo = Buffer.isBuffer(b) ? b : Buffer.from(String(b)); r.writableEnded = true; };
  return r;
}
const grande = { lista: Array.from({ length: 300 }, (_, i) => ({ id: i, nome: "Item de teste " + i })) };
const req = (ae, extra = {}) => ({ method: "GET", url: "/solicitacoes?meus=1&token=x", headers: ae == null ? {} : { "accept-encoding": ae }, inicioMs: 1000, ...extra });
const opts = (agora = 1042, logs = []) => ({ agora: () => agora, log: (m) => logs.push(m) });

test("aceita gzip: comprime, round-trip igual ao original e cabeçalhos corretos", async () => {
  const res = fakeRes();
  await enviarJson(req("gzip, deflate, br"), res, 200, grande, opts());
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.headers["Content-Encoding"], "gzip");
  assert.strictEqual(res.headers["Vary"], "Accept-Encoding");
  assert.strictEqual(res.headers["Content-Length"], res.corpo.length);
  assert.deepStrictEqual(JSON.parse(zlib.gunzipSync(res.corpo).toString("utf8")), grande);
  assert.ok(res.corpo.length < Buffer.byteLength(JSON.stringify(grande)));
});

test("não aceita gzip: manda sem comprimir (com Content-Length)", async () => {
  for (const ae of [null, "identity", "gzip;q=0", "br"]) {
    const res = fakeRes();
    await enviarJson(req(ae), res, 200, grande, opts());
    assert.strictEqual(res.headers["Content-Encoding"], undefined, String(ae));
    assert.deepStrictEqual(JSON.parse(res.corpo.toString("utf8")), grande);
    assert.strictEqual(res.headers["Content-Length"], res.corpo.length);
  }
});

test("corpo pequeno (< 1 KB) não é comprimido mesmo aceitando gzip", async () => {
  const res = fakeRes();
  await enviarJson(req("gzip"), res, 401, { error: "Não autenticado" }, opts());
  assert.strictEqual(res.status, 401);
  assert.strictEqual(res.headers["Content-Encoding"], undefined);
  assert.deepStrictEqual(JSON.parse(res.corpo.toString("utf8")), { error: "Não autenticado" });
});

test("CORS mantido, Server-Timing presente e exposto", async () => {
  const res = fakeRes();
  await enviarJson(req("gzip"), res, 200, {}, opts(1042));
  assert.strictEqual(res.headers["Access-Control-Allow-Origin"], "*");
  assert.strictEqual(res.headers["Access-Control-Allow-Headers"], "Content-Type, Authorization");
  assert.strictEqual(res.headers["Access-Control-Allow-Methods"], "GET,POST,PUT,PATCH,DELETE,OPTIONS");
  assert.strictEqual(res.headers["Access-Control-Expose-Headers"], "Server-Timing");
  assert.strictEqual(res.headers["Server-Timing"], "app;dur=42");
  assert.strictEqual(res.headers["Content-Type"], "application/json");
});

test("log só para requisição lenta, sem query string", async () => {
  const logs = [];
  await enviarJson(req(null), fakeRes(), 200, {}, opts(1000 + LIMITE_LENTA_MS, logs));
  assert.deepStrictEqual(logs, []);
  await enviarJson(req(null), fakeRes(), 200, {}, opts(1000 + 2345, logs));
  assert.deepStrictEqual(logs, ["[lenta] GET /solicitacoes 2345ms"]);
  assert.ok(!/token|meus/.test(logs[0]));
});

test("não escreve de novo se a resposta já foi enviada", async () => {
  const res = fakeRes();
  res.headersSent = true;
  await enviarJson(req(null), res, 500, { error: "x" }, opts());
  assert.strictEqual(res.status, null);
});

test("aceitaGzip e caminhoSemQuery", () => {
  assert.ok(aceitaGzip({ headers: { "accept-encoding": "br;q=1, gzip;q=0.8" } }));
  assert.ok(aceitaGzip({ headers: { "accept-encoding": "*" } }));
  assert.ok(!aceitaGzip({ headers: { "accept-encoding": "gzip;q=0" } }));
  assert.ok(!aceitaGzip({ headers: {} }));
  assert.strictEqual(caminhoSemQuery({ url: "/a/b?x=1#y" }), "/a/b");
});
