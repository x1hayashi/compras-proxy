// ── SETOR DE CONSUMO ─────────────────────────────────────────
// Resolve idSetor → nomeSetor a partir do cadastro de setores do GSB (CACHE.setores:
// { idSetor, idFilial, nomeSetor, status }). Usado para pôr `setorNome` nos cards do Histórico,
// que o front usa no filtro "Setor de consumo". Fica fora do index.js para ser testável sem subir o servidor.

// Monta a função de resolução. Ids são comparados como string (o GSB/DW pode devolver número ou texto).
// Id desconhecido, nulo ou setor sem nome → null.
function criarResolvedorSetor(setores) {
  const mapa = new Map();
  (setores || []).forEach((s) => {
    if (!s || s.idSetor == null) return;
    const nome = typeof s.nomeSetor === "string" ? s.nomeSetor.trim() : "";
    if (nome) mapa.set(String(s.idSetor), nome);
  });
  return function nomeDoSetor(idSetor) {
    if (idSetor == null || idSetor === "") return null;
    return mapa.get(String(idSetor)) || null;
  };
}

// Acrescenta `setorNome` ao card (mesmo objeto, sem mexer nos outros campos) e o devolve.
function incluirSetorNome(card, idSetor, nomeDoSetor) {
  card.setorNome = nomeDoSetor(idSetor);
  return card;
}

module.exports = { criarResolvedorSetor, incluirSetorNome };
