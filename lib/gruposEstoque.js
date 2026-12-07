// Grupos de produtos equivalentes do painel de Estoque (ex.: duas marcas do mesmo fungicida).
// Módulo PURO (sem rede): validação, montagem e regras de conflito. As rotas ficam no index.js
// (/gsb/estoque/grupos…) e usam as tabelas abaixo (SQL entregue à parte; enquanto não existirem,
// GET responde tabelaDisponivel:false e as escritas respondem 503).
// Regras: nome 2–80 caracteres, único sem diferenciar maiúsculas; um produto em no máximo UM grupo;
// criação exige 2+ produtos distintos; um grupo pode ficar com < 2 produtos (o painel trata como
// "sem agrupamento"). Quem edita: só admin (checado no index.js antes de qualquer acesso ao banco).

const TABELA_GRUPOS = "estoque_grupos_equivalentes";
const TABELA_ITENS = "estoque_grupos_equivalentes_itens";
const NOME_MIN = 2;
const NOME_MAX = 80;
const MIN_PRODUTOS_CRIAR = 2;
const MAX_PRODUTOS_GRUPO = 50;
const MAX_GRUPOS = 300;
const MAX_CORPO = 32 * 1024;

// Apara as pontas e junta espaços repetidos (o banco compara lower(btrim(nome))).
function normalizarNome(v) {
  if (typeof v !== "string") return "";
  return v.normalize("NFC").replace(/\s+/g, " ").trim();
}

// Chave de comparação do nome: sem diferenciar maiúsculas/minúsculas.
function chaveNome(v) {
  return normalizarNome(v).toLocaleLowerCase("pt-BR");
}

function validarNome(v) {
  if (typeof v !== "string") return { ok: false, erro: "Informe o nome do grupo." };
  const nome = normalizarNome(v);
  if (!nome) return { ok: false, erro: "Informe o nome do grupo." };
  const tam = [...nome].length;
  if (tam < NOME_MIN) return { ok: false, erro: `O nome do grupo precisa ter pelo menos ${NOME_MIN} caracteres.` };
  if (tam > NOME_MAX) return { ok: false, erro: `O nome do grupo pode ter no máximo ${NOME_MAX} caracteres.` };
  if (/[\u0000-\u001f\u007f]/.test(nome)) return { ok: false, erro: "O nome do grupo tem caracteres inválidos." };
  return { ok: true, nome };
}

// Id numérico do GSB: só dígitos, até 12 caracteres, maior que zero. Aceita número inteiro ou string.
function validarId(v) {
  let s;
  if (typeof v === "number") {
    if (!Number.isSafeInteger(v) || v <= 0) return null;
    s = String(v);
  } else if (typeof v === "string") {
    s = v.trim();
  } else {
    return null;
  }
  if (!/^\d{1,12}$/.test(s)) return null;
  const n = Number(s);
  return n > 0 ? n : null;
}

// Lista de produtos: dedupe preservando a ordem; qualquer id inválido derruba a lista inteira.
function validarListaProdutos(lista, { minimo = 0, maximo = MAX_PRODUTOS_GRUPO, campo = "produtos" } = {}) {
  if (lista === undefined || lista === null) lista = [];
  if (!Array.isArray(lista)) return { ok: false, erro: `"${campo}" deve ser uma lista de códigos de produto.` };
  if (lista.length > maximo * 4) return { ok: false, erro: `Produtos demais em "${campo}".` };
  const vistos = new Set();
  const produtos = [];
  for (const v of lista) {
    const id = validarId(v);
    if (id === null) return { ok: false, erro: `Código de produto inválido em "${campo}".` };
    if (vistos.has(id)) continue;
    vistos.add(id);
    produtos.push(id);
  }
  if (produtos.length < minimo) {
    return { ok: false, erro: `Escolha pelo menos ${minimo} produtos diferentes.` };
  }
  if (produtos.length > maximo) {
    return { ok: false, erro: `Um grupo pode ter no máximo ${maximo} produtos.` };
  }
  return { ok: true, produtos };
}

