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
        idSolicitante: texto(c.idSolicitante) || null,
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

// ── SOLICITANTE: mesmo id do funcionário GSB ou nome parecido ──
const PREPOSICOES_NOME = new Set(["de", "da", "do", "das", "dos", "e"]);
function tokensNome(s) {
  const t = texto(s);
  if (!t || /^func\.\s*\d+$/i.test(t)) return [];   // "Func. 123" = funcionário sem nome no cadastro
  return t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ")
    .split(" ").filter((x) => x && !PREPOSICOES_NOME.has(x));
}

// ∈ [0,1] ou null (um dos lados sem nome/id → neutro). 1 = mesmo id GSB, mesmo nome, primeiro+último
// nome iguais ou um nome (2+ partes) contido no outro.
function similaridadeSolicitante(app, gsb) {
  const idGsb = texto(gsb && gsb.idSolicitante);
  if (idGsb && [app && app.id_solicitante, app && app.id_funcionario_gsb].some((x) => texto(x) && texto(x) === idGsb)) return 1;
  const ta = tokensNome(app && app.solicitante_nome), tb = tokensNome(gsb && gsb.solicitante);
  if (!ta.length || !tb.length) return null;
  const na = ta.join(" "), nb = tb.join(" ");
  if (na === nb) return 1;
  if (ta.length >= 2 && tb.length >= 2 && ta[0] === tb[0] && ta[ta.length - 1] === tb[tb.length - 1]) return 1;
  const [curto, longo] = ta.length <= tb.length ? [ta, tb] : [tb, ta];
  const setLongo = new Set(longo);
  const inter = new Set(curto.filter((t) => setLongo.has(t))).size;
  if (curto.length >= 2 && inter === new Set(curto).size) return 1;
  if (curto.length === 1 && curto[0] === longo[0]) return 0.7;   // só o primeiro nome ("Ana" × "Ana Paula Souza")
  const uniao = new Set([...ta, ...tb]).size;
  const jac = uniao ? inter / uniao : 0;
  return Math.round(Math.min(1, Math.max(jac, dice(na, nb) * 0.9)) * 100) / 100;
}

const SOLICITANTE_BATE = 0.6;      // ≥ → mesmo solicitante
const SOLICITANTE_OUTRO = 0.4;     // < → claramente outra pessoa
function bonusSolicitante(sim) {
  if (sim == null) return 0;
  if (sim >= 0.8) return 10;
  if (sim >= SOLICITANTE_BATE) return 5;
  if (sim < SOLICITANTE_OUTRO) return -25;
  return -10;
}
function solicitanteBateDe(sim) {
  return sim == null ? null : sim >= SOLICITANTE_BATE;
}

// Índice id base / nº+filial → ids do app já ligados (para anotar `jaVinculadaAosApps`).
function indiceLigacoesApp(linhasApp) {
  const porId = new Map(), porNf = new Map();
  const add = (m, k, id) => { const l = m.get(k) || m.set(k, []).get(k); if (!l.includes(id)) l.push(id); };
  (Array.isArray(linhasApp) ? linhasApp : []).forEach((l) => {
    if (!l || !temVinculo(l)) return;
    const idApp = texto(l.id);
    if (!idApp) return;
    const id = idBase(l.id_solicitacao_compra_gsb);
    if (id) add(porId, id, idApp);
    const nf = chaveNumeroFilial(l.numero_solicitacao_gsb, filialDoApp(l));
    if (nf) add(porNf, nf, idApp);
  });
  return { porId, porNf };
}
function appsLigadosA(g, indice, idAppAtual) {
  if (!indice) return [];
  const atual = texto(idAppAtual);
  const ids = [...(indice.porId.get(g.idSolicitacaoCompra) || [])];
  (indice.porNf.get(chaveNumeroFilial(g.numeroSolicitacao, g.filialSigla)) || []).forEach((x) => { if (!ids.includes(x)) ids.push(x); });
  return ids.filter((x) => x !== atual);
}

function contextoApp(app) {
  const filial = filialDoApp(app);
  const diaRef = dataReferenciaApp(app);
  const itensApp = (Array.isArray(app && app.itens) ? app.itens : []).filter((it) => it && texto(it.descricao_produto));
  if (!filial || diaRef == null || !itensApp.length) return null;
  return { filial, diaRef, itensApp };
}

