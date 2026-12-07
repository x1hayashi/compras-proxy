// Roda com: node --test. Sem rede e sem chaves. NÃO importa o index.js (ele sobe o servidor):
// só lê o texto. Em falha, mostra apenas método + caminho, nunca o fonte.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { ROTAS_ESSENCIAIS, rotasFaltando, descreverRota } = require("../lib/rotasEssenciais");

const nomes = (lista) => lista.map(descreverRota);

// Fonte sintético com TODAS as rotas, no mesmo formato do index.js.
function fonteCompleto(excluir = []) {
  return ROTAS_ESSENCIAIS
    .filter((r) => !excluir.includes(descreverRota(r)))
    .map((r) => {
      let cond = r.tipo === "prefixo" ? `p.startsWith("${r.caminho}")` : `p === "${r.caminho}"`;
      if (r.sufixo) cond += ` && p.endsWith("${r.sufixo}")`;
      return `    if (req.method === "${r.metodo}" && ${cond}) {\n      return json(res, 200, {});\n    }`;
    })
    .join("\n");
}

test("index.js atual tem todas as rotas essenciais", () => {
  const fonte = fs.readFileSync(path.join(__dirname, "..", "index.js"), "utf8");
  assert.deepStrictEqual(nomes(rotasFaltando(fonte)), []);
});

test("index.js chama a trava antes do listen", () => {
  const fonte = fs.readFileSync(path.join(__dirname, "..", "index.js"), "utf8");
  const iTrava = fonte.indexOf("rotasFaltando(");
  const iListen = fonte.indexOf(".listen(PORT");
  assert.ok(iTrava > 0 && iListen > iTrava, "rotasFaltando deve rodar antes do .listen(PORT");
  assert.ok(/process\.exit\(1\)/.test(fonte.slice(iTrava, iListen)), "deve sair com código 1 antes do listen");
});

test("lista inclui as rotas que sumiram no 9a62ce8 e o histórico", () => {
  const n = nomes(ROTAS_ESSENCIAIS);
  for (const r of ["GET /gsb/estoque/saldos", "GET /gsb/estoque/extrato", "GET /gsb/historico-solicitacoes", "GET /gsb/historico-vinculos",
    "GET /gsb/duplicidade-decisoes", "PUT /gsb/duplicidade-decisoes", "DELETE /gsb/duplicidade-decisoes"]) {
    assert.ok(n.includes(r), r);
  }
  assert.strictEqual(new Set(n).size, n.length, "sem duplicadas");
  assert.strictEqual(ROTAS_ESSENCIAIS.length, 43);
});

test("fonte sintético completo passa", () => {
  assert.deepStrictEqual(nomes(rotasFaltando(fonteCompleto())), []);
});

test("fonte sem /gsb/estoque/saldos é denunciado", () => {
  const falta = nomes(rotasFaltando(fonteCompleto(["GET /gsb/estoque/saldos"])));
  assert.deepStrictEqual(falta, ["GET /gsb/estoque/saldos"]);
});

test("fonte como no 9a62ce8 (sem as rotas de estoque) é denunciado", () => {
  const falta = nomes(rotasFaltando(fonteCompleto(["GET /gsb/estoque/saldos", "GET /gsb/estoque/extrato"])));
  assert.deepStrictEqual(falta, ["GET /gsb/estoque/saldos", "GET /gsb/estoque/extrato"]);
});

test("fonte vazio denuncia todas", () => {
  assert.strictEqual(rotasFaltando("").length, ROTAS_ESSENCIAIS.length);
});

test("rotas de prefixo e o GET /anexos/…/url exigem startsWith/endsWith", () => {
  const semUrl = fonteCompleto(["GET /anexos/…/url"]) +
    `\n    if (req.method === "GET" && p.startsWith("/anexos/")) {}`; // falta o endsWith
  assert.deepStrictEqual(nomes(rotasFaltando(semUrl)), ["GET /anexos/…/url"]);
  const semPut = fonteCompleto(["PUT /solicitacoes/…"]) +
    `\n    if (req.method === "PUT" && p === "/solicitacoes") {}`; // igualdade não vale como prefixo
  assert.deepStrictEqual(nomes(rotasFaltando(semPut)), ["PUT /solicitacoes/…"]);
});

test("exige método e caminho juntos", () => {
  const base = fonteCompleto(["GET /gsb/estoque/saldos"]);
  const casos = [
    `\n// "/gsb/estoque/saldos" só citado em texto`,
    `\nconst x = "/gsb/estoque/saldos";`,
    `\n    if (req.method === "POST" && p === "/gsb/estoque/saldos") {}`, // método errado
    `\n    if (req.method === "GET") { const y = p === "/gsb/estoque/saldos"; }`, // separado
    `\n    // if (req.method === "GET" && p === "/gsb/estoque/saldos") {`, // comentado
    `\n    /* if (req.method === "GET" && p === "/gsb/estoque/saldos") { */`,
    `\n    foo(); // if (req.method === "GET" && p === "/gsb/estoque/saldos") {`,
  ];
  for (const extra of casos) {
    assert.deepStrictEqual(nomes(rotasFaltando(base + extra)), ["GET /gsb/estoque/saldos"], extra.trim());
  }
});

test("tolera espaços, quebras de linha, aspas simples e ==", () => {
  const base = fonteCompleto(["GET /gsb/estoque/saldos"]);
  const variantes = [
    `\n    if (req.method==="GET"&&p==="/gsb/estoque/saldos") {}`,
    `\n    if ( req.method  ===  'GET'  &&\n         p  ===  '/gsb/estoque/saldos' ) {}`,
    `\n    if (req.method == "GET" && pathname == "/gsb/estoque/saldos") {}`,
    `\n    if (req.method === "GET" && p === "/gsb/estoque/saldos") { // https://exemplo\n }`,
  ];
  for (const extra of variantes) {
    assert.deepStrictEqual(nomes(rotasFaltando(base + extra)), [], extra.trim());
  }
});

test("CLAUDE.md lista as mesmas rotas de lib/rotasEssenciais.js", () => {
  const md = fs.readFileSync(path.join(__dirname, "..", "CLAUDE.md"), "utf8");
  const noMd = [...md.matchAll(/^- `([A-Z]+ \/[^`]*)`$/gm)].map((m) => m[1]);
  assert.deepStrictEqual(noMd, nomes(ROTAS_ESSENCIAIS));
});
