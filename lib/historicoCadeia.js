// ── CADEIA DO HISTÓRICO (solicitação → cotação → pedido → pagamento) ─────────
// O Histórico busca cada tabela por período (`lerTabela` → DW `app_gsb_tabela` filtrando por
// `_ref_data`, ou a API do GSB por intervalo de datas). Não há busca por id. Então um pedido do
// período pode apontar para uma solicitação/cotação de meses (ou anos) antes, e uma solicitação do
// período pode ter virado pedido depois — e o card sumia ou ficava incompleto.
//
// Aqui fechamos a cadeia pelos VÍNCULOS DE ID, partindo do que veio no período (a "semente"):
//   - descobre os ids referenciados que faltam e os "irmãos" (itens da mesma solicitação/pedido,
//     listas/fornecedores/produtos da mesma cotação, destinações dos itens do pedido);
//   - lê só as tabelas com buraco, em fatias de data NOVAS (para trás e para frente), por tabela,
//     sem reler o período já lido daquela tabela;
//   - de cada fatia fica só com as linhas que fecham a cadeia; o resto é descartado na hora;
//   - pagamentos/notas: só dos pedidos que entraram na cadeia (janela DW = data desses pedidos).
// No fim, `cruzaSemente` diz se um card tem alguma etapa (id) na semente — só esses são entregues.
//
// Mapa de relações (chaves camelCase do GSB):
//   solicitacoescompras.idSolicitacaoCompra        → solicitacoescomprasitens.idSolicitacaoCompra
//   solicitacoescomprasitens.idSolicitacaoCompraItem ← cotacoeslistas.idSolicitacaoCompraItem
//   solicitacoescomprasitens.idSolicitacaoCompraItem ← pedidoscomprasitens.idSolicitacaoCompraItem
//   cotacoes.idCotacao → cotacoeslistas.idCotacao → cotacoesfornecedores.idCotacao
//                      → cotacoesprodutos.idCotacaoFornecedor
//   cotacoeslistas.idCotacaoLista                  ← pedidoscomprasitens.idCotacaoLista
//   pedidoscompras.idCotacao                       → cotacoes.idCotacao
//   pedidoscompras.idPedidoCompra → pedidoscomprasitens.idPedidoCompra
//                                 → pedidoscomprasdestinacoes.idPedidoCompraItem
//   pedidoscompras.idPedidoCompra                  ← pagamentos.idPedidoCompra
//   notascomprasitens.idPedidoCompraItem → item de pedido; pagamentos.idNotaCompra liga na nota
//
// Lógica pura + um orquestrador que recebe `lerTabela` por parâmetro (testável sem rede).

const S = "solicitacoescompras";
const SI = "solicitacoescomprasitens";
const C = "cotacoes";
const CL = "cotacoeslistas";
const CF = "cotacoesfornecedores";
const CP = "cotacoesprodutos";
const P = "pedidoscompras";
const PI = "pedidoscomprasitens";
const PD = "pedidoscomprasdestinacoes";
const PG = "pagamentos";
const NI = "notascomprasitens";
const TABELAS = [S, SI, C, CL, CF, CP, P, PI, PD, PG, NI];
// tabelas que a busca em fatias completa (pagamentos/notas vão por pedido, à parte)
const TABELAS_CADEIA = [S, SI, C, CL, CF, CP, P, PI, PD];

// chave primária de cada tabela (se faltar na linha, usa a própria linha serializada)
const CHAVE = {
  [S]: "idSolicitacaoCompra",
  [SI]: "idSolicitacaoCompraItem",
  [C]: "idCotacao",
  [CL]: "idCotacaoLista",
  [CF]: "idCotacaoFornecedor",
  [CP]: "idCotacaoProduto",
  [P]: "idPedidoCompra",
  [PI]: "idPedidoCompraItem",
  [PD]: "idPedidoCompraDestinacao",
  [PG]: "idPagamento",
  [NI]: "idNotaCompraItem",
};

