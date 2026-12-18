// ── VÍNCULO: pedido do app (solicitacoescompras) ↔ solicitação do GSB (Histórico) ──
// O app não cria nada no GSB: alguém lança à mão e o app só guarda o nº/id da solicitação GSB.
// Este módulo propõe candidatas (produto parecido + quantidade exata + data próxima + mesma filial)
// e marca os cards do Histórico que já estão ligados a um pedido do app.
// Módulo puro (sem rede, sem index.js). Ids sempre comparados como TEXTO (tipo das colunas é desconhecido).

const { diaDoTexto } = require("./duplicatas");

const JANELA_DIAS_ANTES = 2;    // GSB até 2 dias ANTES da data do app
const JANELA_DIAS_DEPOIS = 10;  // GSB até 10 dias DEPOIS da data do app
const LIMIAR_ITEM = 0.5;        // similaridade mínima de produto para parear um item
const COBERTURA_MIN = 0.5;      // itens do app pareados ÷ itens do app
const MAX_CANDIDATAS = 3;
const FILIAIS = ["HGO", "HBA"];
const TABELA_DESCARTES = "vinculo_gsb_descartes";
const FUSO = "America/Sao_Paulo";

const STOPWORDS = new Set(["de", "da", "do", "das", "dos", "para", "com", "c", "e", "a", "o", "em", "un", "und", "unid"]);

function texto(v) {
  if (v == null) return "";
  return String(v).trim();
}

// minúsculas, sem acento, pontuação → espaço, sem stopwords curtas. Números ficam ("1/2", "20 l", "2.5").
function normalizarTexto(s) {
  if (s == null) return "";
  const base = String(s)
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/(\d),(\d)/g, "$1.$2")          // 2,5 → 2.5 (decimal)
    .replace(/[^a-z0-9/.]+/g, " ");
  return base
    .split(" ")
    .map((t) => t.replace(/^[/.]+|[/.]+$/g, ""))  // ponto/barra só valem no meio (1/2, 2.5)
    .filter((t) => t && !STOPWORDS.has(t))
    .join(" ");
}

function bigramas(s) {
  const m = new Map();
  for (let i = 0; i < s.length - 1; i++) {
    const b = s.slice(i, i + 2);
    m.set(b, (m.get(b) || 0) + 1);
  }
  return m;
}

function dice(a, b) {
  if (a.length < 2 || b.length < 2) return 0;
  const ba = bigramas(a), bb = bigramas(b);
  let inter = 0, ta = 0, tb = 0;
  ba.forEach((n, k) => { ta += n; inter += Math.min(n, bb.get(k) || 0); });
  bb.forEach((n) => { tb += n; });
  return (2 * inter) / (ta + tb);
}

