// Estoque dos produtos de USO (Kardex Produto do GSB, via data warehouse gsb-dw).
// Funções puras + cache em memória, testáveis sem subir o servidor (index.js).

// Grupos de produtos (produtosgrupos.id) que NÃO são de uso — ficam fora do painel de estoque.
// Decisão do Shizuo: o proxy sempre chama app_estoque_saldos excluindo exatamente estes 12 grupos.
// (Os "subgrupos" homônimos têm outros ids e não entram aqui.)
const GRUPOS_FORA_DE_USO = Object.freeze([
  { id: 86,  nome: "PRODUC AGRIC" },
  { id: 110, nome: "DESCARTE PRODUC AGRIC" },
  { id: 102, nome: "PECUARIA" },
  { id: 104, nome: "AVES" },
  { id: 88,  nome: "SERVICOS" },
  { id: 118, nome: "IMPOSTOS" },
  { id: 107, nome: "COMPRA IMOVEIS" },
  { id: 100, nome: "MAQUINAS" },
  { id: 116, nome: "MOVEIS" },
  { id: 12,  nome: "SEMENTES / MUDAS" },
  { id: 14,  nome: "MEDICAMENTOS" },
  { id: 15,  nome: "RACOES/FARELO/SUBPRODUTO" },
].map(Object.freeze));
const IDS_GRUPOS_FORA_DE_USO = Object.freeze(GRUPOS_FORA_DE_USO.map((g) => g.id));

// Janela (em dias) usada para o consumo médio da FILIAL (utilização; transferências não contam).
const DIAS_CONSUMO = 365;

// Grupos de produtos (produtosgrupos.id) que são INSUMOS agrícolas: a fazenda compra uma vez por
// safra/ano, então o consumo médio deles é mostrado por ANO (consumo dos últimos 365 dias). Os demais
// grupos de uso são repostos ao longo do ano e continuam com consumo médio por MÊS.
// Identificação pelo id (não pelo nome, para não pegar "INSUMO LABORATORIO" e outros homônimos).
// SEMENTES / MUDAS (id 12) também seria insumo, mas está em GRUPOS_FORA_DE_USO e não entra no painel.
const GRUPOS_INSUMO = Object.freeze([
  { id: 2,  nome: "DEFENSIVOS" },
  { id: 3,  nome: "ADUBOS / FERTILIZANTES" },
  { id: 13, nome: "CORRETIVOS DE SOLO" },
  { id: 18, nome: "OUTROS INSUMOS AGRICOLAS" },
].map(Object.freeze));
const IDS_GRUPOS_INSUMO = Object.freeze(GRUPOS_INSUMO.map((g) => g.id));

// true se o grupo (id numérico ou string numérica) é de insumo agrícola.
function ehInsumo(idGrupo) {
  const n = num(idGrupo);
  return n !== null && IDS_GRUPOS_INSUMO.includes(n);
}

// Rótulo do local de estoque: "SIGLA - Nome". Sem sigla → só o nome; sem nome → só a sigla;
// iguais (sem diferenciar maiúsculas) → um só. Nunca deixa hífen solto.
function rotuloLocal(sigla, nome) {
  const s = sigla === null || sigla === undefined ? "" : String(sigla).trim();
  const n = nome === null || nome === undefined ? "" : String(nome).trim();
  if (s && n) return s.toLowerCase() === n.toLowerCase() ? n : `${s} - ${n}`;
  return s || n;
}

// Acrescenta siglaLocal (cadastro GSB locaisestoques) a cada item de saldos, pelo idLocal.
// Item que já traz siglaLocal preenchida é preservado. Não muta a entrada: devolve objetos novos.
function aplicarSiglasLocais(itens, locaisEstoque) {
  if (!Array.isArray(itens)) return [];
  const mapa = new Map();
  for (const l of Array.isArray(locaisEstoque) ? locaisEstoque : []) {
    if (!l || l.idLocalEstoque === null || l.idLocalEstoque === undefined) continue;
    const sigla = l.siglaLocal === null || l.siglaLocal === undefined ? "" : String(l.siglaLocal).trim();
    if (sigla) mapa.set(String(l.idLocalEstoque).trim(), sigla);
  }
  return itens.map((it) => {
    if (!it || typeof it !== "object") return it;
    const atual = it.siglaLocal === null || it.siglaLocal === undefined ? "" : String(it.siglaLocal).trim();
    if (atual) return { ...it };
    const id = it.idLocal === null || it.idLocal === undefined ? null : String(it.idLocal).trim();
    return { ...it, siglaLocal: (id !== null && mapa.get(id)) || null };
  });
}

const CACHE_TTL_MS = 10 * 60 * 1000;

function num(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(String(v).trim());
  return Number.isFinite(n) ? n : null;
}

function chaveItem(filial, idLocal, idProduto) {
  return `${Number(filial)}|${Number(idLocal)}|${Number(idProduto)}`;
}

// Chave do agrupamento do consumo: produto + FILIAL (todos os locais da filial juntos).
function chaveFilialProduto(filial, idProduto) {
  return `${Number(filial)}|${Number(idProduto)}`;
}

