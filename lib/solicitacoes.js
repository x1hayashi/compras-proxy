// ── CABEÇALHOS DE SOLICITAÇÕES DE COMPRA ─────────────────────
// Busca todos os cabeçalhos de `solicitacoescompras` paginando (o PostgREST corta em 1000 linhas).
// Ordem: mais recentes primeiro (criado_em.desc). O `id.desc` é só desempate, para a paginação por
// offset ser estável quando duas solicitações têm o mesmo criado_em (sem ele, linhas empatadas
// podem repetir ou sumir entre uma página e outra).
const { sbGetAll, sbGetAllIn } = require("./sbGetAll");

// `get` é a função que faz o GET no Supabase (ex.: sbGet do index.js).
// `userId`: quando informado, restringe às solicitações desse usuário.
function buscarCabecalhosSolicitacoes(get, { userId } = {}, opts) {
  const filtro = userId != null ? `&user_id=eq.${userId}` : "";
  return sbGetAll(get, "solicitacoescompras", `select=*${filtro}&order=criado_em.desc,id.desc`, opts);
}

// Chave do cache de resposta do GET /solicitacoes: "Minhas" é por usuário; "todas" (admin) é única.
// Nunca a mesma chave para usuários diferentes no escopo "Minhas".
function chaveCacheSolicitacoes(userId) {
  return userId != null ? `u:${userId}` : "todas";
}

const SELECT_ANEXOS = "select=id,solicitacao_id,item_id,nome,tipo,tamanho,transcricao";

// Resposta completa do GET /solicitacoes: cabeçalhos → (itens ‖ anexos em paralelo) → junta.
async function montarSolicitacoes(get, { userId } = {}, opts) {
  const cabecalhos = (await buscarCabecalhosSolicitacoes(get, { userId }, opts)) || [];
  const ids = cabecalhos.map((c) => c.id);
  const [itens, anexos] = ids.length
    ? await Promise.all([
      sbGetAllIn(get, "solicitacoescompras_itens", "solicitacao_id", ids, undefined, opts),
      sbGetAllIn(get, "solicitacoescompras_anexos", "solicitacao_id", ids, SELECT_ANEXOS, opts),
    ])
    : [[], []];
  const anexosPorItem = {};
  const anexosDaSolicitacao = {};
  (anexos || []).forEach((a) => {
    if (a.item_id) (anexosPorItem[a.item_id] = anexosPorItem[a.item_id] || []).push(a);
    else (anexosDaSolicitacao[a.solicitacao_id] = anexosDaSolicitacao[a.solicitacao_id] || []).push(a);
  });
  (itens || []).forEach((it) => { it.anexos = anexosPorItem[it.id] || []; });
  const porSolic = {};
  (itens || []).forEach((it) => (porSolic[it.solicitacao_id] = porSolic[it.solicitacao_id] || []).push(it));
  return cabecalhos.map((c) => ({ ...c, itens: porSolic[c.id] || [], anexos: anexosDaSolicitacao[c.id] || [] }));
}

module.exports = { buscarCabecalhosSolicitacoes, chaveCacheSolicitacoes, montarSolicitacoes };
