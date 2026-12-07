// Roda com: node --test. Sem rede: CACHE e gsbGet falsos imitando o cadastro de setores do GSB.
const test = require("node:test");
const assert = require("node:assert");
const { criarResolvedorSetor, incluirSetorNome } = require("../lib/setores");

// Mesmo formato de gsbGet("setores"): { idSetor, idFilial, nomeSetor, status }
const SETORES = [
  { idSetor: 1, idFilial: 1, nomeSetor: "DEP. COMPRA - GO", status: "Ativo" },
  { idSetor: 2, idFilial: 2, nomeSetor: "DEP. COMPRA - BA", status: "Ativo" },
  { idSetor: 3, idFilial: 1, nomeSetor: "OFICINA - GO", status: "Ativo" },
  { idSetor: 4, idFilial: 2, nomeSetor: "OFICINA - BA", status: "Ativo" },
  { idSetor: 5, idFilial: 1, nomeSetor: "ADMINISTRATIVO", status: "Ativo" },
  { idSetor: 6, idFilial: 2, nomeSetor: "ADMINISTRATIVO", status: "Ativo" },
  { idSetor: 7, idFilial: 1, nomeSetor: "DEP. VENDA - GO", status: "Ativo" },
  { idSetor: 8, idFilial: 2, nomeSetor: "DEP. VENDA - BA", status: "Ativo" },
  { idSetor: 9, idFilial: 1, nomeSetor: "ADMINISTARTIVO", status: "Inativo" },
];

async function fakeGsbGet(tabela) {
  if (tabela !== "setores") throw new Error("tabela inesperada: " + tabela);
  return SETORES.map((s) => ({ ...s }));
}

test("resolve o nome do setor pelo idSetor (número ou string)", async () => {
  const CACHE = { setores: await fakeGsbGet("setores") };
  const nome = criarResolvedorSetor(CACHE.setores);
  assert.strictEqual(nome(1), "DEP. COMPRA - GO");
  assert.strictEqual(nome("2"), "DEP. COMPRA - BA");
  assert.strictEqual(nome(3), "OFICINA - GO");
  assert.strictEqual(nome(4), "OFICINA - BA");
  assert.strictEqual(nome(5), "ADMINISTRATIVO");
  assert.strictEqual(nome(6), "ADMINISTRATIVO");
  assert.strictEqual(nome(8), "DEP. VENDA - BA");
  // setor desativado continua com nome (movimento antigo pode apontar pra ele)
  assert.strictEqual(nome(9), "ADMINISTARTIVO");
});

test("id desconhecido, nulo ou vazio → null", () => {
  const nome = criarResolvedorSetor(SETORES);
  assert.strictEqual(nome(999), null);
  assert.strictEqual(nome(null), null);
  assert.strictEqual(nome(undefined), null);
  assert.strictEqual(nome(""), null);
});

test("cache vazio/ausente ou setor sem nome não quebra", () => {
  assert.strictEqual(criarResolvedorSetor([])(1), null);
  assert.strictEqual(criarResolvedorSetor(undefined)(1), null);
  const nome = criarResolvedorSetor([{ idSetor: 10, nomeSetor: "  " }, { idSetor: 11, nomeSetor: null }, null]);
  assert.strictEqual(nome(10), null);
  assert.strictEqual(nome(11), null);
});

test("inclui setorNome nos três tipos de card sem mexer no resto", () => {
  const nome = criarResolvedorSetor(SETORES);
  // cabeçalhos como vêm do DW/GSB
  const h = { idSolicitacaoCompra: 100, idSetor: 1 };   // solicitação
  const p = { idPedidoCompra: 200, idSetor: 4 };        // pedido avulso
  const c = { idCotacao: 300, idSetor: 777 };           // cotação avulsa (setor desconhecido)

  const solic = incluirSetorNome({ idSolicitacaoCompra: h.idSolicitacaoCompra, grupo: "aberto", avulso: false, itens: [] }, h.idSetor, nome);
  const ped = incluirSetorNome({ idSolicitacaoCompra: `pedido-${p.idPedidoCompra}`, grupo: "pedido_aberto", avulso: true, itens: [] }, p.idSetor, nome);
  const cot = incluirSetorNome({ idSolicitacaoCompra: `cotacao-${c.idCotacao}`, grupo: "em_cotacao", avulso: true, itens: [] }, c.idSetor, nome);

  assert.deepStrictEqual(solic, { idSolicitacaoCompra: 100, grupo: "aberto", avulso: false, itens: [], setorNome: "DEP. COMPRA - GO" });
  assert.deepStrictEqual(ped, { idSolicitacaoCompra: "pedido-200", grupo: "pedido_aberto", avulso: true, itens: [], setorNome: "OFICINA - BA" });
  assert.deepStrictEqual(cot, { idSolicitacaoCompra: "cotacao-300", grupo: "em_cotacao", avulso: true, itens: [], setorNome: null });
  // o campo sempre existe (null quando o setor não é encontrado), mantendo o formato uniforme
  assert.ok(Object.prototype.hasOwnProperty.call(cot, "setorNome"));
  // devolve o próprio objeto (usado inline no return/push do buscarHistorico)
  const obj = {};
  assert.strictEqual(incluirSetorNome(obj, 2, nome), obj);
});

test("index.js usa o resolvedor nos três cards do buscarHistorico", () => {
  // checagem estática: index.js sobe o servidor ao ser importado, então não dá pra chamar buscarHistorico aqui
  const fonte = ["index.js", "lib/montarHistorico.js"].map((f) => require("node:fs").readFileSync(require("node:path").join(__dirname, "..", f), "utf8")).join("\n"); // montagem em lib/montarHistorico.js
  assert.match(fonte, /criarResolvedorSetor\((CACHE|cad)\.setores\)/);
  assert.match(fonte, /\}, h\.idSetor, nomeDoSetor\)\);/);
  assert.match(fonte, /\}, p\.idSetor, nomeDoSetor\);/);
  assert.match(fonte, /\}, c\.idSetor, nomeDoSetor\);/);
});
