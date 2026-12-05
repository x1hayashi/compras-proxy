// Roda com: node --test. Sem rede e sem chaves.
const test = require("node:test");
const assert = require("node:assert");
const { chavePar, aplicarDecisoes, validarDecisao, tabelaAusente, linhaParaDecisao } = require("../lib/decisoesDuplicidade");

function par(idPar, rotuloPar, motivos = ["mesmo item", "mesmo dia"]) {
  return { idPar, rotuloPar, motivos, mensagem: `Possível duplicidade com ${rotuloPar}: ${motivos.join(", ")}` };
}
function card(id, pares) {
  return {
    idSolicitacaoCompra: id,
    alertaDuplicata: pares.length ? {
      idPar: pares[0].idPar, rotuloPar: pares[0].rotuloPar, motivos: pares[0].motivos,
      mensagem: `Possível duplicidade com ${pares[0].rotuloPar}${pares.length > 1 ? ` (e mais ${pares.length - 1})` : ""}: x`,
      pares,
    } : null,
  };
}
const dec = (idA, idB, decisao) => ({ idA, idB, decisao, decididoPorNome: "Ana", decididoEm: "2026-12-01T10:00:00Z", decididoPorId: "7" });
const de = (lista, id) => lista.find((c) => c.idSolicitacaoCompra === id);

test("chavePar é canônica (A–B = B–A), usa texto e rejeita vazio/igual", () => {
  assert.deepStrictEqual(chavePar("49233", "49196"), chavePar("49196", "49233"));
  assert.strictEqual(chavePar("49233", "49196").idA, "49196");
  assert.deepStrictEqual(chavePar(49196, "49233"), chavePar("49196", 49233));
  assert.strictEqual(chavePar("pedido-1", "1-p1").idA, "1-p1");
  assert.strictEqual(chavePar("1", "1"), null);
  assert.strictEqual(chavePar(1, "1"), null);
  assert.strictEqual(chavePar("", "2"), null);
  assert.strictEqual(chavePar(null, "2"), null);
  assert.strictEqual(chavePar("  ", "2"), null);
});

test("validarDecisao: aceita duplicidade/diferentes, rejeita resto", () => {
  assert.deepStrictEqual(validarDecisao({ idA: "b", idB: "a", decisao: "diferentes" }), { ok: true, idA: "a", idB: "b", decisao: "diferentes" });
  assert.ok(validarDecisao({ idA: "a", idB: "b", decisao: "duplicidade" }).ok);
  assert.ok(!validarDecisao({ idA: "a", idB: "b", decisao: "talvez" }).ok);
  assert.ok(!validarDecisao({ idA: "a", idB: "a", decisao: "duplicidade" }).ok);
  assert.ok(!validarDecisao({ idB: "a", decisao: "duplicidade" }).ok);
  assert.ok(!validarDecisao(null).ok);
});

test("tabelaAusente reconhece os erros típicos e não confunde outros", () => {
  assert.ok(tabelaAusente(new Error('Supabase 404: {"code":"42P01","message":"relation does not exist"}')));
  assert.ok(tabelaAusente(new Error('Supabase 404: {"code":"PGRST205","message":"Could not find the table \'public.duplicidade_decisoes\' in the schema cache"}')));
  assert.ok(!tabelaAusente(new Error("Supabase 500: timeout")));
  assert.ok(!tabelaAusente(null));
});

test("linhaParaDecisao converte snake_case e trata ids como texto", () => {
  assert.deepStrictEqual(linhaParaDecisao({ id_a: 1, id_b: "2", decisao: "diferentes", decidido_por_id: 5, decidido_por_nome: "Ana", decidido_em: "x" }),
    { idA: "1", idB: "2", decisao: "diferentes", decididoPorId: "5", decididoPorNome: "Ana", decididoEm: "x" });
});