// ∈ [0,1]: o MAIOR entre Jaccard de tokens, contenção de tokens × 0,9 e Dice de bigramas.
function similaridade(a, b) {
  const na = normalizarTexto(a), nb = normalizarTexto(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  const ta = new Set(na.split(" ")), tb = new Set(nb.split(" "));
  let inter = 0;
  ta.forEach((t) => { if (tb.has(t)) inter++; });
  const jac = inter / (ta.size + tb.size - inter);
  const contencao = (inter / Math.min(ta.size, tb.size)) * 0.9;
  return Math.min(1, Math.max(jac, contencao, dice(na, nb)));
}

function numeroQtd(q) {
  if (q == null || String(q).trim() === "") return NaN;
  return Number(String(q).trim().replace(",", "."));
}

// quantidade EXATA (sem tolerância percentual); "3,0" = 3; inválida → false
function quantidadeIgual(a, b) {
  const x = numeroQtd(a), y = numeroQtd(b);
  return Number.isFinite(x) && Number.isFinite(y) && Math.abs(x - y) < 1e-9;
}

// "123-p456" → "123"; "123" → "123"
function idBase(idSolicitacaoCompra) {
  return texto(idSolicitacaoCompra).replace(/-p.*$/, "");
}

// Nº da solicitação GSB como texto comparável: trim; se for só dígitos, sem zeros à esquerda
// ("049489" → "49489", "00" → "0"). Não numérico fica só com trim. Não usar em ids.
function normalizarNumeroSolicitacao(v) {
  const s = texto(v);
  if (!/^\d+$/.test(s)) return s;
  return s.replace(/^0+/, "") || "0";
}

// Número GSB digitado no app → só dígitos, sem zeros à esquerda; "" se inválido.
// Aceita só dígitos ("049489" → "49489") ou texto com exatamente UM grupo de dígitos
// ("PEDIDO 43317" → "43317"). Sem dígitos, vazio ou 2+ grupos ("43303 E 43304") → "".
function extrairNumeroGsb(valor) {
  const grupos = texto(valor).match(/\d+/g);
  if (!grupos || grupos.length !== 1) return "";
  return grupos[0].replace(/^0+/, "") || "0";
}

// Solicitações HGO/HBA com nº ≥ 43.500 só existem de 2025 em diante; nenhum pedido chega a 43.500.
const LIMIAR_SOLICITACAO = 43500;
const TIPO_DIAS_ANTES = 60;
const TIPO_DIAS_DEPOIS = 180;

function diaRefDe(dataRef) {
  if (typeof dataRef === "number") return Number.isFinite(dataRef) ? dataRef : null;
  return diaApp(dataRef);
}

// O número informado é de solicitação ou de pedido do GSB? → "solicitacao" | "pedido" | null.
// ≥ LIMIAR_SOLICITACAO → solicitação. Abaixo: procura nos cards (mesma filial) solicitação com
// numeroSolicitacao igual e card com numeroPedido igual, com data em dataRef−60…dataRef+180 dias
// (sem dataRef: basta existir); os dois → o de data mais próxima. Nenhum → "pedido".
function identificarTipoNumeroGsb(numero, cards, { filialSigla, dataRef } = {}) {
  const n = extrairNumeroGsb(numero);
  if (!n) return null;
  if (Number(n) >= LIMIAR_SOLICITACAO) return "solicitacao";
  const filial = texto(filialSigla).toUpperCase();
  const ref = diaRefDe(dataRef);
  // menor distância (em dias) até ref entre os cards próximos; Infinity = nenhum
  const melhor = { solicitacao: Infinity, pedido: Infinity };
  const considerar = (tipo, data) => {
    if (ref == null) { melhor[tipo] = Math.min(melhor[tipo], 0); return; }
    const d = diaDoTexto(data);
    if (d == null) return;
    const dias = d - ref;
    if (dias < -TIPO_DIAS_ANTES || dias > TIPO_DIAS_DEPOIS) return;
    melhor[tipo] = Math.min(melhor[tipo], Math.abs(dias));
  };
  (Array.isArray(cards) ? cards : []).forEach((c) => {
    if (!c) return;
    const fc = texto(c.filialSigla).toUpperCase();
    if (filial && fc && fc !== filial) return;
    const id = texto(c.idSolicitacaoCompra);
    const deSolicitacao = !c.avulso && id && !/^(pedido|cotacao)-/i.test(id);
    if (deSolicitacao && normalizarNumeroSolicitacao(c.numeroSolicitacao) === n) considerar("solicitacao", c.dataSolicitacao);
    if (normalizarNumeroSolicitacao(c.numeroPedido) === n) considerar("pedido", c.dataPedido);
  });
  if (melhor.solicitacao === Infinity) return "pedido";
  if (melhor.pedido === Infinity) return "solicitacao";
  return melhor.solicitacao < melhor.pedido ? "solicitacao" : "pedido";
}

function chaveNumeroFilial(numero, filial) {
  const n = normalizarNumeroSolicitacao(numero), f = texto(filial).toUpperCase();
  if (!n || !f) return null;
  return `${n}\u0000${f}`;
}

// Chave do vínculo: prefere o id base do GSB; sem id, número + filial.
function chaveVinculoGsb({ idSolicitacaoCompra, numeroSolicitacao, filialSigla } = {}) {
  const id = idBase(idSolicitacaoCompra);
  if (id) return `id:${id}`;
  const nf = chaveNumeroFilial(numeroSolicitacao, filialSigla);
  return nf ? `nf:${nf}` : null;
}

// Filial do pedido do app: filial_sigla; registros antigos → procura a sigla no filial_nome.
function filialDoApp(linha) {
  const s = texto(linha && linha.filial_sigla).toUpperCase();
  if (s) return s;
  const nome = texto(linha && linha.filial_nome).toUpperCase();
  const achadas = FILIAIS.filter((f) => nome.includes(f));
  return achadas.length === 1 ? achadas[0] : "";
}

function diaCivilSP(dt) {
  const partes = new Intl.DateTimeFormat("en-CA", { timeZone: FUSO, year: "numeric", month: "2-digit", day: "2-digit" }).format(dt);
  return diaDoTexto(partes);
}

// Dia civil (America/Sao_Paulo) de um texto de data. Timestamp com fuso (Z/±hh:mm) é convertido;
// data pura ("YYYY-MM-DD", "DD/MM/YYYY") fica como está.
function diaApp(v) {
  const s = texto(v);
  if (!s) return null;
  if (/T\d{2}:\d{2}.*(Z|[+-]\d{2}:?\d{2})$/i.test(s) || /\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}(:?\d{2})?)$/i.test(s)) {
    const dt = new Date(s);
    if (!isNaN(dt.getTime())) return diaCivilSP(dt);
  }
  return diaDoTexto(s);
}