// [tabela de origem, campo, tabela alvo]: o id em origem.campo TEM de existir em alvo (senão é falta)
const REFERENCIAS = [
  [SI, "idSolicitacaoCompra", S],
  [CL, "idSolicitacaoCompraItem", SI],
  [PI, "idSolicitacaoCompraItem", SI],
  [CL, "idCotacao", C],
  [CF, "idCotacao", C],
  [P, "idCotacao", C],
  [PI, "idCotacaoLista", CL],
  [CP, "idCotacaoFornecedor", CF],
  [PI, "idPedidoCompra", P],
  [PD, "idPedidoCompraItem", PI],
];

// [tabela filha, campo, tabela pai]: irmãos — a linha filha entra se o pai já está na cadeia
const IRMAOS = [
  [SI, "idSolicitacaoCompra", S],
  [CL, "idCotacao", C],
  [CF, "idCotacao", C],
  [CP, "idCotacaoFornecedor", CF],
  [PI, "idPedidoCompra", P],
  [PD, "idPedidoCompraItem", PI],
];
// [tabela seguinte, campo, tabela anterior]: para frente — etapa seguinte de algo já na cadeia
const SEGUINTES = [
  [CL, "idSolicitacaoCompraItem", SI],
  [PI, "idSolicitacaoCompraItem", SI],
  [PI, "idCotacaoLista", CL],
  [P, "idCotacao", C],
];

// ── datas (dias inteiros desde 1970-01-01, sem fuso) ──
const DIA_MS = 86400000;
function diaUTC(a, m, d) { return Math.round(Date.UTC(a, m - 1, d) / DIA_MS); }
// "DDMMYYYY" (formato da API) ou "YYYY-MM-DD"
function diaDeParam(s) {
  s = String(s || "");
  if (/^\d{8}$/.test(s)) return diaUTC(+s.slice(4, 8), +s.slice(2, 4), +s.slice(0, 2));
  return diaDeData(s);
}
// data de um campo do GSB/DW: "YYYY-MM-DD[ T]hh:mm:ss", "DD/MM/YYYY[ hh:mm]" ou Date
function diaDeData(v) {
  if (v == null || v === "") return null;
  if (v instanceof Date) return isNaN(v.getTime()) ? null : diaUTC(v.getFullYear(), v.getMonth() + 1, v.getDate());
  const s = String(v).trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (m) return diaUTC(+m[1], +m[2], +m[3]);
  m = /^(\d{2})\/(\d{2})\/(\d{4})/.exec(s);
  if (m) return diaUTC(+m[3], +m[2], +m[1]);
  return null;
}
function paramDeDia(dia) {
  const d = new Date(dia * DIA_MS);
  return String(d.getUTCDate()).padStart(2, "0") + String(d.getUTCMonth() + 1).padStart(2, "0") + d.getUTCFullYear();
}

// ── faixas {ini, fim} (dias, inclusivo) ──
function contem(a, b) { return a.ini <= b.ini && b.fim <= a.fim; }
function subtrairFaixas(f, lidas) {
  let pedacos = [f];
  (lidas || []).forEach((l) => {
    const novos = [];
    pedacos.forEach((p) => {
      if (l.fim < p.ini || l.ini > p.fim) return novos.push(p);
      if (p.ini < l.ini) novos.push({ ini: p.ini, fim: l.ini - 1 });
      if (p.fim > l.fim) novos.push({ ini: l.fim + 1, fim: p.fim });
    });
    pedacos = novos;
  });
  return pedacos;
}
// agrupa dias em faixas: junta os que estão a até `folga` dias; se sobrar faixa demais, junta as
// mais próximas até `maxFaixas` (evita centenas de chamadas para pedidos espalhados)
function agruparDiasEmFaixas(dias, folga, maxFaixas) {
  const ord = [...new Set((dias || []).filter((d) => Number.isFinite(d)))].sort((a, b) => a - b);
  const faixas = [];
  ord.forEach((d) => {
    const ult = faixas[faixas.length - 1];
    if (ult && d - ult.fim <= folga) ult.fim = d;
    else faixas.push({ ini: d, fim: d });
  });
  while (maxFaixas && faixas.length > maxFaixas) {
    let iMin = 0;
    for (let i = 1; i < faixas.length - 1; i++) {
      if (faixas[i + 1].ini - faixas[i].fim < faixas[iMin + 1].ini - faixas[iMin].fim) iMin = i;
    }
    faixas[iMin].fim = faixas[iMin + 1].fim;
    faixas.splice(iMin + 1, 1);
  }
  return faixas;
}

