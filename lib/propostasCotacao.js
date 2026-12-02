// Matriz de cotação do Histórico: uma coluna por PROPOSTA (linha de cotacaoFornecedor),
// não por nome de fornecedor. O mesmo fornecedor pode mandar 2+ propostas (marcas
// diferentes) na mesma cotação; agrupar pelo nome fazia uma sobrescrever a outra.
//
// Cada item tem `propostasCotacao: [{ idCotacaoFornecedor, idFicha, fornecedor,
// valorUnitario, valorTotal, aprovado, observacao, marcaObservacao }]`.
//
// O front (compras/index.html) tem uma cópia equivalente destas funções — mantenha
// as duas com a mesma regra.

function textoLimpo(v) {
  return v == null ? "" : String(v).trim();
}

function nomeFornecedor(p) {
  return textoLimpo(p && p.fornecedor) || "Fornecedor";
}

// Chave base da proposta: idCotacaoFornecedor; sem ele (dado antigo), uma combinação
// que ainda separa propostas do mesmo fornecedor (nunca o nome sozinho).
function chaveBase(p) {
  if (p && p.idCotacaoFornecedor != null && p.idCotacaoFornecedor !== "") return `id:${p.idCotacaoFornecedor}`;
  return [
    "sem-id",
    nomeFornecedor(p),
    textoLimpo(p && p.marcaObservacao),
    p && p.idFicha != null ? p.idFicha : "",
    p && p.valorUnitario != null ? Number(p.valorUnitario) : "",
    p && p.valorTotal != null ? Number(p.valorTotal) : "",
  ].join("|");
}

// [{ chave, proposta }] de um item. Se duas propostas do item caírem na mesma chave
// (dado antigo idêntico), a 2ª ganha sufixo "#2" e assim por diante — nada se perde.
function propostasComChave(item) {
  const vistos = new Map();
  return ((item && item.propostasCotacao) || []).filter(Boolean).map((p) => {
    const base = chaveBase(p);
    const n = (vistos.get(base) || 0) + 1;
    vistos.set(base, n);
    return { chave: n === 1 ? base : `${base}#${n}`, proposta: p };
  });
}

function compararTexto(a, b) {
  return a.localeCompare(b, "pt-BR", { sensitivity: "base" });
}

function compararId(a, b) {
  const na = Number(a), nb = Number(b);
  const aOk = a != null && a !== "" && Number.isFinite(na);
  const bOk = b != null && b !== "" && Number.isFinite(nb);
  if (aOk && bOk) return na - nb;
  if (aOk !== bOk) return aOk ? -1 : 1;
  return compararTexto(textoLimpo(a), textoLimpo(b));
}

// Colunas da matriz, ordenadas por fornecedor, marca, idCotacaoFornecedor.
// Cada coluna: { chave, idCotacaoFornecedor, idFicha, fornecedor, marca, observacao, rotulo }.
// `marca` só é preenchida quando a proposta tem uma única marca em todos os itens.
function montarColunas(itens) {
  const porChave = new Map();
  (itens || []).forEach((it) => {
    propostasComChave(it).forEach(({ chave, proposta: p }) => {
      let col = porChave.get(chave);
      if (!col) {
        col = {
          chave,
          idCotacaoFornecedor: p.idCotacaoFornecedor != null ? p.idCotacaoFornecedor : null,
          idFicha: p.idFicha != null ? p.idFicha : null,
          fornecedor: nomeFornecedor(p),
          marcas: new Set(),
          observacao: null,
        };
        porChave.set(chave, col);
      }
      const marca = textoLimpo(p.marcaObservacao);
      if (marca) col.marcas.add(marca);
      if (!col.observacao && textoLimpo(p.observacao)) col.observacao = textoLimpo(p.observacao);
    });
  });

  const colunas = Array.from(porChave.values()).map(({ marcas, ...c }) => ({
    ...c,
    marca: marcas.size === 1 ? Array.from(marcas)[0] : "",
  }));
  colunas.sort((a, b) =>
    compararTexto(a.fornecedor, b.fornecedor)
    || compararTexto(a.marca, b.marca)
    || compararId(a.idCotacaoFornecedor, b.idCotacaoFornecedor)
    || compararTexto(a.chave, b.chave));

  const totalPorFornecedor = new Map();
  colunas.forEach((c) => totalPorFornecedor.set(c.fornecedor, (totalPorFornecedor.get(c.fornecedor) || 0) + 1));
  const posPorFornecedor = new Map();
  colunas.forEach((c) => {
    const pos = (posPorFornecedor.get(c.fornecedor) || 0) + 1;
    posPorFornecedor.set(c.fornecedor, pos);
    c.rotulo = rotuloColuna(c, pos, totalPorFornecedor.get(c.fornecedor));
  });
  return colunas;
}

// "Fornecedor — MARCA"; sem marca e com 2+ propostas do fornecedor: "Fornecedor (proposta N)";
// sem marca e proposta única: só o nome.
function rotuloColuna(coluna, posicao, qtdDoFornecedor) {
  if (coluna.marca) return `${coluna.fornecedor} — ${coluna.marca}`;
  if (qtdDoFornecedor > 1) return `${coluna.fornecedor} (proposta ${posicao})`;
  return coluna.fornecedor;
}

// A proposta daquele item que pertence à coluna (ou null).
function propostaDaColuna(item, coluna) {
  const achada = propostasComChave(item).find((x) => x.chave === coluna.chave);
  return achada ? achada.proposta : null;
}

function temPreco(p) {
  return !!p && p.valorUnitario != null && Number(p.valorUnitario) > 0;
}

// Menor unitário (> 0) entre TODAS as propostas do item; Infinity se não houver.
function menorUnitario(item) {
  let menor = Infinity;
  ((item && item.propostasCotacao) || []).forEach((p) => {
    if (temPreco(p) && Number(p.valorUnitario) < menor) menor = Number(p.valorUnitario);
  });
  return menor;
}

// Soma do valorTotal da coluna em todos os itens.
function totalDaColuna(itens, coluna) {
  let soma = 0;
  (itens || []).forEach((it) => {
    const p = propostaDaColuna(it, coluna);
    if (p && p.valorTotal != null) soma += Number(p.valorTotal) || 0;
  });
  return soma;
}

// Menor total (> 0) entre as colunas; Infinity se nenhuma tiver total.
function menorTotal(totais) {
  const validos = (totais || []).filter((v) => v > 0);
  return validos.length ? Math.min(...validos) : Infinity;
}

module.exports = {
  chaveBase,
  propostasComChave,
  montarColunas,
  rotuloColuna,
  propostaDaColuna,
  menorUnitario,
  totalDaColuna,
  menorTotal,
  temPreco,
};