// Métricas de consumo a partir do consumo na janela (unidades em diasConsumo dias) e do saldo:
//   consumoAnual  = consumoJanela × (365 / diasConsumo)
//   consumoMensal = consumoJanela / (diasConsumo / 30)
//   insumo (GRUPOS_INSUMO) → baseConsumo "ano", consumoMedio = consumoAnual; demais → "mes", consumoMensal.
//   coberturaDias = saldo / (consumoJanela / diasConsumo) — em dias, igual para as duas bases;
//                   null sem consumo ou sem saldo.
function metricasConsumo({ consumoJanela, saldo, diasConsumo, idGrupo }) {
  const c = num(consumoJanela) ?? 0;
  const s = num(saldo) ?? 0;
  const d = num(diasConsumo) || DIAS_CONSUMO;
  const temConsumo = c > 0 && d > 0;
  const consumoAnual = temConsumo ? c * (365 / d) : 0;
  const consumoMensal = temConsumo ? c / (d / 30) : 0;
  const insumo = ehInsumo(idGrupo);
  return {
    consumoAnual,
    consumoMensal,
    baseConsumo: insumo ? "ano" : "mes",
    consumoMedio: insumo ? consumoAnual : consumoMensal,
    coberturaDias: temConsumo && s > 0 ? s / (c / d) : null,
  };
}

// Resumo por (filial, idProduto) a partir das linhas JÁ convertidas (uma por filial/local/produto):
//   saldoFilial   = soma de `saldo` de todos os locais da filial (payload completo).
//   consumoFilial = consumo na janela da FILIAL:
//     • RPC nova: campo `consumoFilial` (utilização com idAno/área de plantio ou equipamento, já somado
//       pela filial no DW) — é o mesmo valor em todas as linhas da filial/produto: usa o da 1ª linha
//       com número, NÃO soma por local. fonte "rpc".
//     • RPC antiga (sem o campo): soma de `consumo` (saídas F_UTIL) de todos os locais. fonte "kardex".
//   Transferências entre estoques (F_UTIL_TR_SAIDA / F_UTIL_TR_ENTRADA), mesmo entre locais da mesma
//   filial, NUNCA entram: só `consumoFilial` (RPC) ou `consumo` (só origem F_UTIL) são lidos aqui.
function resumirConsumoPorFilial(itens) {
  const mapa = new Map();
  for (const it of Array.isArray(itens) ? itens : []) {
    if (!it || typeof it !== "object") continue;
    const filial = num(it.filial), idProduto = num(it.idProduto);
    if (filial === null || idProduto === null) continue;
    const k = chaveFilialProduto(filial, idProduto);
    let r = mapa.get(k);
    if (!r) {
      r = { saldoFilial: 0, somaConsumoLocais: 0, consumoRpc: null, diasConsumo: num(it.diasConsumo) || DIAS_CONSUMO };
      mapa.set(k, r);
    }
    r.saldoFilial += num(it.saldo) ?? 0;
    r.somaConsumoLocais += num(it.consumo) ?? 0;
    const cf = num(it.consumoFilial);
    if (r.consumoRpc === null && cf !== null) r.consumoRpc = cf;
  }
  const out = new Map();
  for (const [k, r] of mapa) {
    const rpc = r.consumoRpc !== null;
    out.set(k, {
      consumoFilial: rpc ? r.consumoRpc : r.somaConsumoLocais,
      saldoFilial: r.saldoFilial,
      fonteConsumoFilial: rpc ? "rpc" : "kardex",
      diasConsumo: r.diasConsumo,
    });
  }
  return out;
}

// Grava em CADA linha consumoFilial, saldoFilial, fonteConsumoFilial e recalcula consumoAnual,
// consumoMensal, consumoMedio, baseConsumo e coberturaDias sobre a base da FILIAL (o saldo e o
// `consumo` do local continuam na linha, para auditoria). Não muta a entrada.
function aplicarConsumoPorFilial(itens) {
  if (!Array.isArray(itens)) return [];
  const resumo = resumirConsumoPorFilial(itens);
  return itens.map((it) => {
    if (!it || typeof it !== "object") return it;
    const r = resumo.get(chaveFilialProduto(it.filial, it.idProduto));
    if (!r) return { ...it };
    const diasConsumo = num(it.diasConsumo) || r.diasConsumo;
    return {
      ...it,
      consumoFilial: r.consumoFilial,
      saldoFilial: r.saldoFilial,
      fonteConsumoFilial: r.fonteConsumoFilial,
      ...metricasConsumo({ consumoJanela: r.consumoFilial, saldo: r.saldoFilial, diasConsumo, idGrupo: it.idGrupo }),
    };
  });
}

// Fonte do consumo para a resposta da rota: "utilizacao-com-destino" se alguma linha trouxe
// consumoFilial da RPC nova; senão "kardex-f_util".
function fonteConsumo(itens) {
  const rpc = (Array.isArray(itens) ? itens : []).some((i) => i && i.fonteConsumoFilial === "rpc");
  return rpc ? "utilizacao-com-destino" : "kardex-f_util";
}