function ehObjeto(v) {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

// Texto cru do corpo → objeto. Vazio, JSON inválido, não-objeto ou grande demais → erro (400).
function parseCorpo(texto) {
  const s = typeof texto === "string" ? texto : "";
  if (s.length > MAX_CORPO) return { ok: false, erro: "Corpo da requisição grande demais." };
  if (!s.trim()) return { ok: false, erro: "Corpo da requisição vazio." };
  let v;
  try { v = JSON.parse(s); } catch { return { ok: false, erro: "Corpo da requisição malformado." }; }
  if (!ehObjeto(v)) return { ok: false, erro: "Corpo da requisição malformado." };
  return { ok: true, corpo: v };
}

function validarCriacao(corpo) {
  if (!ehObjeto(corpo)) return { ok: false, erro: "Corpo da requisição malformado." };
  const n = validarNome(corpo.nome);
  if (!n.ok) return n;
  const l = validarListaProdutos(corpo.produtos, { minimo: MIN_PRODUTOS_CRIAR });
  if (!l.ok) return l;
  return { ok: true, nome: n.nome, produtos: l.produtos };
}

function validarRenomear(corpo) {
  if (!ehObjeto(corpo)) return { ok: false, erro: "Corpo da requisição malformado." };
  const n = validarNome(corpo.nome);
  if (!n.ok) return n;
  return { ok: true, nome: n.nome };
}

// { adicionar:[ids], remover:[ids] } — qualquer das duas pode faltar, mas não as duas.
// Um mesmo id nas duas listas é contraditório → erro.
function validarAlteracaoProdutos(corpo) {
  if (!ehObjeto(corpo)) return { ok: false, erro: "Corpo da requisição malformado." };
  const a = validarListaProdutos(corpo.adicionar, { campo: "adicionar" });
  if (!a.ok) return a;
  const r = validarListaProdutos(corpo.remover, { campo: "remover" });
  if (!r.ok) return r;
  if (!a.produtos.length && !r.produtos.length) {
    return { ok: false, erro: "Informe produtos para adicionar ou remover." };
  }
  const rem = new Set(r.produtos);
  if (a.produtos.some((id) => rem.has(id))) {
    return { ok: false, erro: "O mesmo produto não pode ser adicionado e removido ao mesmo tempo." };
  }
  return { ok: true, adicionar: a.produtos, remover: r.produtos };
}

// Caminho → rota de um grupo. "/gsb/estoque/grupos/12" → { id:12, sub:"" };
// "/gsb/estoque/grupos/12/produtos" → { id:12, sub:"produtos" }; resto → null.
function rotaGrupo(p) {
  const m = /^\/gsb\/estoque\/grupos\/(\d{1,12})(\/produtos)?\/?$/.exec(String(p || ""));
  if (!m) return null;
  const id = validarId(m[1]);
  if (id === null) return null;
  return { id, sub: m[2] ? "produtos" : "" };
}

const COLLATOR = new Intl.Collator("pt-BR", { sensitivity: "base", numeric: true });

// Linhas das duas tabelas → [{ id, nome, produtos:[ids], criadoPorNome, atualizadoEm }],
// ordenado por nome (pt-BR, sem diferenciar maiúsculas/acentos), desempate pelo id.
// Itens de grupo inexistente são ignorados; produtos ordenados pela ordem de inclusão (id do item).
function montarGrupos(linhasGrupos, linhasItens) {
  const porId = new Map();
  for (const g of Array.isArray(linhasGrupos) ? linhasGrupos : []) {
    if (!g || typeof g !== "object") continue;
    const id = validarId(typeof g.id === "number" ? g.id : String(g.id ?? ""));
    if (id === null || porId.has(id)) continue;
    porId.set(id, {
      id,
      nome: normalizarNome(String(g.nome ?? "")),
      produtos: [],
      criadoPorNome: g.criado_por_nome || null,
      atualizadoEm: g.atualizado_em || null,
      _itens: [],
    });
  }
  for (const it of Array.isArray(linhasItens) ? linhasItens : []) {
    if (!it || typeof it !== "object") continue;
    const idGrupo = validarId(typeof it.id_grupo === "number" ? it.id_grupo : String(it.id_grupo ?? ""));
    const idProduto = validarId(typeof it.id_produto === "number" ? it.id_produto : String(it.id_produto ?? ""));
    if (idGrupo === null || idProduto === null) continue;
    const g = porId.get(idGrupo);
    if (!g) continue;
    const ordem = Number(it.id);
    g._itens.push({ idProduto, ordem: Number.isFinite(ordem) ? ordem : Infinity });
  }
  const out = [];
  for (const g of porId.values()) {
    g._itens.sort((a, b) => a.ordem - b.ordem || a.idProduto - b.idProduto);
    const vistos = new Set();
    for (const i of g._itens) {
      if (vistos.has(i.idProduto)) continue;
      vistos.add(i.idProduto);
      g.produtos.push(i.idProduto);
    }
    delete g._itens;
    out.push(g);
  }
  out.sort((a, b) => COLLATOR.compare(a.nome, b.nome) || a.id - b.id);
  return out;
}

// Grupo (outro que não `ignorarId`) com o mesmo nome (sem diferenciar maiúsculas) ou null.
function conflitoNome(grupos, nome, ignorarId = null) {
  const k = chaveNome(nome);
  return (grupos || []).find((g) => g.id !== ignorarId && chaveNome(g.nome) === k) || null;
}

// Produtos que já estão em OUTRO grupo: [{ idProduto, grupo }] na ordem pedida.
function conflitosProduto(grupos, produtos, ignorarId = null) {
  const dono = new Map();
  for (const g of grupos || []) {
    for (const id of g.produtos || []) if (!dono.has(id)) dono.set(id, g);
  }
  const out = [];
  for (const id of produtos || []) {
    const g = dono.get(id);
    if (g && g.id !== ignorarId) out.push({ idProduto: id, grupo: g });
  }
  return out;
}

// Ids → nome do produto a partir das linhas da foto de saldos ({ idProduto, produto }).
function nomesProdutos(itensFoto) {
  const m = new Map();
  for (const it of Array.isArray(itensFoto) ? itensFoto : []) {
    if (!it) continue;
    const id = Number(it.idProduto);
    if (!Number.isFinite(id) || m.has(id)) continue;
    m.set(id, String(it.produto || "").trim());
  }
  return m;
}

// Ids que NÃO existem no estoque de uso carregado.
function produtosInexistentes(produtos, nomes) {
  return (produtos || []).filter((id) => !nomes.has(id));
}

function rotuloProduto(id, nomes) {
  const n = nomes && nomes.get(id);
  return n ? `"${n}" (cód. ${id})` : `cód. ${id}`;
}

function mensagemConflitoProduto(conflito, nomes) {
  return `O produto ${rotuloProduto(conflito.idProduto, nomes)} já está no grupo "${conflito.grupo.nome}".`;
}

function mensagemInexistentes(ids) {
  const lista = ids.slice(0, 5).join(", ") + (ids.length > 5 ? "…" : "");
  return ids.length === 1
    ? `Produto ${lista} não está no estoque de uso.`
    : `Produtos ${lista} não estão no estoque de uso.`;
}

// Erros do Supabase/PostgREST.
function tabelaAusente(e) {
  const m = String((e && e.message) || e || "");
  return /42P01|PGRST205|does not exist|schema cache|Could not find the table/i.test(m);
}
function erroUnicidade(e) {
  const m = String((e && e.message) || e || "");
  return /23505|Supabase 409|duplicate key|unique constraint/i.test(m);
}

const ERRO_TABELA_AUSENTE = Object.freeze({
  error: "Recurso ainda não habilitado: falta criar as tabelas de grupos.",
  codigo: "TABELA_AUSENTE",
});

// Registro de autoria a partir do usuário da sessão.
function autoria(user, prefixo) {
  return {
    [`${prefixo}_id`]: user && user.id != null ? String(user.id) : null,
    [`${prefixo}_nome`]: (user && user.nome) || null,
  };
}

module.exports = {
  TABELA_GRUPOS, TABELA_ITENS, NOME_MIN, NOME_MAX, MIN_PRODUTOS_CRIAR, MAX_PRODUTOS_GRUPO, MAX_GRUPOS,
  ERRO_TABELA_AUSENTE,
  normalizarNome, chaveNome, validarNome, validarId, validarListaProdutos, parseCorpo,
  validarCriacao, validarRenomear, validarAlteracaoProdutos, rotaGrupo,
  montarGrupos, conflitoNome, conflitosProduto, nomesProdutos, produtosInexistentes,
  mensagemConflitoProduto, mensagemInexistentes, tabelaAusente, erroUnicidade, autoria,
};
