// ── OBSERVAÇÃO DA SOLICITAÇÃO ────────────────────────────────
// `solicitacoescompras.obs` (chave GSB `obs`) vem no cabeçalho `h` do buscarHistorico.
// O front mostra esse texto no título do card ("Solicitação Nº 590 — obs").
// Fica fora do index.js para ser testável sem subir o servidor.

// Texto aparado; vazio, só espaços, nulo ou não-texto → null.
function normalizarObs(obs) {
  if (obs == null) return null;
  const t = String(obs).trim();
  return t ? t : null;
}

module.exports = { normalizarObs };
