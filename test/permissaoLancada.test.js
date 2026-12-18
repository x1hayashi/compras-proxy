// Roda com: node --test. Permissão "pode marcar lançada" (lib/permissaoLancada.js) + checagens estáticas
// no index.js (que sobe o servidor ao ser importado; por isso só lê o texto e nunca despeja o fonte).
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const {
  podeAlterarLancada, siglaFilialSolicitacao, mudancaEnvolveLancada, exigePermissaoLancada, corpoPodeEnvolverLancada,
} = require("../lib/permissaoLancada");

const admin = { id: 1, admin: true, filial: "HBA" };
const portadorHgo = { id: 2, admin: false, filial: "HGO", pode_marcar_lancada: true };
const comumHgo = { id: 3, admin: false, filial: "HGO", pode_marcar_lancada: false };
const semColuna = { id: 4, admin: false, filial: "HGO" };
const solHgo = { id: 10, status: "pendente", filial_sigla: "HGO", filial_nome: "Hayashi Goiás" };
const solHba = { id: 11, status: "pendente", filial_sigla: "HBA", filial_nome: "Hayashi Bahia" };

test("admin pode em outra filial", () => {
  assert.strictEqual(podeAlterarLancada(admin, solHgo), true);
  assert.strictEqual(podeAlterarLancada(admin, null), true);
});

test("portador da permissão: mesma filial pode (sem caixa/espaços)", () => {
  assert.strictEqual(podeAlterarLancada(portadorHgo, solHgo), true);
  assert.strictEqual(podeAlterarLancada({ ...portadorHgo, filial: " hgo " }, { filial_sigla: "Hgo" }), true);
});

test("portador da permissão: outra filial não pode", () => {
  assert.strictEqual(podeAlterarLancada(portadorHgo, solHba), false);
});

test("sem permissão não pode; coluna ausente/null = false", () => {
  assert.strictEqual(podeAlterarLancada(comumHgo, solHgo), false);
  assert.strictEqual(podeAlterarLancada(semColuna, solHgo), false);
  assert.strictEqual(podeAlterarLancada({ ...semColuna, pode_marcar_lancada: null }, solHgo), false);
  assert.strictEqual(podeAlterarLancada({ ...semColuna, pode_marcar_lancada: "true" }, solHgo), false);
  assert.strictEqual(podeAlterarLancada(null, solHgo), false);
});

test("filial_sigla nula: procura no filial_nome (HGO)", () => {
  const antiga = { filial_sigla: null, filial_nome: "Fazenda X (HGO)" };
  assert.strictEqual(siglaFilialSolicitacao(antiga), "HGO");
  assert.strictEqual(podeAlterarLancada(portadorHgo, antiga), true);
});

test("filial desconhecida: portador não pode, admin pode", () => {
  for (const sol of [{ filial_sigla: null, filial_nome: "Sem filial" }, { filial_nome: "HGO e HBA" }, {}, null]) {
    assert.strictEqual(siglaFilialSolicitacao(sol), "");
    assert.strictEqual(podeAlterarLancada(portadorHgo, sol), false);
    assert.strictEqual(podeAlterarLancada(admin, sol), true);
  }
  assert.strictEqual(podeAlterarLancada({ ...portadorHgo, filial: null }, solHgo), false);
});

test("mudancaEnvolveLancada: marcar e desmarcar", () => {
  assert.strictEqual(mudancaEnvolveLancada("pendente", "lançada"), true);
  assert.strictEqual(mudancaEnvolveLancada(null, "lançada"), true);
  assert.strictEqual(mudancaEnvolveLancada("lançada", "pendente"), true);
});

test("mudancaEnvolveLancada: cancelar e sem mudança não envolvem", () => {
  assert.strictEqual(mudancaEnvolveLancada("pendente", "cancelada"), false);
  assert.strictEqual(mudancaEnvolveLancada("lançada", "cancelada"), false);
  assert.strictEqual(mudancaEnvolveLancada("lançada", "lançada"), false);
  assert.strictEqual(mudancaEnvolveLancada("pendente", "pendente"), false);
  assert.strictEqual(mudancaEnvolveLancada("cancelada", "pendente"), false);
  assert.strictEqual(mudancaEnvolveLancada("lançada", undefined), false);
});

test("exigePermissaoLancada: nº GSB junto com 'lançada' exige mesmo sem mudança", () => {
  assert.strictEqual(exigePermissaoLancada("lançada", { status: "lançada" }), false);
  assert.strictEqual(exigePermissaoLancada("lançada", { status: "lançada", numero_solicitacao_gsb: "123" }), true);
  assert.strictEqual(exigePermissaoLancada("lançada", { status: "lançada", id_solicitacao_compra_gsb: 9 }), true);
  assert.strictEqual(exigePermissaoLancada("pendente", { numero_solicitacao_gsb: "123" }), false);
  assert.strictEqual(exigePermissaoLancada("lançada", { status: "cancelada" }), false);
});

