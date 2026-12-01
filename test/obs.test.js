// Roda com: node --test.
const test = require("node:test");
const assert = require("node:assert");
const { normalizarObs } = require("../lib/obs");

test("normalizarObs apara o texto", () => {
  assert.strictEqual(normalizarObs("  trocar pneu do trator  "), "trocar pneu do trator");
  assert.strictEqual(normalizarObs("linha 1\nlinha 2"), "linha 1\nlinha 2");
  assert.strictEqual(normalizarObs(123), "123");
});

test("normalizarObs: vazio, só espaços, nulo ou ausente → null", () => {
  assert.strictEqual(normalizarObs(""), null);
  assert.strictEqual(normalizarObs("   \n\t"), null);
  assert.strictEqual(normalizarObs(null), null);
  assert.strictEqual(normalizarObs(undefined), null);
});

test("index.js inclui obs (h.obs) no card de solicitação do buscarHistorico", () => {
  // checagem estática: index.js sobe o servidor ao ser importado
  const fonte = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "index.js"), "utf8");
  assert.match(fonte, /require\("\.\/lib\/obs"\)/);
  assert.match(fonte, /obs: normalizarObs\(h\.obs\),\n\s*\}, h\.idSetor, nomeDoSetor\)\);/);
});
