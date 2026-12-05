// ── POSSÍVEIS DUPLICATAS NO HISTÓRICO ──────────────
// Marca cards (solicitação, cotação ou pedido) que parecem duplicados de outro card da mesma lista.
// Aplicado no /gsb/historico-solicitacoes DEPOIS do aplicarEscopo (já filtrado por filial e "meus").
// Compara cards de todos os grupos/estágios entre si.
//
// Dois cards são "possíveis duplicatas" quando TODOS valem:
//  1. não são o mesmo card;
//  2. mesma filial (se os dois tiverem filialSigla);
//  3. não são vínculo legítimo da mesma cadeia:
//     - mesma solicitação (numeroSolicitacao ou id base sem o sufixo "-p…") → ignora;
//     - mesmo pedido (idPedidoCompra / numeroPedido / "pedido-123" / sufixo "-p123") → ignora;
//     - mesma cotação (numeroCotacao ou idCotacao) com itens que NÃO são essencialmente os mesmos
//       (rateio legítimo) → ignora; com itens essencialmente iguais pode sinalizar;
//  4. datas (dataPedido || dataCotacao || dataSolicitacao) a no máximo 15 dias; sem data → não sinaliza;
//  4b. MESMO FORNECEDOR (obrigatório, vale para os DOIS caminhos — ver mesmoFornecedor):
//     - se os dois cards têm algum id de fornecedor (idFichaPedido e/ou idFichaCotacao), compara só
//       por id: precisa ter um id em comum (nomes são ignorados);
//     - senão, se os dois têm algum nome (fornecedorPedido e/ou fornecedorCotacao), compara pelo
//       nome normalizado (normalizarChave): precisa ter um nome em comum;
//     - um lado só com id e o outro só com nome → sem como cruzar → NÃO sinaliza;
//     - fornecedor AUSENTE (sem id e sem nome) em um dos lados ou nos dois — p.ex. solicitação ainda
//       sem cotação — → NÃO sinaliza (preferência do pedido: sem fornecedor, sem alerta).
//     Fornecedores diferentes NUNCA são possível duplicidade. Havendo alerta, "mesmo fornecedor"
//     sempre aparece nos motivos;
//  5. Jaccard dos produtos (nome normalizado) ≥ 0,7 (itens do mesmo produto somam a quantidade);
//  6. mais da metade dos produtos em comum com quantidade igual, ±1 unidade ou até 20% de diferença;
//  7. pelo menos um sinal de apoio: mesmo setor, destino em comum, mesmo fornecedor ou observação
//     parecida. Com só 1 produto em comum, "mesmo setor" NÃO basta (quase tudo é do mesmo setor).
//     Como o mesmo fornecedor agora é obrigatório (4b), ele sempre conta como sinal de apoio.
//
// Caminho ALTERNATIVO (OU): valendo 1–4b (filial, cadeia, 15 dias, data nos dois lados, mesmo
// fornecedor) e a regra de
// rateio da mesma cotação, também sinaliza quando o mesmo produto, pelo id (`idProduto`), aparece
// nos dois cards com valor unitário igual ou com diferença relativa de até
// TOLERANCIA_VALOR_UNITARIO_REL (|a-b| / max(|a|,|b|)). Não exige Jaccard, quantidade nem sinal de
// apoio. Preço do item: `valorUnitario` (pedido) ou, se não houver, `cotacaoValorUnitario`; só vale
// preço finito e > 0. Sem idProduto ou sem preço esse caminho não dispara (não casa por nome).
// Se o mesmo idProduto tiver várias linhas, basta QUALQUER par na tolerância; o motivo usa o par
// mais próximo: "mesmo produto com valor unitário parecido: R$ 10,00 vs R$ 10,40".
// Se um card tiver vários pares, o mais forte (Jaccard, depois menos dias, depois mais sinais) vai em
// idPar/rotuloPar/mensagem/motivos e o texto ganha "(e mais N)"; `pares` traz todos, do mais forte
// ao mais fraco (cada um com idPar, rotuloPar, grupoPar, motivos, mensagem).
// Não altera os objetos recebidos (o cache do histórico é compartilhado entre usuários).

