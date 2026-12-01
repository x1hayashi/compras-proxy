// ── OBSERVAÇÕES (SOLICITAÇÃO E COTAÇÃO) ──────────────────────
// Solicitação: `solicitacoescompras.obs` (chave GSB `obs`) vem no cabeçalho `h` do buscarHistorico.
//   O front mostra esse texto no título do card ("Solicitação Nº 590 — obs").
// Cotação: `cotacoes.observacao` (chave GSB `observacao`) vem no array `cotacoes` do buscarHistorico.
//   Vai no card como `obsCotacao` (separado do `obs` da solicitação) e o front mostra
//   no título dos cards em cotação ("Cotação nº 123 — observação").
// Fica fora do index.js para ser testável sem subir o servidor.

// Texto aparado; vazio, só espaços, nulo ou não-texto → null.
function normalizarObs(obs) {
  if (obs == null) return null;
  const t = String(obs).trim();
  return t ? t : null;
}

// Observação da cotação: lê `observacao` do registro de `cotacoes` (nunca o `obs` da solicitação).
function obsDaCotacao(c) {
  return c ? normalizarObs(c.observacao) : null;
}

module.exports = { normalizarObs, obsDaCotacao };