// ── estado da cadeia ──
function vazio(v) { return v == null || v === "" || v === 0 || v === "0"; }
function chaveDaLinha(tabela, linha) {
  const v = linha ? linha[CHAVE[tabela]] : null;
  return vazio(v) ? "json:" + JSON.stringify(linha) : String(v);
}

// dados: { [tabela]: linhas[] } da primeira busca; faixaSemente: { ini, fim } em dias
function criarEstado(dados, faixaSemente) {
  const e = { linhas: {}, faixa: {}, semente: {}, cobertura: {}, faixaSemente };
  TABELAS.forEach((t) => {
    e.linhas[t] = new Map();
    e.faixa[t] = new Map();
    e.semente[t] = new Set();
    e.cobertura[t] = { ini: faixaSemente.ini, fim: faixaSemente.fim };
    ((dados && dados[t]) || []).forEach((linha) => {
      if (!linha) return;
      const k = chaveDaLinha(t, linha);
      if (e.linhas[t].has(k)) return;
      e.linhas[t].set(k, linha);
      e.faixa[t].set(k, faixaSemente);
      e.semente[t].add(k);
    });
  });
  return e;
}

function unirFaixa(a, b) { return a ? { ini: Math.min(a.ini, b.ini), fim: Math.max(a.fim, b.fim) } : b; }

// { [tabela]: Map(id → faixa onde estava quem referencia) } dos ids referenciados que não estão na cadeia
function calcularFaltas(e) {
  const faltas = {};
  REFERENCIAS.forEach(([orig, campo, alvo]) => {
    e.linhas[orig].forEach((linha, k) => {
      const v = linha[campo];
      if (vazio(v)) return;
      const id = String(v);
      if (e.linhas[alvo].has(id)) return;
      const mapa = (faltas[alvo] = faltas[alvo] || new Map());
      mapa.set(id, unirFaixa(mapa.get(id), e.faixa[orig].get(k)));
    });
  });
  return faltas;
}
// versão simples para log/teste: { tabela: [ids] } só com o que falta
function resumoFaltas(e) {
  const f = calcularFaltas(e);
  const out = {};
  Object.keys(f).forEach((t) => { out[t] = [...f[t].keys()].sort(); });
  return out;
}

function aceita(e, t, k, linha, faltas) {
  if (faltas[t] && faltas[t].has(k)) return true;
  for (const lista of [IRMAOS, SEGUINTES]) {
    for (const [filha, campo, pai] of lista) {
      if (filha !== t) continue;
      const v = linha[campo];
      if (!vazio(v) && e.linhas[pai].has(String(v))) return true;
    }
  }
  return false;
}

// lidas: [{ tabela, linhas, faixa }]. Fica só com as linhas que fecham a cadeia (repete até
// estabilizar, já que uma linha aceita pode tornar outra da mesma fatia relevante); o resto é
// descartado. Retorna quantas linhas cada leitura acrescentou (mesma ordem de `lidas`).
function mesclarFatia(e, lidas) {
  const acrescentadas = lidas.map(() => 0);
  let pendentes = [];
  lidas.forEach((l, idx) => {
    if (!TABELAS_CADEIA.includes(l.tabela)) return;
    (l.linhas || []).forEach((linha) => {
      if (!linha) return;
      const k = chaveDaLinha(l.tabela, linha);
      if (!e.linhas[l.tabela].has(k)) pendentes.push({ idx, t: l.tabela, k, linha, faixa: l.faixa });
    });
  });
  let mudou = pendentes.length > 0;
  while (mudou) {
    mudou = false;
    const faltas = calcularFaltas(e);
    const resto = [];
    pendentes.forEach((p) => {
      if (e.linhas[p.t].has(p.k)) return; // duplicada
      if (aceita(e, p.t, p.k, p.linha, faltas)) {
        e.linhas[p.t].set(p.k, p.linha);
        e.faixa[p.t].set(p.k, p.faixa);
        acrescentadas[p.idx]++;
        mudou = true;
      } else resto.push(p);
    });
    pendentes = resto;
  }
  return acrescentadas;
}

