// ── PERÍODO DO HISTÓRICO ──
// O front sempre manda ?inicio=AAAA-MM-DD&fim=AAAA-MM-DD (padrão: hoje−90 … hoje). Se o pedido é
// essa mesma janela do HIST_CACHE (90 dias, atualizado a cada 30 min), servimos do cache em vez de
// refazer a busca pesada. Tolerância de ±1 dia no início (fuso UTC do navegador × São Paulo).
const DIA_MS = 24 * 60 * 60 * 1000;

// "AAAA-MM-DD" de hoje no fuso de São Paulo.
function hojeSP(agora = Date.now()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" })
    .format(new Date(agora));
}
// dias inteiros entre duas datas "AAAA-MM-DD" (b − a); NaN se inválida.
function diasEntre(a, b) {
  const re = /^\d{4}-\d{2}-\d{2}$/;
  if (!re.test(String(a || "")) || !re.test(String(b || ""))) return NaN;
  return Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / DIA_MS);
}

// true se inicio ∈ [hoje−91, hoje−89] e fim ≥ hoje−1 (datas de São Paulo).
function periodoEhPadrao(inicio, fim, agora = Date.now()) {
  const hoje = hojeSP(agora);
  const atrasInicio = diasEntre(inicio, hoje);
  const atrasFim = diasEntre(fim, hoje);
  if (Number.isNaN(atrasInicio) || Number.isNaN(atrasFim)) return false;
  return atrasInicio >= 89 && atrasInicio <= 91 && atrasFim <= 1;
}

module.exports = { hojeSP, diasEntre, periodoEhPadrao };