function ordenarCandidatas(a, b) {
  const sa = a.similaridadeSolicitante == null ? 0.5 : a.similaridadeSolicitante;
  const sb = b.similaridadeSolicitante == null ? 0.5 : b.similaridadeSolicitante;
  return b.pontuacao - a.pontuacao
    || sb - sa
    || Math.abs(a.diasDiferenca) - Math.abs(b.diasDiferenca)
    || numeroOrdenavel(b.numeroSolicitacao) - numeroOrdenavel(a.numeroSolicitacao);
}

function pontuar(cobertura, mediaSim, simSolic, pesoCobertura = 0.7, pesoSim = 0.3) {
  const base = 100 * (pesoCobertura * cobertura + pesoSim * mediaSim);
  return Math.max(0, Math.min(100, Math.round(base + bonusSolicitante(simSolic))));
}

// Candidatas do GSB para um pedido do app (até 3, a melhor primeiro).
// `cardsGsb`: cards do Histórico (crus; são agrupados aqui) ou já agrupados.
// `ligadosIds` exclui as já ligadas; `vinculosApp` (linhas do app com vínculo) NÃO exclui: anota `jaVinculadaAosApps`.
// Solicitante (id GSB/nome) entra na pontuação: bate → bônus; claramente outra pessoa → penalidade; sem nome → neutro.
function candidatasParaApp(app, cardsGsb, { ligadosIds, descartadosIds, vinculosApp } = {}) {
  const ctx = contextoApp(app);
  if (!ctx) return [];
  const { filial, diaRef, itensApp } = ctx;
  const descartados = comoSet(descartadosIds);
  const ligacoes = vinculosApp ? indiceLigacoesApp(vinculosApp) : null;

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
    const simSolic = similaridadeSolicitante(app, g);
    const c = {
      idSolicitacaoCompra: g.idSolicitacaoCompra,
      numeroSolicitacao: g.numeroSolicitacao,
      dataSolicitacao: g.dataSolicitacao,
      solicitante: g.solicitante,
      filialSigla: g.filialSigla,
      pontuacao: pontuar(cobertura, mediaSim, simSolic),
      diasDiferenca: dias,
      cobertura: Math.round(cobertura * 100) / 100,
      itens,
      totalItensGsb: g.itens.length,
      similaridadeSolicitante: simSolic,
      solicitanteBate: solicitanteBateDe(simSolic),
    };
    if (ligacoes) c.jaVinculadaAosApps = appsLigadosA(g, ligacoes, app && app.id);
    out.push(c);
  });
  out.sort(ordenarCandidatas);
  return out.slice(0, MAX_CANDIDATAS);
}