// Converte campos numéricos vindos como string, descarta linhas sem filial/idLocal/idProduto numéricos
// e calcula consumo/cobertura POR FILIAL (aplicarConsumoPorFilial). `consumo` = F_UTIL do local
// (mantido para auditoria; não é mais a base do consumo médio).
function enriquecerSaldos(linhas) {
  if (!Array.isArray(linhas)) return [];
  const out = [];
  for (const l of linhas) {
    if (!l || typeof l !== "object") continue;
    const filial = num(l.filial), idLocal = num(l.idLocal), idProduto = num(l.idProduto);
    if (filial === null || idLocal === null || idProduto === null) continue;
    const item = {
      ...l,
      filial, idLocal, idProduto,
      idGrupo: num(l.idGrupo),
      saldo: num(l.saldo) ?? 0,
      custoMedio: num(l.custoMedio),
      valor: num(l.valor) ?? 0,
      consumo: num(l.consumo) ?? 0,
      diasConsumo: num(l.diasConsumo) || DIAS_CONSUMO,
    };
    // Campos da RPC nova: só número ou ausente (null/"" → removido, cai na soma do kardex).
    for (const k of ["consumoFilial", "consumoFilialSemDestino"]) {
      if (k in item) {
        const v = num(item[k]);
        if (v === null) delete item[k]; else item[k] = v;
      }
    }
    out.push(item);
  }
  return aplicarConsumoPorFilial(out);
}

// Cache da "foto" de saldos: uma busca em andamento compartilhada; se a busca falha e há cache
// antigo, devolve o antigo com desatualizado: true; sem cache, propaga o erro.
function criarCacheSaldos({ buscar, ttlMs = CACHE_TTL_MS, agora = Date.now } = {}) {
  if (typeof buscar !== "function") throw new Error("buscar é obrigatório");
  let estado = null;      // { itens, chaves, atualizadoEm, ts }
  let emAndamento = null;

  function snapshot(desatualizado) {
    return { itens: estado.itens, chaves: estado.chaves, atualizadoEm: estado.atualizadoEm, desatualizado };
  }

  function obter() {
    if (estado && agora() - estado.ts < ttlMs) return Promise.resolve(snapshot(false));
    if (!emAndamento) {
      emAndamento = (async () => {
        try {
          const brutas = await buscar();
          const itens = enriquecerSaldos(brutas);
          const ts = agora();
          estado = {
            itens,
            chaves: new Set(itens.map((i) => chaveItem(i.filial, i.idLocal, i.idProduto))),
            atualizadoEm: new Date(ts).toISOString(),
            ts,
          };
          return snapshot(false);
        } catch (e) {
          if (estado) return snapshot(true);
          throw e;
        } finally {
          emAndamento = null;
        }
      })();
    }
    return emAndamento;
  }

  return {
    obter,
    temCache: () => !!estado,
    limpar: () => { estado = null; },
  };
}

const RE_DATA = /^\d{4}-\d{2}-\d{2}$/;
function dataValida(s) {
  if (!RE_DATA.test(s)) return false;
  const d = new Date(s + "T00:00:00Z");
  return !isNaN(d) && d.toISOString().slice(0, 10) === s;
}

// Valida a query do extrato. Retorna { ok:true, filial, local, produto, inicio, fim } ou { ok:false, erro }.
function validarParamsExtrato(query) {
  const q = query || {};
  const txt = (v) => (Array.isArray(v) ? null : v === undefined || v === null ? "" : String(v).trim());
  const f = txt(q.filial), l = txt(q.local), p = txt(q.produto);
  if (f === null || l === null || p === null) return { ok: false, erro: "Parâmetros repetidos" };
  if (!/^\d{1,6}(\.\d{1,4})?$/.test(f)) return { ok: false, erro: "filial inválida" };
  if (!/^\d{1,12}$/.test(l)) return { ok: false, erro: "local inválido" };
  if (!/^\d{1,12}$/.test(p)) return { ok: false, erro: "produto inválido" };
  const out = { ok: true, filial: Number(f), local: Number(l), produto: Number(p), inicio: null, fim: null };
  for (const k of ["inicio", "fim"]) {
    const v = txt(q[k]);
    if (v === null) return { ok: false, erro: "Parâmetros repetidos" };
    if (v === "") continue;
    if (!dataValida(v)) return { ok: false, erro: `${k} inválido (use AAAA-MM-DD)` };
    out[k] = v;
  }
  if (out.inicio && out.fim && out.inicio > out.fim) return { ok: false, erro: "inicio maior que fim" };
  return out;
}

module.exports = {
  GRUPOS_FORA_DE_USO,
  IDS_GRUPOS_FORA_DE_USO,
  DIAS_CONSUMO,
  GRUPOS_INSUMO,
  IDS_GRUPOS_INSUMO,
  ehInsumo,
  rotuloLocal,
  aplicarSiglasLocais,
  CACHE_TTL_MS,
  enriquecerSaldos,
  chaveFilialProduto,
  metricasConsumo,
  resumirConsumoPorFilial,
  aplicarConsumoPorFilial,
  fonteConsumo,
  chaveItem,
  criarCacheSaldos,
  validarParamsExtrato,
};