function dataReferenciaApp(app) {
  return diaApp(app && app.data_solicitacao) ?? diaApp(app && app.criado_em);
}

function numeroOrdenavel(v) {
  const n = Number(texto(v));
  return Number.isFinite(n) ? n : -Infinity;
}

// Cards do Histórico → solicitações GSB (uma por id base, itens juntos).
// Ignora avulsos, pedido-…, cotacao-… e cards sem numeroSolicitacao.
function agruparCardsGsb(cards) {
  const mapa = new Map();
  (Array.isArray(cards) ? cards : []).forEach((c) => {
    if (!c || c.avulso) return;
    const id = texto(c.idSolicitacaoCompra);
    if (!id || /^(pedido|cotacao)-/i.test(id)) return;
    if (!texto(c.numeroSolicitacao)) return;
    const base = idBase(id);
    let g = mapa.get(base);
    if (!g) {
      g = {
        idSolicitacaoCompra: base,
        numeroSolicitacao: c.numeroSolicitacao,
        dataSolicitacao: c.dataSolicitacao || null,
        solicitante: c.solicitante || null,
        filialSigla: texto(c.filialSigla).toUpperCase() || null,
        itens: [],
      };
      mapa.set(base, g);
    }
    (Array.isArray(c.itens) ? c.itens : []).forEach((it) => g.itens.push(it));
  });
  return [...mapa.values()];
}

// Pareamento guloso 1-para-1: pares (qtd exata e similaridade ≥ limiar) por similaridade desc.
function parearItens(itensApp, itensGsb) {
  const pares = [];
  itensApp.forEach((a, i) => {
    itensGsb.forEach((g, j) => {
      if (!quantidadeIgual(a.quantidade, g.quantidade)) return;
      const sim = similaridade(a.descricao_produto, g.produto);
      if (sim >= LIMIAR_ITEM) pares.push({ i, j, sim });
    });
  });
  pares.sort((x, y) => y.sim - x.sim || x.i - y.i || x.j - y.j);
  const usadosA = new Set(), usadosG = new Set(), escolhidos = [];
  pares.forEach((p) => {
    if (usadosA.has(p.i) || usadosG.has(p.j)) return;
    usadosA.add(p.i); usadosG.add(p.j);
    escolhidos.push(p);
  });
  escolhidos.sort((x, y) => x.i - y.i);
  return escolhidos.map((p) => ({
    produtoApp: itensApp[p.i].descricao_produto || "",
    produtoGsb: itensGsb[p.j].produto || "",
    quantidade: itensApp[p.i].quantidade,
    unidade: itensApp[p.i].unidade || itensGsb[p.j].unidade || "",
    similaridade: Math.round(p.sim * 100) / 100,
  }));
}

