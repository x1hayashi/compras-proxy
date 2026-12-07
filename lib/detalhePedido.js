// ── DETALHE DE UM PEDIDO (botões "Ver pedido" / "Ver cotação" da tela de Pagamentos) ──
// GET /gsb/detalhe-pedido?id=<idPedidoCompra>[&data=<data do pedido>]
//
// Caminho rápido (DW ativo): UMA chamada ao RPC `app_gsb_detalhe_pedido(p_id_pedido)` do gsb-dw
// (sql/app_gsb_detalhe_pedido.sql), que devolve só as linhas da cadeia do pedido, já fechada, no
// mesmo formato do `app_gsb_tabela`. O card é montado pela MESMA função do Histórico
// (lib/montarHistorico.js), sem completarCadeia e com semente nula → formato idêntico por construção.
//
// Reserva (como era antes): janela de datas (data−90/+15 dias, ou 730 dias sem data) → buscarHistorico.
// Cai na reserva se o DW não estiver ativo, se o RPC não existir (memorizado alguns minutos para não
// pagar a falha a cada clique), se der erro/timeout ou se voltar sem o pedido.
//
// Módulo puro: sem rede e sem index.js (I/O injetado) — testável com node:test.

const { idsCobrancaCartao } = require("./cobrancaCartao");

// ── Espelho em JS do fechamento feito pela SQL (sql/app_gsb_detalhe_pedido.sql) ──
// MANTENHA OS DOIS IGUAIS. A partir do pedido P, fica com:
//   pedidoscompras            P
//   pedidoscomprasitens       itens de P + TODOS os itens de pedido que apontam para os mesmos itens de
//                             solicitação (no Histórico, quando um item de solicitação aparece em mais
//                             de um item de pedido, o último vence — precisa de todos para decidir igual)
//   solicitacoescomprasitens  os itens de solicitação apontados pelos itens de P
//   solicitacoescompras       as solicitações desses itens
//   cotacoeslistas            listas desses itens de solicitação (o último vence) + as apontadas pelos itens de P
//   cotacoes                  as cotações dessas listas + pedidoscompras.idCotacao de P
//   cotacoesfornecedores      fornecedores dessas cotações
//   cotacoesprodutos          propostas desses fornecedores (observacao / marcaObservacao vêm daqui e de cf)
//   pedidoscomprasdestinacoes destinações dos itens de P
//   notascomprasitens         itens de nota dos itens de P
//   pagamentos                idPedidoCompra = P  OU  idNotaCompra ∈ notas acima
// Ordem: a de entrada (filtro). A SQL ordena cada tabela pelo id numérico (_chave).
// Comparação de ids sempre como texto (a SQL compara `coluna::text`).
function fecharCadeiaPorPedido(tabelas, idPedido) {
  const t = tabelas || {};
  const id = String(idPedido);
  const tem = (v) => v != null && String(v) !== "";
  const naLista = (set) => (v) => tem(v) && set.has(String(v));
  const ids = (linhas, campo) => new Set((linhas || []).map((l) => l && l[campo]).filter(tem).map(String));
  const filtrar = (nome, cond) => (t[nome] || []).filter((l) => l && cond(l));

  const pedidos = filtrar("pedidoscompras", (l) => String(l.idPedidoCompra) === id);
  if (!pedidos.length) return null;
  const itensP = filtrar("pedidoscomprasitens", (l) => String(l.idPedidoCompra) === id);
  const idsItensP = ids(itensP, "idPedidoCompraItem");
  const idsSI = ids(itensP, "idSolicitacaoCompraItem");
  const idsCLdeP = ids(itensP, "idCotacaoLista");

  const solicItens = filtrar("solicitacoescomprasitens", (l) => naLista(idsSI)(l.idSolicitacaoCompraItem));
  const idsS = ids(solicItens, "idSolicitacaoCompra");
  const solicitacoes = filtrar("solicitacoescompras", (l) => naLista(idsS)(l.idSolicitacaoCompra));
  const pedidosItens = idsSI.size
    ? filtrar("pedidoscomprasitens", (l) => String(l.idPedidoCompra) === id || naLista(idsSI)(l.idSolicitacaoCompraItem))
    : itensP;

  const listas = filtrar("cotacoeslistas", (l) => naLista(idsSI)(l.idSolicitacaoCompraItem) || naLista(idsCLdeP)(l.idCotacaoLista));
  const idsC = ids(listas, "idCotacao");
  ids(pedidos, "idCotacao").forEach((v) => idsC.add(v));
  const cotacoes = filtrar("cotacoes", (l) => naLista(idsC)(l.idCotacao));
  const fornecedores = filtrar("cotacoesfornecedores", (l) => naLista(idsC)(l.idCotacao));
  const idsCF = ids(fornecedores, "idCotacaoFornecedor");
  const produtos = filtrar("cotacoesprodutos", (l) => naLista(idsCF)(l.idCotacaoFornecedor));

  const destinacoes = filtrar("pedidoscomprasdestinacoes", (l) => naLista(idsItensP)(l.idPedidoCompraItem));
  const notas = filtrar("notascomprasitens", (l) => naLista(idsItensP)(l.idPedidoCompraItem));
  const idsNF = ids(notas, "idNotaCompra");
  const pagamentos = filtrar("pagamentos", (l) => String(l.idPedidoCompra) === id || naLista(idsNF)(l.idNotaCompra));

  return {
    solicitacoescompras: solicitacoes,
    solicitacoescomprasitens: solicItens,
    cotacoes,
    cotacoeslistas: listas,
    cotacoesfornecedores: fornecedores,
    cotacoesprodutos: produtos,
    pedidoscompras: pedidos,
    pedidoscomprasitens: pedidosItens,
    pedidoscomprasdestinacoes: destinacoes,
    pagamentos,
    notascomprasitens: notas,
  };
}

