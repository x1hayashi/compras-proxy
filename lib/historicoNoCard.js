// ── HISTÓRICO GSB NO CARD do pedido do app já vinculado ──
// A partir dos cards do Histórico (mesmo formato de HIST_CACHE.data) e das linhas do app
// (id, numero_solicitacao_gsb, id_solicitacao_compra_gsb, filial_sigla/filial_nome), monta um resumo
// compacto por pedido do app: etapa atual, cotação, pedidos (um card "123-pX" por pedido), valores,
// % entregue, pagamento, notas fiscais e uma linha do tempo. Sem propostas, sem anexos; campo ausente
// = null (nunca inventa data). Módulo puro: sem rede e sem index.js.

const {
  idBase, chaveNumeroFilial, filialDoApp, temVinculo, dataReferenciaApp, validarNumeroSolicitacaoGsb, TIPOS_BLOQUEIAM_CARD,
} = require("./vinculoGsb");

// Mesma ordem de GRUPOS_HISTORICO do front.
const GRUPOS = [
  "aberto", "aprovada_sem_cotacao", "em_cotacao", "cotacao_aprovada", "pedido_aberto",
  "pedido_aprovado_aberto", "pedido_aguardando_pagamento", "pedido_aguardando_cartao", "pedido_aprovado_concluido",
];
// Mesmos nomes do stepper / NOMES_ETAPA_HISTORICO do front.
const NOMES_ETAPA = {
  aberto: "Aprovar solicitação", aprovada_sem_cotacao: "Fazer cotação", em_cotacao: "Em cotação",
  cotacao_aprovada: "Fazer pedido", pedido_aberto: "Aprovar pedido", pedido_aprovado_aberto: "Aguardando entrega",
  pedido_aguardando_pagamento: "Aguardando pagamento (boleto/outros)", pedido_aguardando_cartao: "Aguardando cartão de crédito",
  pedido_aprovado_concluido: "Concluído",
};
// Passos da linha do tempo (o passo "nf" só entra quando há nota fiscal registrada).
const PASSOS = [
  { chave: "solicitacao", rotulo: "Solicitação" },
  { chave: "aprovacao", rotulo: "Aprovação" },
  { chave: "cotacao", rotulo: "Cotação" },
  { chave: "pedido", rotulo: "Pedido" },
  { chave: "entrega", rotulo: "Entrega" },
  { chave: "nf", rotulo: "Nota fiscal" },
  { chave: "pagamento", rotulo: "Pagamento" },
  { chave: "concluido", rotulo: "Concluído" },
];
// etapa do GSB → passo em andamento (os anteriores estão feitos)
const PASSO_ATUAL = {
  aberto: "aprovacao", aprovada_sem_cotacao: "cotacao", em_cotacao: "cotacao", cotacao_aprovada: "pedido",
  pedido_aberto: "pedido", pedido_aprovado_aberto: "entrega", pedido_aguardando_pagamento: "pagamento",
  pedido_aguardando_cartao: "pagamento", pedido_aprovado_concluido: "concluido",
};

const MAX_IDS = 100;
const FALLBACK_DIAS_ANTES = 30;
const FALLBACK_DIAS_DEPOIS = 120;
const FALLBACK_MAX_DIAS = 548;   // ~18 meses no total
const CACHE_DIAS = 90;           // janela do HIST_CACHE

function texto(v) {
  if (v == null) return "";
  return String(v).trim();
}
function ouNull(v) {
  const s = texto(v);
  return s ? v : null;
}

// "1.234,56" (BR) ou "1234.56" → número; vazio/inválido → null
function numero(v) {
  if (v == null) return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  const s = texto(v);
  if (!s) return null;
  const n = Number(s.includes(",") ? s.replace(/\./g, "").replace(",", ".") : s);
  return Number.isFinite(n) ? n : null;
}

function indiceEtapa(g) { return GRUPOS.indexOf(g); }
function etapaMaisAdiantada(grupos) {
  let melhor = null;
  grupos.forEach((g) => { if (indiceEtapa(g) > indiceEtapa(melhor)) melhor = g; });
  return melhor;
}

function cardDeSolicitacao(c) {
  const id = texto(c && c.idSolicitacaoCompra);
  return !!(c && !c.avulso && id && !/^(pedido|cotacao)-/i.test(id));
}

// Sem id do GSB, o nº gravado não deve casar com card nenhum: formato inválido (texto/data) ou
// `vinculoAlerta` (pedido, ambíguo…) — evita mostrar a solicitação errada (ex.: uma antiga de mesmo nº).
function vinculoBloqueado(linha) {
  if (!linha || idBase(linha.id_solicitacao_compra_gsb)) return false;
  const a = linha.vinculoAlerta;
  if (a && TIPOS_BLOQUEIAM_CARD.includes(a.tipo)) return true;
  return !validarNumeroSolicitacaoGsb(linha.numero_solicitacao_gsb).ok;
}