test("corpoPodeEnvolverLancada: só lançada/pendente leem a linha", () => {
  assert.strictEqual(corpoPodeEnvolverLancada({ status: "lançada" }), true);
  assert.strictEqual(corpoPodeEnvolverLancada({ status: "pendente" }), true);
  assert.strictEqual(corpoPodeEnvolverLancada({ status: "cancelada" }), false);
  assert.strictEqual(corpoPodeEnvolverLancada({ id_comprador: 5 }), false);
  assert.strictEqual(corpoPodeEnvolverLancada(null), false);
});

test("index.js: PUT /solicitacoes/:id checa a permissão antes do sbPatch; admin de usuários aceita a coluna", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "index.js"), "utf8");
  const ini = src.indexOf('if (req.method === "PUT" && p.startsWith("/solicitacoes/"))');
  assert.ok(ini > 0, "bloco PUT /solicitacoes/ não encontrado");
  const bloco = src.slice(ini, src.indexOf('if (req.method === "DELETE" && p.startsWith("/solicitacoes/"))', ini));
  const i403 = bloco.indexOf("podeAlterarLancada");
  const iPatch = bloco.indexOf("sbPatch(");
  assert.ok(i403 > 0 && iPatch > i403, "checagem deve vir antes do sbPatch");
  assert.ok(bloco.includes("json(res, 403"), "deve responder 403");
  assert.ok(/status,admin,acesso_financeiro,pode_marcar_lancada/.test(src), "GET /admin/usuarios deve trazer a coluna");
  assert.ok(src.includes('typeof body.pode_marcar_lancada === "boolean"'), "PUT /admin/usuarios deve aceitar a coluna");
});

const { exigePermissaoVinculo, corpoAlteraVinculo } = require("../lib/permissaoLancada");

test("vínculo GSB: editar em solicitação lançada (ou marcando lançada) exige a permissão; pendente sem mudança não", () => {
  assert.strictEqual(corpoAlteraVinculo({ numero_solicitacao_gsb: "49608" }), true);
  assert.strictEqual(corpoAlteraVinculo({ id_solicitacao_compra_gsb: "1" }), true);
  assert.strictEqual(corpoAlteraVinculo({ status: "lançada" }), false);
  assert.strictEqual(corpoPodeEnvolverLancada({ numero_solicitacao_gsb: "49608" }), true);
  assert.strictEqual(exigePermissaoVinculo("lançada", { numero_solicitacao_gsb: "49608" }), true);
  assert.strictEqual(exigePermissaoVinculo("Lançada ", { id_solicitacao_compra_gsb: "1" }), true);
  assert.strictEqual(exigePermissaoVinculo("pendente", { status: "lançada", id_solicitacao_compra_gsb: "1" }), true);
  assert.strictEqual(exigePermissaoVinculo("pendente", { numero_solicitacao_gsb: "49608" }), false);
  assert.strictEqual(exigePermissaoVinculo("lançada", { status: "lançada" }), false);
  // portador da permissão edita vínculo só na filial dele
  assert.strictEqual(podeAlterarLancada(portadorHgo, { ...solHgo, status: "lançada" }), true);
  assert.strictEqual(podeAlterarLancada(portadorHgo, { ...solHba, status: "lançada" }), false);
  assert.strictEqual(podeAlterarLancada(comumHgo, { ...solHgo, status: "lançada" }), false);
});

test("index.js: PUT /solicitacoes/:id checa vínculo antes de gravar; rotas de vínculo usam podeAlterarLancada", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "index.js"), "utf8");
  const ini = src.indexOf('if (req.method === "PUT" && p.startsWith("/solicitacoes/"))');
  const bloco = src.slice(ini, src.indexOf('if (req.method === "DELETE" && p.startsWith("/solicitacoes/"))', ini));
  const iPerm = bloco.indexOf("exigePermissaoVinculo");
  const iResolver = bloco.indexOf("resolverVinculoSolicitacao(");
  const iPatch = bloco.indexOf("sbPatch(");
  assert.ok(iPerm > 0 && iResolver > iPerm && iPatch > iResolver, "permissão → validação/classificação → sbPatch");
  assert.ok(bloco.includes("avisoDuplicidade"));
  const put = src.slice(src.indexOf('if (req.method === "PUT" && p === "/gsb/vinculo-solicitacao")'), src.indexOf('if (req.method === "DELETE" && p === "/gsb/vinculo-solicitacao")'));
  assert.ok(put.includes("permissaoLancada.podeAlterarLancada(user, pedido)"));
  assert.ok(put.includes("status: permissaoLancada.LANCADA, id_comprador: user.id, comprador_nome: user.nome"));
  assert.strictEqual(require("../lib/permissaoLancada").LANCADA, "lançada");
});