// Pareamento 1-para-1 só pelo produto (quantidade pode diferir).
function parearItensPorProduto(itensApp, itensGsb) {
  const pares = [];
  itensApp.forEach((a, i) => {
    itensGsb.forEach((g, j) => {
      const sim = similaridade(a.descricao_produto, g && g.produto);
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
    quantidadeGsb: itensGsb[p.j].quantidade,
    quantidadeIgual: quantidadeIgual(itensApp[p.i].quantidade, itensGsb[p.j].quantidade),
    unidade: itensApp[p.i].unidade || itensGsb[p.j].unidade || "",
    similaridade: Math.round(p.sim * 100) / 100,
  }));
}

function resumoItensGsb(itens, max = 4) {
  const out = [];
  (Array.isArray(itens) ? itens : []).forEach((it) => {
    const d = texto(it && it.produto).replace(/\s+/g, " ");
    if (!d || out.length >= max) return;
    const r = d.length > 60 ? `${d.slice(0, 57)}…` : d;
    if (!out.includes(r)) out.push(r);
  });
  return out;
}

const MODAL_DIAS_ANTES = 5;
const MODAL_DIAS_DEPOIS = 15;
const MODAL_MAX_CANDIDATAS = 5;
const MODAL_PONTUACAO_PARCIAL_MAX = 60;

// Modal "Marcar como lançada" / "Ver no Histórico": mesma filial, janela −5…+15 dias, produto parecido,
// solicitante. Primeiro as de quantidade exata (cobertura ≥ 0,5); se faltar para 5, completa com produto
// parecido + (solicitante que bate ou data a até 3 dias), com pontuação menor. Não exclui as já ligadas:
// anota `jaVinculadaAosApps`. Descartadas ficam de fora.
function candidatasParaSolicitacaoModal(app, cardsGsb, opts = {}) {
  const ctx = contextoApp(app);
  if (!ctx) return [];
  const { filial, diaRef, itensApp } = ctx;
  const diasAntes = Number.isFinite(opts.diasAntes) ? opts.diasAntes : MODAL_DIAS_ANTES;
  const diasDepois = Number.isFinite(opts.diasDepois) ? opts.diasDepois : MODAL_DIAS_DEPOIS;
  const max = Number.isFinite(opts.max) ? opts.max : MODAL_MAX_CANDIDATAS;
  const descartados = comoSet(opts.descartadosIds);
  const ligacoes = indiceLigacoesApp(opts.vinculosApp);

  const exatas = [], parciais = [];
  agruparCardsGsb(cardsGsb).forEach((g) => {
    if (!g.filialSigla || g.filialSigla !== filial) return;
    if (descartados.has(g.idSolicitacaoCompra)) return;
    const diaGsb = diaDoTexto(g.dataSolicitacao);
    if (diaGsb == null) return;
    const dias = Math.round(diaGsb - diaRef);
    if (dias < -diasAntes || dias > diasDepois) return;
    const simSolic = similaridadeSolicitante(app, g);
    const base = {
      idSolicitacaoCompra: g.idSolicitacaoCompra,
      numeroSolicitacao: g.numeroSolicitacao,
      dataSolicitacao: g.dataSolicitacao,
      solicitante: g.solicitante,
      filialSigla: g.filialSigla,
      diasDiferenca: dias,
      totalItensGsb: g.itens.length,
      itensGsbResumo: resumoItensGsb(g.itens),
      similaridadeSolicitante: simSolic,
      solicitanteBate: solicitanteBateDe(simSolic),
      jaVinculadaAosApps: appsLigadosA(g, ligacoes, app && app.id),
    };
    const itens = parearItens(itensApp, g.itens);
    const cobertura = itens.length / itensApp.length;
    if (itens.length && cobertura >= COBERTURA_MIN) {
      const mediaSim = itens.reduce((s, it) => s + it.similaridade, 0) / itens.length;
      exatas.push({ ...base, tipoCorrespondencia: "quantidade_exata", pontuacao: pontuar(cobertura, mediaSim, simSolic),
        cobertura: Math.round(cobertura * 100) / 100, itens });
      return;
    }
    const porProduto = parearItensPorProduto(itensApp, g.itens);
    const cobProduto = porProduto.length / itensApp.length;
    if (!porProduto.length || cobProduto < COBERTURA_MIN) return;
    if (simSolic != null && simSolic < SOLICITANTE_OUTRO) return;   // outra pessoa e qtd diferente: não sugere
    if (!(solicitanteBateDe(simSolic) === true || Math.abs(dias) <= 3)) return;
    const mediaSim = porProduto.reduce((s, it) => s + it.similaridade, 0) / porProduto.length;
    parciais.push({ ...base, tipoCorrespondencia: "produto_parecido",
      pontuacao: Math.min(MODAL_PONTUACAO_PARCIAL_MAX, pontuar(cobProduto, mediaSim, simSolic, 0.4, 0.2)),
      cobertura: Math.round(cobertura * 100) / 100, coberturaProduto: Math.round(cobProduto * 100) / 100, itens: porProduto });
  });
  exatas.sort(ordenarCandidatas);
  parciais.sort(ordenarCandidatas);
  return [...exatas, ...parciais].slice(0, max);
}

const AUTO_PONTUACAO_MIN = 85;
const AUTO_FOLGA_MIN = 15;
const AUTO_SOLICITANTE_MIN = 0.6;
const COMPRADOR_AUTOMATICO = "Automático (GSB)";

// Auto-vínculo (e marcar "lançada") só com alta confiança e sem ambiguidade; senão null (sugestão em 1 clique).
function escolherAutoVinculo(app, candidatas) {
  if (!app || normalizarTexto(app.status) !== "pendente" || temVinculo(app)) return null;
  const lista = Array.isArray(candidatas) ? candidatas : [];
  const c = lista[0];
  if (!c) return null;
  if (c.jaVinculadaAosApps && c.jaVinculadaAosApps.length) return null;
  if (!(c.cobertura === 1) || !(c.pontuacao >= AUTO_PONTUACAO_MIN)) return null;
  if (c.similaridadeSolicitante != null && !(c.similaridadeSolicitante >= AUTO_SOLICITANTE_MIN)) return null;
  if (lista.length > 1 && !(c.pontuacao - lista[1].pontuacao >= AUTO_FOLGA_MIN)) return null;
  if (!validarIdGsb(c.idSolicitacaoCompra)) return null;
  return c;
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

// ── NÚMERO DE SOLICITAÇÃO GSB: validação estrita, classificação e diagnóstico ──
// O vínculo usa SÓ o nº da SOLICITAÇÃO de compra do GSB (nunca nº de pedido nem de cotação).
// Solicitações do GSB estão na casa de 4–5 dígitos; datas digitadas no lugar do número são recusadas.

const AMBIGUO_PEDIDO_DIAS = 90;        // pedido a até 90 dias da data do app…
const AMBIGUO_SOLICITACAO_DIAS = 180;  // …e a solicitação de mesmo nº mais de 180 dias antes dela → ambíguo
const MAX_DIGITOS_SOLICITACAO = 6;     // 7+ dígitos (sem zeros à esquerda) = data sem zero ou lixo

function diaMesValidos(dd, mm) {
  return dd >= 1 && dd <= 31 && mm >= 1 && mm <= 12;
}
// "26102026" (ddMMyyyy) ou "20261026" (yyyyMMdd), ano 2000–2099
function pareceData8(s) {
  if (!/^\d{8}$/.test(s)) return false;
  const ddmm = diaMesValidos(+s.slice(0, 2), +s.slice(2, 4)) && /^20\d\d$/.test(s.slice(4));
  const iso = /^20\d\d$/.test(s.slice(0, 4)) && diaMesValidos(+s.slice(6, 8), +s.slice(4, 6));
  return ddmm || iso;
}
// "031126" (ddMMyy), ano 20–35
function pareceData6(s) {
  if (!/^\d{6}$/.test(s)) return false;
  const yy = +s.slice(4, 6);
  return diaMesValidos(+s.slice(0, 2), +s.slice(2, 4)) && yy >= 20 && yy <= 35;
}

const MSG_TEXTO = "Informe só o número da solicitação de compra do GSB (apenas dígitos, ex.: 49608), sem texto como \"pedido\" ou \"cotação\".";
const MSG_DATA = "Isso parece uma data, não um número de solicitação do GSB. Informe o nº da solicitação de compra (ex.: 49608).";

// → { ok: true, numero: "49608" } | { ok: false, motivo: "vazio"|"texto_invalido"|"data_invalida", mensagem }
function validarNumeroSolicitacaoGsb(valor) {
  const s = texto(valor);
  if (!s) return { ok: false, motivo: "vazio", mensagem: "Informe o número da solicitação de compra do GSB." };
  if (!/^\d+$/.test(s)) return { ok: false, motivo: "texto_invalido", mensagem: MSG_TEXTO };
  const numero = s.replace(/^0+/, "");
  if (!numero) return { ok: false, motivo: "texto_invalido", mensagem: MSG_TEXTO };
  if (pareceData8(s) || (s.length === 6 && pareceData6(s))) return { ok: false, motivo: "data_invalida", mensagem: MSG_DATA };
  if (numero.length > MAX_DIGITOS_SOLICITACAO) {
    const dataSemZero = /^20\d\d/.test(numero) || /20\d\d$/.test(numero);
    return dataSemZero
      ? { ok: false, motivo: "data_invalida", mensagem: MSG_DATA }
      : { ok: false, motivo: "texto_invalido", mensagem: "Número longo demais para uma solicitação do GSB (elas têm 4–5 dígitos). Confira o nº da solicitação de compra." };
  }
  return { ok: true, numero };
}

// Dia (nº de dias desde 1970, UTC) de: número (já é dia), "YYYY-MM-DD…", "DD/MM/YYYY", "DDMMYYYY" (GSB) ou timestamp.
function diaDeQualquer(v) {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  const s = texto(v);
  if (!s) return null;
  const m = s.match(/^(\d{2})(\d{2})(\d{4})$/);
  if (m) return Date.UTC(+m[3], +m[2] - 1, +m[1]) / 86400000;
  return diaApp(s);
}
function dataLegivel(v) {
  const d = diaDeQualquer(v);
  if (d == null) return "";
  const iso = new Date(d * 86400000).toISOString().slice(0, 10);
  return `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
}

// Lista ou Map(numero → lista) → lista dos que têm o mesmo nº normalizado.
function porNumeroDe(fonte, numero, campo) {
  if (fonte instanceof Map) return fonte.get(numero) || [];
  return (Array.isArray(fonte) ? fonte : []).filter((x) => x && normalizarNumeroSolicitacao(x[campo]) === numero);
}
function mesmaFilial(x, filial) {
  const fx = texto(x && x.filialSigla).toUpperCase();
  return !filial || !fx || fx === filial;
}
// Mais próximo da data de referência; sem referência, o mais recente.
function maisProximo(lista, campoData, diaRef) {
  let melhor = null, melhorChave = null;
  lista.forEach((x) => {
    const d = diaDeQualquer(x[campoData]);
    const chave = diaRef != null && d != null ? -Math.abs(d - diaRef) : (d != null ? d : -Infinity);
    if (melhor == null || chave > melhorChave) { melhor = x; melhorChave = chave; }
  });
  return melhor;
}

function origensTexto(lista) {
  const out = [];
  (Array.isArray(lista) ? lista : []).forEach((n) => {
    const v = normalizarNumeroSolicitacao(n);
    if (v && !out.includes(v)) out.push(v);
  });
  return out;
}

function mensagemPedido(numero, pedido, origens) {
  const quando = dataLegivel(pedido && pedido.dataPedido);
  let msg = `O nº ${numero} é de um pedido de compra no GSB${quando ? ` (pedido de ${quando})` : ""}, não de uma solicitação. Informe o número da solicitação de compra`;
  if (origens.length === 1) msg += ` — a solicitação de origem desse pedido é a nº ${origens[0]}.`;
  else if (origens.length > 1) msg += ` — as solicitações de origem desse pedido são as nº ${origens.join(", ")}.`;
  else msg += ".";
  return msg;
}
function mensagemAmbiguo(numero, pedido, solicitacao, origens) {
  const qp = dataLegivel(pedido && pedido.dataPedido), qs = dataLegivel(solicitacao && solicitacao.dataSolicitacao);
  let msg = `O nº ${numero} coincide com um pedido de compra recente${qp ? ` (${qp})` : ""} e com uma solicitação antiga${qs ? ` (${qs})` : ""} no GSB. `
    + "Para não vincular à solicitação errada, confira o número da solicitação de compra";
  if (origens.length) msg += ` (a origem do pedido é a solicitação nº ${origens.join(", ")})`;
  return msg + ".";
}

function resumoPedido(p, origens) {
  return {
    idPedidoCompra: texto(p.idPedidoCompra) || null,
    numeroPedido: texto(p.numeroPedido) || null,
    dataPedido: p.dataPedido || null,
    solicitacoesOrigem: origens,
  };
}
function resumoSolicitacao(s) {
  return {
    idSolicitacaoCompra: idBase(s.idSolicitacaoCompra) || null,
    numeroSolicitacao: normalizarNumeroSolicitacao(s.numeroSolicitacao) || null,
    dataSolicitacao: s.dataSolicitacao || null,
  };
}

// Classifica o nº informado frente às solicitações e pedidos do GSB (mesma filial, quando conhecida).
// → { tipo: "solicitacao"|"ambiguo"|"pedido"|"excluida"|"nao_encontrado"|"texto_invalido"|"data_invalida"|"vazio", numero, mensagem, … }
function classificarVinculoGsb({ numero, filialSigla, dataApp, solicitacoesGsb, pedidosGsb } = {}) {
  const v = validarNumeroSolicitacaoGsb(numero);
  if (!v.ok) return { tipo: v.motivo, numero: texto(numero), mensagem: v.mensagem };
  const n = v.numero;
  const filial = texto(filialSigla).toUpperCase();
  const diaRef = diaDeQualquer(dataApp);

  const sols = porNumeroDe(solicitacoesGsb, n, "numeroSolicitacao").filter((x) => mesmaFilial(x, filial));
  const peds = porNumeroDe(pedidosGsb, n, "numeroPedido").filter((x) => mesmaFilial(x, filial));
  const solAtivas = sols.filter((x) => !x.deleted_at);
  const pedAtivos = peds.filter((x) => !x.deleted_at);
  const sol = maisProximo(solAtivas, "dataSolicitacao", diaRef);
  const ped = maisProximo(pedAtivos, "dataPedido", diaRef);
  const base = { numero: n, filialSigla: filial || null };

  if (sol && ped && diaRef != null) {
    const dPed = diaDeQualquer(ped.dataPedido), dSol = diaDeQualquer(sol.dataSolicitacao);
    if (dPed != null && dSol != null && Math.abs(dPed - diaRef) <= AMBIGUO_PEDIDO_DIAS && dSol < diaRef - AMBIGUO_SOLICITACAO_DIAS) {
      const origens = origensTexto(ped.solicitacoesOrigem);
      return {
        ...base, tipo: "ambiguo",
        pedido: resumoPedido(ped, origens), solicitacao: resumoSolicitacao(sol),
        numeroPedido: texto(ped.numeroPedido) || null, solicitacoesOrigem: origens,
        mensagem: mensagemAmbiguo(n, ped, sol, origens),
      };
    }
  }
  if (sol) {
    return { ...base, tipo: "solicitacao", ...resumoSolicitacao(sol), mensagem: `Solicitação nº ${n} encontrada no GSB.` };
  }
  if (ped) {
    const origens = origensTexto(ped.solicitacoesOrigem);
    return { ...base, tipo: "pedido", ...resumoPedido(ped, origens), mensagem: mensagemPedido(n, ped, origens) };
  }
  if (sols.length) {
    return {
      ...base, tipo: "excluida", ...resumoSolicitacao(maisProximo(sols, "dataSolicitacao", diaRef)),
      mensagem: `A solicitação nº ${n} foi excluída no GSB. Confira se o número está certo.`,
    };
  }
  return {
    ...base, tipo: "nao_encontrado",
    mensagem: `A solicitação nº ${n} ainda não consta na base do GSB${filial ? ` (${filial})` : ""}. Se foi lançada hoje, pode estar aguardando a carga diária; senão, confira o número.`,
  };
}

// Mesma classificação com as solicitações de origem do pedido já descobertas (atualiza a mensagem).
function comOrigens(cls, origens) {
  if (!cls || (cls.tipo !== "pedido" && cls.tipo !== "ambiguo")) return cls;
  const lista = origensTexto([...(cls.solicitacoesOrigem || []), ...(origens || [])]);
  const ped = cls.tipo === "pedido" ? cls : cls.pedido;
  const out = { ...cls, solicitacoesOrigem: lista };
  if (cls.tipo === "pedido") out.mensagem = mensagemPedido(cls.numero, ped, lista);
  else {
    out.pedido = { ...cls.pedido, solicitacoesOrigem: lista };
    out.mensagem = mensagemAmbiguo(cls.numero, cls.pedido, cls.solicitacao, lista);
  }
  return out;
}

const SEVERIDADE = {
  pedido: "erro", texto_invalido: "erro", data_invalida: "erro",
  ambiguo: "alerta", excluida: "alerta", nao_encontrado: "info",
};
// Tipos em que o nº gravado NÃO deve ser casado com card de solicitação (pode ser a errada).
const TIPOS_BLOQUEIAM_CARD = ["pedido", "ambiguo", "texto_invalido", "data_invalida", "excluida"];

// Alerta para um vínculo já gravado (cards legados). null = vínculo OK.
function diagnosticarVinculoLegado(linhaApp, classificacao) {
  if (linhaApp && validarIdGsb(linhaApp.id_solicitacao_compra_gsb)) return null;
  const cls = classificacao;
  if (!cls || !SEVERIDADE[cls.tipo]) return null;
  const out = { tipo: cls.tipo, severidade: SEVERIDADE[cls.tipo], mensagem: cls.mensagem, numero: cls.numero || null };
  if (cls.tipo === "pedido" || cls.tipo === "ambiguo") {
    out.numeroPedido = cls.numeroPedido || (cls.pedido && cls.pedido.numeroPedido) || null;
    out.idPedidoCompra = cls.idPedidoCompra || (cls.pedido && cls.pedido.idPedidoCompra) || null;
    out.solicitacoesOrigem = cls.solicitacoesOrigem || [];
  }
  return out;
}

// Outras solicitações do app (mesma filial, id diferente) com o mesmo nº GSB normalizado → [ids texto].
// `idSolicitacaoCompra` (opcional): também conta quem está ligado ao mesmo id GSB.
function encontrarDuplicidadesVinculo(linhasApp, { idAppAtual, numeroSolicitacao, filialSigla, idSolicitacaoCompra } = {}) {
  const n = normalizarNumeroSolicitacao(numeroSolicitacao);
  const idG = idBase(idSolicitacaoCompra);
  if (!n && !idG) return [];
  const filial = texto(filialSigla).toUpperCase();
  const atual = texto(idAppAtual);
  const ids = [];
  (Array.isArray(linhasApp) ? linhasApp : []).forEach((l) => {
    if (!l) return;
    const id = texto(l.id);
    if (!id || id === atual || ids.includes(id)) return;
    const mesmoId = !!idG && idBase(l.id_solicitacao_compra_gsb) === idG;
    if (!mesmoId && (!n || normalizarNumeroSolicitacao(l.numero_solicitacao_gsb) !== n)) return;
    const fl = filialDoApp(l);
    if (filial && fl && fl !== filial) return;
    ids.push(id);
  });
  return ids;
}
function mensagemDuplicidade(numero, ids) {
  if (!ids || !ids.length) return null;
  return `Atenção: a solicitação GSB nº ${normalizarNumeroSolicitacao(numero)} também está em ${ids.length === 1 ? "outra solicitação" : `${ids.length} outras solicitações`} do app (nº ${ids.join(", ")}).`;
}

// ── Índice leve (só id, nº, filial, data) das solicitações e pedidos do GSB ──
function adicionarAoIndice(mapa, numero, item) {
  const n = normalizarNumeroSolicitacao(numero);
  if (!n || !/^\d+$/.test(n)) return;
  (mapa.get(n) || mapa.set(n, []).get(n)).push(item);
}
// Linhas cruas do gsb-dw (app_gsb_tabela) + mapa idFilial → sigla.
function indiceDeCabecalhos({ solicitacoes, pedidos, filialPorId } = {}) {
  const fil = (idFilial) => {
    const s = filialPorId && (filialPorId instanceof Map ? filialPorId.get(texto(idFilial)) : filialPorId[texto(idFilial)]);
    return texto(s).toUpperCase() || null;
  };
  const solicitacoesGsb = new Map(), pedidosGsb = new Map();
  (Array.isArray(solicitacoes) ? solicitacoes : []).forEach((r) => {
    if (!r) return;
    adicionarAoIndice(solicitacoesGsb, r.numeroSolicitacao, {
      idSolicitacaoCompra: texto(r.idSolicitacaoCompra), numeroSolicitacao: normalizarNumeroSolicitacao(r.numeroSolicitacao),
      filialSigla: fil(r.idFilial), dataSolicitacao: r.dataSolicitacao || r._ref_data || null,
      ...(r.deleted_at ? { deleted_at: r.deleted_at } : {}),
    });
  });
  (Array.isArray(pedidos) ? pedidos : []).forEach((r) => {
    if (!r) return;
    adicionarAoIndice(pedidosGsb, r.numeroPedido, {
      idPedidoCompra: texto(r.idPedidoCompra), numeroPedido: normalizarNumeroSolicitacao(r.numeroPedido),
      filialSigla: fil(r.idFilial), dataPedido: r.dataPedido || r._ref_data || null,
      ...(r.deleted_at ? { deleted_at: r.deleted_at } : {}),
    });
  });
  return { solicitacoesGsb, pedidosGsb };
}

// idPedidoCompra → [nº das solicitações de origem], a partir dos cards do Histórico.
function origensPorPedidoDosCards(cards) {
  const mapa = new Map();
  (Array.isArray(cards) ? cards : []).forEach((c) => {
    if (!c || !texto(c.numeroSolicitacao)) return;
    const idsPed = new Set();
    (Array.isArray(c.itens) ? c.itens : []).forEach((it) => { if (it && texto(it.idPedidoCompra)) idsPed.add(texto(it.idPedidoCompra)); });
    const m = texto(c.idSolicitacaoCompra).match(/^pedido-(.+)$/);
    if (m) idsPed.add(m[1]);
    idsPed.forEach((idp) => {
      const l = mapa.get(idp) || mapa.set(idp, []).get(idp);
      const n = normalizarNumeroSolicitacao(c.numeroSolicitacao);
      if (!l.includes(n)) l.push(n);
    });
  });
  return mapa;
}

// Índice a partir dos cards do Histórico (reserva quando o DW não está disponível; só ~90 dias).
function indiceDosCards(cards) {
  const solicitacoesGsb = new Map(), pedidosGsb = new Map();
  const vistosSol = new Set(), vistosPed = new Set();
  const origens = origensPorPedidoDosCards(cards);
  (Array.isArray(cards) ? cards : []).forEach((c) => {
    if (!c || c.avulso) return;
    const id = texto(c.idSolicitacaoCompra);
    const filialSigla = texto(c.filialSigla).toUpperCase() || null;
    if (id && !/^(pedido|cotacao)-/i.test(id) && texto(c.numeroSolicitacao) && !vistosSol.has(idBase(id))) {
      vistosSol.add(idBase(id));
      adicionarAoIndice(solicitacoesGsb, c.numeroSolicitacao, {
        idSolicitacaoCompra: idBase(id), numeroSolicitacao: normalizarNumeroSolicitacao(c.numeroSolicitacao),
        filialSigla, dataSolicitacao: c.dataSolicitacao || null,
      });
    }
    if (texto(c.numeroPedido)) {
      const m = id.match(/^pedido-(.+)$/);
      const idPed = m ? m[1] : ((Array.isArray(c.itens) ? c.itens : []).map((it) => it && texto(it.idPedidoCompra)).find(Boolean) || "");
      const chave = idPed || `n:${c.numeroPedido}|${filialSigla}`;
      if (vistosPed.has(chave)) return;
      vistosPed.add(chave);
      adicionarAoIndice(pedidosGsb, c.numeroPedido, {
        idPedidoCompra: idPed, numeroPedido: normalizarNumeroSolicitacao(c.numeroPedido),
        filialSigla, dataPedido: c.dataPedido || null, solicitacoesOrigem: (idPed && origens.get(idPed)) || [],
      });
    }
  });
  return { solicitacoesGsb, pedidosGsb };
}

// Classificação do nº gravado numa linha do app (só vínculo sem id GSB); null quando não se aplica.
function classificarLinhaApp(linha, indice) {
  if (!linha || !temVinculo(linha) || validarIdGsb(linha.id_solicitacao_compra_gsb)) return null;
  return classificarVinculoGsb({
    numero: linha.numero_solicitacao_gsb,
    filialSigla: filialDoApp(linha),
    dataApp: dataReferenciaApp(linha),
    solicitacoesGsb: indice && indice.solicitacoesGsb,
    pedidosGsb: indice && indice.pedidosGsb,
  });
}

// Alerta de uma linha do app frente ao índice. `parcial` (índice de reserva, ~90 dias): não afirma
// "não encontrado"/"excluída" (pode estar fora da janela). Sem índice: só o formato é conferido.
// `classificacao` (opcional): já calculada (ex.: com as solicitações de origem do pedido).
function alertaDaLinha(linha, indice, { parcial = false, classificacao } = {}) {
  if (!linha || !temVinculo(linha) || validarIdGsb(linha.id_solicitacao_compra_gsb)) return null;
  const cls = classificacao || classificarLinhaApp(linha, indice);
  if (!cls) return null;
  if ((parcial || !indice) && (cls.tipo === "nao_encontrado" || cls.tipo === "excluida")) return null;
  return diagnosticarVinculoLegado(linha, cls);
}

module.exports = {
  JANELA_DIAS_ANTES, JANELA_DIAS_DEPOIS, LIMIAR_ITEM, COBERTURA_MIN, MAX_CANDIDATAS, TABELA_DESCARTES, STOPWORDS,
  normalizarTexto, similaridade, quantidadeIgual, idBase, chaveVinculoGsb, chaveNumeroFilial, normalizarNumeroSolicitacao, filialDoApp,
  diaApp, dataReferenciaApp, agruparCardsGsb, parearItens, candidatasParaApp, temVinculo, ligadosDoApp,
  vinculosParaHistorico, aplicarVinculosApp, pedidoLigadoAoGsb, validarIdApp, validarIdGsb,
  AMBIGUO_PEDIDO_DIAS, AMBIGUO_SOLICITACAO_DIAS, TIPOS_BLOQUEIAM_CARD,
  validarNumeroSolicitacaoGsb, classificarVinculoGsb, comOrigens, diagnosticarVinculoLegado,
  encontrarDuplicidadesVinculo, mensagemDuplicidade, indiceDeCabecalhos, indiceDosCards, origensPorPedidoDosCards, alertaDaLinha,
  classificarLinhaApp, similaridadeSolicitante, candidatasParaSolicitacaoModal, escolherAutoVinculo, parearItensPorProduto,
  SOLICITANTE_BATE, SOLICITANTE_OUTRO, MODAL_DIAS_ANTES, MODAL_DIAS_DEPOIS, MODAL_MAX_CANDIDATAS,
  AUTO_PONTUACAO_MIN, AUTO_FOLGA_MIN, AUTO_SOLICITANTE_MIN, COMPRADOR_AUTOMATICO,
};