function comoSet(v) {
  if (v instanceof Set) return new Set([...v].map(texto));
  return new Set((Array.isArray(v) ? v : []).map(texto));
}

// `ligadosIds`: ids base (Set/array) ou o objeto de ligadosDoApp({ ids, numerosFilial }).
function estaLigado(g, ligados) {
  if (!ligados) return false;
  if (ligados instanceof Set || Array.isArray(ligados)) return comoSet(ligados).has(g.idSolicitacaoCompra);
  if (ligados.ids && comoSet(ligados.ids).has(g.idSolicitacaoCompra)) return true;
  const nf = chaveNumeroFilial(g.numeroSolicitacao, g.filialSigla);
  return !!(nf && ligados.numerosFilial && comoSet(ligados.numerosFilial).has(nf));
}

// Candidatas do GSB para um pedido do app (até 3, a melhor primeiro).
// `cardsGsb`: cards do Histórico (crus; são agrupados aqui) ou já agrupados.
function candidatasParaApp(app, cardsGsb, { ligadosIds, descartadosIds } = {}) {
  const filial = filialDoApp(app);
  if (!filial) return [];
  const diaRef = dataReferenciaApp(app);
  if (diaRef == null) return [];
  const itensApp = (Array.isArray(app && app.itens) ? app.itens : []).filter((it) => it && texto(it.descricao_produto));
  if (!itensApp.length) return [];
  const descartados = comoSet(descartadosIds);

  const out = [];
  agruparCardsGsb(cardsGsb).forEach((g) => {
    if (!g.filialSigla || g.filialSigla !== filial) return;
    if (descartados.has(g.idSolicitacaoCompra)) return;
    if (estaLigado(g, ligadosIds)) return;
    const diaGsb = diaDoTexto(g.dataSolicitacao);
    if (diaGsb == null) return;
    const dias = Math.round(diaGsb - diaRef);
    if (dias < -JANELA_DIAS_ANTES || dias > JANELA_DIAS_DEPOIS) return;
    const itens = parearItens(itensApp, g.itens);
    if (!itens.length) return;
    const cobertura = itens.length / itensApp.length;
    if (cobertura < COBERTURA_MIN) return;
    const mediaSim = itens.reduce((s, it) => s + it.similaridade, 0) / itens.length;
    out.push({
      idSolicitacaoCompra: g.idSolicitacaoCompra,
      numeroSolicitacao: g.numeroSolicitacao,
      dataSolicitacao: g.dataSolicitacao,
      solicitante: g.solicitante,
      filialSigla: g.filialSigla,
      pontuacao: Math.round(100 * (0.7 * cobertura + 0.3 * mediaSim)),
      diasDiferenca: dias,
      cobertura: Math.round(cobertura * 100) / 100,
      itens,
      totalItensGsb: g.itens.length,
    });
  });
  out.sort((a, b) => b.pontuacao - a.pontuacao
    || Math.abs(a.diasDiferenca) - Math.abs(b.diasDiferenca)
    || numeroOrdenavel(b.numeroSolicitacao) - numeroOrdenavel(a.numeroSolicitacao));
  return out.slice(0, MAX_CANDIDATAS);
}

function temVinculo(linha) {
  return !!(texto(linha && linha.id_solicitacao_compra_gsb) || texto(linha && linha.numero_solicitacao_gsb));
}

