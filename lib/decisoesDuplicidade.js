// ── DECISÕES SOBRE POSSÍVEIS DUPLICIDADES (Histórico) ──────
// Alguém do app olha o ⚠️ de um card e decide, para um PAR de cards:
//   "duplicidade" → o alerta continua, marcado como confirmado;
//   "diferentes"  → o par some do alerta dos dois cards (fica só um registro discreto).
// Desfazer = apagar a decisão (ela some da lista).
// Módulo puro (sem rede, sem index.js). A decisão é gravada na tabela `duplicidade_decisoes`
// do banco do app (ver o SQL entregue à parte) e vale para todos os usuários.
// O front tem um espelho mínimo de aplicarDecisoes (index.html) — mantenha os dois alinhados.

const DECISOES = ["duplicidade", "diferentes"];
const TABELA = "duplicidade_decisoes";

function idTexto(v) {
  if (v == null) return "";
  return String(v).trim();
}

// Chave canônica do par: os dois ids como texto, em ordem, para A–B = B–A.
// Devolve { idA, idB, chave } ou null (id vazio ou ids iguais).
function chavePar(idA, idB) {
  const a = idTexto(idA), b = idTexto(idB);
  if (!a || !b || a === b) return null;
  const [x, y] = a < b ? [a, b] : [b, a];
  return { idA: x, idB: y, chave: `${x}\u0000${y}` };
}

// Valida o corpo do PUT. Devolve { ok: true, idA, idB, decisao } ou { ok: false, erro }.
function validarDecisao(body) {
  const b = body || {};
  const par = chavePar(b.idA, b.idB);
  if (!par) return { ok: false, erro: "Par inválido: informe idA e idB diferentes." };
  if (par.idA.length > 200 || par.idB.length > 200) return { ok: false, erro: "Par inválido." };
  const decisao = idTexto(b.decisao);
  if (!DECISOES.includes(decisao)) return { ok: false, erro: "Decisão inválida: use \"duplicidade\" ou \"diferentes\"." };
  return { ok: true, idA: par.idA, idB: par.idB, decisao };
}

// Linha do banco (snake_case) → decisão usada pelo app (camelCase).
function linhaParaDecisao(l) {
  if (!l) return null;
  return {
    idA: idTexto(l.id_a),
    idB: idTexto(l.id_b),
    decisao: l.decisao,
    decididoPorId: l.decidido_por_id == null ? null : String(l.decidido_por_id),
    decididoPorNome: l.decidido_por_nome || null,
    decididoEm: l.decidido_em || null,
  };
}

// Erro do Supabase/PostgREST de "tabela não existe" (ainda não foi criada).
function tabelaAusente(e) {
  const m = String((e && e.message) || e || "");
  return /42P01|PGRST205|does not exist|schema cache|Could not find the table/i.test(m);
}

function mensagemAlerta(par, extras) {
  const mais = extras > 0 ? ` (e mais ${extras})` : "";
  const motivos = Array.isArray(par.motivos) && par.motivos.length ? `: ${par.motivos.join(", ")}` : "";
  const inicio = par.confirmado ? "Duplicidade confirmada com" : "Possível duplicidade com";
  return `${inicio} ${par.rotuloPar}${mais}${motivos}`;
}

// Aplica as decisões aos cards já marcados por marcarDuplicatas.
// Devolve uma NOVA lista (não muta os cards nem os alertas de entrada).
// Card tocado por alguma decisão ganha `deteccaoDuplicata` (o alerta original, sem decisões).
function aplicarDecisoes(cards, decisoes) {
  const lista = Array.isArray(cards) ? cards : [];
  const mapa = new Map();
  (Array.isArray(decisoes) ? decisoes : []).forEach((d) => {
    if (!d || !DECISOES.includes(d.decisao)) return;
    const par = chavePar(d.idA, d.idB);
    if (par) mapa.set(par.chave, d);
  });
  if (!mapa.size) return lista.slice();

  return lista.map((c) => {
    const al = c && c.alertaDuplicata;
    if (!al) return c;
    const id = c.idSolicitacaoCompra;
    const pares = Array.isArray(al.pares) && al.pares.length
      ? al.pares
      : [{ idPar: al.idPar, rotuloPar: al.rotuloPar, motivos: al.motivos }];
    const restantes = [];
    const diferentes = [];
    pares.forEach((p) => {
      const par = chavePar(id, p.idPar);
      const d = par && mapa.get(par.chave);
      if (d && d.decisao === "diferentes") {
        diferentes.push({
          idPar: p.idPar,
          rotulo: p.rotuloPar,
          decididoPorNome: d.decididoPorNome || null,
          decididoEm: d.decididoEm || null,
        });
        return;
      }
      const copia = { ...p, motivos: Array.isArray(p.motivos) ? p.motivos.slice() : p.motivos };
      if (d && d.decisao === "duplicidade") {
        copia.confirmado = true;
        copia.decididoPorNome = d.decididoPorNome || null;
        copia.decididoEm = d.decididoEm || null;
      }
      restantes.push(copia);
    });

    const out = { ...c };
    const tocado = diferentes.length > 0 || restantes.some((p) => p.confirmado);
    if (!tocado) return out;
    // detecção original (sem decisões): o front usa para reaplicar/desfazer sem recarregar o período
    out.deteccaoDuplicata = al;
    if (diferentes.length) out.registroDuplicidade = { diferentes };
    if (!restantes.length) {
      out.alertaDuplicata = null;
      return out;
    }
    const principal = restantes[0];
    out.alertaDuplicata = {
      ...al,
      idPar: principal.idPar,
      rotuloPar: principal.rotuloPar,
      motivos: principal.motivos,
      mensagem: mensagemAlerta(principal, restantes.length - 1),
      pares: restantes.map((p) => ({ ...p, mensagem: mensagemAlerta(p, 0) })),
      confirmado: restantes.some((p) => p.confirmado),
    };
    return out;
  });
}

module.exports = { DECISOES, TABELA, chavePar, validarDecisao, linhaParaDecisao, tabelaAusente, aplicarDecisoes, mensagemAlerta };
