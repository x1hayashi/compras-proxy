// ── PERMISSÃO "pode marcar lançada" (PUT /solicitacoes/:id) ──
// Marcar como lançada (status → "lançada") e desmarcar ("lançada" → "pendente"):
//  - admin: sempre (qualquer filial);
//  - usuário com `pode_marcar_lancada === true`: só se a filial da solicitação for a dele (`user.filial`);
//    filial da solicitação desconhecida → não pode (só admin);
//  - demais: não podem.
// Cancelar e reenviar o status atual (sem mudança) não passam por aqui.
// Módulo puro (sem rede, sem index.js).

const { filialDoApp } = require("./vinculoGsb");

const LANCADA = "lançada";
const PENDENTE = "pendente";

// minúsculas, sem espaços nas pontas e sem acento ("Lançada " → "lancada")
function normStatus(s) {
  if (s == null) return "";
  return String(s).normalize("NFD").replace(/[̀-ͯ]/g, "").trim().toLowerCase();
}

function normFilial(s) {
  if (s == null) return "";
  return String(s).replace(/\s+/g, "").toUpperCase();
}

function ehLancada(s) { return normStatus(s) === normStatus(LANCADA); }
function ehPendente(s) { return normStatus(s) === PENDENTE; }

// Sigla da filial da solicitação: `filial_sigla`; sem sigla → procura no `filial_nome` (vinculoGsb.filialDoApp).
// "" quando não dá para saber.
function siglaFilialSolicitacao(solicitacao) {
  if (!solicitacao) return "";
  const sigla = normFilial(solicitacao.filial_sigla);
  if (sigla) return sigla;
  return normFilial(filialDoApp({ filial_nome: solicitacao.filial_nome }));
}

// A mudança de status marca (→ lançada) ou desmarca (lançada → pendente)? Sem mudança → false.
function mudancaEnvolveLancada(statusAtual, statusNovo) {
  if (normStatus(statusNovo) === "" || normStatus(statusAtual) === normStatus(statusNovo)) return false;
  if (ehLancada(statusNovo)) return true;
  return ehLancada(statusAtual) && ehPendente(statusNovo);
}

// O corpo traz nº/id da solicitação GSB (gravar ou trocar o vínculo)?
function corpoAlteraVinculo(body) {
  return !!(body && (body.numero_solicitacao_gsb || body.id_solicitacao_compra_gsb));
}

// O corpo do PUT pode precisar da checagem? (só então o index.js lê a linha)
function corpoPodeEnvolverLancada(body) {
  const st = body && body.status;
  return ehLancada(st) || ehPendente(st) || corpoAlteraVinculo(body);
}

function podeAlterarLancada(user, solicitacao) {
  if (!user) return false;
  if (user.admin === true) return true;
  if (user.pode_marcar_lancada !== true) return false;
  const filialUser = normFilial(user.filial);
  const filialSol = siglaFilialSolicitacao(solicitacao);
  return !!filialUser && !!filialSol && filialUser === filialSol;
}

// Decide se o PUT precisa de permissão: mudança que envolve lançada, ou nº GSB enviado junto com status "lançada".
function exigePermissaoLancada(statusAtual, body) {
  const b = body || {};
  if (mudancaEnvolveLancada(statusAtual, b.status)) return true;
  return ehLancada(b.status) && !!(b.numero_solicitacao_gsb || b.id_solicitacao_compra_gsb);
}

// Editar o vínculo GSB (nº/id) de uma solicitação já lançada — ou que vai virar lançada — exige a mesma permissão.
function exigePermissaoVinculo(statusAtual, body) {
  if (!corpoAlteraVinculo(body)) return false;
  return ehLancada(statusAtual) || ehLancada(body && body.status);
}

module.exports = {
  LANCADA, PENDENTE, ehLancada, ehPendente,
  siglaFilialSolicitacao, mudancaEnvolveLancada, corpoPodeEnvolverLancada, podeAlterarLancada, exigePermissaoLancada,
  corpoAlteraVinculo, exigePermissaoVinculo,
};