// Cards do Histórico que pertencem à solicitação GSB vinculada: id base; sem id, nº da SOLICITAÇÃO + filial
// (nunca nº de pedido nem de cotação). Nunca devolve card de outra filial quando as duas são conhecidas.
function cardsDoVinculo(cards, linha) {
  if (!linha || !temVinculo(linha)) return [];
  if (vinculoBloqueado(linha)) return [];
  const filial = filialDoApp(linha);
  const id = idBase(linha.id_solicitacao_compra_gsb);
  const nf = id ? null : chaveNumeroFilial(linha.numero_solicitacao_gsb, filial);
  if (!id && !nf) return [];
  return (Array.isArray(cards) ? cards : []).filter((c) => {
    if (!cardDeSolicitacao(c)) return false;
    const fc = texto(c.filialSigla).toUpperCase();
    if (filial && fc && fc !== filial) return false;
    if (id) return idBase(c.idSolicitacaoCompra) === id;
    return chaveNumeroFilial(c.numeroSolicitacao, c.filialSigla) === nf;
  });
}

// % entregue (0–100, inteiro) dos itens com quantidade pedida; sem dado → null
function percentualEntrega(itens) {
  let pedida = 0, entregue = 0, tem = false;
  (itens || []).forEach((it) => {
    const p = numero(it.pedidoQuantidadePedida ?? (it.idPedidoCompra ? it.quantidade : null));
    if (!(p > 0)) return;
    tem = true;
    pedida += p;
    entregue += Math.min(p, Math.max(0, numero(it.pedidoQuantidadeEntregue ?? it.quantidadeEntregue) || 0));
  });
  return tem ? Math.round((entregue / pedida) * 100) : null;
}

function somaValores(itens) {
  let soma = 0, tem = false;
  (itens || []).forEach((it) => {
    const v = numero(it.valorTotal ?? it.valorProduto);
    if (v == null) return;
    tem = true;
    soma += v;
  });
  return tem ? Math.round(soma * 100) / 100 : null;
}

function itemCompacto(it, numeroPedido) {
  return {
    produto: ouNull(it.produto),
    quantidade: ouNull(it.quantidade),
    unidade: ouNull(it.unidade),
    numeroPedido: numeroPedido == null ? null : numeroPedido,
    quantidadePedida: ouNull(it.pedidoQuantidadePedida),
    quantidadeEntregue: ouNull(it.pedidoQuantidadeEntregue ?? it.quantidadeEntregue),
    valorUnitario: numero(it.valorUnitario),
    valorTotal: numero(it.valorTotal ?? it.valorProduto),
  };
}

function notasDoCard(c) {
  const lista = Array.isArray(c && c.notasPedido) ? c.notasPedido : [];
  return lista.map((n) => ({ numero: ouNull(n && n.numero), data: ouNull(n && n.data) }));
}