// O mesmo critério que a rota sempre usou para escolher o card do pedido entre os cards montados.
function cardDoPedido(cards, idPedidoCompra) {
  const id = String(idPedidoCompra);
  return (cards || []).find(
    (s) => s.itens.some((it) => String(it.idPedidoCompra) === id) || s.idSolicitacaoCompra === `pedido-${id}`
  ) || null;
}

// id da query string: inteiro positivo (sem zeros à esquerda, cabe em bigint e é seguro em JS)
function idPedidoValido(v) {
  const s = String(v == null ? "" : v).trim();
  if (!/^[1-9]\d{0,15}$/.test(s)) return null;
  return Number.isSafeInteger(Number(s)) ? s : null;
}

// Erro de "função não existe" no PostgREST/Postgres (RPC ainda não aplicado no gsb-dw)
function ehRpcAusente(e) {
  const m = String((e && e.message) || e || "");
  return /PGRST202|\bDW 404\b|Could not find the function|function [^\n]* does not exist|\b42883\b/i.test(m);
}

// Tipos de cobrança (para idsCobrancaCartao) com validade longa: evita ir na API do GSB a cada clique.
// Falha ou lista vazia → devolve o último valor bom (ou []) e só tenta de novo depois de `esperaFalhaMs`.
function criarCacheTiposCobranca({ buscar, ttlMs = 6 * 60 * 60 * 1000, esperaFalhaMs = 5 * 60 * 1000, agora = Date.now, log = () => {} }) {
  let valor = null;       // último valor bom
  let ate = 0;            // até quando não precisa buscar de novo
  let pendente = null;
  async function obter() {
    if (agora() < ate) return valor || [];
    if (pendente) return pendente;
    pendente = (async () => {
      try {
        const lista = await buscar();
        if (Array.isArray(lista) && lista.length) {
          valor = lista;
          ate = agora() + ttlMs;
        } else {
          ate = agora() + esperaFalhaMs;
          log("tiposcobrancas veio vazio — usando o último valor conhecido");
        }
      } catch (e) {
        ate = agora() + esperaFalhaMs;
        log(`falha ao buscar tiposcobrancas — usando o último valor conhecido (${String(e && e.message).slice(0, 120)})`);
      } finally {
        pendente = null;
      }
      return valor || [];
    })();
    return pendente;
  }
  function limpar() { ate = 0; }
  return { obter, limpar };
}