// Vínculos já gravados no app → o que excluir das candidatas.
// `filialPorLinha` (opcional): função linha → sigla (padrão: filialDoApp).
function ligadosDoApp(linhasApp, filialPorLinha) {
  const fil = typeof filialPorLinha === "function" ? filialPorLinha : filialDoApp;
  const ids = new Set(), numerosFilial = new Set();
  (Array.isArray(linhasApp) ? linhasApp : []).forEach((l) => {
    const id = idBase(l && l.id_solicitacao_compra_gsb);
    if (id) { ids.add(id); return; }
    const nf = chaveNumeroFilial(l && l.numero_solicitacao_gsb, fil(l));
    if (nf) numerosFilial.add(nf);
  });
  return { ids, numerosFilial };
}

// Índice para marcar os cards do Histórico: por id base e por número+filial (vínculo digitado à mão).
function vinculosParaHistorico(linhasApp) {
  const porId = new Map(), porNumeroFilial = new Map();
  (Array.isArray(linhasApp) ? linhasApp : []).forEach((l) => {
    if (!l || !temVinculo(l)) return;
    const info = {
      idApp: texto(l.id),
      numeroApp: l.id,
      statusApp: l.status || null,
      solicitanteApp: l.solicitante_nome || null,
    };
    const id = idBase(l.id_solicitacao_compra_gsb);
    if (id) { if (!porId.has(id)) porId.set(id, info); return; }
    const nf = chaveNumeroFilial(l.numero_solicitacao_gsb, filialDoApp(l));
    if (nf && !porNumeroFilial.has(nf)) porNumeroFilial.set(nf, info);
  });
  return { porId, porNumeroFilial };
}

function vinculoDoCard(c, indice) {
  if (!c || !indice) return null;
  const id = texto(c.idSolicitacaoCompra);
  if (!id || /^(pedido|cotacao)-/i.test(id)) return null;
  const porId = indice.porId && indice.porId.get(idBase(id));
  if (porId) return porId;
  const nf = chaveNumeroFilial(c.numeroSolicitacao, c.filialSigla);
  return (nf && indice.porNumeroFilial && indice.porNumeroFilial.get(nf)) || null;
}

// Nova lista; cards ligados ganham `vinculoApp`. Não muta a entrada nem toca em `grupo`.
function aplicarVinculosApp(cards, indice) {
  const lista = Array.isArray(cards) ? cards : [];
  if (!indice || (!(indice.porId && indice.porId.size) && !(indice.porNumeroFilial && indice.porNumeroFilial.size))) return lista.slice();
  return lista.map((c) => {
    const v = vinculoDoCard(c, indice);
    if (!v) return c;
    return { ...c, vinculoApp: { idApp: v.idApp, numeroApp: v.numeroApp, solicitanteApp: v.solicitanteApp } };
  });
}

// Descobre a qual pedido do app um card GSB (id base + nº + filial) já está ligado (ou null).
function pedidoLigadoAoGsb(linhasApp, gsb) {
  return vinculoDoCard(gsb, vinculosParaHistorico(linhasApp));
}

function validarIdApp(v) {
  const s = texto(v);
  return /^[A-Za-z0-9-]{1,64}$/.test(s) ? s : null;
}

function validarIdGsb(v) {
  const s = idBase(v);
  return /^[A-Za-z0-9]{1,40}$/.test(s) ? s : null;
}

module.exports = {
  JANELA_DIAS_ANTES, JANELA_DIAS_DEPOIS, LIMIAR_ITEM, COBERTURA_MIN, MAX_CANDIDATAS, TABELA_DESCARTES, STOPWORDS,
  LIMIAR_SOLICITACAO, extrairNumeroGsb, identificarTipoNumeroGsb,
  normalizarTexto, similaridade, quantidadeIgual, idBase, chaveVinculoGsb, chaveNumeroFilial, normalizarNumeroSolicitacao, filialDoApp,
  diaApp, dataReferenciaApp, agruparCardsGsb, parearItens, candidatasParaApp, temVinculo, ligadosDoApp,
  vinculosParaHistorico, aplicarVinculosApp, pedidoLigadoAoGsb, validarIdApp, validarIdGsb,
};
