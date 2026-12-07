// Escopo "Minhas/Todas" das listas de leitura (solicitações, histórico, histórico no card).
// Qualquer sessão autenticada pode alternar. Defaults (sem `meus` na query):
//   - admin: vê todas (só as dele com meus=1);
//   - demais: só as dele (todas apenas com meus=0 explícito).
// Isso é só visualização: escrita/exclusão, admin e dados financeiros têm checagens próprias.
function escopoSomenteMeus(user, query) {
  const meus = String((query || {}).meus);
  if (user && user.admin) return meus === "1";
  return meus !== "0";
}

module.exports = { escopoSomenteMeus };