// deps:
//   dwAtivo: boolean
//   rpcPorPedido(idTexto) → Promise<{ [tabela]: linhas[] } | null>   (chama app_gsb_detalhe_pedido)
//   montar(tabelas, { semente, cobrancaCartao }) → cards               (montarHistorico com os cadastros)
//   tiposCobranca() → Promise<linhas[]>                                 (cache de tiposcobrancas)
//   buscarPorJanela(dataRef) → Promise<cards>                           (caminho antigo: janela + buscarHistorico)
//   cache: { obterEntrada(chave, produzir, opts), limpar() } opcional (criarCacheTtl), validade por resposta 200
//   ttlAusenteMs: quanto tempo lembrar que o RPC não existe
function criarDetalhePedido(deps) {
  const {
    dwAtivo, rpcPorPedido, montar, tiposCobranca, buscarPorJanela,
    cache = null, cacheTtlMs = 45 * 1000,
    ttlAusenteMs = 5 * 60 * 1000, agora = Date.now, log = () => {},
  } = deps;
  let ausenteAte = 0;
  const stats = { porId: 0, reserva: 0 };

  async function porId(id) {
    if (!dwAtivo || agora() < ausenteAte) return null;
    try {
      const tabelas = await rpcPorPedido(id);
      if (!tabelas || !Array.isArray(tabelas.pedidoscompras) || !tabelas.pedidoscompras.length) {
        log(`detalhe-pedido ${id}: busca por id voltou sem o pedido — usando a janela de datas`);
        return null;
      }
      const cobrancaCartao = idsCobrancaCartao(await tiposCobranca());
      const card = cardDoPedido(montar(tabelas, { semente: null, cobrancaCartao }), id);
      if (!card) log(`detalhe-pedido ${id}: card não montado pela busca por id — usando a janela de datas`);
      return card;
    } catch (e) {
      if (ehRpcAusente(e)) {
        ausenteAte = agora() + ttlAusenteMs;
        log(`detalhe-pedido: RPC app_gsb_detalhe_pedido ausente no DW — usando a janela de datas por ${Math.round(ttlAusenteMs / 60000)} min`);
      } else {
        log(`detalhe-pedido ${id}: busca por id falhou (${String(e && e.message).slice(0, 160)}) — usando a janela de datas`);
      }
      return null;
    }
  }

  async function produzir(id, dataRef) {
    const card = await porId(id);
    if (card) { stats.porId++; return { status: 200, body: card }; }
    stats.reserva++;
    try {
      const dados = await buscarPorJanela(dataRef);
      const encontrado = cardDoPedido(dados, id);
      if (!encontrado) return { status: 404, body: { error: "Detalhe não encontrado nessa janela de datas" } };
      return { status: 200, body: encontrado };
    } catch (e) {
      return { status: 500, body: { error: "Erro ao buscar detalhe: " + e.message } };
    }
  }

  async function responder(user, query) {
    const q = query || {};
    if (!user) return { status: 401, body: { error: "Não autenticado" } };
    if (!user.admin && !user.acesso_financeiro) return { status: 403, body: { error: "Sem acesso financeiro" } };
    const bruto = (q.id || "").toString();
    if (!bruto) return { status: 400, body: { error: "Informe ?id=" } };
    const id = idPedidoValido(bruto);
    if (!id) return { status: 400, body: { error: "id inválido: informe o número do pedido (inteiro positivo)" } };
    const dataRef = (q.data || "").toString();
    if (!cache) return produzir(id, dataRef);
    // a resposta por id não depende da data; a da reserva depende (janela)
    const chave = dwAtivo && agora() >= ausenteAte ? `id:${id}` : `janela:${id}|${dataRef}`;
    const { valor } = await cache.obterEntrada(chave, () => produzir(id, dataRef), {
      validade: (r) => (r && r.status === 200 ? agora() + cacheTtlMs : 0),
    });
    return valor;
  }

  return {
    responder,
    limpar() { if (cache) cache.limpar(); },
    get rpcAusente() { return agora() < ausenteAte; },
    stats,
  };
}

module.exports = {
  fecharCadeiaPorPedido, cardDoPedido, idPedidoValido, ehRpcAusente,
  criarCacheTiposCobranca, criarDetalhePedido,
};
