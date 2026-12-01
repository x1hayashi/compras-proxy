// ── CABEÇALHOS DE SOLICITAÇÕES DE COMPRA ─────────────────────
// Busca todos os cabeçalhos de `solicitacoescompras` paginando (o PostgREST corta em 1000 linhas).
// Ordem: mais recentes primeiro (criado_em.desc). O `id.desc` é só desempate, para a paginação por
// offset ser estável quando duas solicitações têm o mesmo criado_em (sem ele, linhas empatadas
// podem repetir ou sumir entre uma página e outra).
const { sbGetAll } = require("./sbGetAll");

// `get` é a função que faz o GET no Supabase (ex.: sbGet do index.js).
// `userId`: quando informado, restringe às solicitações desse usuário.
function buscarCabecalhosSolicitacoes(get, { userId } = {}, opts) {
  const filtro = userId != null ? `&user_id=eq.${userId}` : "";
  return sbGetAll(get, "solicitacoescompras", `select=*${filtro}&order=criado_em.desc,id.desc`, opts);
}

module.exports = { buscarCabecalhosSolicitacoes };
