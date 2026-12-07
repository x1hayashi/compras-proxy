// Lista das rotas essenciais do proxy e checagem de que todas estão registradas
// no index.js. Módulo puro: só recebe o TEXTO do index.js (não o importa, pois
// importar sobe o servidor). Usado em três lugares:
//   - test/rotasEssenciais.test.js (npm test)
//   - scripts/check-rotas.js (npm run check:rotas / prestart)
//   - index.js, logo antes do listen (trava do start no Render)
// Se precisar MESMO retirar uma rota, atualize esta lista e o CLAUDE.md no mesmo commit.

// tipo: "igual"   → req.method === "X" && p === "/caminho"
//       "prefixo" → req.method === "X" && p.startsWith("/caminho")
//                   (com `sufixo`: ... && p.endsWith("/sufixo"))
const ROTAS_ESSENCIAIS = [
  { metodo: "POST",   caminho: "/registrar" },
  { metodo: "POST",   caminho: "/login" },
  { metodo: "GET",    caminho: "/me" },
  { metodo: "GET",    caminho: "/gsb/filiais" },
  { metodo: "GET",    caminho: "/gsb/setores" },
  { metodo: "GET",    caminho: "/gsb/unidades" },
  { metodo: "GET",    caminho: "/gsb/produtos-busca" },
  { metodo: "GET",    caminho: "/gsb/destinos-busca" },
  { metodo: "POST",   caminho: "/gsb/atualizar-cache" },
  { metodo: "GET",    caminho: "/gsb/historico-solicitacoes" },
  { metodo: "GET",    caminho: "/gsb/duplicidade-decisoes" },
  { metodo: "PUT",    caminho: "/gsb/duplicidade-decisoes" },
  { metodo: "DELETE", caminho: "/gsb/duplicidade-decisoes" },
  { metodo: "GET",    caminho: "/gsb/vinculo-candidatas" },
  { metodo: "PUT",    caminho: "/gsb/vinculo-solicitacao" },
  { metodo: "DELETE", caminho: "/gsb/vinculo-solicitacao" },
  { metodo: "PUT",    caminho: "/gsb/vinculo-descarte" },
  { metodo: "DELETE", caminho: "/gsb/vinculo-descarte" },
  { metodo: "GET",    caminho: "/gsb/historico-vinculos" },
  { metodo: "GET",    caminho: "/admin/debug-pagamentos" },
  { metodo: "GET",    caminho: "/gsb/estoque/saldos" },
  { metodo: "GET",    caminho: "/gsb/estoque/extrato" },
  { metodo: "GET",    caminho: "/gsb/estoque/grupos" },
  { metodo: "POST",   caminho: "/gsb/estoque/grupos" },
  // PUT …/:id (renomear) e PUT …/:id/produtos ficam no MESMO bloco; o index.js separa por regex (rotaGrupo).
  { metodo: "PUT",    caminho: "/gsb/estoque/grupos/", tipo: "prefixo" },
  { metodo: "DELETE", caminho: "/gsb/estoque/grupos/", tipo: "prefixo" },
  { metodo: "GET",    caminho: "/gsb/pagamentos-abertos" },
  { metodo: "GET",    caminho: "/gsb/detalhe-pedido" },
  { metodo: "GET",    caminho: "/solicitacoes" },
  { metodo: "POST",   caminho: "/solicitacoes" },
  { metodo: "PUT",    caminho: "/solicitacoes/", tipo: "prefixo" },
  { metodo: "DELETE", caminho: "/solicitacoes/", tipo: "prefixo" },
  { metodo: "POST",   caminho: "/anexos/upload-url" },
  { metodo: "DELETE", caminho: "/anexos/", tipo: "prefixo" },
  { metodo: "GET",    caminho: "/anexos/", tipo: "prefixo", sufixo: "/url" },
  { metodo: "GET",    caminho: "/config/responsavel" },
  { metodo: "PUT",    caminho: "/config/responsavel" },
  { metodo: "GET",    caminho: "/admin/debug-pedido" },
  { metodo: "GET",    caminho: "/admin/debug-cotacao" },
  { metodo: "GET",    caminho: "/admin/usuarios" },
  { metodo: "GET",    caminho: "/admin/funcionarios-gsb" },
  { metodo: "PUT",    caminho: "/admin/usuarios/", tipo: "prefixo" },
  { metodo: "DELETE", caminho: "/admin/usuarios/", tipo: "prefixo" },
].map((r) => Object.freeze({ tipo: "igual", ...r }));

function escapar(s) {
  return s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
}

// Texto legível de uma rota: "GET /gsb/estoque/saldos", "PUT /solicitacoes/…", "GET /anexos/…/url".
function descreverRota(r) {
  if (r.tipo === "prefixo") return `${r.metodo} ${r.caminho}…${r.sufixo || ""}`;
  return `${r.metodo} ${r.caminho}`;
}

// Remove comentários para que uma rota "comentada" não conte como registrada.
// Conservador: na dúvida, apagar demais só pode gerar um falso "faltando" (lado seguro).
function semComentarios(fonte) {
  return String(fonte)
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .split("\n")
    .map((l) => l.replace(/(^|[^:"'`\\])\/\/.*$/, "$1"))
    .join("\n");
}

// Exige método E caminho na mesma condição: req.method === "GET" && p === "/x".
// Aceita espaços extras, aspas simples/duplas/crase e == ou ===.
function regexDaRota(r) {
  const S = "\\s*";
  const str = (v) => `(["'\`])${escapar(v)}\\`; // seguido do número do grupo de captura
  const metodo = `req${S}\\.${S}method${S}===?${S}(["'\`])${escapar(r.metodo)}\\1`;
  const v = "[A-Za-z_$][\\w$]*"; // variável do pathname (hoje: p)
  let cond;
  if (r.tipo === "prefixo") {
    cond = `${v}${S}\\.${S}startsWith${S}\\(${S}${str(r.caminho)}2${S}\\)`;
    if (r.sufixo) cond += `${S}&&${S}${v}${S}\\.${S}endsWith${S}\\(${S}${str(r.sufixo)}3${S}\\)`;
  } else {
    cond = `${v}${S}===?${S}${str(r.caminho)}2`;
  }
  return new RegExp(`${metodo}${S}&&${S}${cond}`);
}

// Dado o texto do index.js, devolve as rotas essenciais que NÃO estão registradas.
function rotasFaltando(fonte, rotas = ROTAS_ESSENCIAIS) {
  const limpo = semComentarios(fonte);
  return rotas.filter((r) => !regexDaRota(r).test(limpo));
}

module.exports = { ROTAS_ESSENCIAIS, rotasFaltando, descreverRota, semComentarios };
