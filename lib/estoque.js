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

// Janela (em dias) usada para o consumo médio (saídas F_UTIL).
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

// Acrescenta consumoAnual, consumoMensal, consumoMedio/baseConsumo e coberturaDias; converte campos
// numéricos vindos como string. Linhas sem filial/idLocal/idProduto numéricos são descartadas.
//   consumoAnual  = consumo × (365 / diasConsumo)   (com a janela de 365 dias = últimos 12 meses)
//   consumoMensal = consumo / (diasConsumo / 30)
//   insumo (GRUPOS_INSUMO) → baseConsumo "ano", consumoMedio = consumoAnual; demais → "mes", consumoMensal.
//   coberturaDias = saldo / (consumo / diasConsumo) — em dias, igual para as duas bases.
function enriquecerSaldos(linhas) {
  if (!Array.isArray(linhas)) return [];
  const out = [];
  for (const l of linhas) {
    if (!l || typeof l !== "object") continue;
    const filial = num(l.filial), idLocal = num(l.idLocal), idProduto = num(l.idProduto);
    if (filial === null || idLocal === null || idProduto === null) continue;
    const saldo = num(l.saldo) ?? 0;
    const consumo = num(l.consumo) ?? 0;
    const diasConsumo = num(l.diasConsumo) || DIAS_CONSUMO;
    const item = {
      ...l,
      filial, idLocal, idProduto,
      idGrupo: num(l.idGrupo),
      saldo,
      custoMedio: num(l.custoMedio),
      valor: num(l.valor) ?? 0,
      consumo,
      diasConsumo,
    };
    const temConsumo = consumo > 0 && diasConsumo > 0;
    item.consumoAnual = temConsumo ? consumo * (365 / diasConsumo) : 0;
    item.consumoMensal = temConsumo ? consumo / (diasConsumo / 30) : 0;
    const insumo = ehInsumo(item.idGrupo);
    item.baseConsumo = insumo ? "ano" : "mes";
    item.consumoMedio = insumo ? item.consumoAnual : item.consumoMensal;
    item.coberturaDias = consumo > 0 && saldo > 0 ? saldo / (consumo / diasConsumo) : null;
    out.push(item);
  }
  return out;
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
  chaveItem,
  criarCacheSaldos,
  validarParamsExtrato,
};
