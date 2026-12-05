// ── CACHE EM MEMÓRIA COM VALIDADE (TTL), LIMITE DE ENTRADAS E DEDUPLICAÇÃO ──
// obter(chave, produzir): devolve o valor guardado se ainda vale; senão chama produzir() UMA vez,
// mesmo com várias requisições simultâneas pela mesma chave (todas esperam a mesma promessa).
// limpar() apaga tudo e faz a busca que estiver em andamento NÃO gravar (evita dado velho).
// Erros não são guardados. Relógio injetável (agora) para testar sem esperar.
function criarCacheTtl({ ttlMs, max = 100, agora = Date.now } = {}) {
  const itens = new Map();     // chave -> { valor, ate, id }
  const pendentes = new Map(); // chave -> Promise<{ valor, id }>
  let geracao = 0;
  let seq = 0;

  function ler(chave) {
    const e = itens.get(chave);
    if (!e) return null;
    if (e.ate <= agora()) { itens.delete(chave); return null; }
    return e;
  }
  function gravar(chave, valor, ate) {
    itens.delete(chave);
    while (itens.size >= max) itens.delete(itens.keys().next().value); // sai o mais antigo
    const e = { valor, ate, id: ++seq };
    itens.set(chave, e);
    return e;
  }

  // Devolve { valor, id } (id = identifica a versão guardada; null se não foi guardada).
  // opts.validade(valor) → instante (ms) até quando vale; 0/null = não guardar.
  function obterEntrada(chave, produzir, opts = {}) {
    const e = ler(chave);
    if (e) return Promise.resolve({ valor: e.valor, id: e.id });
    const pend = pendentes.get(chave);
    if (pend) return pend;
    const g = geracao;
    const prom = Promise.resolve()
      .then(produzir)
      .then((valor) => {
        const ate = opts.validade ? opts.validade(valor) : agora() + ttlMs;
        if (g !== geracao || !ate || ate <= agora()) return { valor, id: null };
        const novo = gravar(chave, valor, ate);
        return { valor: novo.valor, id: novo.id };
      })
      .finally(() => { if (pendentes.get(chave) === prom) pendentes.delete(chave); });
    pendentes.set(chave, prom);
    return prom;
  }
  async function obter(chave, produzir, opts) {
    return (await obterEntrada(chave, produzir, opts)).valor;
  }
  function limpar() { itens.clear(); pendentes.clear(); geracao++; }

  return { obter, obterEntrada, limpar, get tamanho() { return itens.size; } };
}

module.exports = { criarCacheTtl };
