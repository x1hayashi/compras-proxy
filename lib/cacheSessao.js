// ── CACHE DE SESSÃO (token → usuário) ──
// Evita ir ao Supabase (sessoes + usuarios) em TODA requisição. Só guarda sessão válida, por até
// 30 s e nunca além de expira_em. Requisições simultâneas do mesmo token compartilham a busca.
// Cada chamada devolve uma CÓPIA rasa do usuário (quem usa pode apagar campos, ex.: senha_hash).
// limpar(): no login e quando um admin altera/exclui usuário.
const { criarCacheTtl } = require("./cacheTtl");

// buscarSessao(token) → linha de `sessoes` com `usuarios` embutido (ou null).
function criarCacheSessao({ buscarSessao, ttlMs = 30 * 1000, max = 500, agora = Date.now } = {}) {
  const cache = criarCacheTtl({ ttlMs, max, agora });
  async function produzir(token) {
    const sess = await buscarSessao(token);
    if (!sess || !sess.usuarios) return null;
    // mesma regra de antes: new Date(expira_em) < agora → sem sessão
    const expira = new Date(sess.expira_em).getTime();
    if (expira < agora()) return null;
    return { usuario: { ...sess.usuarios }, expira: Number.isNaN(expira) ? Infinity : expira };
  }
  async function obter(token) {
    if (!token) return null;
    const r = await cache.obter(token, () => produzir(token), {
      validade: (v) => (v ? Math.min(agora() + ttlMs, v.expira) : 0),
    });
    return r ? { ...r.usuario } : null;
  }
  return { obter, limpar: () => cache.limpar(), get tamanho() { return cache.tamanho; } };
}

module.exports = { criarCacheSessao };