function encerrado(status) {
  const s = typeof status === "string" ? status.toLowerCase() : "";
  return s.includes("reprov") || s.includes("cancel");
}

// rumo para alcançar a faixa `f` a partir da cobertura `cob` da tabela
function rumo(cob, f, seCobertaTras) {
  if (f.fim > cob.fim) return "frente";
  if (f.ini < cob.ini) return "tras";
  return seCobertaTras ? "tras" : null;
}

// Map(tabela → Set("tras"|"frente")): quais tabelas ainda têm buraco e para que lado ler.
//  - id referenciado que falta: lê na direção de quem o referencia; se já coberta, para trás;
//  - irmãos de um pai que veio de outra fatia: a tabela filha precisa cobrir a fatia do pai;
//  - para frente: item de solicitação/lista de cotação ainda sem etapa seguinte (enquanto a última
//    fatia para frente tiver acrescentado algo — `ctx.frenteEncerrada`).
function calcularNecessidades(e, ctx) {
  const nec = new Map();
  const marcar = (t, dir) => { if (!dir) return; if (!nec.has(t)) nec.set(t, new Set()); nec.get(t).add(dir); };
  const faltas = calcularFaltas(e);
  Object.keys(faltas).forEach((t) => {
    faltas[t].forEach((f) => marcar(t, rumo(e.cobertura[t], f, true)));
  });
  IRMAOS.forEach(([filha, , pai]) => {
    e.faixa[pai].forEach((f) => { if (!contem(e.cobertura[filha], f)) marcar(filha, rumo(e.cobertura[filha], f, false)); });
  });
  if (!(ctx && ctx.frenteEncerrada)) {
    const siComSeguinte = new Set();
    const clComPedido = new Set();
    e.linhas[CL].forEach((cl) => { if (!vazio(cl.idSolicitacaoCompraItem)) siComSeguinte.add(String(cl.idSolicitacaoCompraItem)); });
    e.linhas[PI].forEach((pi) => {
      if (!vazio(pi.idSolicitacaoCompraItem)) siComSeguinte.add(String(pi.idSolicitacaoCompraItem));
      if (!vazio(pi.idCotacaoLista)) clComPedido.add(String(pi.idCotacaoLista));
    });
    let siAberto = false;
    e.linhas[SI].forEach((si, k) => { if (!siAberto && !siComSeguinte.has(k) && !encerrado(si.status)) siAberto = true; });
    let clAberta = false;
    e.linhas[CL].forEach((cl, k) => {
      if (clAberta || clComPedido.has(k)) return;
      const cot = e.linhas[C].get(String(cl.idCotacao));
      if (!encerrado(cot && cot.status)) clAberta = true;
    });
    if (siAberto) { marcar(CL, "frente"); marcar(PI, "frente"); }
    if (clAberta) marcar(PI, "frente");
  }
  return nec;
}

// ── semente e cruzamento ──
// ids "da semente": o que veio na primeira busca (o período pedido), já resolvido para
// cotação/pedido quando a semente só trouxe a lista/fornecedor/produto/item/destinação.
function criarSemente(e) {
  const s = e.semente;
  const cotacoes = new Set(s[C]);
  s[CL].forEach((k) => { const v = e.linhas[CL].get(k).idCotacao; if (!vazio(v)) cotacoes.add(String(v)); });
  s[CF].forEach((k) => { const v = e.linhas[CF].get(k).idCotacao; if (!vazio(v)) cotacoes.add(String(v)); });
  s[CP].forEach((k) => {
    const cf = e.linhas[CF].get(String(e.linhas[CP].get(k).idCotacaoFornecedor));
    if (cf && !vazio(cf.idCotacao)) cotacoes.add(String(cf.idCotacao));
  });
  const pedidos = new Set(s[P]);
  s[PI].forEach((k) => { const v = e.linhas[PI].get(k).idPedidoCompra; if (!vazio(v)) pedidos.add(String(v)); });
  s[PD].forEach((k) => {
    const pi = e.linhas[PI].get(String(e.linhas[PD].get(k).idPedidoCompraItem));
    if (pi && !vazio(pi.idPedidoCompra)) pedidos.add(String(pi.idPedidoCompra));
  });
  return {
    solicitacoes: new Set(s[S]),
    itensSolicitacao: new Set(s[SI]),
    cotacoes,
    cotacoesListas: new Set(s[CL]),
    pedidos,
    pedidosItens: new Set(s[PI]),
  };
}
// ids do card: { solicitacoes, itensSolicitacao, cotacoes, cotacoesListas, pedidos, pedidosItens } (arrays)
function cruzaSemente(semente, ids) {
  if (!semente) return true;
  return Object.keys(ids || {}).some((tipo) => {
    const set = semente[tipo];
    return set && (ids[tipo] || []).some((v) => !vazio(v) && set.has(String(v)));
  });
}

