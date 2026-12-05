// Roda com: node --test. NÃO importa o index.js (ele sobe o servidor): só confere trechos do texto.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const fonte = fs.readFileSync(path.join(__dirname, "..", "index.js"), "utf8");

test("json() usa enviarJson (gzip + Server-Timing) e o servidor marca o início da requisição", () => {
  assert.match(fonte, /function json\(res, status, obj\) \{\s*return enviarJson\(/);
  assert.match(fonte, /req\.inicioMs = Date\.now\(\);/);
});

test("getSession usa o cache de sessão; login e /admin/usuarios limpam o cache", () => {
  assert.match(fonte, /return SESSOES\.obter\(token\);/);
  assert.match(fonte, /p === "\/login"\) invalidar\.push\(SESSOES\)/);
  assert.match(fonte, /p\.startsWith\("\/admin\/usuarios\/"\)\) invalidar\.push\(SESSOES\)/);
});

test("/solicitacoes em cache por escopo, limpo em gravações de solicitações/anexos/vínculo", () => {
  assert.match(fonte, /CACHE_SOLICITACOES\.obter\(chaveCacheSolicitacoes\(userId\)/);
  assert.match(fonte, /p\.startsWith\("\/solicitacoes"\) \|\| p\.startsWith\("\/anexos"\) \|\| p === "\/gsb\/vinculo-solicitacao"\)\) invalidar\.push\(CACHE_SOLICITACOES\)/);
});

test("Histórico: período padrão vem do HIST_CACHE; customizado usa cache curto", () => {
  assert.match(fonte, /periodoEhPadrao\(inicio, fim\) && HIST_CACHE\.atualizadoEm/);
  assert.match(fonte, /HIST_PERIODO_CACHE\.obterEntrada\(/);
  assert.match(fonte, /HIST_MEMO_DUP\.obter\(/);
});

test("listen não espera os caches de inicialização", () => {
  const iIife = fonte.indexOf("await atualizarCache();");
  assert.ok(iIife > 0);
  const antes = fonte.slice(Math.max(0, iIife - 40), iIife);
  assert.match(antes, /\(async \(\) => \{\s*$/); // dentro de uma IIFE assíncrona não aguardada
  assert.ok(!/await\s+\(async/.test(fonte));
});