test("diferentes: o par some do alerta dos DOIS cards e fica um registro discreto", () => {
  const cards = [card("1", [par("2", "Solicitação Nº 2")]), card("2", [par("1", "Solicitação Nº 1")]), card("3", [])];
  const out = aplicarDecisoes(cards, [dec("2", "1", "diferentes")]);
  assert.strictEqual(de(out, "1").alertaDuplicata, null);
  assert.strictEqual(de(out, "2").alertaDuplicata, null);
  assert.deepStrictEqual(de(out, "1").registroDuplicidade, {
    diferentes: [{ idPar: "2", rotulo: "Solicitação Nº 2", decididoPorNome: "Ana", decididoEm: "2026-12-01T10:00:00Z" }],
  });
  assert.strictEqual(de(out, "2").registroDuplicidade.diferentes[0].idPar, "1");
  assert.deepStrictEqual(de(out, "1").deteccaoDuplicata, cards[0].alertaDuplicata); // original guardado
  assert.strictEqual(de(out, "3").alertaDuplicata, null);
  assert.ok(!("registroDuplicidade" in de(out, "3")));
});

test("duplicidade: o par permanece, marcado como confirmado (par e alerta)", () => {
  const cards = [card("1", [par("2", "Solicitação Nº 2")]), card("2", [par("1", "Solicitação Nº 1")])];
  const out = aplicarDecisoes(cards, [dec("1", "2", "duplicidade")]);
  const al = de(out, "1").alertaDuplicata;
  assert.strictEqual(al.confirmado, true);
  assert.strictEqual(al.pares[0].confirmado, true);
  assert.strictEqual(al.pares[0].decididoPorNome, "Ana");
  assert.strictEqual(al.idPar, "2");
  assert.ok(al.mensagem.startsWith("Duplicidade confirmada com Solicitação Nº 2"));
  assert.strictEqual(de(out, "2").alertaDuplicata.confirmado, true);
  assert.ok(!("registroDuplicidade" in de(out, "1")));
});

test("vários pares: 'diferentes' esconde só aquele; o próximo vira o principal", () => {
  const cards = [
    card("10", [par("12", "Solicitação Nº 12"), par("11", "Solicitação Nº 11"), par("13", "Solicitação Nº 13")]),
  ];
  const out = aplicarDecisoes(cards, [dec("12", "10", "diferentes"), dec("10", "13", "duplicidade")]);
  const c = de(out, "10");
  assert.deepStrictEqual(c.alertaDuplicata.pares.map((p) => p.idPar), ["11", "13"]);
  assert.strictEqual(c.alertaDuplicata.idPar, "11");
  assert.strictEqual(c.alertaDuplicata.rotuloPar, "Solicitação Nº 11");
  assert.ok(c.alertaDuplicata.mensagem.startsWith("Possível duplicidade com Solicitação Nº 11 (e mais 1)"));
  assert.strictEqual(c.alertaDuplicata.confirmado, true); // o 13 está confirmado
  assert.ok(!c.alertaDuplicata.pares[0].confirmado);
  assert.strictEqual(c.alertaDuplicata.pares[1].confirmado, true);
  assert.deepStrictEqual(c.registroDuplicidade.diferentes.map((d) => d.idPar), ["12"]);
});

test("desfazer: sem a decisão na lista, o alerta volta igual ao da detecção", () => {
  const cards = [card("1", [par("2", "Solicitação Nº 2")]), card("2", [par("1", "Solicitação Nº 1")])];
  const out = aplicarDecisoes(cards, []);
  assert.deepStrictEqual(out, cards);
  assert.deepStrictEqual(aplicarDecisoes(cards, null), cards);
  // decisão de outro par não afeta
  const out2 = aplicarDecisoes(cards, [dec("1", "3", "diferentes")]);
  assert.deepStrictEqual(de(out2, "1").alertaDuplicata.pares.map((p) => p.idPar), ["2"]);
  assert.ok(!de(out2, "1").alertaDuplicata.confirmado);
  assert.ok(!("deteccaoDuplicata" in de(out2, "1")));
});