// Data "ordenável" (dia) de um texto: "YYYY-MM-DD…", "DD/MM/YYYY" ou "DDMMYYYY"; senão null.
function chaveData(d) {
  const s = texto(d);
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}${m[2]}${m[3]}`;
  m = s.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  if (m) return `${m[3]}${m[2]}${m[1]}`;
  m = s.match(/^(\d{2})(\d{2})(\d{4})$/);
  return m ? `${m[3]}${m[2]}${m[1]}` : null;
}
function maisAntiga(datas) {
  const ok = datas.filter((d) => chaveData(d));
  ok.sort((a, b) => chaveData(a).localeCompare(chaveData(b)));
  return ok[0] || null;
}

function linhaDoTempo(grupo, datas, temNota) {
  const passos = PASSOS.filter((p) => p.chave !== "nf" || temNota);
  const atualChave = PASSO_ATUAL[grupo] || "solicitacao";
  const iAtual = passos.findIndex((p) => p.chave === atualChave);
  const concluido = grupo === "pedido_aprovado_concluido";
  return passos.map((p, i) => ({
    chave: p.chave,
    rotulo: p.rotulo,
    data: datas[p.chave] || null,
    feito: i < iAtual || (concluido && i === iAtual),
    atual: i === iAtual,
  }));
}

// Junta os cards de uma solicitação GSB ("123", "123-p1", "123-p2"…) num único resumo.
function resumirCards(cards) {
  const lista = (Array.isArray(cards) ? cards : []).filter(Boolean);
  if (!lista.length) return null;
  const primeiro = lista[0];
  const comCotacao = lista.find((c) => texto(c.numeroCotacao)) || null;
  const grupo = etapaMaisAdiantada(lista.map((c) => c.grupo));

  const pedidos = lista.filter((c) => texto(c.numeroPedido)).map((c) => ({
    numeroPedido: c.numeroPedido,
    dataPedido: ouNull(c.dataPedido),
    fornecedorPedido: ouNull(c.fornecedorPedido),
    destinosPedido: ouNull(c.destinosPedido),
    grupo: c.grupo || null,
    rotuloEtapa: NOMES_ETAPA[c.grupo] || null,
    valorTotal: somaValores(c.itens),
    percentualEntrega: percentualEntrega(c.itens),
    pagamentoPago: c.pagamentoPago == null ? null : !!c.pagamentoPago,
    pagamentoValorAberto: numero(c.pagamentoValorAberto),
    notas: notasDoCard(c),
  }));
  pedidos.sort((a, b) => (chaveData(a.dataPedido) || "").localeCompare(chaveData(b.dataPedido) || "")
    || texto(a.numeroPedido).localeCompare(texto(b.numeroPedido), "pt-BR", { numeric: true }));

  const itensPedido = [];
  const itens = [];
  lista.forEach((c) => (c.itens || []).forEach((it) => {
    itens.push(itemCompacto(it, texto(c.numeroPedido) ? c.numeroPedido : null));
    if (texto(c.numeroPedido)) itensPedido.push(it);
  }));

  const notas = pedidos.flatMap((p) => p.notas);
  const valores = pedidos.map((p) => p.valorTotal).filter((v) => v != null);
  const datas = {
    solicitacao: ouNull(primeiro.dataSolicitacao),
    cotacao: comCotacao ? ouNull(comCotacao.dataCotacao) : null,
    pedido: maisAntiga(pedidos.map((p) => p.dataPedido)),
    nf: maisAntiga(notas.map((n) => n.data)),
  };
  const comPagamento = pedidos.filter((p) => p.pagamentoPago != null);
  const abertos = pedidos.map((p) => p.pagamentoValorAberto).filter((v) => v != null);

  return {
    idSolicitacaoCompra: idBase(primeiro.idSolicitacaoCompra),
    numeroSolicitacao: primeiro.numeroSolicitacao ?? null,
    dataSolicitacao: datas.solicitacao,
    solicitante: ouNull(primeiro.solicitante),
    filialSigla: ouNull(primeiro.filialSigla),
    grupo,
    rotuloEtapa: NOMES_ETAPA[grupo] || null,
    numeroCotacao: comCotacao ? comCotacao.numeroCotacao : null,
    dataCotacao: datas.cotacao,
    fornecedorCotacao: comCotacao ? ouNull(comCotacao.fornecedorCotacao) : null,
    pedidos,
    itens,
    valorTotal: valores.length ? Math.round(valores.reduce((s, v) => s + v, 0) * 100) / 100 : null,
    percentualEntrega: percentualEntrega(itensPedido),
    pagamentoPago: comPagamento.length ? comPagamento.every((p) => p.pagamentoPago) : null,
    pagamentoValorAberto: abertos.length ? Math.round(abertos.reduce((s, v) => s + v, 0) * 100) / 100 : null,
    linhaDoTempo: linhaDoTempo(grupo, datas, notas.length > 0),
  };
}

// { resumos: { idApp: resumo }, faltando: [linhas sem card] } — só linhas com vínculo.
function resumosParaApp(cards, linhasApp) {
  const resumos = {};
  const faltando = [];
  (Array.isArray(linhasApp) ? linhasApp : []).forEach((l) => {
    if (!l || !temVinculo(l)) return;
    const r = resumirCards(cardsDoVinculo(cards, l));
    if (r) resumos[texto(l.id)] = r;
    else faltando.push(l);
  });
  return { resumos, faltando };
}

const CAMPOS_FINANCEIROS = ["valorTotal", "valorUnitario", "pagamentoPago", "pagamentoValorAberto"];
function semFinanceiro(o) {
  const copia = { ...o };
  CAMPOS_FINANCEIROS.forEach((k) => delete copia[k]);
  return copia;
}
// Cópia sem valores nem pagamento para quem não é admin nem tem acesso financeiro.
function removerDadosFinanceirosDoResumo(resumo, podeVerFinanceiro) {
  if (!resumo || podeVerFinanceiro) return resumo;
  const out = semFinanceiro(resumo);
  if (Array.isArray(resumo.pedidos)) out.pedidos = resumo.pedidos.map(semFinanceiro);
  if (Array.isArray(resumo.itens)) out.itens = resumo.itens.map(semFinanceiro);
  return out;
}

// ── fallback para vínculos fora dos 90 dias do cache ──
function isoDoDia(n) {
  return new Date(n * 86400000).toISOString().slice(0, 10);
}
function diaDoIso(iso) {
  const m = texto(iso).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? Math.round(Date.UTC(+m[1], +m[2] - 1, +m[3]) / 86400000) : null;
}

// Uma janela só (intervalo que cobre ref−30…ref+120 de cada linha, até hoje, no máx. ~18 meses).
// Linhas cuja janela já está dentro dos 90 dias do cache não pedem busca (o cache já cobre).
// → { inicio, fim, linhas } (ISO) ou null.
function janelaFallback(linhas, hojeIso) {
  const hoje = diaDoIso(hojeIso);
  if (hoje == null) return null;
  const inicioCache = hoje - CACHE_DIAS;
  const alvos = [];
  (Array.isArray(linhas) ? linhas : []).forEach((l) => {
    const ref = dataReferenciaApp(l);
    if (ref == null) return;
    const ini = ref - FALLBACK_DIAS_ANTES;
    if (ini >= inicioCache) return;
    alvos.push({ l, ini, fim: Math.min(hoje, ref + FALLBACK_DIAS_DEPOIS) });
  });
  if (!alvos.length) return null;
  const fim = Math.max(...alvos.map((a) => a.fim));
  const inicio = Math.max(Math.min(...alvos.map((a) => a.ini)), fim - FALLBACK_MAX_DIAS);
  const dentro = alvos.filter((a) => a.fim >= inicio).map((a) => a.l);
  return { inicio: isoDoDia(inicio), fim: isoDoDia(fim), linhas: dentro };
}

// Orquestra a resposta (sem rede: `buscarJanela(inicioIso, fimIso)` é injetada).
// cacheCarregado=false → nada vem do fallback; quem não achou fica em `pendentes` e carregando:true.
// `linha.vinculoAlerta` (opcional) sai em `alertas[idApp]`; vínculo bloqueado (pedido/ambíguo/texto/data/excluída, sem id)
// não casa com card, não pede fallback e fica em `naoEncontrados` (clientes antigos seguem funcionando).
// `alertasPorApp` (opcional, { idApp: alerta }) tem o mesmo efeito de `linha.vinculoAlerta`;
// `duplicidadesPorApp` (opcional, { idApp: { ids, mensagem } }) sai como `duplicidades` (só as das linhas visíveis).
async function montarHistoricoVinculos({ linhasApp, cards, cacheCarregado, buscarJanela, hojeIso, podeVerFinanceiro,
  alertasPorApp, duplicidadesPorApp }) {
  const alertasExtra = alertasPorApp && typeof alertasPorApp === "object" ? alertasPorApp : {};
  const vinculadas = (Array.isArray(linhasApp) ? linhasApp : []).filter(temVinculo).map((l) => {
    const a = alertasExtra[texto(l.id)];
    return a && a.tipo && !l.vinculoAlerta ? { ...l, vinculoAlerta: a } : l;
  });
  const bloqueadas = vinculadas.filter(vinculoBloqueado);
  const { resumos, faltando } = resumosParaApp(cacheCarregado ? cards : [], vinculadas.filter((l) => !vinculoBloqueado(l)));
  const pendentes = [];
  let restantes = faltando;
  if (!cacheCarregado) {
    restantes.forEach((l) => pendentes.push(texto(l.id)));
    restantes = [];
  } else if (restantes.length && typeof buscarJanela === "function") {
    const jan = janelaFallback(restantes, hojeIso);
    if (jan) {
      try {
        const extra = await buscarJanela(jan.inicio, jan.fim);
        const r2 = resumosParaApp(extra, jan.linhas);
        Object.assign(resumos, r2.resumos);
        const achados = new Set(Object.keys(r2.resumos));
        restantes = restantes.filter((l) => !achados.has(texto(l.id)));
      } catch (e) { /* fallback indisponível: ficam como não encontrados */ }
    }
  }
  const out = {};
  Object.keys(resumos).forEach((k) => { out[k] = removerDadosFinanceirosDoResumo(resumos[k], podeVerFinanceiro); });
  const alertas = {};
  vinculadas.forEach((l) => {
    const a = l.vinculoAlerta;
    if (!a || !a.tipo) return;
    if (out[texto(l.id)] && a.tipo === "nao_encontrado") return;   // achou o card: não é "não encontrado"
    alertas[texto(l.id)] = a;
  });
  const duplicidades = {};
  if (duplicidadesPorApp && typeof duplicidadesPorApp === "object") {
    vinculadas.forEach((l) => {
      const d = duplicidadesPorApp[texto(l.id)];
      if (d && Array.isArray(d.ids) && d.ids.length) duplicidades[texto(l.id)] = d;
    });
  }
  return {
    resumos: out,
    carregando: pendentes.length > 0,
    pendentes,
    naoEncontrados: [...restantes, ...bloqueadas].map((l) => texto(l.id)),
    alertas,
    duplicidades,
  };
}

// "101,102, 101" → ["101","102"]; inválido/vazio/excesso → null
function lerIdsApp(valor, validar) {
  const partes = texto(Array.isArray(valor) ? valor.join(",") : valor).split(",").map((s) => s.trim()).filter(Boolean);
  if (!partes.length) return null;
  const ids = [];
  for (const p of partes) {
    const v = validar(p);
    if (!v) return null;
    if (!ids.includes(v)) ids.push(v);
  }
  return ids.length <= MAX_IDS ? ids : null;
}

// Chave do cache de resposta (60 s): ids ordenados + escopo + filial + financeiro + versão do HIST_CACHE.
function chaveCacheVinculos({ ids, userId, somenteMeus, filial, podeVerFinanceiro, versao }) {
  return [
    [...ids].sort().join(","),
    somenteMeus ? `u:${userId}` : "todas",
    texto(filial).toUpperCase(),
    podeVerFinanceiro ? "fin" : "sem-fin",
    versao || "",
  ].join("|");
}

// Notas fiscais de compra por pedido (via itens da nota). Só usa campos que existirem na linha.
function notasPorPedido(notasComprasItens, pedidoItemParaPedido) {
  const porPedido = new Map();
  const vistas = new Set();
  (Array.isArray(notasComprasItens) ? notasComprasItens : []).forEach((ni) => {
    if (!ni || !ni.idPedidoCompraItem) return;
    const idPed = pedidoItemParaPedido.get(String(ni.idPedidoCompraItem));
    if (!idPed) return;
    const idNota = texto(ni.idNotaCompra);
    const chave = `${idPed}|${idNota || JSON.stringify([ni.numeroNota, ni.numeroNotaFiscal])}`;
    if (vistas.has(chave)) return;
    vistas.add(chave);
    const nota = {
      numero: ouNull(ni.numeroNota ?? ni.numeroNotaFiscal ?? ni.numeroNF ?? null),
      data: ouNull(ni.dataNota ?? ni.dataEmissao ?? ni.dataEntrada ?? ni._ref_data ?? null),
    };
    const k = String(idPed);
    (porPedido.get(k) || porPedido.set(k, []).get(k)).push(nota);
  });
  return porPedido;
}

// ── Filtro dos itens de solicitação no Histórico (usado por buscarHistorico no index.js) ──
// Entra: status "Aprovado…", status com "aguardando", status "Pendente" (= aguardando aprovação) ou
// item que já tem cotação/pedido. Outros status (ex.: reprovado/cancelado) sem cotação nem pedido ficam fora.
function statusMin(v) {
  if (v == null) return "";
  try { return String(v).trim().toLowerCase(); } catch { return ""; }
}
function statusAprovado(status) { return statusMin(status).startsWith("aprovad"); }
function statusAguardaAprovacao(status) {
  const st = statusMin(status);
  return st.includes("aguardando") || st.startsWith("pendente");
}
function itemEntraNoHistorico(status, temCotacaoOuPedido) {
  return statusAprovado(status) || statusAguardaAprovacao(status) || !!temCotacaoOuPedido;
}
// Sem cotação nem pedido: todos aprovados → "aprovada_sem_cotacao"; senão (pendente/aguardando) → "aberto".
function grupoSemCotacaoNemPedido(itens) {
  return (itens || []).every((it) => statusAprovado(it && it.status)) ? "aprovada_sem_cotacao" : "aberto";
}

module.exports = {
  statusAprovado, statusAguardaAprovacao, itemEntraNoHistorico, grupoSemCotacaoNemPedido,
  GRUPOS, NOMES_ETAPA, PASSOS, MAX_IDS, FALLBACK_DIAS_ANTES, FALLBACK_DIAS_DEPOIS, FALLBACK_MAX_DIAS,
  numero, cardsDoVinculo, vinculoBloqueado, percentualEntrega, somaValores, resumirCards, resumosParaApp, linhaDoTempo,
  removerDadosFinanceirosDoResumo, janelaFallback, montarHistoricoVinculos, lerIdsApp, chaveCacheVinculos,
  notasPorPedido,
};
