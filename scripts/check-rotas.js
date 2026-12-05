#!/usr/bin/env node
// Confere se todas as rotas essenciais (lib/rotasEssenciais.js) estão no index.js.
// Uso: node scripts/check-rotas.js [caminho/do/index.js]   (padrão: ../index.js)
// Sai com código 1 se faltar alguma. Nunca imprime o fonte, só método + caminho.
const fs = require("fs");
const path = require("path");
const { rotasFaltando, descreverRota, ROTAS_ESSENCIAIS } = require("../lib/rotasEssenciais");

const alvo = path.resolve(process.argv[2] || path.join(__dirname, "..", "index.js"));
let fonte;
try {
  fonte = fs.readFileSync(alvo, "utf8");
} catch (e) {
  console.error(`check-rotas: não consegui ler ${alvo} (${e.code || e.message})`);
  process.exit(1);
}
const faltando = rotasFaltando(fonte);
if (faltando.length) {
  console.error(`check-rotas: ${faltando.length} rota(s) essencial(is) ausente(s) em ${path.basename(alvo)}:`);
  for (const r of faltando) console.error(`  - ${descreverRota(r)}`);
  console.error("Restaure as rotas (git pull / git log) ou, se a remoção for intencional, atualize lib/rotasEssenciais.js e o CLAUDE.md.");
  process.exit(1);
}
console.log(`check-rotas: OK (${ROTAS_ESSENCIAIS.length} rotas essenciais presentes)`);