const DIAS_MAX = 15;
const JACCARD_MIN = 0.7;
const TOLERANCIA_QTD_REL = 0.2;
const TOLERANCIA_QTD_ABS = 1;
const JACCARD_OBS_MIN = 0.7;
// diferença relativa máxima do valor unitário (0,05 = 5%) no caminho "mesmo produto, preço parecido"
const TOLERANCIA_VALOR_UNITARIO_REL = 0.05;
const PALAVRAS_VAZIAS = new Set(["de", "da", "do", "das", "dos", "e", "para", "pra", "p", "a", "o", "as", "os", "em", "no", "na", "nos", "nas", "com", "por", "um", "uma"]);

// minúsculas, sem acento, espaços compactados
function normalizarTexto(t) {
  if (t == null) return "";
  return String(t)
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

// versão "só letras e números" para comparar destinos/fornecedores/obs (tira emoji e pontuação)
function normalizarChave(t) {
  return normalizarTexto(t).replace(/[^a-z0-9/]+/g, " ").replace(/\s+/g, " ").trim();
}

// "YYYY-MM-DD…" ou "DD/MM/YYYY" → dia (número inteiro desde a época, em UTC); inválido → null
function diaDoTexto(d) {
  if (d == null || d === "") return null;
  const s = String(d).trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return Date.UTC(+m[1], +m[2] - 1, +m[3]) / 86400000;
  m = s.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  if (m) return Date.UTC(+m[3], +m[2] - 1, +m[1]) / 86400000;
  const dt = new Date(s);
  if (isNaN(dt.getTime())) return null;
  return Date.UTC(dt.getFullYear(), dt.getMonth(), dt.getDate()) / 86400000;
}

function dataDoCard(c) {
  return diaDoTexto(c.dataPedido) ?? diaDoTexto(c.dataCotacao) ?? diaDoTexto(c.dataSolicitacao);
}

const GRUPOS_SOLICITACAO = ["aberto", "aprovada_sem_cotacao"];
const GRUPOS_COTACAO = ["em_cotacao", "cotacao_aprovada"];

// Mesmo estilo do título do card no front (tituloPorGrupo).
function rotuloDoCard(c) {
  if (GRUPOS_SOLICITACAO.includes(c.grupo)) return `Solicitação Nº ${c.numeroSolicitacao || c.idSolicitacaoCompra}`;
  if (GRUPOS_COTACAO.includes(c.grupo)) return `Cotação nº ${c.numeroCotacao || "—"}`;
  if (c.grupo) return `Pedido nº ${c.numeroPedido || "—"}`;
  if (c.numeroPedido) return `Pedido nº ${c.numeroPedido}`;
  if (c.numeroCotacao) return `Cotação nº ${c.numeroCotacao}`;
  return `Solicitação Nº ${c.numeroSolicitacao || c.idSolicitacaoCompra}`;
}

function numeroOuNull(v) {
  if (v == null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function addSe(set, v) {
  if (v == null || v === "") return;
  set.add(String(v));
}

function precoValido(v) {
  const n = numeroOuNull(v);
  return n != null && n > 0 ? n : null;
}

// valor unitário do item: o do pedido; se não houver, o da cotação. Sem preço válido → null.
function precoDoItem(it) {
  return precoValido(it.valorUnitario) ?? precoValido(it.cotacaoValorUnitario);
}

function difRelativa(a, b) {
  const m = Math.max(Math.abs(a), Math.abs(b));
  return m > 0 ? Math.abs(a - b) / m : 0;
}

function valorParecido(a, b) {
  return difRelativa(a, b) <= TOLERANCIA_VALOR_UNITARIO_REL + 1e-9; // folga só para arredondamento
}

// Par de preços mais próximo entre os mesmos idProduto dos dois cards que esteja na tolerância.
// Devolve { idProduto, a, b, dif } ou null.
function melhorPrecoParecido(pa, pb) {
  let melhor = null;
  for (const [idProd, va] of pa) {
    const vb = pb.get(idProd);
    if (!vb) continue;
    for (const x of va) {
      for (const y of vb) {
        if (!valorParecido(x, y)) continue;
        const dif = difRelativa(x, y);
        if (!melhor || dif < melhor.dif) melhor = { idProduto: idProd, a: x, b: y, dif };
      }
    }
  }
  return melhor;
}

function formatarReais(v) {
  const n = Number(v);
  let txt;
  try {
    txt = n.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 4 });
  } catch (_) {
    txt = n.toFixed(2).replace(".", ",");
  }
  return `R$ ${txt}`;
}

function motivoValorUnitario(m) {
  return `mesmo produto com valor unitário parecido: ${formatarReais(m.a)} vs ${formatarReais(m.b)}`;
}

function separarDestinos(texto) {
  if (texto == null) return [];
  return String(texto).split(/\s*,\s*/);
}

function tokensObs(t) {
  return normalizarChave(t).split(" ").filter((w) => w && !PALAVRAS_VAZIAS.has(w));
}

// Pré-calcula o que é comparado em cada card.
function caracteristicas(c, indice) {
  const produtos = new Map(); // nome normalizado -> { qtd, temQtd }
  const solicitacoes = new Set();
  const pedidos = new Set();
  const numPedidos = new Set();
  const cotacoes = new Set();
  const numCotacoes = new Set();
  const destinos = new Set();
  const fornecedores = new Set();
  const precos = new Map(); // idProduto (texto) -> [valores unitários > 0]

  const id = c.idSolicitacaoCompra == null ? "" : String(c.idSolicitacaoCompra);
  let m;
  if ((m = id.match(/^pedido-(.+)$/))) addSe(pedidos, m[1]);
  else if ((m = id.match(/^cotacao-(.+)$/))) addSe(cotacoes, m[1]);
  else if ((m = id.match(/^(.+?)-p(.+)$/))) { addSe(solicitacoes, "id:" + m[1]); addSe(pedidos, m[2]); }
  else addSe(solicitacoes, "id:" + id);
  if (c.numeroSolicitacao != null && c.numeroSolicitacao !== "") solicitacoes.add("num:" + c.numeroSolicitacao);
  addSe(pedidos, c.idPedidoCompra);
  addSe(numPedidos, c.numeroPedido);
  addSe(numCotacoes, c.numeroCotacao);
  separarDestinos(c.destinosPedido).forEach((d) => { const k = normalizarChave(d); if (k) destinos.add(k); });
  [c.fornecedorPedido, c.fornecedorCotacao].forEach((f) => { const k = normalizarChave(f); if (k) fornecedores.add(k); });
  const idsFornecedor = new Set();
  addSe(idsFornecedor, c.idFichaPedido);
  addSe(idsFornecedor, c.idFichaCotacao);

  (Array.isArray(c.itens) ? c.itens : []).forEach((it) => {
    if (!it) return;
    addSe(pedidos, it.idPedidoCompra);
    addSe(cotacoes, it.idCotacao);
    separarDestinos(it.destino).forEach((d) => { const k = normalizarChave(d); if (k) destinos.add(k); });
    if (it.idProduto != null && it.idProduto !== "") {
      const preco = precoDoItem(it);
      if (preco != null) {
        const k = String(it.idProduto);
        if (!precos.has(k)) precos.set(k, []);
        precos.get(k).push(preco);
      }
    }
    const nome = normalizarTexto(it.produto);
    if (!nome) return;
    const q = numeroOuNull(it.quantidade);
    const atual = produtos.get(nome) || { qtd: 0, temQtd: false };
    if (q != null) { atual.qtd += q; atual.temQtd = true; }
    produtos.set(nome, atual);
  });

  const obs = [c.obs, c.obsCotacao, c.obsPedido]
    .map((o) => ({ chave: normalizarChave(o), tokens: tokensObs(o) }))
    .filter((o) => o.chave);

  return {
    card: c, indice, dia: dataDoCard(c), filial: c.filialSigla || null,
    setor: normalizarTexto(c.setorNome), produtos, precos, solicitacoes, pedidos, numPedidos,
    cotacoes, numCotacoes, destinos, fornecedores, idsFornecedor, obs, rotulo: rotuloDoCard(c),
  };
}

// Regra 4b (função pura). Recebe { idsFornecedor: Set, fornecedores: Set } de cada card.
// Os dois com id → só por id; senão os dois com nome → pelo nome normalizado; senão (algum lado
// sem fornecedor, ou um só com id e o outro só com nome) → false (não sinaliza).
function mesmoFornecedor(a, b) {
  if (a.idsFornecedor.size && b.idsFornecedor.size) return intersecta(a.idsFornecedor, b.idsFornecedor);
  if (a.fornecedores.size && b.fornecedores.size) return intersecta(a.fornecedores, b.fornecedores);
  return false;
}

// Atalho para comparar dois cards crus (usa caracteristicas).
function mesmoFornecedorCards(ca, cb) {
  return mesmoFornecedor(caracteristicas(ca || {}, 0), caracteristicas(cb || {}, 1));
}

function intersecta(a, b) {
  for (const x of a) if (b.has(x)) return true;
  return false;
}

function qtdParecida(a, b) {
  if (!a.temQtd && !b.temQtd) return true;
  if (!a.temQtd || !b.temQtd) return false;
  const dif = Math.abs(a.qtd - b.qtd);
  if (dif <= TOLERANCIA_QTD_ABS) return true;
  return dif <= TOLERANCIA_QTD_REL * Math.max(Math.abs(a.qtd), Math.abs(b.qtd));
}

function jaccard(a, b) {
  if (!a.size && !b.size) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

function obsParecida(oa, ob) {
  for (const a of oa) {
    for (const b of ob) {
      if (a.chave === b.chave) return true;
      const [menor, maior] = a.chave.length <= b.chave.length ? [a.chave, b.chave] : [b.chave, a.chave];
      if (menor.length >= 5 && maior.includes(menor)) return true;
      const ta = new Set(a.tokens), tb = new Set(b.tokens);
      if (ta.size && tb.size && jaccard(ta, tb) >= JACCARD_OBS_MIN) return true;
    }
  }
  return false;
}

// Compara dois cards; devolve null ou { jaccard, dias, sinais, motivos }.
function compararCards(a, b) {
  if (a === b || a.card === b.card) return null;
  // 1. mesmo card (mesmo id)
  if (a.card.idSolicitacaoCompra != null && String(a.card.idSolicitacaoCompra) === String(b.card.idSolicitacaoCompra)) return null;
  // 2. filial
  if (a.filial && b.filial && a.filial !== b.filial) return null;
  // 3. cadeia: mesma solicitação / mesmo pedido
  if (intersecta(a.solicitacoes, b.solicitacoes)) return null;
  if (intersecta(a.pedidos, b.pedidos) || intersecta(a.numPedidos, b.numPedidos)) return null;
  // 4. datas
  if (a.dia == null || b.dia == null) return null;
  const dias = Math.round(Math.abs(a.dia - b.dia));
  if (dias > DIAS_MAX) return null;
  // 4b. mesmo fornecedor é obrigatório (por id ou por nome; ausente de um lado → não sinaliza)
  if (!mesmoFornecedor(a, b)) return null;
  // 5. produtos
  const nomesA = new Set(a.produtos.keys()), nomesB = new Set(b.produtos.keys());
  const jac = jaccard(nomesA, nomesB);
  const comuns = [...nomesA].filter((n) => nomesB.has(n));
  const parecidas = comuns.filter((n) => qtdParecida(a.produtos.get(n), b.produtos.get(n)));
  // caminho alternativo: mesmo idProduto com valor unitário parecido
  const preco = melhorPrecoParecido(a.precos, b.precos);
  // 3. (cont.) mesma cotação: só sinaliza se os itens forem essencialmente os mesmos (vale p/ os 2 caminhos)
  const mesmaCotacao = intersecta(a.cotacoes, b.cotacoes) || intersecta(a.numCotacoes, b.numCotacoes);
  if (mesmaCotacao && !(jac === 1 && comuns.length > 0 && parecidas.length === comuns.length)) return null;
  // 7. sinais de apoio
  const mesmoSetor = !!(a.setor && b.setor && a.setor === b.setor);
  const mesmoDestino = intersecta(a.destinos, b.destinos);
  const mesmoForn = true; // garantido pela regra 4b acima
  const obsIgual = !!(a.obs.length && b.obs.length && obsParecida(a.obs, b.obs));
  const fortes = [mesmoDestino, mesmoForn, obsIgual].filter(Boolean).length;
  const apoioOk = comuns.length >= 2 ? (mesmoSetor || fortes > 0) : fortes > 0;
  // caminho original: Jaccard ≥ 0,7 (5), maioria estrita das quantidades parecidas (6) e apoio (7)
  const porNome = jac >= JACCARD_MIN && comuns.length > 0 && parecidas.length * 2 > comuns.length && apoioOk;
  if (!porNome && !preco) return null;

  const motivos = [];
  if (porNome) {
    const qtdsIguais = comuns.every((n) => {
      const pa = a.produtos.get(n), pb = b.produtos.get(n);
      return pa.temQtd === pb.temQtd && pa.qtd === pb.qtd;
    });
    if (jac === 1) motivos.push(comuns.length === 1 ? "mesmo item" : `mesmos ${comuns.length} itens`);
    else motivos.push(`${comuns.length} ${comuns.length === 1 ? "item" : "itens"} em comum`);
    motivos.push(qtdsIguais ? "mesmas quantidades" : "quantidades parecidas");
    if (mesmoSetor) motivos.push("mesmo setor");
    if (mesmoDestino) motivos.push("mesmo destino");
    if (mesmoForn) motivos.push("mesmo fornecedor");
    if (obsIgual) motivos.push("observação parecida");
  } else {
    motivos.push("mesmo fornecedor");
  }
  if (preco) motivos.push(motivoValorUnitario(preco));
  if (mesmaCotacao) motivos.push("mesma cotação");
  motivos.push(dias === 0 ? "mesmo dia" : `${dias} ${dias === 1 ? "dia" : "dias"} de diferença`);

  return { jaccard: jac, dias, sinais: (mesmoSetor ? 1 : 0) + fortes, motivos, porNome, porValorUnitario: !!preco };
}

function montarMensagem(rotuloPar, motivos, extras) {
  const mais = extras > 0 ? ` (e mais ${extras})` : "";
  return `Possível duplicidade com ${rotuloPar}${mais}: ${motivos.join(", ")}`;
}

function maisForte(x, y) {
  if (x.r.jaccard !== y.r.jaccard) return x.r.jaccard > y.r.jaccard ? x : y;
  if (x.r.dias !== y.r.dias) return x.r.dias < y.r.dias ? x : y;
  if (x.r.sinais !== y.r.sinais) return x.r.sinais > y.r.sinais ? x : y;
  return x.outro.indice <= y.outro.indice ? x : y; // estável
}

// Ordena do mais forte ao mais fraco, com o mesmo critério de maisForte (estável pelo índice).
function ordenarPares(ps) {
  return ps.slice().sort((x, y) => (maisForte(x, y) === x ? -1 : 1));
}

// Devolve uma NOVA lista com cópias rasas dos cards, cada uma com `alertaDuplicata` ({...} ou null).
function marcarDuplicatas(lista) {
  const cards = Array.isArray(lista) ? lista : [];
  const feats = cards.map((c, i) => caracteristicas(c || {}, i));
  // índice produto -> cards que o têm (só compara quem divide ao menos um produto, por nome
  // ou por idProduto com preço)
  const porProduto = new Map();
  const chavesDe = (f) => [...[...f.produtos.keys()].map((n) => "n:" + n), ...[...f.precos.keys()].map((k) => "id:" + k)];
  feats.forEach((f) => chavesDe(f).forEach((ch) => {
    if (!porProduto.has(ch)) porProduto.set(ch, []);
    porProduto.get(ch).push(f);
  }));
  const pares = feats.map(() => []);
  feats.forEach((a) => {
    const candidatos = new Set();
    chavesDe(a).forEach((ch) => porProduto.get(ch).forEach((b) => { if (b.indice > a.indice) candidatos.add(b); }));
    candidatos.forEach((b) => {
      const r = compararCards(a, b);
      if (!r) return;
      pares[a.indice].push({ outro: b, r });
      pares[b.indice].push({ outro: a, r });
    });
  });
  return cards.map((c, i) => {
    const ps = pares[i];
    if (!ps.length) return { ...c, alertaDuplicata: null };
    const ordenados = ordenarPares(ps);
    const melhor = ordenados[0];
    const rotuloPar = melhor.outro.rotulo;
    return {
      ...c,
      alertaDuplicata: {
        idPar: melhor.outro.card.idSolicitacaoCompra,
        rotuloPar,
        mensagem: montarMensagem(rotuloPar, melhor.r.motivos, ps.length - 1),
        motivos: melhor.r.motivos,
        // todos os pares, do mais forte ao mais fraco (o primeiro é o da `mensagem`)
        pares: ordenados.map((x) => ({
          idPar: x.outro.card.idSolicitacaoCompra,
          rotuloPar: x.outro.rotulo,
          grupoPar: x.outro.card.grupo || null,
          motivos: x.r.motivos.slice(),
          mensagem: montarMensagem(x.outro.rotulo, x.r.motivos, 0),
        })),
      },
    };
  });
}

module.exports = {
  marcarDuplicatas, compararCards, caracteristicas, montarMensagem, normalizarTexto, rotuloDoCard, diaDoTexto,
  precoDoItem, formatarReais, TOLERANCIA_VALOR_UNITARIO_REL, DIAS_MAX, mesmoFornecedor, mesmoFornecedorCards,
};