// ── orquestração (I/O via `lerTabela` injetado) ──
// lerTabela(nome, dIni, dFim, dIniDw, dFimDw) → Promise<linhas[]> (datas "DDMMYYYY"; não deve lançar)
async function completarCadeia(opts) {
  const {
    lerTabela, dados, dataInicio, dataFim,
    hoje = new Date(),
    dwAtivo = true,
    faixaPagamentosLida = null, // GSB: faixa (DDMMYYYY) já lida em pagamentos/notas na primeira busca
    passoDias = 365,
    maxAnos = 10,
    inicioDados = "01012018",
    diasFrente = 60,
    maxIteracoes = 60,
    log = () => {},
  } = opts;
  const faixaSemente = { ini: diaDeParam(dataInicio), fim: diaDeParam(dataFim) };
  const limIni = Math.max(diaDeParam(inicioDados), faixaSemente.ini - maxAnos * 365);
  const limFim = diaDeData(hoje) + diasFrente;
  const e = criarEstado(dados, faixaSemente);
  const ctx = { frenteEncerrada: false };
  const leituras = [];

  for (let it = 0; it < maxIteracoes; it++) {
    const nec = calcularNecessidades(e, ctx);
    const pedidos = [];
    nec.forEach((dirs, t) => {
      const cob = e.cobertura[t];
      if (dirs.has("tras") && cob.ini > limIni) {
        pedidos.push({ tabela: t, dir: "tras", faixa: { ini: Math.max(limIni, cob.ini - passoDias), fim: cob.ini - 1 } });
      }
      if (dirs.has("frente") && cob.fim < limFim) {
        pedidos.push({ tabela: t, dir: "frente", faixa: { ini: cob.fim + 1, fim: Math.min(limFim, cob.fim + passoDias) } });
      }
    });
    if (!pedidos.length) break;
    const resultados = await Promise.all(pedidos.map((p) => lerTabela(p.tabela, paramDeDia(p.faixa.ini), paramDeDia(p.faixa.fim))));
    pedidos.forEach((p) => { e.cobertura[p.tabela] = unirFaixa(e.cobertura[p.tabela], p.faixa); });
    const acresc = mesclarFatia(e, pedidos.map((p, i) => ({ tabela: p.tabela, linhas: resultados[i], faixa: p.faixa })));
    let novasFrente = 0, leuFrente = false;
    pedidos.forEach((p, i) => {
      leituras.push({ tabela: p.tabela, dir: p.dir, ini: paramDeDia(p.faixa.ini), fim: paramDeDia(p.faixa.fim), lidas: (resultados[i] || []).length, acrescentadas: acresc[i] });
      if (p.dir === "frente") { leuFrente = true; novasFrente += acresc[i]; }
    });
    // a fatia para frente não trouxe nada útil → para de procurar etapas seguintes
    if (leuFrente && novasFrente === 0) ctx.frenteEncerrada = true;
  }

  // pagamentos/notas dos pedidos que entraram na cadeia e não eram do período (a primeira busca
  // só trouxe os dos pedidos do período). Janela DW = data desses pedidos; depois filtra por id.
  const diasPedidosNovos = [];
  e.linhas[P].forEach((p, k) => {
    if (e.semente[P].has(k)) return;
    const d = diaDeData(p.dataPedido);
    const f = e.faixa[P].get(k);
    const dias = d != null ? [d] : [f.ini, f.fim];
    dias.forEach((x) => { if (x < faixaSemente.ini || x > faixaSemente.fim) diasPedidosNovos.push(x); });
  });
  if (diasPedidosNovos.length) {
    const faixasPed = [];
    agruparDiasEmFaixas(diasPedidosNovos, 31, 12).forEach((f) => {
      // _ref_data pode ser o 1º dia do mês: folga de 31 dias, sem reler o período da semente
      subtrairFaixas({ ini: f.ini - 31, fim: f.fim + 31 }, [faixaSemente]).forEach((x) => faixasPed.push(x));
    });
    const lidasPg = faixaPagamentosLida ? [{ ini: diaDeParam(faixaPagamentosLida.ini), fim: diaDeParam(faixaPagamentosLida.fim) }] : [];
    const chamadas = [];
    faixasPed.forEach((f) => {
      const gsb = { ini: f.ini, fim: Math.max(f.ini, Math.min(f.fim + 365, limFim)) };
      if (dwAtivo) {
        chamadas.push({ gsb, dw: f });
      } else {
        // API do GSB filtra pagamentos/notas pela data do documento: lê só o que ainda não foi lido
        subtrairFaixas(gsb, lidasPg).forEach((x) => { chamadas.push({ gsb: x, dw: f }); lidasPg.push(x); });
      }
    });
    for (const t of [NI, PG]) {
      const res = await Promise.all(chamadas.map((c) => lerTabela(t, paramDeDia(c.gsb.ini), paramDeDia(c.gsb.fim), paramDeDia(c.dw.ini), paramDeDia(c.dw.fim))));
      const notasDaCadeia = new Set();
      e.linhas[NI].forEach((ni) => { if (!vazio(ni.idPedidoCompraItem) && e.linhas[PI].has(String(ni.idPedidoCompraItem)) && !vazio(ni.idNotaCompra)) notasDaCadeia.add(String(ni.idNotaCompra)); });
      let acresc = 0, lidas = 0;
      res.forEach((linhas) => (linhas || []).forEach((linha) => {
        lidas++;
        if (!linha) return;
        const ok = t === NI
          ? !vazio(linha.idPedidoCompraItem) && e.linhas[PI].has(String(linha.idPedidoCompraItem))
          : (!vazio(linha.idPedidoCompra) && e.linhas[P].has(String(linha.idPedidoCompra))) ||
            (!vazio(linha.idNotaCompra) && notasDaCadeia.has(String(linha.idNotaCompra)));
        const k = chaveDaLinha(t, linha);
        if (!ok || e.linhas[t].has(k)) return;
        e.linhas[t].set(k, linha);
        acresc++;
      }));
      leituras.push({ tabela: t, dir: "pedidos", faixas: chamadas.length, lidas, acrescentadas: acresc });
    }
  }

  const saida = {};
  TABELAS.forEach((t) => { saida[t] = [...e.linhas[t].values()]; });
  const faltas = resumoFaltas(e);
  if (leituras.length) {
    const acrescTotal = leituras.reduce((s, l) => s + (l.acrescentadas || 0), 0);
    const nFaltas = Object.values(faltas).reduce((s, l) => s + l.length, 0);
    log(`Histórico: cadeia completada por ids — ${leituras.length} leituras extras, ${acrescTotal} linhas vinculadas${nFaltas ? `, ${nFaltas} ids ainda sem achar` : ""}`);
  }
  return { dados: saida, semente: criarSemente(e), faltas, leituras };
}

module.exports = {
  TABELAS, TABELAS_CADEIA, CHAVE, REFERENCIAS, IRMAOS, SEGUINTES,
  diaDeParam, diaDeData, paramDeDia, subtrairFaixas, agruparDiasEmFaixas,
  criarEstado, calcularFaltas, resumoFaltas, mesclarFatia, calcularNecessidades,
  criarSemente, cruzaSemente, completarCadeia,
};