test("alerta antigo sem `pares` também funciona", () => {
  const antigo = { idSolicitacaoCompra: "1", alertaDuplicata: { idPar: "2", rotuloPar: "Pedido nº 2", motivos: ["mesmo item"], mensagem: "m" } };
  assert.strictEqual(aplicarDecisoes([antigo], [dec("1", "2", "diferentes")])[0].alertaDuplicata, null);
});

test("não muta cards, alertas nem pares de entrada", () => {
  const cards = [card("1", [par("2", "Solicitação Nº 2"), par("3", "Solicitação Nº 3")]), card("2", [par("1", "Solicitação Nº 1")])];
  const copia = JSON.parse(JSON.stringify(cards));
  const out = aplicarDecisoes(cards, [dec("1", "2", "diferentes"), dec("1", "3", "duplicidade")]);
  assert.deepStrictEqual(cards, copia);
  assert.notStrictEqual(out, cards);
  assert.notStrictEqual(out[0], cards[0]);
  assert.ok(!("confirmado" in cards[0].alertaDuplicata.pares[1]));
});

// ── Checagem estática das rotas (sem despejar o fonte do index.js) ──
const fonteIndex = () => require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "index.js"), "utf8");

test("index.js: GET/PUT/DELETE /gsb/duplicidade-decisoes existem, exigem sessão e tratam tabela ausente", () => {
  const fonte = fonteIndex();
  for (const m of ["GET", "PUT", "DELETE"]) {
    const marca = `req.method === "${m}" && p === "/gsb/duplicidade-decisoes"`;
    const ini = fonte.indexOf(marca);
    assert.ok(ini >= 0, `rota ${m} não encontrada`);
    const fim = fonte.indexOf("if (req.method", ini + marca.length);
    const bloco = fonte.slice(ini, fim > ini ? fim : undefined);
    assert.ok(/const user = await getSession\(req\);\s*if \(!user\) return json\(res, 401/.test(bloco), `${m} sem getSession/401`);
    if (m !== "GET") {
      assert.ok(/tabelaAusente\(e\)\) return json\(res, 503, ERRO_TABELA_DECISOES\)/.test(bloco), `${m} sem 503 TABELA_AUSENTE`);
      assert.ok(/invalidarDecisoesDuplicidade\(\)/.test(bloco), `${m} não invalida o cache`);
      assert.ok(!/e\.message/.test(bloco.replace(/String\(e && e\.message\)/g, "")), `${m} expõe erro cru`);
    }
  }
  assert.ok(/codigo: "TABELA_AUSENTE"/.test(fonte));
  assert.ok(/A tabela de decisões ainda não foi criada\./.test(fonte));
  // as decisões não são gravadas no cache dos cards
  assert.ok(!/HIST_CACHE\.data\s*=\s*[^;]*aplicarDecisoes/.test(fonte));
});

test("index.js: nenhuma chave nova no trecho das decisões", () => {
  const fonte = fonteIndex();
  const ini = fonte.indexOf("DECISÕES DE DUPLICIDADE");
  const fim = fonte.indexOf("function readBody", ini);
  const ini2 = fonte.indexOf("DECISÕES SOBRE POSSÍVEIS DUPLICIDADES");
  const fim2 = fonte.indexOf("PAGAMENTOS EM ABERTO", ini2);
  assert.ok(ini > 0 && fim > ini && ini2 > 0 && fim2 > ini2);
  const trecho = fonte.slice(ini, fim) + fonte.slice(ini2, fim2);
  assert.ok(!/eyJ[A-Za-z0-9_-]{10,}|sb_secret_|sk-[A-Za-z0-9]{10,}|https?:\/\/|apikey|service_role/i.test(trecho), "trecho contém algo com cara de credencial/URL");
});
