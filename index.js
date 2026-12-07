const http   = require("http");
const https  = require("https");
const url    = require("url");
const crypto = require("crypto");
const zlib   = require("zlib");
const { sbGetAll, sbGetAllIn } = require("./lib/sbGetAll");
const { buscarCabecalhosSolicitacoes, montarSolicitacoes, chaveCacheSolicitacoes } = require("./lib/solicitacoes");
const { criarResolvedorSetor, incluirSetorNome } = require("./lib/setores");
const { normalizarObs, obsDaCotacao, obsDoPedido } = require("./lib/obs");
const { destinosDoPedido } = require("./lib/destinos");
const { completarCadeia, cruzaSemente } = require("./lib/historicoCadeia");
const { marcarDuplicatas } = require("./lib/duplicatas");
const decisoesDup = require("./lib/decisoesDuplicidade");
const vinculoGsb = require("./lib/vinculoGsb");
const estoque = require("./lib/estoque");
const gruposEstoque = require("./lib/gruposEstoque");
const { idsCobrancaCartao, pagamentoCartaoAberto, grupoPedidoEntregue } = require("./lib/cobrancaCartao");
const { enviarJson } = require("./lib/resposta");
const { criarCacheTtl } = require("./lib/cacheTtl");
const { criarCacheSessao } = require("./lib/cacheSessao");
const { periodoEhPadrao } = require("./lib/periodoHistorico");
const historicoNoCard = require("./lib/historicoNoCard");

// ── CONFIG ────────────────────────────────────────────────
const GSB_HOST  = "api-normalizada.gsbsoftware.com.br";
const GSB_AUTH  = "Basic " + Buffer.from(
  (process.env.GSB_USER || "hayashi") + ":" + (process.env.GSB_PASS || "cpjlk54*#spl89")
).toString("base64");
const GSB_CLI   = process.env.GSB_CLIENTE || "cf051147574882010032";
const GSB_TOK   = process.env.GSB_TOKEN   || "$2a$10$BueYcMU8EZboMx3Fy12S8";
const PORT      = process.env.PORT || 3000;

const SB_URL_RAW = process.env.SUPABASE_URL;
const SB_KEY      = process.env.SUPABASE_KEY;
if (!SB_URL_RAW || !SB_KEY) {
  console.warn("ATENÇÃO: defina SUPABASE_URL e SUPABASE_KEY nas env vars do Render.");
}
const SB_HOSTNAME = SB_URL_RAW ? SB_URL_RAW.replace(/^https?:\/\//, "").split("/")[0] : "";

const FILIAIS_PERMITIDAS = ["HGO", "HBA"];

// Lê uma tabela de compras do DW já no formato da API do GSB (mesmas chaves, tudo texto).
// Datas chegam no formato DDMMYYYY do GSB. Se o DW falhar, cai para a API do GSB.
// (dIniDw/dFimDw: janela usada só no DW — pagamentos/notas lá já vêm ligados aos pedidos da janela.)
async function lerTabela(nome, dIni, dFim, dIniDw, dFimDw) {
  if (DW_ATIVO) {
    try {
      const ini = formatarDataISO(parseDataGSB(dIniDw || dIni));
      const fim = formatarDataISO(parseDataGSB(dFimDw || dFim));
      const linhas = await dwRpc("app_gsb_tabela", { p_tabela: nome, p_ini: ini, p_fim: fim });
      if (Array.isArray(linhas)) return linhas;
    } catch (e) {
      console.error(`DW indisponível para ${nome}, usando API do GSB:`, e.message);
    }
  }
  return gsbGetRange(nome, dIni, dFim);
}

// ── "MINHAS": casa o usuário logado com as pessoas do GSB pelo nome ──────────
// (sem acento, caixa alta; "Ricardo Borges" bate com "RICARDO GOMES BORGES")
function tokensNomeSrv(n) {
  return String(n || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toUpperCase().split(/\s+/).filter(Boolean);
}
function ehSubsequenciaSrv(curtos, longos) {
  let i = 0;
  for (const t of longos) { if (i < curtos.length && curtos[i] === t) i++; }
  return i === curtos.length;
}
function mesmaPessoaSrv(a, b) {
  const ta = tokensNomeSrv(a), tb = tokensNomeSrv(b);
  if (!ta.length || !tb.length) return false;
  if (ta.length === 1 || tb.length === 1) return ta.join(" ") === tb.join(" ");
  return ehSubsequenciaSrv(ta, tb) || ehSubsequenciaSrv(tb, ta);
}
// Se o admin vinculou o usuário a um funcionário do GSB, usa o nome oficial dele (comparação exata);
// senão, compara pelo nome cadastrado no app (aproximado).
function solicitacaoEhDoUsuario(s, user) {
  const vinculado = user.id_funcionario_gsb
    ? (CACHE.funcionarios || []).find((f) => String(f.idFuncionario) === String(user.id_funcionario_gsb))
    : null;
  const pessoas = [s.solicitante, s.cotador, s.responsavelCotacao, s.compradorPedido, s.responsavelPedido];
  if (vinculado && vinculado.nome) {
    const alvo = tokensNomeSrv(vinculado.nome).join(" ");
    return pessoas.some((n) => tokensNomeSrv(n).join(" ") === alvo);
  }
  return pessoas.some((n) => mesmaPessoaSrv(n, user.nome));
}
// Admin vê tudo se pedir (meus=0); os demais SEMPRE só veem o que é deles.
function escopoSomenteMeus(user, query) {
  return !user.admin || String(query.meus) === "1";
}

// ── DATA WAREHOUSE (projeto Supabase "gsb-dw", carregado automaticamente do GSB) ──
// Quando DW_SUPABASE_URL e DW_SUPABASE_KEY (service_role do gsb-dw) estão definidas, as telas
// leem de lá (consulta SQL rápida). Sem elas, o app continua usando a API do GSB como antes.
const DW_URL_RAW = process.env.DW_SUPABASE_URL;
const DW_KEY = process.env.DW_SUPABASE_KEY;
const DW_HOSTNAME = DW_URL_RAW ? DW_URL_RAW.replace(/^https?:\/\//, "").split("/")[0] : "";
const DW_ATIVO = !!(DW_HOSTNAME && DW_KEY);
function dwRpc(fn, args, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(args || {});
    const req = https.request({
      hostname: DW_HOSTNAME,
      path: `/rest/v1/rpc/${fn}`,
      method: "POST",
      timeout: timeoutMs,
      headers: {
        apikey: DW_KEY,
        Authorization: `Bearer ${DW_KEY}`,
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(data),
      },
    }, (res) => {
      let chunks = "";
      res.on("data", (c) => (chunks += c));
      res.on("end", () => {
        if (res.statusCode >= 400) return reject(new Error(`DW ${res.statusCode}: ${chunks.slice(0, 300)}`));
        try { resolve(chunks ? JSON.parse(chunks) : null); } catch (e) { reject(e); }
      });
    });
    req.on("timeout", () => req.destroy(new Error("DW timeout")));
    req.on("error", reject);
    req.write(data);
    req.end();
  });
}

// ── SUPABASE REST HELPER ─────────────────────────────────────
function sbReq(method, table, body, query) {
  return new Promise((resolve, reject) => {
    let path = `/rest/v1/${table}`;
    if (query) path += `?${query}`;
    const data = body ? JSON.stringify(body) : null;
    const opts = {
      hostname: SB_HOSTNAME,
      path,
      method,
      headers: {
        apikey: SB_KEY,
        Authorization: `Bearer ${SB_KEY}`,
        "Content-Type": "application/json",
        Prefer: method === "POST" ? "return=representation" : "return=minimal",
      },
    };
    if (data) opts.headers["Content-Length"] = Buffer.byteLength(data);
    const req = https.request(opts, (res) => {
      let chunks = "";
      res.on("data", (c) => (chunks += c));
      res.on("end", () => {
        if (res.statusCode >= 400) return reject(new Error(`Supabase ${res.statusCode}: ${chunks}`));
        try { resolve(chunks ? JSON.parse(chunks) : null); } catch { resolve(null); }
      });
    });
    req.on("error", reject);
    if (data) req.write(data);
    req.end();
  });
}
const sbGet    = (table, query) => sbReq("GET", table, null, query);
const sbInsert = (table, body)  => sbReq("POST", table, body);
const sbPatch  = (table, body, query) => sbReq("PATCH", table, body, query);
const sbDelete = (table, query) => sbReq("DELETE", table, null, query);

// ── SUPABASE STORAGE (anexos das solicitações) ───────────────
// Os arquivos NÃO passam pela memória do servidor: o navegador sobe direto pro Storage usando uma
// URL assinada de upload que o backend gera, e baixa por URL assinada de leitura (curta duração).
const BUCKET_ANEXOS = "compras-anexos";
const ANEXO_MAX_BYTES = 50 * 1024 * 1024;   // fotos, PDFs, áudios e vídeos curtos
const ANEXO_MAX_POR_ITEM = 5;
const ANEXO_MAX_POR_SOLICITACAO = 8;   // áudio/foto/vídeo anexados à solicitação como um todo
const DESTINO_TIPOS = ["imobilizado", "subarea", "local", "texto"];   // "texto" = destino digitado livremente

function sbStorageReq(method, path, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const opts = {
      hostname: SB_HOSTNAME,
      path: `/storage/v1${path}`,
      method,
      headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, "Content-Type": "application/json" },
    };
    if (data) opts.headers["Content-Length"] = Buffer.byteLength(data);
    const req = https.request(opts, (res) => {
      let chunks = "";
      res.on("data", (c) => (chunks += c));
      res.on("end", () => {
        if (res.statusCode >= 400) return reject(new Error(`Storage ${res.statusCode}: ${chunks}`));
        try { resolve(chunks ? JSON.parse(chunks) : null); } catch { resolve(null); }
      });
    });
    req.on("error", reject);
    if (data) req.write(data);
    req.end();
  });
}
function nomeSeguroArquivo(nome) {
  const base = String(nome || "arquivo").normalize("NFD").replace(/[̀-ͯ]/g, "");
  return base.replace(/[^A-Za-z0-9._-]+/g, "_").slice(-80) || "arquivo";
}
async function removerArquivosStorage(caminhos) {
  if (!caminhos || !caminhos.length) return;
  try { await sbStorageReq("DELETE", `/object/${BUCKET_ANEXOS}`, { prefixes: caminhos }); }
  catch (e) { console.error("Falha ao remover arquivos do Storage:", e.message); }
}

// ── AUTH / SESSÃO ─────────────────────────────────────────
function sha256(s) { return crypto.createHash("sha256").update(s + "gsb2026").digest("hex"); }
function limparWhats(w) { return (w || "").replace(/\D/g, ""); }

// Sessão em cache (30 s, respeita expira_em; limpo no login e ao alterar/excluir usuário).
// Devolve cópia rasa do usuário a cada chamada.
const SESSOES = criarCacheSessao({
  buscarSessao: async (token) => {
    const rows = await sbGet("sessoes", `token=eq.${token}&select=*,usuarios(*)`);
    return (rows && rows[0]) || null;
  },
});
async function getSession(req) {
  const authH = req.headers["authorization"] || "";
  const token = authH.startsWith("Bearer ") ? authH.slice(7) : null;
  if (!token) return null;
  return SESSOES.obter(token);
}

// ── GSB (GET only) ─────────────────────────────────────────
function gsbGet(nome) {
  return gsbFetch(`/${nome}/${GSB_CLI}/${encodeURIComponent(GSB_TOK)}`);
}
function gsbGetRange(nome, dataInicio, dataFim) {
  return gsbFetch(`/${nome}/${dataInicio}/${dataFim}/${GSB_CLI}/${encodeURIComponent(GSB_TOK)}`);
}
function gsbFetch(gsbPath) {
  return new Promise((resolve, reject) => {
    const req = https.request(
      { hostname: GSB_HOST, path: gsbPath, method: "GET", headers: { Authorization: GSB_AUTH } },
      (res) => {
        let chunks = "";
        res.on("data", (c) => (chunks += c));
        res.on("end", () => {
          try {
            const dados = JSON.parse(chunks);
            // Algumas consultas do GSB retornam um objeto solto (não uma lista) quando só há 1 resultado —
            // normaliza sempre pra lista, já que todo o resto do código espera .map/.filter/.forEach
            resolve(Array.isArray(dados) ? dados : (dados ? [dados] : []));
          } catch (e) {
            reject(new Error(`Falha ao interpretar resposta do GSB em ${gsbPath} (status ${res.statusCode}, ${chunks.length} bytes): ${e.message}`));
          }
        });
      }
    );
    req.on("error", (e) => reject(new Error(`Falha de rede ao chamar ${gsbPath}: ${e.message}`)));
    req.setTimeout(25000, () => req.destroy(new Error(`Timeout ao chamar ${gsbPath}`)));
    req.end();
  });
}
// Busca segura: se o endpoint falhar (timeout, resposta vazia etc.), não derruba o resto — retorna [] e loga o aviso
async function gsbGetSeguro(promise, nomeParaLog) {
  try {
    return await promise;
  } catch (e) {
    console.warn(`Aviso: falha ao buscar "${nomeParaLog}" — seguindo sem esses dados. Detalhe: ${e.message}`);
    return [];
  }
}
function formatarDataGSB(d) {
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  return `${dd}${mm}${d.getFullYear()}`;
}
function formatarDataISO(d) {
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  return `${d.getFullYear()}-${mm}-${dd}`;
}
function parseDataGSB(s) {
  // aceita "DDMMYYYY" (formato da API) ou "YYYY-MM-DD" (formato de <input type=date>)
  if (/^\d{8}$/.test(s)) {
    return new Date(Number(s.slice(4, 8)), Number(s.slice(2, 4)) - 1, Number(s.slice(0, 2)));
  }
  return new Date(s + "T00:00:00");
}
function somarDias(d, dias) {
  const novo = new Date(d);
  novo.setDate(novo.getDate() + dias);
  return novo;
}
// Converte qualquer valor pra string minúscula com segurança — o GSB às vezes devolve um campo de
// status como algo que não é string (número, objeto), e (x||"").toLowerCase() quebra nesses casos
function strLower(v) {
  if (typeof v === "string") return v.toLowerCase();
  if (v == null) return "";
  try { return String(v).toLowerCase(); } catch { return ""; }
}
// Converte valor monetário no formato brasileiro ("1.234,56") para número, sem quebrar com milhar
function parseValorBR(v) {
  if (v == null) return 0;
  const s = String(v).trim();
  if (!s) return 0;
  let normalizado;
  if (s.includes(",")) {
    // formato BR: ponto = milhar, vírgula = decimal (ex: "1.234,56")
    normalizado = s.replace(/\./g, "").replace(",", ".");
  } else if (s.includes(".")) {
    // sem vírgula nenhuma: o GSB às vezes manda esse campo em formato americano
    // (ex: "101790.52"), com o ponto já sendo o separador decimal — não remover
    const partes = s.split(".");
    normalizado = (partes.length === 2 && partes[1].length <= 2) ? s : s.replace(/\./g, "");
  } else {
    normalizado = s;
  }
  const n = Number(normalizado);
  return isNaN(n) ? 0 : n;
}

// ── CACHE "QUENTE" DOS CADASTROS ──────────────────────────
// Carrega uma vez no início e atualiza em segundo plano — as buscas do usuário
// nunca esperam o GSB responder, só leem o que já está em memória.
let CACHE = {
  produtos: [],       // [{idProduto, nome: "NOMEPRODUTO-VARIEDADE", unidade, idUnidade}]
  filiais: [],        // já filtradas para HGO/HBA
  filiaisTodas: [],   // todas as filiais, sem filtro — usado pela tela de Pagamentos
  setores: [],
  unidades: [],       // [{idUnidade, nomeUnidade, siglaUnidade}] — cadastro de unidades do GSB
  funcionarios: [],
  fichas: [],
  unidadesFaturamentos: [],
  tiposMovimento: [],
  locaisEstoque: [],  // F_LOCAL_EST — destino "local de estoque" dos itens de pedido
  imobilizados: [],   // F_EQUIP — destino "imobilizado/máquina" dos itens de pedido
  anos: [],           // F_AREAS — destino "área agrícola" dos itens de pedido
  subareas: [],       // F_AREAS — complementa "anos" pro nome da subárea
  areas: [],          // F_AREAS — complementa "subareas" pro nome da área
  atualizadoEm: null,
  atualizando: false,
};

async function atualizarCache() {
  if (CACHE.atualizando) return;
  CACHE.atualizando = true;
  try {
    const [produtos, nomes, variedades, unidades, filiais, setores, funcionarios, fichas, unidadesFaturamentos, tiposMovimento, locaisEstoque, imobilizados, anos, subareas, areas] = await Promise.all([
      gsbGet("produtos"),
      gsbGet("produtosnomes"),
      gsbGet("produtosvariedades"),
      gsbGet("unidades"),
      gsbGet("filiais"),
      gsbGet("setores"),
      gsbGetSeguro(gsbGet("funcionarios"), "funcionarios"),
      gsbGetSeguro(gsbGet("fichas"), "fichas"),
      gsbGetSeguro(gsbGet("unidadesfaturamentos"), "unidadesfaturamentos"),
      gsbGetSeguro(gsbGet("tiposmovimentos"), "tiposmovimentos"),
      gsbGetSeguro(gsbGet("locaisestoques"), "locaisestoques"),
      gsbGetSeguro(gsbGet("imobilizados"), "imobilizados"),
      gsbGetSeguro(gsbGet("anos"), "anos"),
      gsbGetSeguro(gsbGet("subareas"), "subareas"),
      gsbGetSeguro(gsbGet("areas"), "areas"),
    ]);

    const nomeMap = new Map((nomes || []).map((n) => [String(n.idNomeProduto), n.nomeProduto]));
    const varMap = new Map((variedades || []).map((v) => [String(v.idVariedade), v.nomeVariedade]));
    const unidMap = new Map((unidades || []).map((u) => [String(u.idUnidade), u.siglaUnidade || u.nomeUnidade]));

    CACHE.produtos = (produtos || []).map((p) => {
      const nomeBase = nomeMap.get(String(p.idNomeProduto)) || `Produto ${p.idProduto}`;
      const variedade = p.idVariedade ? varMap.get(String(p.idVariedade)) : null;
      const nomeCompleto = variedade ? `${nomeBase}-${variedade}` : nomeBase;
      return {
        idProduto: p.idProduto,
        nome: nomeCompleto,
        idUnidade: p.idUnidade,
        unidade: unidMap.get(String(p.idUnidade)) || "",
      };
    });

    CACHE.filiais = (filiais || []).filter((f) => FILIAIS_PERMITIDAS.includes((f.siglaFilial || "").toUpperCase()));
    CACHE.filiaisTodas = filiais || [];
    CACHE.setores = setores || [];
    CACHE.funcionarios = funcionarios || [];
    CACHE.fichas = fichas || [];
    CACHE.unidadesFaturamentos = unidadesFaturamentos || [];
    CACHE.tiposMovimento = tiposMovimento || [];
    CACHE.locaisEstoque = locaisEstoque || [];
    CACHE.imobilizados = imobilizados || [];
    CACHE.anos = anos || [];
    CACHE.subareas = subareas || [];
    CACHE.areas = areas || [];
    CACHE.unidades = (unidades || []).slice().sort((a, b) => (a.siglaUnidade || "").localeCompare(b.siglaUnidade || ""));
    CACHE.atualizadoEm = new Date().toISOString();
    console.log(`Cache atualizado: ${CACHE.produtos.length} produtos, ${CACHE.filiais.length} filiais, ${CACHE.setores.length} setores`);
  } catch (e) {
    console.error("Erro ao atualizar cache do GSB:", e.message);
  } finally {
    CACHE.atualizando = false;
  }
}

(async () => {
  await atualizarCache();       // produtos/filiais/setores primeiro
  await atualizarHistorico();   // depois o histórico, já usando os produtos em cache
  if (!DW_ATIVO) await atualizarPagamentos(); // com o DW ativo, Pagamentos lê direto do banco
})();
setInterval(atualizarCache, 6 * 60 * 60 * 1000);       // atualiza a cada 6 horas
setInterval(atualizarHistorico, 30 * 60 * 1000);       // atualiza a cada 30 min
if (!DW_ATIVO) setInterval(atualizarPagamentos, 30 * 60 * 1000); // atualiza a cada 30 min (só sem DW)

// ── HISTÓRICO DE SOLICITAÇÕES (direto do GSB) ──
let HIST_CACHE = { data: [], atualizadoEm: null, atualizando: false };
// Períodos customizados do Histórico: 5 min, até 6 períodos (chave "inicio|fim"), busca compartilhada.
const HIST_PERIODO_CACHE = criarCacheTtl({ ttlMs: 5 * 60 * 1000, max: 6 });
// marcarDuplicatas(aplicarEscopo(...)) por versão dos dados + escopo; a versão muda quando os dados mudam.
const HIST_MEMO_DUP = criarCacheTtl({ ttlMs: 60 * 60 * 1000, max: 20 });
async function buscarHistorico(dataInicio, dataFim) {
  // pagamentos costuma ter data de documento bem diferente da data do pedido (parcelas, prazos etc.),
  // então busca numa janela bem mais larga que a do resto, pra não perder pagamento já quitado fora do período pedido
  const dataInicioPg = formatarDataGSB(somarDias(parseDataGSB(dataInicio), -365));
  const dataFimPg = formatarDataGSB(somarDias(parseDataGSB(dataFim), 60));

  let [headers, itens, cotacoes, cotacoesListas, pedidos, pedidosItens, cotacoesFornecedores, cotacoesProdutos, pagamentos, notasComprasItens, pedidosDestinacoes] = await Promise.all([
    gsbGetSeguro(lerTabela("solicitacoescompras", dataInicio, dataFim), "solicitacoescompras"),
    gsbGetSeguro(lerTabela("solicitacoescomprasitens", dataInicio, dataFim), "solicitacoescomprasitens"),
    gsbGetSeguro(lerTabela("cotacoes", dataInicio, dataFim), "cotacoes"),
    gsbGetSeguro(lerTabela("cotacoeslistas", dataInicio, dataFim), "cotacoeslistas"),
    gsbGetSeguro(lerTabela("pedidoscompras", dataInicio, dataFim), "pedidoscompras"),
    gsbGetSeguro(lerTabela("pedidoscomprasitens", dataInicio, dataFim), "pedidoscomprasitens"),
    gsbGetSeguro(lerTabela("cotacoesfornecedores", dataInicio, dataFim), "cotacoesfornecedores"),
    gsbGetSeguro(lerTabela("cotacoesprodutos", dataInicio, dataFim), "cotacoesprodutos"),
    gsbGetSeguro(lerTabela("pagamentos", dataInicioPg, dataFimPg, dataInicio, dataFim), "pagamentos"),
    gsbGetSeguro(lerTabela("notascomprasitens", dataInicioPg, dataFimPg, dataInicio, dataFim), "notascomprasitens"),
    gsbGetSeguro(lerTabela("pedidoscomprasdestinacoes", dataInicio, dataFim), "pedidoscomprasdestinacoes"),
  ]);
  // listas sem filtro de data (cadastros) já vêm prontas do cache compartilhado, atualizado a cada 6h —
  // evita rebuscar tudo isso do zero a cada detalhe/histórico consultado
  // tipos de cobrança cujo título é de cartão de crédito (etapa "Aguardando cartão de crédito")
  const tiposCobranca = await gsbGetSeguro(gsbGet("tiposcobrancas"), "tiposcobrancas");
  const cobrancaCartao = idsCobrancaCartao(tiposCobranca);
  const funcionarios = CACHE.funcionarios;
  const filiais = CACHE.filiaisTodas;
  const unidadesFaturamentos = CACHE.unidadesFaturamentos;
  const fichas = CACHE.fichas;

  // Um pedido/cotação do período pode apontar pra solicitação/cotação bem mais antiga (e uma
  // solicitação do período pode ter virado pedido depois). Fecha a cadeia pelos vínculos de id
  // (lib/historicoCadeia): lê só as tabelas com buraco, em fatias de data novas, e fica só com as
  // linhas vinculadas — sem trocar o dataset pela janela larga. Os cards só entram se cruzarem a
  // semente (alguma etapa/id veio na busca do período).
  const cadeia = await completarCadeia({
    lerTabela: (nome, a, b, c, d) => gsbGetSeguro(lerTabela(nome, a, b, c, d), `${nome} (cadeia)`),
    dados: {
      solicitacoescompras: headers, solicitacoescomprasitens: itens, cotacoes, cotacoeslistas: cotacoesListas,
      cotacoesfornecedores: cotacoesFornecedores, cotacoesprodutos: cotacoesProdutos, pedidoscompras: pedidos,
      pedidoscomprasitens: pedidosItens, pedidoscomprasdestinacoes: pedidosDestinacoes,
      pagamentos, notascomprasitens: notasComprasItens,
    },
    dataInicio, dataFim,
    dwAtivo: DW_ATIVO,
    faixaPagamentosLida: { ini: dataInicioPg, fim: dataFimPg },
    log: (m) => console.log(m),
  });
  ({
    solicitacoescompras: headers, solicitacoescomprasitens: itens, cotacoes, cotacoeslistas: cotacoesListas,
    cotacoesfornecedores: cotacoesFornecedores, cotacoesprodutos: cotacoesProdutos, pedidoscompras: pedidos,
    pedidoscomprasitens: pedidosItens, pedidoscomprasdestinacoes: pedidosDestinacoes,
    pagamentos, notascomprasitens: notasComprasItens,
  } = cadeia.dados);
  const semente = cadeia.semente;

  const funcMap = new Map((funcionarios || []).map((f) => [String(f.idFuncionario), f.nome]));
  const filialMap = new Map((filiais || []).map((f) => [String(f.idFilial), f.siglaFilial]));
  // idSetor -> nomeSetor (setor de consumo), pro filtro "Setor de consumo" do Histórico
  const nomeDoSetor = criarResolvedorSetor(CACHE.setores);
  const produtoMap = new Map(CACHE.produtos.map((p) => [String(p.idProduto), p]));
  const cotacaoStatusMap = new Map((cotacoes || []).map((c) => [String(c.idCotacao), c.status]));
  const cotacaoInfoMap = new Map((cotacoes || []).map((c) => [String(c.idCotacao), {
    numero: c.numeroCotacao,
    data: c.dataCotacao,
    cotador: funcMap.get(String(c.idFuncionarioCotador)) || null,
    responsavel: funcMap.get(String(c.idFuncionarioResponsavel)) || null,
    observacao: obsDaCotacao(c),
  }]));
  const pedidoStatusMap = new Map((pedidos || []).map((p) => [String(p.idPedidoCompra), p.statusPedido]));

  // ── Destino de cada item de pedido: local de estoque, imobilizado (máquina) ou área/ano agrícola ──
  const locaisEstoqueMap = new Map(CACHE.locaisEstoque.map((l) => [String(l.idLocalEstoque), l.siglaLocal || l.local || null]));
  const imobilizadosMap = new Map(CACHE.imobilizados.map((im) => [String(im.idImobilizado), im]));
  const subareasMap = new Map(CACHE.subareas.map((sa) => [String(sa.idSubArea), sa]));
  const areasMap = new Map(CACHE.areas.map((a) => [String(a.idArea), a.area || null]));
  const anosMap = new Map(CACHE.anos.map((an) => [String(an.idAno), an]));

  function textoDestino(dest) {
    if (!dest) return null;
    if (dest.idLocalEstoque) {
      const sigla = locaisEstoqueMap.get(String(dest.idLocalEstoque));
      return sigla ? `📦 ${sigla}` : `📦 Local ${dest.idLocalEstoque}`;
    }
    if (dest.idImobilizado) {
      const im = imobilizadosMap.get(String(dest.idImobilizado));
      if (!im) return `🚜 Imobilizado ${dest.idImobilizado}`;
      const nome = [im.marca, im.modelo].filter(Boolean).join(" ");
      return `🚜 ${im.numeroImobilizado ?? dest.idImobilizado}${nome ? " — " + nome : ""}`;
    }
    if (dest.idAno) {
      const an = anosMap.get(String(dest.idAno));
      const sa = an ? subareasMap.get(String(an.idSubArea)) : null;
      const areaNome = sa ? areasMap.get(String(sa.idArea)) : null;
      const partes = [areaNome, sa ? sa.subArea : null].filter(Boolean).join("-");
      const anoTxt = an ? an.ano : null;
      const label = [partes, anoTxt].filter(Boolean).join(" / ");
      return `🌱 ${label || "Área " + dest.idAno}`;
    }
    return null;
  }

  // idPedidoCompraItem -> texto de destino (junta várias destinações do mesmo item, se houver)
  const destinoPorItemPedido = new Map();
  (pedidosDestinacoes || []).forEach((d) => {
    const texto = textoDestino(d);
    if (!texto) return;
    const chave = String(d.idPedidoCompraItem);
    const lista = destinoPorItemPedido.get(chave) || [];
    lista.push(texto);
    destinoPorItemPedido.set(chave, lista);
  });
  function destinoDoItemPedido(idPedidoCompraItem) {
    if (!idPedidoCompraItem) return null;
    const lista = destinoPorItemPedido.get(String(idPedidoCompraItem));
    return lista && lista.length ? lista.join("; ") : null;
  }

  // idPedidoCompra -> [[destinos do item 1], [destinos do item 2], ...] (um elemento por idPedidoCompraItem)
  const destinosPorItemDoPedido = new Map();
  const itensPedidoVistos = new Set(); // cada idPedidoCompraItem conta uma vez
  (pedidosItens || []).forEach((pi) => {
    const idItem = String(pi.idPedidoCompraItem);
    if (itensPedidoVistos.has(idItem)) return;
    itensPedidoVistos.add(idItem);
    const chave = String(pi.idPedidoCompra);
    const lista = destinosPorItemDoPedido.get(chave) || [];
    lista.push(destinoPorItemPedido.get(String(pi.idPedidoCompraItem)) || []);
    destinosPorItemDoPedido.set(chave, lista);
  });
  // "📦 A, 🌱 B": destinos distintos do pedido, do mais frequente (em nº de itens) ao menos frequente.
  function destinosTextoDoPedido(idPedidoCompra) {
    return destinosDoPedido(destinosPorItemDoPedido.get(String(idPedidoCompra)) || []);
  }

  // idUnidadeFaturamento -> idFicha (fornecedor)
  const unidadeFaturamentoParaFicha = new Map((unidadesFaturamentos || []).map((u) => [String(u.idUnidadeFaturamento), u.idFicha]));
  const fichaNomeMap = new Map((fichas || []).map((f) => [String(f.idFicha), f.razao]));

  // idCotacaoFornecedor -> {idCotacao, idFicha}
  const cotacaoFornecedorMap = new Map((cotacoesFornecedores || []).map((cf) => [String(cf.idCotacaoFornecedor), { idCotacao: cf.idCotacao, idFicha: cf.idFicha, observacao: cf.observacao || null }]));
  // "{idCotacao}_{idProduto}" -> {valorUnitario, valorTotal, idFicha} do item aprovado (fornecedor vencedor)
  const itemCotacaoPreco = new Map();
  // "{idCotacao}_{idProduto}" -> [{idCotacaoFornecedor, idFicha, fornecedor, valorUnitario, valorTotal, aprovado, observacao, marcaObservacao}]
  // — todas as propostas (vencedoras e não vencedoras). Um fornecedor pode ter 2+ propostas (marcas): o front separa por idCotacaoFornecedor.
  const itemCotacaoTodasPropostas = new Map();
  (cotacoesProdutos || []).forEach((cp) => {
    const cf = cotacaoFornecedorMap.get(String(cp.idCotacaoFornecedor));
    if (!cf) return;
    const key = `${cf.idCotacao}_${cp.idProduto}`;
    const aprovado = strLower(cp.statusAprovado).startsWith("aprovad");
    const proposta = {
      idCotacaoFornecedor: cp.idCotacaoFornecedor,
      idFicha: cf.idFicha,
      fornecedor: fichaNomeMap.get(String(cf.idFicha)) || null,
      valorUnitario: cp.valorUnitario,
      valorTotal: cp.valorProduto,
      aprovado,
      observacao: cf.observacao || null,
      marcaObservacao: cp.marcaObservacao || null,
    };
    const lista = (itemCotacaoTodasPropostas.get(key) || []);
    lista.push(proposta);
    itemCotacaoTodasPropostas.set(key, lista);
    if (aprovado) {
      itemCotacaoPreco.set(key, { valorUnitario: cp.valorUnitario, valorTotal: cp.valorProduto, idFicha: cf.idFicha });
    }
  });
  // idFicha do fornecedor do pedido (via unidade de faturamento) ou null
  function idFichaDoPedido(p) {
    if (!p.idUnidadeFaturamento) return null;
    return unidadeFaturamentoParaFicha.get(String(p.idUnidadeFaturamento)) || null;
  }
  function fornecedorDoPedido(p) {
    const idFicha = idFichaDoPedido(p);
    return idFicha ? fichaNomeMap.get(String(idFicha)) || null : null;
  }

  // idPedidoCompra -> {pago, valorAberto, valorTotal, temRegistro}
  // idPedidoCompraItem -> idPedidoCompra (pra resolver pagamento vinculado só pela nota fiscal)
  const pedidoCompraItemParaPedido = new Map((pedidosItens || []).map((pi) => [String(pi.idPedidoCompraItem), pi.idPedidoCompra]));
  // idNotaCompra -> Set de idPedidoCompra cobertos por essa nota (via itens da nota)
  const notaParaPedidos = new Map();
  (notasComprasItens || []).forEach((ni) => {
    if (!ni.idPedidoCompraItem) return;
    const idPedido = pedidoCompraItemParaPedido.get(String(ni.idPedidoCompraItem));
    if (!idPedido) return;
    const chave = String(ni.idNotaCompra);
    const lista = notaParaPedidos.get(chave) || new Set();
    lista.add(String(idPedido));
    notaParaPedidos.set(chave, lista);
  });
  // idPedidoCompra -> [{ numero, data }] das notas fiscais (só campos que existirem na linha)
  const notasDoPedidoMap = historicoNoCard.notasPorPedido(notasComprasItens, pedidoCompraItemParaPedido);

  const pagamentoPorPedido = new Map();
  (pagamentos || []).forEach((pg) => {
    // um pagamento pode estar vinculado direto ao pedido, ou só à nota fiscal de compra
    // (que por sua vez está vinculada ao pedido através dos itens dela)
    const pedidosAtingidos = new Set();
    if (pg.idPedidoCompra) pedidosAtingidos.add(String(pg.idPedidoCompra));
    if (pg.idNotaCompra) {
      const viaNota = notaParaPedidos.get(String(pg.idNotaCompra));
      if (viaNota) viaNota.forEach((idPed) => pedidosAtingidos.add(idPed));
    }
    pedidosAtingidos.forEach((chave) => {
      const atual = pagamentoPorPedido.get(chave) || { valorAberto: 0, valorTotal: 0, temRegistro: false, cartaoAberto: false };
      if (pagamentoCartaoAberto(parseValorBR(pg.valorAberto), pg.idTipoCobranca, cobrancaCartao)) atual.cartaoAberto = true;
      atual.valorAberto += parseValorBR(pg.valorAberto);
      atual.valorTotal += parseValorBR(pg.valor);
      atual.temRegistro = true;
      pagamentoPorPedido.set(chave, atual);
    });
  });
  function statusPagamentoDoPedido(idPedidoCompra) {
    const info = pagamentoPorPedido.get(String(idPedidoCompra));
    if (!info || !info.temRegistro) return { pago: false, valorAberto: null, valorTotal: null, cartao: false };
    return { pago: info.valorAberto <= 0.01, valorAberto: info.valorAberto, valorTotal: info.valorTotal, cartao: info.cartaoAberto };
  }

  const pedidoInfoMap = new Map((pedidos || []).map((p) => {
    const statusPg = statusPagamentoDoPedido(p.idPedidoCompra);
    return [String(p.idPedidoCompra), {
      numero: p.numeroPedido,
      data: p.dataPedido,
      comprador: funcMap.get(String(p.idFuncionarioComprador)) || null,
      responsavel: funcMap.get(String(p.idFuncionarioResponsavel)) || null,
      fornecedor: fornecedorDoPedido(p),
      idFicha: idFichaDoPedido(p),
      pagamentoPago: statusPg.pago,
      pagamentoValorAberto: statusPg.valorAberto,
      notas: notasDoPedidoMap.get(String(p.idPedidoCompra)) || [],
      destinos: destinosTextoDoPedido(p.idPedidoCompra),
      observacao: obsDoPedido(p),
    }];
  }));
  const clParaCotacao = new Map((cotacoesListas || []).map((cl) => [String(cl.idCotacaoLista), cl.idCotacao]));

  // idSolicitacaoCompraItem -> {idCotacao, status}
  const itemParaCotacao = new Map();
  (cotacoesListas || []).forEach((cl) => {
    if (!cl.idSolicitacaoCompraItem) return;
    itemParaCotacao.set(String(cl.idSolicitacaoCompraItem), {
      idCotacao: cl.idCotacao,
      idCotacaoLista: cl.idCotacaoLista,
      status: cotacaoStatusMap.get(String(cl.idCotacao)) || null,
    });
  });

  // idSolicitacaoCompraItem -> {idPedidoCompra, status, valorUnitario, valorTotal, quantidadePedida, quantidadeEntregue}
  const itemParaPedido = new Map();
  (pedidosItens || []).forEach((pi) => {
    if (!pi.idSolicitacaoCompraItem) return;
    itemParaPedido.set(String(pi.idSolicitacaoCompraItem), {
      idPedidoCompra: pi.idPedidoCompra,
      idPedidoCompraItem: pi.idPedidoCompraItem,
      status: pedidoStatusMap.get(String(pi.idPedidoCompra)) || null,
      valorUnitario: pi.valorUnitario,
      valorTotal: pi.valorProduto,
      quantidadePedida: pi.quantidade,
      quantidadeEntregue: pi.quantidadeEntregue,
    });
  });

  const itensPorSolic = {};
  // item formatado do card -> {item da solicitação, lista de cotação, item de pedido} (pra checar a semente)
  const idsDoItemFormatado = new Map();
  (itens || []).forEach((it) => {
    const st = strLower(it.status);
    const aprovado = st.startsWith("aprovad");
    const aguardando = st.includes("aguardando");
    const cot = itemParaCotacao.get(String(it.idSolicitacaoCompraItem)) || null;
    const ped = itemParaPedido.get(String(it.idSolicitacaoCompraItem)) || null;
    // só ignora o item se ele realmente não tem status relevante NEM progrediu pra cotação/pedido —
    // um texto de status diferente do esperado não pode fazer um pedido já existente sumir do app
    if (!aprovado && !aguardando && !cot && !ped) return;
    const prod = produtoMap.get(String(it.idProduto));
    const precoCot = cot ? itemCotacaoPreco.get(`${cot.idCotacao}_${it.idProduto}`) : null;
    const propostasCot = cot ? (itemCotacaoTodasPropostas.get(`${cot.idCotacao}_${it.idProduto}`) || []) : [];
    const lista = (itensPorSolic[it.idSolicitacaoCompra] = itensPorSolic[it.idSolicitacaoCompra] || []);
    const itemFormatado = {
      produto: (prod && prod.nome) || it.descricaoProduto,
      idProduto: it.idProduto != null ? it.idProduto : null,
      unidade: (prod && prod.unidade) || "",
      quantidade: aprovado ? (it.quantidadeAprovada || it.quantidade) : it.quantidade,
      status: it.status,
      idCotacao: cot ? cot.idCotacao : null,
      cotacaoStatus: cot ? cot.status : null,
      cotacaoValorUnitario: precoCot ? precoCot.valorUnitario : null,
      cotacaoValorTotal: precoCot ? precoCot.valorTotal : null,
      cotacaoIdFicha: precoCot ? precoCot.idFicha : null,
      propostasCotacao: propostasCot,
      idPedidoCompra: ped ? ped.idPedidoCompra : null,
      pedidoStatus: ped ? ped.status : null,
      valorUnitario: ped ? ped.valorUnitario : null,
      valorTotal: ped ? ped.valorTotal : null,
      pedidoQuantidadePedida: ped ? ped.quantidadePedida : null,
      pedidoQuantidadeEntregue: ped ? ped.quantidadeEntregue : null,
      destino: ped ? destinoDoItemPedido(ped.idPedidoCompraItem) : null,
    };
    idsDoItemFormatado.set(itemFormatado, {
      idSolicitacaoCompraItem: it.idSolicitacaoCompraItem,
      idCotacaoLista: cot ? cot.idCotacaoLista : null,
      idPedidoCompraItem: ped ? ped.idPedidoCompraItem : null,
    });
    lista.push(itemFormatado);
  });

  function classificar(itensDaSolic) {
    const itensAprovados = itensDaSolic.filter((it) => strLower(it.pedidoStatus).startsWith("aprovad"));
    if (itensAprovados.length) {
      const todosEntregues = itensAprovados.every((it) => {
        const pedida = Number(it.pedidoQuantidadePedida || 0);
        const entregue = Number(it.pedidoQuantidadeEntregue || 0);
        return pedida > 0 && entregue >= pedida;
      });
      if (!todosEntregues) return "pedido_aprovado_aberto";
      const idPedido = itensAprovados.map((it) => it.idPedidoCompra).find(Boolean);
      const statusPg = statusPagamentoDoPedido(idPedido);
      return grupoPedidoEntregue(statusPg);
    }
    const temPedido = itensDaSolic.some((it) => it.idPedidoCompra);
    if (temPedido) return "pedido_aberto";
    const temCotacaoAprovada = itensDaSolic.some((it) => strLower(it.cotacaoStatus).startsWith("aprovad"));
    if (temCotacaoAprovada) return "cotacao_aprovada";
    const temCotacao = itensDaSolic.some((it) => it.idCotacao);
    if (temCotacao) return "em_cotacao";
    // sem cotação nem pedido ainda: separa quem já foi aprovado de quem ainda aguarda aprovação
    const todosAprovados = itensDaSolic.every((it) => strLower(it.status).startsWith("aprovad"));
    return todosAprovados ? "aprovada_sem_cotacao" : "aberto";
  }
  function corDoGrupo(grupo) {
    if (["pedido_aprovado_concluido", "pedido_aprovado_aberto", "cotacao_aprovada", "aprovada_sem_cotacao"].includes(grupo)) return "verde";
    return "amarelo";
  }

  const listaSolicitacoes = [];
  (headers || []).forEach((h) => {
    const itensDaSolic = itensPorSolic[h.idSolicitacaoCompra];
    if (!itensDaSolic) return;

    // Uma mesma solicitação pode virar mais de um pedido (itens aprovados para fornecedores
    // diferentes). Agrupa os itens pelo pedido a que pertencem, pra cada pedido virar seu
    // próprio card — sem sumir com nenhum deles.
    const porPedido = {};
    itensDaSolic.forEach((it) => {
      const chave = it.idPedidoCompra ? `p${it.idPedidoCompra}` : "__sem_pedido__";
      (porPedido[chave] = porPedido[chave] || []).push(it);
    });

    Object.entries(porPedido).forEach(([chave, itensGrupo]) => {
      const grupo = classificar(itensGrupo);
      const idCotacaoAchado = itensGrupo.map((it) => it.idCotacao).find(Boolean) || null;
      const idPedidoAchado = chave === "__sem_pedido__" ? null : chave.slice(1);
      // só entra se alguma etapa do card veio na busca do período (semente)
      const idsItens = itensGrupo.map((it) => idsDoItemFormatado.get(it) || {});
      if (!cruzaSemente(semente, {
        solicitacoes: [h.idSolicitacaoCompra],
        itensSolicitacao: idsItens.map((x) => x.idSolicitacaoCompraItem),
        cotacoes: itensGrupo.map((it) => it.idCotacao),
        cotacoesListas: idsItens.map((x) => x.idCotacaoLista),
        pedidos: [idPedidoAchado],
        pedidosItens: idsItens.map((x) => x.idPedidoCompraItem),
      })) return;
      const cotInfo = idCotacaoAchado ? cotacaoInfoMap.get(String(idCotacaoAchado)) : null;
      const pedInfo = idPedidoAchado ? pedidoInfoMap.get(String(idPedidoAchado)) : null;
      const idFichaCotacao = itensGrupo.map((it) => it.cotacaoIdFicha).find(Boolean) || null;
      let corSolic = corDoGrupo(grupo);
      if (grupo === "pedido_aprovado_aberto" && pedInfo && pedInfo.pagamentoPago) corSolic = "vermelho";
      listaSolicitacoes.push(incluirSetorNome({
        idSolicitacaoCompra: idPedidoAchado ? `${h.idSolicitacaoCompra}-p${idPedidoAchado}` : h.idSolicitacaoCompra,
        numeroSolicitacao: h.numeroSolicitacao,
        dataSolicitacao: h.dataSolicitacao,
        solicitante: funcMap.get(String(h.idSolicitante)) || `Func. ${h.idSolicitante}`,
        filialSigla: filialMap.get(String(h.idFilial)) || null,
        itens: itensGrupo,
        grupo,
        cor: corSolic,
        numeroCotacao: cotInfo ? cotInfo.numero : null,
        dataCotacao: cotInfo ? cotInfo.data : null,
        cotador: cotInfo ? cotInfo.cotador : null,
        responsavelCotacao: cotInfo ? cotInfo.responsavel : null,
        idFichaCotacao,
        fornecedorCotacao: idFichaCotacao ? fichaNomeMap.get(String(idFichaCotacao)) || null : null,
        numeroPedido: pedInfo ? pedInfo.numero : null,
        dataPedido: pedInfo ? pedInfo.data : null,
        compradorPedido: pedInfo ? pedInfo.comprador : null,
        responsavelPedido: pedInfo ? pedInfo.responsavel : null,
        fornecedorPedido: pedInfo ? pedInfo.fornecedor : null,
        idFichaPedido: pedInfo ? pedInfo.idFicha : null,
        pagamentoPago: pedInfo ? pedInfo.pagamentoPago : null,
        pagamentoValorAberto: pedInfo ? pedInfo.pagamentoValorAberto : null,
        notasPedido: pedInfo && pedInfo.notas.length ? pedInfo.notas : null,
        destinosPedido: pedInfo ? pedInfo.destinos : null,
        avulso: false,
        obs: normalizarObs(h.obs),
        obsCotacao: cotInfo ? cotInfo.observacao : null,
        obsPedido: pedInfo ? pedInfo.observacao : null,
      }, h.idSetor, nomeDoSetor));
    });
  });

  // ── Pedidos lançados direto no GSB, sem passar por solicitação/cotação ──
  const itensPorPedido = {};
  (pedidosItens || []).forEach((pi) => {
    (itensPorPedido[pi.idPedidoCompra] = itensPorPedido[pi.idPedidoCompra] || []).push(pi);
  });

  const pedidosAvulsos = (pedidos || [])
    .filter((p) => {
      const itensDoPedido = itensPorPedido[p.idPedidoCompra] || [];
      return itensDoPedido.length > 0 && itensDoPedido.every((pi) => !pi.idSolicitacaoCompraItem);
    })
    .filter((p) => {
      const itensDoPedido = itensPorPedido[p.idPedidoCompra];
      return cruzaSemente(semente, {
        pedidos: [p.idPedidoCompra],
        pedidosItens: itensDoPedido.map((pi) => pi.idPedidoCompraItem),
        cotacoes: [p.idCotacao].concat(itensDoPedido.map((pi) => pi.idCotacaoLista && clParaCotacao.get(String(pi.idCotacaoLista)))),
        cotacoesListas: itensDoPedido.map((pi) => pi.idCotacaoLista),
      });
    })
    .map((p) => {
      const itensDoPedido = itensPorPedido[p.idPedidoCompra];
      const itensFormatados = itensDoPedido.map((pi) => {
        const prod = produtoMap.get(String(pi.idProduto));
        return {
          produto: (prod && prod.nome) || `Produto ${pi.idProduto}`,
          idProduto: pi.idProduto != null ? pi.idProduto : null,
          unidade: (prod && prod.unidade) || "",
          quantidade: pi.quantidade,
          valorUnitario: pi.valorUnitario,
          valorTotal: pi.valorProduto,
          quantidadeEntregue: pi.quantidadeEntregue,
          destino: destinoDoItemPedido(pi.idPedidoCompraItem),
        };
      });
      const statusAprovado = strLower(p.statusPedido).startsWith("aprovad");
      const todosEntregues = statusAprovado && itensDoPedido.every((pi) => {
        const pedida = Number(pi.quantidade || 0);
        const entregue = Number(pi.quantidadeEntregue || 0);
        return pedida > 0 && entregue >= pedida;
      });
      const statusPg = statusPagamentoDoPedido(p.idPedidoCompra);
      let grupo;
      if (!statusAprovado) grupo = "pedido_aberto";
      else if (!todosEntregues) grupo = "pedido_aprovado_aberto";
      else grupo = grupoPedidoEntregue(statusPg);
      let corPedido;
      if (grupo === "pedido_aberto" || grupo === "pedido_aguardando_pagamento" || grupo === "pedido_aguardando_cartao") corPedido = "amarelo";
      else if (grupo === "pedido_aprovado_aberto") corPedido = statusPg.pago ? "vermelho" : "verde";
      else corPedido = "verde";
      // se algum item veio de uma cotação (mesmo sem solicitação), resgata os dados da cotação também
      const idCotacaoOrigem = itensDoPedido.map((pi) => pi.idCotacaoLista && clParaCotacao.get(String(pi.idCotacaoLista))).find(Boolean) || null;
      const cotInfo = idCotacaoOrigem ? cotacaoInfoMap.get(String(idCotacaoOrigem)) : null;
      const idFichaCotacao = idCotacaoOrigem
        ? (itensDoPedido.map((pi) => {
            const preco = itemCotacaoPreco.get(`${idCotacaoOrigem}_${pi.idProduto}`);
            return preco ? preco.idFicha : null;
          }).find(Boolean) || null)
        : null;
      return incluirSetorNome({
        idSolicitacaoCompra: `pedido-${p.idPedidoCompra}`,
        numeroSolicitacao: null,
        dataSolicitacao: null,
        solicitante: null,
        filialSigla: filialMap.get(String(p.idFilial)) || null,
        itens: itensFormatados,
        grupo,
        cor: corPedido,
        numeroCotacao: cotInfo ? cotInfo.numero : null,
        dataCotacao: cotInfo ? cotInfo.data : null,
        cotador: cotInfo ? cotInfo.cotador : null,
        responsavelCotacao: cotInfo ? cotInfo.responsavel : null,
        idFichaCotacao,
        fornecedorCotacao: idFichaCotacao ? fichaNomeMap.get(String(idFichaCotacao)) || null : null,
        numeroPedido: p.numeroPedido,
        dataPedido: p.dataPedido,
        compradorPedido: funcMap.get(String(p.idFuncionarioComprador)) || null,
        responsavelPedido: funcMap.get(String(p.idFuncionarioResponsavel)) || null,
        fornecedorPedido: fornecedorDoPedido(p),
        idFichaPedido: idFichaDoPedido(p),
        pagamentoPago: statusPg.pago,
        pagamentoValorAberto: statusPg.valorAberto,
        destinosPedido: destinosTextoDoPedido(p.idPedidoCompra),
        avulso: true,
        obsPedido: obsDoPedido(p),
      }, p.idSetor, nomeDoSetor);
    });

  // ── Cotações criadas direto no GSB, sem vir de uma solicitação ──
  const itensPorCotacaoAvulsa = {};
  (cotacoesListas || []).forEach((cl) => {
    if (cl.idSolicitacaoCompraItem) return; // já tratado dentro da solicitação
    const prod = produtoMap.get(String(cl.idProduto));
    const lista = (itensPorCotacaoAvulsa[cl.idCotacao] = itensPorCotacaoAvulsa[cl.idCotacao] || []);
    lista.push({
      produto: (prod && prod.nome) || `Produto ${cl.idProduto}`,
      unidade: (prod && prod.unidade) || "",
      quantidade: cl.quantidade,
      idProduto: cl.idProduto,
      idCotacaoLista: cl.idCotacaoLista,
    });
  });

  // idCotacaoLista que já virou item de pedido avulso — evita duplicar o mesmo item em dois cards
  const cotacaoListaJaVirouPedidoAvulso = new Set();
  (pedidosItens || []).forEach((pi) => {
    if (!pi.idSolicitacaoCompraItem && pi.idCotacaoLista) cotacaoListaJaVirouPedidoAvulso.add(String(pi.idCotacaoLista));
  });

  const cotacoesAvulsas = (cotacoes || [])
    .map((c) => {
      const itensBrutos = itensPorCotacaoAvulsa[c.idCotacao] || [];
      const itensRestantes = itensBrutos.filter((it) => !cotacaoListaJaVirouPedidoAvulso.has(String(it.idCotacaoLista)));
      return { c, itensRestantes };
    })
    .filter(({ itensRestantes }) => itensRestantes.length > 0)
    .filter(({ c, itensRestantes }) => cruzaSemente(semente, {
      cotacoes: [c.idCotacao],
      cotacoesListas: itensRestantes.map((it) => it.idCotacaoLista),
    }))
    .map(({ c, itensRestantes }) => {
      const statusAprovado = strLower(c.status).startsWith("aprovad");
      const itensComPreco = itensRestantes.map((it) => {
        const preco = itemCotacaoPreco.get(`${c.idCotacao}_${it.idProduto}`);
        return {
          ...it,
          cotacaoValorUnitario: preco ? preco.valorUnitario : null,
          cotacaoValorTotal: preco ? preco.valorTotal : null,
          cotacaoIdFicha: preco ? preco.idFicha : null,
          propostasCotacao: itemCotacaoTodasPropostas.get(`${c.idCotacao}_${it.idProduto}`) || [],
        };
      });
      const idFichaCotacao = itensComPreco.map((it) => it.cotacaoIdFicha).find(Boolean) || null;
      return incluirSetorNome({
        idSolicitacaoCompra: `cotacao-${c.idCotacao}`,
        numeroSolicitacao: null,
        dataSolicitacao: null,
        solicitante: null,
        filialSigla: filialMap.get(String(c.idFilial)) || null,
        itens: itensComPreco,
        grupo: statusAprovado ? "cotacao_aprovada" : "em_cotacao",
        cor: statusAprovado ? "verde" : "amarelo",
        numeroCotacao: c.numeroCotacao,
        dataCotacao: c.dataCotacao,
        cotador: funcMap.get(String(c.idFuncionarioCotador)) || null,
        responsavelCotacao: funcMap.get(String(c.idFuncionarioResponsavel)) || null,
        idFichaCotacao,
        fornecedorCotacao: idFichaCotacao ? fichaNomeMap.get(String(idFichaCotacao)) || null : null,
        numeroPedido: null,
        dataPedido: null,
        compradorPedido: null,
        responsavelPedido: null,
        avulso: true,
        obsCotacao: obsDaCotacao(c),
      }, c.idSetor, nomeDoSetor);
    });

  return listaSolicitacoes
    .concat(pedidosAvulsos)
    .concat(cotacoesAvulsas)
    .sort((a, b) => {
      const da = new Date(a.dataSolicitacao || a.dataCotacao || a.dataPedido || 0);
      const db = new Date(b.dataSolicitacao || b.dataCotacao || b.dataPedido || 0);
      return db - da;
    });
}

// ── PAGAMENTOS EM ABERTO (semana atual) ─────────────────────
let PAGAMENTOS_CACHE = { data: [], atualizadoEm: null, atualizando: false };

function parseDataBR(s) {
  if (!s) return null;
  const parte = s.split(" ")[0];
  const partes = parte.split("/").map(Number);
  if (partes.length !== 3 || !partes[0] || !partes[1] || !partes[2]) return null;
  return new Date(partes[2], partes[1] - 1, partes[0]);
}
function inicioFimSemanaAtual() {
  const hoje = new Date();
  const diaSemana = hoje.getDay(); // 0=domingo
  const diffSegunda = diaSemana === 0 ? -6 : 1 - diaSemana;
  const segunda = new Date(hoje.getFullYear(), hoje.getMonth(), hoje.getDate() + diffSegunda);
  const domingo = new Date(segunda.getFullYear(), segunda.getMonth(), segunda.getDate() + 6, 23, 59, 59, 999);
  return { inicio: segunda, fim: domingo };
}
// Período padrão da tela de Pagamentos: hoje até 6 dias à frente (7 dias, incluindo hoje).
function intervaloPadraoPagamentos() {
  const hoje = new Date();
  const inicio = new Date(hoje.getFullYear(), hoje.getMonth(), hoje.getDate());
  const fim = new Date(inicio.getFullYear(), inicio.getMonth(), inicio.getDate() + 6, 23, 59, 59, 999);
  return { inicio, fim };
}

let PAGAMENTOS_PROMISE_ATUAL = null;

function atualizarPagamentos() {
  if (PAGAMENTOS_CACHE.atualizando) return PAGAMENTOS_PROMISE_ATUAL;
  PAGAMENTOS_CACHE.atualizando = true;
  PAGAMENTOS_PROMISE_ATUAL = (async () => {
  try {
    const inicio = new Date();
    inicio.setDate(inicio.getDate() - 1095); // ~3 anos pra trás — cobre vencimento renegociado de título antigo
    const fimBusca = new Date();
    fimBusca.setDate(fimBusca.getDate() + 120);
    const dIni = formatarDataGSB(inicio);
    const dFim = formatarDataGSB(fimBusca);

    const [pagamentos, filiais, fichas, tiposMovimento, pedidos, cotacoes] = await Promise.all([
      gsbGetSeguro(gsbGetRange("pagamentos", dIni, dFim), "pagamentos"),
      gsbGetSeguro(gsbGet("filiais"), "filiais"),
      gsbGetSeguro(gsbGet("fichas"), "fichas"),
      gsbGetSeguro(gsbGet("tiposmovimentos"), "tiposmovimentos"),
      gsbGetSeguro(gsbGetRange("pedidoscompras", dIni, dFim), "pedidoscompras"),
      gsbGetSeguro(gsbGetRange("cotacoes", dIni, dFim), "cotacoes"),
    ]);

    // gsbGetSeguro nunca lança erro (devolve [] em falha) — mas um [] em "pagamentos" quase
    // certamente é uma falha temporária de rede/timeout, não "zero pagamentos em 3 anos" de verdade.
    // Se acontecer, mantém o cache anterior em vez de substituir por um resultado vazio.
    if (!pagamentos || pagamentos.length === 0) {
      throw new Error("busca de pagamentos veio vazia (provável falha temporária do GSB) — mantendo cache anterior");
    }
    if (!filiais || filiais.length === 0) {
      throw new Error("busca de filiais veio vazia (provável falha temporária do GSB) — mantendo cache anterior");
    }

    const filialMap = new Map((filiais || []).map((f) => [String(f.idFilial), f.siglaFilial]));
    const fichaMap = new Map((fichas || []).map((f) => [String(f.idFicha), f.razao]));
    const movMap = new Map((tiposMovimento || []).map((m) => [String(m.idTipoMovimento), m.descricaoMovimento]));
    const pedidoMap = new Map((pedidos || []).map((pd) => [String(pd.idPedidoCompra), pd]));
    const cotacaoNumeroMap = new Map((cotacoes || []).map((c) => [String(c.idCotacao), c.numeroCotacao]));

    // Cache guarda TODOS os pagamentos em aberto (sem filtrar por período) — o filtro de data é
    // aplicado na hora da requisição, pra permitir trocar o intervalo visualizado sem refazer a
    // busca no GSB. Pagamentos mostra TODAS as filiais da empresa (diferente do resto do app, que
    // só trata HGO/HBA).
    PAGAMENTOS_CACHE.data = (pagamentos || [])
      .filter((pg) => parseValorBR(pg.valorAberto) > 0)
      .filter((pg) => !!parseDataBR(pg.novoVencimento || pg.dataVencimento))
      .map((pg) => {
        const pedido = pg.idPedidoCompra ? pedidoMap.get(String(pg.idPedidoCompra)) : null;
        return {
          idPagamento: pg.idPagamento,
          siglaFilial: filialMap.get(String(pg.idFilial)) || null,
          fornecedor: fichaMap.get(String(pg.idFicha)) || null,
          sacado: fichaMap.get(String(pg.idFichaSacado)) || null,
          valorAberto: parseValorBR(pg.valorAberto),
          valorAbertoBruto: pg.valorAberto,
          tipoMovimento: movMap.get(String(pg.idTipoMovimento)) || null,
          observacao: pg.observacao || null,
          novoVencimento: pg.novoVencimento || pg.dataVencimento || null,
          idPedidoCompra: pg.idPedidoCompra || null,
          numeroPedido: pedido ? pedido.numeroPedido : null,
          idCotacao: pedido ? pedido.idCotacao : null,
          numeroCotacao: pedido && pedido.idCotacao ? cotacaoNumeroMap.get(String(pedido.idCotacao)) : null,
          dataPedido: pedido ? pedido.dataPedido : null,
        };
      })
      .sort((a, b) => parseDataBR(a.novoVencimento) - parseDataBR(b.novoVencimento));

    PAGAMENTOS_CACHE.atualizadoEm = new Date().toISOString();
    console.log(`Pagamentos em aberto atualizados: ${PAGAMENTOS_CACHE.data.length} no total (todos os vencimentos em aberto, filtro de período aplicado na consulta)`);
  } catch (e) {
    console.error("Erro ao atualizar pagamentos:", e.message);
  } finally {
    PAGAMENTOS_CACHE.atualizando = false;
  }
  })();
  return PAGAMENTOS_PROMISE_ATUAL;
}

async function atualizarHistorico() {
  if (HIST_CACHE.atualizando) return;
  HIST_CACHE.atualizando = true;
  try {
    const fim = new Date();
    const inicio = new Date();
    inicio.setDate(inicio.getDate() - 90);
    HIST_CACHE.data = await buscarHistorico(formatarDataGSB(inicio), formatarDataGSB(fim));
    HIST_CACHE.atualizadoEm = new Date().toISOString();
    console.log(`Histórico atualizado: ${HIST_CACHE.data.length} solicitações (90 dias)`);
  } catch (e) {
    console.error("Erro ao atualizar histórico do GSB:", e.message);
  } finally {
    HIST_CACHE.atualizando = false;
  }
}

// (chamadas de inicialização feitas no bloco async no topo do arquivo)

// ── HELPERS HTTP ───────────────────────────────────────────
// JSON com CORS + Server-Timing; gzip (assíncrono) quando o cliente aceita e o corpo tem ≥ 1 KB.
// Loga requisição lenta (> 1,5 s) só com método + caminho. Ver lib/resposta.js.
function json(res, status, obj) {
  return enviarJson(res.req || {}, res, status, obj);
}
// Mantido por compatibilidade (estoque): json() já comprime.
function jsonGzip(req, res, status, obj) {
  return json(res, status, obj);
}

// ── ESTOQUE (itens de uso, Kardex Produto via DW) ──────────
// Foto de saldos em cache (10 min); uma busca compartilhada entre requisições simultâneas.
const ESTOQUE_CACHE = estoque.criarCacheSaldos({
  buscar: () => dwRpc("app_estoque_saldos", {
    p_excluir_grupos: estoque.IDS_GRUPOS_FORA_DE_USO,
    p_dias_consumo: estoque.DIAS_CONSUMO,
  }, 90000),
});
function msgCurtaErroDw(e) {
  const m = String((e && e.message) || "falha desconhecida");
  if (/timeout/i.test(m)) return "tempo esgotado";
  const st = m.match(/^DW (\d{3})/);
  if (st) return `DW respondeu ${st[1]}`;
  return m.replace(/https?:\/\/\S+/g, "").slice(0, 120);
}

// ── DECISÕES DE DUPLICIDADE (tabela duplicidade_decisoes no banco do app) ──
// Lidas a cada resposta do histórico (cache curto, invalidado no PUT/DELETE). NÃO entram no HIST_CACHE.
// Se a tabela ainda não existe: lista vazia (o histórico segue normal) e PUT/DELETE respondem 503.
const DECISOES_DUP_TTL_MS = 60 * 1000;
let DECISOES_DUP_CACHE = { lista: [], tabelaAusente: false, em: 0 };
async function carregarDecisoesDuplicidade() {
  if (Date.now() - DECISOES_DUP_CACHE.em < DECISOES_DUP_TTL_MS) return DECISOES_DUP_CACHE;
  try {
    const rows = await sbGet(decisoesDup.TABELA,
      "select=id_a,id_b,decisao,decidido_por_id,decidido_por_nome,decidido_em&order=decidido_em.desc&limit=5000");
    DECISOES_DUP_CACHE = { lista: (rows || []).map(decisoesDup.linhaParaDecisao).filter(Boolean), tabelaAusente: false, em: Date.now() };
  } catch (e) {
    if (decisoesDup.tabelaAusente(e)) {
      DECISOES_DUP_CACHE = { lista: [], tabelaAusente: true, em: Date.now() };
    } else {
      console.error("Falha ao ler decisões de duplicidade (seguindo sem elas)");
      return { lista: [], tabelaAusente: false, erro: true, em: 0 };
    }
  }
  return DECISOES_DUP_CACHE;
}
function invalidarDecisoesDuplicidade() { DECISOES_DUP_CACHE = { lista: [], tabelaAusente: false, em: 0 }; }
const ERRO_TABELA_DECISOES = { error: "A tabela de decisões ainda não foi criada.", codigo: "TABELA_AUSENTE" };
function filtroParDecisao(par) {
  return `id_a=eq.${encodeURIComponent(par.idA)}&id_b=eq.${encodeURIComponent(par.idB)}`;
}

// ── VÍNCULO PEDIDO DO APP ↔ SOLICITAÇÃO DO GSB ──
// Vínculo = colunas numero_solicitacao_gsb / id_solicitacao_compra_gsb de solicitacoescompras.
// "Não é" (descarte) = tabela vinculo_gsb_descartes (SQL entregue à parte). Sem a tabela: lista vazia,
// descarteDisponivel:false e PUT/DELETE de descarte respondem 503. Caches curtos, invalidados ao gravar.
const VINCULOS_TTL_MS = 60 * 1000;
let VINCULOS_APP_CACHE = { linhas: [], em: 0 };
async function carregarVinculosApp() {
  if (Date.now() - VINCULOS_APP_CACHE.em < VINCULOS_TTL_MS) return VINCULOS_APP_CACHE;
  const filtro = "or=(numero_solicitacao_gsb.not.is.null,id_solicitacao_compra_gsb.not.is.null)";
  const rows = await sbGetAll(sbGet, "solicitacoescompras",
    `select=id,status,solicitante_nome,filial_sigla,filial_nome,numero_solicitacao_gsb,id_solicitacao_compra_gsb&${filtro}`);
  VINCULOS_APP_CACHE = { linhas: (rows || []).filter(vinculoGsb.temVinculo), em: Date.now() };
  return VINCULOS_APP_CACHE;
}
// Para o Histórico: nunca derruba a resposta (falha → segue sem vinculoApp).
async function aplicarVinculosHistorico(lista) {
  try {
    const v = await carregarVinculosApp();
    return vinculoGsb.aplicarVinculosApp(lista, vinculoGsb.vinculosParaHistorico(v.linhas));
  } catch (e) {
    console.error("Falha ao ler vínculos do app (Histórico segue sem eles)");
    return lista;
  }
}
function invalidarVinculosApp() { VINCULOS_APP_CACHE = { linhas: [], em: 0 }; }

let DESCARTES_VINCULO_CACHE = { lista: [], tabelaAusente: false, em: 0 };
async function carregarDescartesVinculo() {
  if (Date.now() - DESCARTES_VINCULO_CACHE.em < VINCULOS_TTL_MS) return DESCARTES_VINCULO_CACHE;
  try {
    const rows = await sbGetAll(sbGet, vinculoGsb.TABELA_DESCARTES, "select=id_app,id_solicitacao_compra_gsb");
    DESCARTES_VINCULO_CACHE = { lista: rows || [], tabelaAusente: false, em: Date.now() };
  } catch (e) {
    if (decisoesDup.tabelaAusente(e)) {
      DESCARTES_VINCULO_CACHE = { lista: [], tabelaAusente: true, em: Date.now() };
    } else {
      console.error("Falha ao ler descartes de vínculo (seguindo sem eles)");
      return { lista: [], tabelaAusente: false, erro: true, em: 0 };
    }
  }
  return DESCARTES_VINCULO_CACHE;
}
function invalidarDescartesVinculo() { DESCARTES_VINCULO_CACHE = { lista: [], tabelaAusente: false, em: 0 }; }
const ERRO_TABELA_DESCARTES = {
  error: "Descartar candidatas ainda não está disponível: a tabela de descartes não foi criada no banco.",
  codigo: "TABELA_AUSENTE",
};
function filtroDescarte(idApp, idGsb) {
  return `id_app=eq.${encodeURIComponent(idApp)}&id_solicitacao_compra_gsb=eq.${encodeURIComponent(idGsb)}`;
}
async function buscarPedidoApp(idApp) {
  const rows = await sbGet("solicitacoescompras",
    `id=eq.${encodeURIComponent(idApp)}&select=id,status,filial_sigla,filial_nome,numero_solicitacao_gsb,id_solicitacao_compra_gsb`);
  return (rows && rows[0]) || null;
}

// GET /solicitacoes: cache de 20 s por escopo (chave = id do usuário em "Minhas" ou "todas"),
// requisições simultâneas compartilham a busca; limpo em qualquer gravação (ver início do servidor).
const CACHE_SOLICITACOES = criarCacheTtl({ ttlMs: 20 * 1000, max: 200 });
// GET /gsb/historico-vinculos: resposta 60 s (chave = ids + escopo + filial + financeiro + versão do HIST_CACHE),
// limpa junto com CACHE_SOLICITACOES (gravações de solicitações e do vínculo). Fallback (fora dos 90 dias):
// uma busca por janela, 5 min, poucas entradas.
const CACHE_HIST_VINCULOS = criarCacheTtl({ ttlMs: 60 * 1000, max: 100 });
const HIST_VINCULOS_FALLBACK = criarCacheTtl({ ttlMs: 5 * 60 * 1000, max: 4 });

// ── GRUPOS DE PRODUTOS EQUIVALENTES DO ESTOQUE (tabelas estoque_grupos_equivalentes[_itens]) ──
// Leitura: qualquer usuário logado (cache curto, invalidado nas escritas). Escrita: só admin.
// Sem as tabelas: GET responde tabelaDisponivel:false (o painel segue sem grupos) e as escritas 503.
// Lógica pura em lib/gruposEstoque.js.
const GRUPOS_ESTOQUE_TTL_MS = 60 * 1000;
let GRUPOS_ESTOQUE_CACHE = { grupos: [], tabelaAusente: false, em: 0 };
async function carregarGruposEstoque(forcar = false) {
  if (!forcar && Date.now() - GRUPOS_ESTOQUE_CACHE.em < GRUPOS_ESTOQUE_TTL_MS) return GRUPOS_ESTOQUE_CACHE;
  try {
    const [linhasGrupos, linhasItens] = await Promise.all([
      sbGet(gruposEstoque.TABELA_GRUPOS, "select=id,nome,criado_por_nome,atualizado_em&order=id.asc&limit=2000"),
      sbGet(gruposEstoque.TABELA_ITENS, "select=id,id_grupo,id_produto&order=id.asc&limit=50000"),
    ]);
    GRUPOS_ESTOQUE_CACHE = { grupos: gruposEstoque.montarGrupos(linhasGrupos, linhasItens), tabelaAusente: false, em: Date.now() };
  } catch (e) {
    if (gruposEstoque.tabelaAusente(e)) {
      GRUPOS_ESTOQUE_CACHE = { grupos: [], tabelaAusente: true, em: Date.now() };
    } else {
      console.error("Falha ao ler grupos de produtos equivalentes");
      return { grupos: [], tabelaAusente: false, erro: true, em: 0 };
    }
  }
  return GRUPOS_ESTOQUE_CACHE;
}
function invalidarGruposEstoque() { GRUPOS_ESTOQUE_CACHE = { grupos: [], tabelaAusente: false, em: 0 }; }
// Corpo cru (para distinguir corpo malformado → 400); corta o que passar de 64 KB.
function lerCorpoTexto(req) {
  return new Promise((resolve) => {
    let b = "";
    req.on("data", (c) => { if (b.length < 65536) b += c; });
    req.on("end", () => resolve(b));
    req.on("error", () => resolve(""));
  });
}
// Nomes dos produtos do estoque de uso (foto de saldos; carrega se ainda não houver, como o extrato).
async function nomesProdutosEstoque() {
  if (!DW_ATIVO) return { status: 503, erro: "Base de estoque indisponível" };
  try {
    const foto = await ESTOQUE_CACHE.obter();
    return { nomes: gruposEstoque.nomesProdutos(foto.itens) };
  } catch (e) {
    console.error("Erro ao buscar estoque no DW (grupos):", msgCurtaErroDw(e));
    return { status: 502, erro: "Não foi possível conferir os produtos no estoque agora." };
  }
}

function readBody(req) {
  return new Promise((resolve) => {
    let b = "";
    req.on("data", (c) => (b += c));
    req.on("end", () => { try { resolve(JSON.parse(b || "{}")); } catch { resolve({}); } });
  });
}

// ── SERVER ─────────────────────────────────────────────────
const servidor = http.createServer(async (req, res) => {
  req.inicioMs = Date.now();
  if (!res.req) res.req = req;
  const parsed = url.parse(req.url, true);
  const p = parsed.pathname;
  // Caches curtos: limpos antes e depois (ao terminar a resposta) de qualquer gravação que os afete.
  const invalidar = [];
  if (req.method === "POST" && p === "/login") invalidar.push(SESSOES);
  if ((req.method === "PUT" || req.method === "DELETE") && p.startsWith("/admin/usuarios/")) invalidar.push(SESSOES);
  if (req.method !== "GET" && req.method !== "OPTIONS" &&
      (p.startsWith("/solicitacoes") || p.startsWith("/anexos") || p === "/gsb/vinculo-solicitacao")) invalidar.push(CACHE_SOLICITACOES);
  if (req.method !== "GET" && req.method !== "OPTIONS" &&
      (p.startsWith("/solicitacoes") || p === "/gsb/vinculo-solicitacao")) invalidar.push(CACHE_HIST_VINCULOS);
  if (invalidar.length) {
    invalidar.forEach((c) => c.limpar());
    res.on("finish", () => invalidar.forEach((c) => c.limpar()));
  }

  if (req.method === "OPTIONS") return json(res, 200, {});

  try {
    if (req.method === "POST" && p === "/registrar") {
      const body = await readBody(req);
      const whatsClean = limparWhats(body.whatsapp);
      const nome = (body.nome || "").trim();
      const senha = body.senha || "";
      const filial = (body.filial || "").toString().toUpperCase();
      if (!nome || !whatsClean || !senha) return json(res, 400, { error: "Preencha nome, WhatsApp e senha" });
      if (senha.length < 4) return json(res, 400, { error: "Senha muito curta" });
      if (!FILIAIS_PERMITIDAS.includes(filial)) return json(res, 400, { error: "Selecione a filial" });

      const existente = await sbGet("usuarios", `whatsapp=eq.${encodeURIComponent(whatsClean)}`);
      if (existente && existente[0]) return json(res, 409, { error: "Já existe um usuário com esse WhatsApp" });

      await sbInsert("usuarios", {
        nome,
        whatsapp: whatsClean,
        senha_hash: sha256(senha),
        filial,
        status: "pendente",
        admin: false,
      });
      return json(res, 200, { ok: true });
    }

    // ── LOGIN ─────────────────────────────────────────────
    if (req.method === "POST" && p === "/login") {
      const { whatsapp, senha } = await readBody(req);
      const whatsClean = limparWhats(whatsapp);
      const rows = await sbGet("usuarios", `whatsapp=eq.${encodeURIComponent(whatsClean)}`);
      const user = rows && rows[0];
      if (!user || user.senha_hash !== sha256(senha)) return json(res, 401, { error: "WhatsApp ou senha inválidos" });
      if (user.status !== "aprovado") return json(res, 403, { error: "Usuário ainda não aprovado" });
      const token = crypto.randomBytes(24).toString("hex");
      await sbInsert("sessoes", { token, user_id: user.id });
      delete user.senha_hash;
      return json(res, 200, { token, user });
    }

    if (req.method === "GET" && p === "/me") {
      const user = await getSession(req);
      if (!user) return json(res, 401, { error: "Não autenticado" });
      delete user.senha_hash;
      return json(res, 200, user);
    }

    // ── CADASTROS (em cache, resposta instantânea) ─────────
    if (req.method === "GET" && p === "/gsb/filiais") {
      const user = await getSession(req);
      if (!user) return json(res, 401, { error: "Não autenticado" });
      return json(res, 200, CACHE.filiais);
    }
    if (req.method === "GET" && p === "/gsb/setores") {
      const user = await getSession(req);
      if (!user) return json(res, 401, { error: "Não autenticado" });
      const idFilial = parsed.query.idFilial;
      const lista = idFilial ? CACHE.setores.filter((s) => String(s.idFilial) === String(idFilial)) : CACHE.setores;
      return json(res, 200, lista);
    }
    if (req.method === "GET" && p === "/gsb/unidades") {
      const user = await getSession(req);
      if (!user) return json(res, 401, { error: "Não autenticado" });
      return json(res, 200, CACHE.unidades);
    }
    if (req.method === "GET" && p === "/gsb/produtos-busca") {
      const user = await getSession(req);
      if (!user) return json(res, 401, { error: "Não autenticado" });
      const q = (parsed.query.q || "").toString().trim().toLowerCase();
      if (q.length < 2) return json(res, 200, []);
      const resultados = CACHE.produtos.filter((p2) => p2.nome.toLowerCase().includes(q)).slice(0, 30);
      return json(res, 200, resultados);
    }
    // ── DESTINO da solicitação: ativo (imobilizado), subárea ou local de estoque ──
    if (req.method === "GET" && p === "/gsb/destinos-busca") {
      const user = await getSession(req);
      if (!user) return json(res, 401, { error: "Não autenticado" });
      const q = tokensNomeSrv(parsed.query.q || "");
      if (!q.length) return json(res, 200, []);
      const idFilial = String(parsed.query.idFilial || "");
      const tipo = String(parsed.query.tipo || "");
      const casa = (...textos) => { const t = tokensNomeSrv(textos.filter(Boolean).join(" ")).join(" "); return q.every((w) => t.includes(w)); };
      const out = [];
      if (!tipo || tipo === "imobilizado") {
        (CACHE.imobilizados || [])
          .filter((im) => String(im.status || "").toLowerCase() !== "inativado")
          .filter((im) => casa(im.numeroImobilizado, im.marca, im.modelo, im.placa))
          .sort((a, b) => (String(b.idFilial) === idFilial) - (String(a.idFilial) === idFilial)
            || String(a.numeroImobilizado).localeCompare(String(b.numeroImobilizado), "pt-BR", { numeric: true }))
          .slice(0, 20)
          .forEach((im) => out.push({
            tipo: "imobilizado", id: String(im.idImobilizado),
            nome: `${im.numeroImobilizado ?? im.idImobilizado}${[im.marca, im.modelo].filter(Boolean).length ? " — " + [im.marca, im.modelo].filter(Boolean).join(" ") : ""}`,
          }));
      }
      if (!tipo || tipo === "subarea") {
        const areasMap = new Map((CACHE.areas || []).map((a) => [String(a.idArea), a]));
        (CACHE.subareas || [])
          .map((sa) => ({ sa, area: areasMap.get(String(sa.idArea)) }))
          .filter(({ area }) => area && String(area.status || "").toLowerCase() !== "desativada" && (!idFilial || String(area.idFilial) === idFilial))
          .filter(({ sa, area }) => casa(area.area, sa.subArea))
          .slice(0, 20)
          .forEach(({ sa, area }) => out.push({ tipo: "subarea", id: String(sa.idSubArea), nome: [area.area, sa.subArea].filter(Boolean).join("-") }));
      }
      if (!tipo || tipo === "local") {
        (CACHE.locaisEstoque || [])
          .filter((l) => !idFilial || String(l.idFilial) === idFilial)
          .filter((l) => casa(l.siglaLocal, l.local))
          .slice(0, 20)
          .forEach((l) => out.push({ tipo: "local", id: String(l.idLocalEstoque), nome: [l.siglaLocal, l.local].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join(" — ") }));
      }
      return json(res, 200, out.slice(0, 40));
    }
    if (req.method === "POST" && p === "/gsb/atualizar-cache") {
      const user = await getSession(req);
      if (!user || !user.admin) return json(res, 403, { error: "Somente admin" });
      atualizarCache();
      return json(res, 200, { ok: true, iniciado: true });
    }

    // ── HISTÓRICO (90 dias por padrão, ou período customizado) ──
    if (req.method === "GET" && p === "/gsb/historico-solicitacoes") {
      const user = await getSession(req);
      if (!user) return json(res, 401, { error: "Não autenticado" });
      const podeVerFinanceiro = !!(user.admin || user.acesso_financeiro);
      function removerDadosFinanceiros(lista) {
        if (podeVerFinanceiro) return lista;
        return (lista || []).map((s) => {
          const copia = { ...s };
          delete copia.pagamentoPago;
          delete copia.pagamentoValorAberto;
          return copia;
        });
      }
      const somenteMeus = escopoSomenteMeus(user, parsed.query);
      const filialPedida = String(parsed.query.filial || "").toUpperCase();
      function aplicarEscopo(lista) {
        let out = lista || [];
        if (FILIAIS_PERMITIDAS.includes(filialPedida)) out = out.filter((s) => !s.filialSigla || s.filialSigla === filialPedida);
        if (somenteMeus) out = out.filter((s) => solicitacaoEhDoUsuario(s, user));
        return removerDadosFinanceiros(out);
      }
      // marcarDuplicatas(aplicarEscopo(...)) memoizado por versão dos dados + escopo (mesmo resultado);
      // decisões de duplicidade e vínculos do app continuam aplicados a cada resposta.
      const chaveEscopo = [filialPedida, somenteMeus ? `u:${user.id}|${user.nome}|${user.id_funcionario_gsb || ""}|${CACHE.atualizadoEm || ""}` : "todos",
        podeVerFinanceiro ? "fin" : "sem-fin"].join("|");
      const cardsComDuplicatas = (versao, dados) => (versao
        ? HIST_MEMO_DUP.obter(`${versao}|${chaveEscopo}`, () => marcarDuplicatas(aplicarEscopo(dados)))
        : Promise.resolve(marcarDuplicatas(aplicarEscopo(dados))));
      const { inicio, fim } = parsed.query;
      const usarCachePadrao = !(inicio || fim) || (periodoEhPadrao(inicio, fim) && HIST_CACHE.atualizadoEm);
      if (!usarCachePadrao) {
        // período customizado (ou cache padrão ainda vazio): busca ao vivo, com cache curto por período
        if (!HIST_CACHE.atualizadoEm && periodoEhPadrao(inicio, fim)) atualizarHistorico();
        const dInicio = inicio ? formatarDataGSB(new Date(inicio + "T00:00:00")) : formatarDataGSB(new Date(Date.now() - 90 * 24 * 60 * 60 * 1000));
        const dFim = fim ? formatarDataGSB(new Date(fim + "T00:00:00")) : formatarDataGSB(new Date());
        try {
          const ent = await HIST_PERIODO_CACHE.obterEntrada(`${inicio || ""}|${fim || ""}`, () => buscarHistorico(dInicio, dFim));
          const base = await cardsComDuplicatas(ent.id != null ? `p${ent.id}` : null, ent.valor);
          const dec = await carregarDecisoesDuplicidade();
          return json(res, 200, await aplicarVinculosHistorico(decisoesDup.aplicarDecisoes(base, dec.lista)));
        } catch (e) {
          return json(res, 500, { error: "Erro ao buscar histórico: " + e.message });
        }
      }
      if (Date.now() - new Date(HIST_CACHE.atualizadoEm || 0).getTime() > 30 * 60 * 1000) atualizarHistorico();
      const dadosPadrao = HIST_CACHE.data;
      const base = await cardsComDuplicatas(HIST_CACHE.atualizadoEm ? `c${HIST_CACHE.atualizadoEm}` : null, dadosPadrao);
      const dec = await carregarDecisoesDuplicidade();
      return json(res, 200, await aplicarVinculosHistorico(decisoesDup.aplicarDecisoes(base, dec.lista)));
    }

    // ── HISTÓRICO GSB NO CARD do pedido do app vinculado (qualquer usuário logado; só os pedidos que ele vê) ──
    if (req.method === "GET" && p === "/gsb/historico-vinculos") {
      const user = await getSession(req);
      if (!user) return json(res, 401, { error: "Não autenticado" });
      const ids = historicoNoCard.lerIdsApp(parsed.query.ids, vinculoGsb.validarIdApp);
      if (!ids) return json(res, 400, { error: `Informe ids (pedidos do app) separados por vírgula, até ${historicoNoCard.MAX_IDS}.` });
      const podeVerFinanceiro = !!(user.admin || user.acesso_financeiro);
      const somenteMeus = escopoSomenteMeus(user, parsed.query);
      const filialPedida = String(parsed.query.filial || "").toUpperCase();
      const filial = FILIAIS_PERMITIDAS.includes(filialPedida) ? filialPedida : "";
      const cacheCarregado = !!HIST_CACHE.atualizadoEm;
      if (!cacheCarregado) atualizarHistorico();   // não bloqueia: o front tenta de novo
      else if (Date.now() - new Date(HIST_CACHE.atualizadoEm).getTime() > 30 * 60 * 1000) atualizarHistorico();
      const chave = historicoNoCard.chaveCacheVinculos({ ids, userId: user.id, somenteMeus, filial, podeVerFinanceiro,
        versao: HIST_CACHE.atualizadoEm });
      try {
        const out = await CACHE_HIST_VINCULOS.obter(chave, async () => {
          const filtroUser = somenteMeus ? `&user_id=eq.${encodeURIComponent(user.id)}` : "";
          const linhas = (await sbGet("solicitacoescompras",
            `id=in.(${ids.join(",")})&select=id,status,filial_sigla,filial_nome,numero_solicitacao_gsb,id_solicitacao_compra_gsb,user_id,data_solicitacao,criado_em${filtroUser}`)) || [];
          const visiveis = linhas.filter((l) => (!somenteMeus || String(l.user_id) === String(user.id))
            && (!filial || vinculoGsb.filialDoApp(l) === filial));
          const r = await historicoNoCard.montarHistoricoVinculos({
            linhasApp: visiveis,
            cards: HIST_CACHE.data,
            cacheCarregado,
            hojeIso: formatarDataISO(new Date()),
            podeVerFinanceiro,
            buscarJanela: (ini, fim) => HIST_VINCULOS_FALLBACK.obter(`${ini}|${fim}`,
              () => buscarHistorico(formatarDataGSB(parseDataGSB(ini)), formatarDataGSB(parseDataGSB(fim)))),
          });
          return { ...r, atualizadoEm: HIST_CACHE.atualizadoEm };
        }, { validade: (v) => (v && v.carregando ? 0 : Date.now() + 60 * 1000) });
        return json(res, 200, out);
      } catch (e) {
        console.error("Falha ao montar o histórico GSB dos vínculos");
        return json(res, 502, { error: "Não foi possível buscar o histórico do GSB agora." });
      }
    }

    // ── DECISÕES SOBRE POSSÍVEIS DUPLICIDADES (qualquer usuário logado; vale para todos) ──
    if (req.method === "GET" && p === "/gsb/duplicidade-decisoes") {
      const user = await getSession(req);
      if (!user) return json(res, 401, { error: "Não autenticado" });
      const dec = await carregarDecisoesDuplicidade();
      if (dec.erro) return json(res, 502, { error: "Não foi possível ler as decisões agora." });
      return json(res, 200, { decisoes: dec.lista, tabelaDisponivel: !dec.tabelaAusente });
    }

    if (req.method === "PUT" && p === "/gsb/duplicidade-decisoes") {
      const user = await getSession(req);
      if (!user) return json(res, 401, { error: "Não autenticado" });
      const v = decisoesDup.validarDecisao(await readBody(req));
      if (!v.ok) return json(res, 400, { error: v.erro });
      const registro = {
        decisao: v.decisao,
        decidido_por_id: user.id == null ? null : String(user.id),
        decidido_por_nome: user.nome || null,
        decidido_em: new Date().toISOString(),
        atualizado_em: new Date().toISOString(),
      };
      try {
        const existe = await sbGet(decisoesDup.TABELA, `${filtroParDecisao(v)}&select=id`);
        if (existe && existe[0]) {
          await sbPatch(decisoesDup.TABELA, registro, filtroParDecisao(v));
        } else {
          try {
            await sbInsert(decisoesDup.TABELA, { id_a: v.idA, id_b: v.idB, ...registro });
          } catch (e) {
            // outro usuário gravou o mesmo par no meio do caminho → atualiza
            if (!/23505|409|duplicate key/i.test(String(e && e.message))) throw e;
            await sbPatch(decisoesDup.TABELA, registro, filtroParDecisao(v));
          }
        }
      } catch (e) {
        if (decisoesDup.tabelaAusente(e)) return json(res, 503, ERRO_TABELA_DECISOES);
        console.error("Falha ao gravar decisão de duplicidade");
        return json(res, 502, { error: "Não foi possível gravar a decisão agora." });
      }
      invalidarDecisoesDuplicidade();
      return json(res, 200, {
        ok: true,
        decisao: { idA: v.idA, idB: v.idB, decisao: v.decisao, decididoPorId: registro.decidido_por_id,
          decididoPorNome: registro.decidido_por_nome, decididoEm: registro.decidido_em },
      });
    }

    if (req.method === "DELETE" && p === "/gsb/duplicidade-decisoes") {
      const user = await getSession(req);
      if (!user) return json(res, 401, { error: "Não autenticado" });
      const body = await readBody(req);
      const par = decisoesDup.chavePar(parsed.query.idA ?? body.idA, parsed.query.idB ?? body.idB);
      if (!par) return json(res, 400, { error: "Par inválido: informe idA e idB diferentes." });
      try {
        await sbDelete(decisoesDup.TABELA, filtroParDecisao(par));
      } catch (e) {
        if (decisoesDup.tabelaAusente(e)) return json(res, 503, ERRO_TABELA_DECISOES);
        console.error("Falha ao desfazer decisão de duplicidade");
        return json(res, 502, { error: "Não foi possível desfazer a decisão agora." });
      }
      invalidarDecisoesDuplicidade();
      return json(res, 200, { ok: true, idA: par.idA, idB: par.idB });
    }

    // ── VÍNCULO PEDIDO DO APP ↔ SOLICITAÇÃO DO GSB (só admin) ──
    if (req.method === "GET" && p === "/gsb/vinculo-candidatas") {
      const user = await getSession(req);
      if (!user) return json(res, 401, { error: "Não autenticado" });
      if (!user.admin) return json(res, 403, { error: "Somente admin" });
      const filialPedida = String(parsed.query.filial || "").toUpperCase();
      const janela = { diasAntes: vinculoGsb.JANELA_DIAS_ANTES, diasDepois: vinculoGsb.JANELA_DIAS_DEPOIS };
      const desc = await carregarDescartesVinculo();
      const base = { descarteDisponivel: !desc.tabelaAusente, janela };
      if (!HIST_CACHE.atualizadoEm) {
        atualizarHistorico();   // não bloqueia: o front tenta de novo na próxima renderização
        return json(res, 200, { candidatas: {}, carregando: true, ...base, atualizadoEm: null });
      }
      if (Date.now() - new Date(HIST_CACHE.atualizadoEm).getTime() > 30 * 60 * 1000) atualizarHistorico();
      try {
        const cabecalhos = (await buscarCabecalhosSolicitacoes(sbGet, {})) || [];
        const ligados = vinculoGsb.ligadosDoApp(cabecalhos.filter(vinculoGsb.temVinculo));
        const alvos = cabecalhos.filter((c) => c.status === "lançada" && !vinculoGsb.temVinculo(c)
          && (!FILIAIS_PERMITIDAS.includes(filialPedida) || vinculoGsb.filialDoApp(c) === filialPedida));
        const ids = alvos.map((c) => c.id);
        const itens = ids.length
          ? await sbGetAllIn(sbGet, "solicitacoescompras_itens", "solicitacao_id", ids, "select=solicitacao_id,descricao_produto,quantidade,unidade")
          : [];
        const itensPorSolic = {};
        (itens || []).forEach((it) => (itensPorSolic[it.solicitacao_id] = itensPorSolic[it.solicitacao_id] || []).push(it));
        const descartesPorApp = {};
        desc.lista.forEach((d) => {
          const k = String(d.id_app);
          (descartesPorApp[k] = descartesPorApp[k] || new Set()).add(String(d.id_solicitacao_compra_gsb));
        });
        const gsb = vinculoGsb.agruparCardsGsb(HIST_CACHE.data);
        const candidatas = {};
        alvos.forEach((c) => {
          const lista = vinculoGsb.candidatasParaApp({ ...c, itens: itensPorSolic[c.id] || [] }, gsb,
            { ligadosIds: ligados, descartadosIds: descartesPorApp[String(c.id)] || new Set() });
          if (lista.length) candidatas[String(c.id)] = lista;
        });
        return json(res, 200, { candidatas, ...base, atualizadoEm: HIST_CACHE.atualizadoEm });
      } catch (e) {
        console.error("Falha ao montar candidatas de vínculo GSB");
        return json(res, 502, { error: "Não foi possível buscar as candidatas do GSB agora." });
      }
    }

    if (req.method === "PUT" && p === "/gsb/vinculo-solicitacao") {
      const user = await getSession(req);
      if (!user) return json(res, 401, { error: "Não autenticado" });
      if (!user.admin) return json(res, 403, { error: "Somente admin" });
      const body = await readBody(req);
      const idApp = vinculoGsb.validarIdApp(body.idApp);
      const idGsb = vinculoGsb.validarIdGsb(body.idSolicitacaoCompra);
      if (!idApp || !idGsb) return json(res, 400, { error: "Informe o pedido do app (idApp) e a solicitação do GSB (idSolicitacaoCompra)." });
      if (!HIST_CACHE.atualizadoEm) {
        atualizarHistorico();
        return json(res, 503, { error: "O Histórico do GSB ainda está carregando. Tente de novo em instantes.", codigo: "HISTORICO_CARREGANDO" });
      }
      try {
        const pedido = await buscarPedidoApp(idApp);
        if (!pedido) return json(res, 404, { error: "Pedido do app não encontrado." });
        if (pedido.status !== "lançada") return json(res, 409, { error: "Só pedidos lançados podem ser vinculados ao GSB." });
        if (vinculoGsb.temVinculo(pedido)) {
          return json(res, 409, { error: `Esse pedido já está vinculado ao GSB nº ${pedido.numero_solicitacao_gsb || pedido.id_solicitacao_compra_gsb}. Desfaça o vínculo antes.` });
        }
        const g = vinculoGsb.agruparCardsGsb(HIST_CACHE.data).find((x) => x.idSolicitacaoCompra === idGsb);
        if (!g) return json(res, 409, { error: "Não achei essa solicitação no Histórico do GSB (últimos 90 dias)." });
        const filialApp = vinculoGsb.filialDoApp(pedido);
        if (filialApp && g.filialSigla && filialApp !== g.filialSigla) {
          return json(res, 409, { error: "A solicitação do GSB é de outra filial." });
        }
        invalidarVinculosApp();   // confere com dados frescos
        const v = await carregarVinculosApp();
        const ligado = vinculoGsb.pedidoLigadoAoGsb(v.linhas, g);
        if (ligado) return json(res, 409, { error: `Essa solicitação do GSB já está vinculada ao pedido nº ${ligado.numeroApp} do app.` });
        await sbPatch("solicitacoescompras",
          { numero_solicitacao_gsb: String(g.numeroSolicitacao), id_solicitacao_compra_gsb: g.idSolicitacaoCompra },
          `id=eq.${encodeURIComponent(idApp)}`);
      } catch (e) {
        console.error("Falha ao gravar vínculo com o GSB");
        return json(res, 502, { error: "Não foi possível gravar o vínculo agora." });
      }
      invalidarVinculosApp();
      try { await sbDelete(vinculoGsb.TABELA_DESCARTES, filtroDescarte(idApp, idGsb)); } catch (e) { /* tabela ausente ou falha: sem descarte a apagar */ }
      invalidarDescartesVinculo();
      const g = vinculoGsb.agruparCardsGsb(HIST_CACHE.data).find((x) => x.idSolicitacaoCompra === idGsb);
      return json(res, 200, { ok: true, idApp, idSolicitacaoCompra: idGsb, numeroSolicitacao: g ? g.numeroSolicitacao : (body.numeroSolicitacao ?? null) });
    }

    if (req.method === "DELETE" && p === "/gsb/vinculo-solicitacao") {
      const user = await getSession(req);
      if (!user) return json(res, 401, { error: "Não autenticado" });
      if (!user.admin) return json(res, 403, { error: "Somente admin" });
      const body = await readBody(req);
      const idApp = vinculoGsb.validarIdApp(parsed.query.idApp ?? body.idApp);
      if (!idApp) return json(res, 400, { error: "Informe o pedido do app (idApp)." });
      try {
        const pedido = await buscarPedidoApp(idApp);
        if (!pedido) return json(res, 404, { error: "Pedido do app não encontrado." });
        await sbPatch("solicitacoescompras", { numero_solicitacao_gsb: null, id_solicitacao_compra_gsb: null }, `id=eq.${encodeURIComponent(idApp)}`);
      } catch (e) {
        console.error("Falha ao desfazer vínculo com o GSB");
        return json(res, 502, { error: "Não foi possível desfazer o vínculo agora." });
      }
      invalidarVinculosApp();
      invalidarDescartesVinculo();
      return json(res, 200, { ok: true });
    }

    if (req.method === "PUT" && p === "/gsb/vinculo-descarte") {
      const user = await getSession(req);
      if (!user) return json(res, 401, { error: "Não autenticado" });
      if (!user.admin) return json(res, 403, { error: "Somente admin" });
      const body = await readBody(req);
      const idApp = vinculoGsb.validarIdApp(body.idApp);
      const idGsb = vinculoGsb.validarIdGsb(body.idSolicitacaoCompra);
      if (!idApp || !idGsb) return json(res, 400, { error: "Informe o pedido do app (idApp) e a solicitação do GSB (idSolicitacaoCompra)." });
      try {
        const pedido = await buscarPedidoApp(idApp);
        if (!pedido) return json(res, 404, { error: "Pedido do app não encontrado." });
        try {
          await sbInsert(vinculoGsb.TABELA_DESCARTES, {
            id_app: idApp,
            id_solicitacao_compra_gsb: idGsb,
            descartado_por_id: user.id == null ? null : String(user.id),
            descartado_por_nome: user.nome || null,
          });
        } catch (e) {
          if (!/23505|409|duplicate key/i.test(String(e && e.message))) throw e;   // já descartado: ok
        }
      } catch (e) {
        if (decisoesDup.tabelaAusente(e)) return json(res, 503, ERRO_TABELA_DESCARTES);
        console.error("Falha ao gravar descarte de vínculo");
        return json(res, 502, { error: "Não foi possível descartar a candidata agora." });
      }
      invalidarDescartesVinculo();
      return json(res, 200, { ok: true, idApp, idSolicitacaoCompra: idGsb });
    }

    if (req.method === "DELETE" && p === "/gsb/vinculo-descarte") {
      const user = await getSession(req);
      if (!user) return json(res, 401, { error: "Não autenticado" });
      if (!user.admin) return json(res, 403, { error: "Somente admin" });
      const body = await readBody(req);
      const idApp = vinculoGsb.validarIdApp(parsed.query.idApp ?? body.idApp);
      const idGsb = vinculoGsb.validarIdGsb(parsed.query.idSolicitacaoCompra ?? body.idSolicitacaoCompra);
      if (!idApp || !idGsb) return json(res, 400, { error: "Informe o pedido do app (idApp) e a solicitação do GSB (idSolicitacaoCompra)." });
      try {
        await sbDelete(vinculoGsb.TABELA_DESCARTES, filtroDescarte(idApp, idGsb));
      } catch (e) {
        if (decisoesDup.tabelaAusente(e)) return json(res, 503, ERRO_TABELA_DESCARTES);
        console.error("Falha ao desfazer descarte de vínculo");
        return json(res, 502, { error: "Não foi possível desfazer o descarte agora." });
      }
      invalidarDescartesVinculo();
      return json(res, 200, { ok: true, idApp, idSolicitacaoCompra: idGsb });
    }

    // ── PAGAMENTOS EM ABERTO (semana atual) — só quem tem acesso financeiro ──
    // ── DIAGNÓSTICO: por que a lista de pagamentos está vindo vazia ──
    if (req.method === "GET" && p === "/admin/debug-pagamentos") {
      const user = await getSession(req);
      if (!user || !user.admin) return json(res, 403, { error: "Somente admin" });
      try {
        const inicio = new Date();
        inicio.setDate(inicio.getDate() - 1095);
        const fimBusca = new Date();
        fimBusca.setDate(fimBusca.getDate() + 120);
        const dIni = formatarDataGSB(inicio);
        const dFim = formatarDataGSB(fimBusca);

        const [pagamentos, filiais, fichas] = await Promise.all([
          gsbGetSeguro(gsbGetRange("pagamentos", dIni, dFim), "pagamentos"),
          gsbGetSeguro(gsbGet("filiais"), "filiais"),
          gsbGetSeguro(gsbGet("fichas"), "fichas"),
        ]);
        const filialMap = new Map((filiais || []).map((f) => [String(f.idFilial), f.siglaFilial]));
        const fichaMap = new Map((fichas || []).map((f) => [String(f.idFicha), f.razao]));
        const { inicio: segunda, fim: domingo } = inicioFimSemanaAtual();

        const totalBruto = (pagamentos || []).length;
        const comValorAberto = (pagamentos || []).filter((pg) => parseValorBR(pg.valorAberto) > 0);
        const comVencimentoNaSemana = comValorAberto.filter((pg) => {
          const venc = parseDataBR(pg.novoVencimento || pg.dataVencimento);
          return venc && venc >= segunda && venc <= domingo;
        });
        const comFilialPermitida = comVencimentoNaSemana; // Pagamentos não filtra mais por filial — mostra tudo
        const soHgoHba = comVencimentoNaSemana.filter((pg) =>
          FILIAIS_PERMITIDAS.includes((filialMap.get(String(pg.idFilial)) || "").toUpperCase())
        );

        const maioresValores = [...comFilialPermitida]
          .sort((a, b) => parseValorBR(b.valorAberto) - parseValorBR(a.valorAberto))
          .slice(0, 8)
          .map((pg) => ({
            idPagamento: pg.idPagamento,
            fornecedor: fichaMap.get(String(pg.idFicha)) || null,
            valorAbertoBruto: pg.valorAberto,
            valorAbertoInterpretado: parseValorBR(pg.valorAberto),
            valorBruto: pg.valor,
            novoValorBruto: pg.novoValor,
          }));

        return json(res, 200, {
          janelaBuscada: `${dIni} até ${dFim}`,
          semanaAtual: `${formatarDataGSB(segunda)} até ${formatarDataGSB(domingo)}`,
          cacheAtual: { atualizadoEm: PAGAMENTOS_CACHE.atualizadoEm, quantidadeNoCache: PAGAMENTOS_CACHE.data.length },
          funil: {
            totalPagamentosBrutos: totalBruto,
            comValorAbertoMaiorQueZero: comValorAberto.length,
            comVencimentoNaSemanaAtual: comVencimentoNaSemana.length,
            totalTodasFiliais: comFilialPermitida.length,
            dosQuaisSoHgoHba: soHgoHba.length,
          },
          amostraSemFiltro: (pagamentos || []).slice(0, 3).map((pg) => ({
            idPagamento: pg.idPagamento, idFilial: pg.idFilial, valorAberto: pg.valorAberto,
            novoVencimento: pg.novoVencimento, dataVencimento: pg.dataVencimento,
          })),
          maioresValoresDaSemana: maioresValores,
        });
      } catch (e) {
        return json(res, 500, { error: "Erro: " + e.message });
      }
    }

    // ── ESTOQUE DE USO (Kardex Produto) ──────────────────────
    // Acesso: qualquer usuário logado (mesmo critério dos outros /gsb/*).
    // Para restringir (ex.: só admin/financeiro), checar user.admin / user.acesso_financeiro aqui e no extrato.
    if (req.method === "GET" && p === "/gsb/estoque/saldos") {
      const user = await getSession(req);
      if (!user) return json(res, 401, { error: "Não autenticado" });
      if (!DW_ATIVO) return json(res, 503, { error: "Base de estoque indisponível" });
      let foto;
      try {
        foto = await ESTOQUE_CACHE.obter();
      } catch (e) {
        console.error("Erro ao buscar estoque no DW:", msgCurtaErroDw(e));
        return json(res, 502, { error: "Erro ao buscar estoque: " + msgCurtaErroDw(e) });
      }
      return jsonGzip(req, res, 200, {
        atualizadoEm: foto.atualizadoEm,
        desatualizado: foto.desatualizado,
        diasConsumo: estoque.DIAS_CONSUMO,
        // Base do consumo médio (sempre da FILIAL): "utilizacao-com-destino" (RPC nova, consumoFilial)
        // ou "kardex-f_util" (RPC antiga, soma das saídas F_UTIL dos locais). Transferências nunca contam.
        consumoFonte: estoque.fonteConsumo(foto.itens),
        gruposExcluidos: estoque.GRUPOS_FORA_DE_USO.map((g) => ({ id: g.id, nome: g.nome })),
        // Sigla do local aplicada na resposta (cadastro de locais atual), fora do cache de saldos.
        itens: estoque.aplicarSiglasLocais(foto.itens, CACHE.locaisEstoque),
      });
    }

    if (req.method === "GET" && p === "/gsb/estoque/extrato") {
      const user = await getSession(req);
      if (!user) return json(res, 401, { error: "Não autenticado" });
      const prm = estoque.validarParamsExtrato(parsed.query);
      if (!prm.ok) return json(res, 400, { error: "Parâmetros inválidos: " + prm.erro });
      if (!DW_ATIVO) return json(res, 503, { error: "Base de estoque indisponível" });
      let foto;
      try {
        foto = await ESTOQUE_CACHE.obter();
      } catch (e) {
        return json(res, 502, { error: "Erro ao buscar estoque: " + msgCurtaErroDw(e) });
      }
      // Só lê kardex de itens que estão na foto de uso (fora do filtro de uso → 404).
      if (!foto.chaves.has(estoque.chaveItem(prm.filial, prm.local, prm.produto))) {
        return json(res, 404, { error: "Item não encontrado no estoque de uso" });
      }
      try {
        const linhas = await dwRpc("app_estoque_extrato", {
          p_filial: prm.filial,
          p_local: prm.local,
          p_produto: prm.produto,
          p_ini: prm.inicio,
          p_fim: prm.fim,
        });
        return jsonGzip(req, res, 200, {
          filial: prm.filial, local: prm.local, produto: prm.produto,
          itens: Array.isArray(linhas) ? linhas : [],
        });
      } catch (e) {
        console.error("Erro ao buscar extrato no DW:", msgCurtaErroDw(e));
        return json(res, 502, { error: "Erro ao buscar extrato: " + msgCurtaErroDw(e) });
      }
    }

    // ── GRUPOS DE PRODUTOS EQUIVALENTES (leitura: qualquer logado; escrita: só admin) ──
    if (req.method === "GET" && p === "/gsb/estoque/grupos") {
      const user = await getSession(req);
      if (!user) return json(res, 401, { error: "Não autenticado" });
      const g = await carregarGruposEstoque();
      if (g.erro) return json(res, 502, { error: "Não foi possível ler os grupos agora." });
      return json(res, 200, { tabelaDisponivel: !g.tabelaAusente, podeEditar: !!user.admin, grupos: g.grupos });
    }

    if (req.method === "POST" && p === "/gsb/estoque/grupos") {
      const user = await getSession(req);
      if (!user) return json(res, 401, { error: "Não autenticado" });
      if (!user.admin) return json(res, 403, { error: "Somente admin" });
      const corpo = gruposEstoque.parseCorpo(await lerCorpoTexto(req));
      if (!corpo.ok) return json(res, 400, { error: corpo.erro });
      const v = gruposEstoque.validarCriacao(corpo.corpo);
      if (!v.ok) return json(res, 400, { error: v.erro });
      const atual = await carregarGruposEstoque(true);
      if (atual.tabelaAusente) return json(res, 503, gruposEstoque.ERRO_TABELA_AUSENTE);
      if (atual.erro) return json(res, 502, { error: "Não foi possível ler os grupos agora." });
      if (atual.grupos.length >= gruposEstoque.MAX_GRUPOS) {
        return json(res, 400, { error: `Limite de ${gruposEstoque.MAX_GRUPOS} grupos atingido.` });
      }
      const est = await nomesProdutosEstoque();
      if (est.erro) return json(res, est.status, { error: est.erro });
      const faltam = gruposEstoque.produtosInexistentes(v.produtos, est.nomes);
      if (faltam.length) return json(res, 400, { error: gruposEstoque.mensagemInexistentes(faltam) });
      const cn = gruposEstoque.conflitoNome(atual.grupos, v.nome);
      if (cn) return json(res, 409, { error: `Já existe um grupo chamado "${cn.nome}".` });
      const cp = gruposEstoque.conflitosProduto(atual.grupos, v.produtos);
      if (cp.length) return json(res, 409, { error: gruposEstoque.mensagemConflitoProduto(cp[0], est.nomes) });
      const agora = new Date().toISOString();
      let idGrupo = null;
      try {
        const criado = await sbInsert(gruposEstoque.TABELA_GRUPOS, {
          nome: v.nome, ...gruposEstoque.autoria(user, "criado_por"), criado_em: agora,
          ...gruposEstoque.autoria(user, "atualizado_por"), atualizado_em: agora,
        });
        idGrupo = criado && criado[0] && criado[0].id;
        if (idGrupo == null) throw new Error("grupo sem id");
        await sbInsert(gruposEstoque.TABELA_ITENS, v.produtos.map((idProduto) => ({
          id_grupo: idGrupo, id_produto: idProduto, ...gruposEstoque.autoria(user, "adicionado_por"), adicionado_em: agora,
        })));
      } catch (e) {
        invalidarGruposEstoque();
        // itens falharam depois do grupo criado → desfaz o grupo (os itens saem por cascade)
        if (idGrupo != null) {
          // falha ao desfazer: ignora (o grupo vazio aparece na lista e pode ser excluído)
          try { await sbDelete(gruposEstoque.TABELA_GRUPOS, `id=eq.${encodeURIComponent(idGrupo)}`); } catch { }
        }
        if (gruposEstoque.tabelaAusente(e)) return json(res, 503, gruposEstoque.ERRO_TABELA_AUSENTE);
        if (gruposEstoque.erroUnicidade(e)) {
          return json(res, 409, { error: "Outro usuário acabou de usar esse nome ou um desses produtos. Atualize e tente de novo." });
        }
        console.error("Falha ao criar grupo de produtos equivalentes");
        return json(res, 502, { error: "Não foi possível criar o grupo agora." });
      }
      invalidarGruposEstoque();
      return json(res, 201, { ok: true, grupo: {
        id: Number(idGrupo), nome: v.nome, produtos: v.produtos, criadoPorNome: user.nome || null, atualizadoEm: agora,
      } });
    }

    if (req.method === "PUT" && p.startsWith("/gsb/estoque/grupos/")) {
      const user = await getSession(req);
      if (!user) return json(res, 401, { error: "Não autenticado" });
      if (!user.admin) return json(res, 403, { error: "Somente admin" });
      const rota = gruposEstoque.rotaGrupo(p);
      if (!rota) return json(res, 404, { error: "Rota não encontrada" });
      const corpo = gruposEstoque.parseCorpo(await lerCorpoTexto(req));
      if (!corpo.ok) return json(res, 400, { error: corpo.erro });
      const v = rota.sub === "produtos"
        ? gruposEstoque.validarAlteracaoProdutos(corpo.corpo)
        : gruposEstoque.validarRenomear(corpo.corpo);
      if (!v.ok) return json(res, 400, { error: v.erro });
      const atual = await carregarGruposEstoque(true);
      if (atual.tabelaAusente) return json(res, 503, gruposEstoque.ERRO_TABELA_AUSENTE);
      if (atual.erro) return json(res, 502, { error: "Não foi possível ler os grupos agora." });
      const grupo = atual.grupos.find((g) => g.id === rota.id);
      if (!grupo) return json(res, 404, { error: "Grupo não encontrado." });
      const agora = new Date().toISOString();
      const filtroGrupo = `id=eq.${encodeURIComponent(grupo.id)}`;
      const marca = { ...gruposEstoque.autoria(user, "atualizado_por"), atualizado_em: agora };
      let produtosFinal = grupo.produtos.slice();
      let nomeFinal = grupo.nome;
      try {
        if (rota.sub === "produtos") {
          const ja = new Set(grupo.produtos);
          const adicionar = v.adicionar.filter((id) => !ja.has(id));
          const remover = v.remover.filter((id) => ja.has(id)); // fora do grupo → ignorado
          if (adicionar.length) {
            const cp = gruposEstoque.conflitosProduto(atual.grupos, adicionar, grupo.id);
            const est = await nomesProdutosEstoque();
            if (est.erro) return json(res, est.status, { error: est.erro });
            if (cp.length) return json(res, 409, { error: gruposEstoque.mensagemConflitoProduto(cp[0], est.nomes) });
            const faltam = gruposEstoque.produtosInexistentes(adicionar, est.nomes);
            if (faltam.length) return json(res, 400, { error: gruposEstoque.mensagemInexistentes(faltam) });
          }
          const rem = new Set(remover);
          produtosFinal = grupo.produtos.filter((id) => !rem.has(id)).concat(adicionar);
          if (produtosFinal.length > gruposEstoque.MAX_PRODUTOS_GRUPO) {
            return json(res, 400, { error: `Um grupo pode ter no máximo ${gruposEstoque.MAX_PRODUTOS_GRUPO} produtos.` });
          }
          if (remover.length) {
            await sbDelete(gruposEstoque.TABELA_ITENS,
              `id_grupo=eq.${encodeURIComponent(grupo.id)}&id_produto=in.(${remover.join(",")})`);
          }
          if (adicionar.length) {
            await sbInsert(gruposEstoque.TABELA_ITENS, adicionar.map((idProduto) => ({
              id_grupo: grupo.id, id_produto: idProduto, ...gruposEstoque.autoria(user, "adicionado_por"), adicionado_em: agora,
            })));
          }
          await sbPatch(gruposEstoque.TABELA_GRUPOS, marca, filtroGrupo);
        } else {
          const cn = gruposEstoque.conflitoNome(atual.grupos, v.nome, grupo.id);
          if (cn) return json(res, 409, { error: `Já existe um grupo chamado "${cn.nome}".` });
          await sbPatch(gruposEstoque.TABELA_GRUPOS, { nome: v.nome, ...marca }, filtroGrupo);
          nomeFinal = v.nome;
        }
      } catch (e) {
        invalidarGruposEstoque();
        if (gruposEstoque.tabelaAusente(e)) return json(res, 503, gruposEstoque.ERRO_TABELA_AUSENTE);
        if (gruposEstoque.erroUnicidade(e)) {
          return json(res, 409, { error: "Outro usuário acabou de usar esse nome ou um desses produtos. Atualize e tente de novo." });
        }
        console.error("Falha ao alterar grupo de produtos equivalentes");
        return json(res, 502, { error: "Não foi possível alterar o grupo agora." });
      }
      invalidarGruposEstoque();
      return json(res, 200, { ok: true, grupo: {
        id: grupo.id, nome: nomeFinal, produtos: produtosFinal, criadoPorNome: grupo.criadoPorNome, atualizadoEm: agora,
      } });
    }

    if (req.method === "DELETE" && p.startsWith("/gsb/estoque/grupos/")) {
      const user = await getSession(req);
      if (!user) return json(res, 401, { error: "Não autenticado" });
      if (!user.admin) return json(res, 403, { error: "Somente admin" });
      const rota = gruposEstoque.rotaGrupo(p);
      if (!rota || rota.sub) return json(res, 404, { error: "Rota não encontrada" });
      const atual = await carregarGruposEstoque(true);
      if (atual.tabelaAusente) return json(res, 503, gruposEstoque.ERRO_TABELA_AUSENTE);
      if (atual.erro) return json(res, 502, { error: "Não foi possível ler os grupos agora." });
      const grupo = atual.grupos.find((g) => g.id === rota.id);
      if (!grupo) return json(res, 404, { error: "Grupo não encontrado." });
      try {
        await sbDelete(gruposEstoque.TABELA_GRUPOS, `id=eq.${encodeURIComponent(grupo.id)}`);
      } catch (e) {
        invalidarGruposEstoque();
        if (gruposEstoque.tabelaAusente(e)) return json(res, 503, gruposEstoque.ERRO_TABELA_AUSENTE);
        console.error("Falha ao excluir grupo de produtos equivalentes");
        return json(res, 502, { error: "Não foi possível excluir o grupo agora." });
      }
      invalidarGruposEstoque();
      return json(res, 200, { ok: true, id: grupo.id });
    }

    if (req.method === "GET" && p === "/gsb/pagamentos-abertos") {
      const user = await getSession(req);
      if (!user) return json(res, 401, { error: "Não autenticado" });
      if (!user.admin && !user.acesso_financeiro) return json(res, 403, { error: "Sem acesso financeiro" });
      const { inicio, fim } = parsed.query;
      let dataInicio, dataFim;
      if (inicio || fim) {
        dataInicio = inicio ? new Date(inicio + "T00:00:00") : intervaloPadraoPagamentos().inicio;
        dataFim = fim ? new Date(fim + "T23:59:59.999") : intervaloPadraoPagamentos().fim;
      } else {
        ({ inicio: dataInicio, fim: dataFim } = intervaloPadraoPagamentos());
      }

      // Caminho rápido: lê direto do data warehouse (já carregado do GSB de hora em hora).
      if (DW_ATIVO) {
        try {
          const linhas = await dwRpc("app_pagamentos_abertos", {
            p_inicio: formatarDataISO(dataInicio),
            p_fim: formatarDataISO(dataFim),
          });
          return json(res, 200, {
            periodoInicio: formatarDataISO(dataInicio),
            periodoFim: formatarDataISO(dataFim),
            fonte: "dw",
            dados: (linhas || []).map(({ _venc, ...resto }) => resto),
          });
        } catch (e) {
          console.error("DW indisponível em pagamentos, usando API do GSB:", e.message);
        }
      }

      if (!PAGAMENTOS_CACHE.atualizadoEm) {
        // primeira vez desde que o servidor subiu — espera terminar em vez de responder vazio
        await atualizarPagamentos();
      } else if (Date.now() - new Date(PAGAMENTOS_CACHE.atualizadoEm).getTime() > 30 * 60 * 1000) {
        atualizarPagamentos(); // já tem algo em cache; atualiza em segundo plano sem travar a resposta
      }

      const filtrados = PAGAMENTOS_CACHE.data.filter((pg) => {
        const venc = parseDataBR(pg.novoVencimento);
        return venc && venc >= dataInicio && venc <= dataFim;
      });

      return json(res, 200, {
        periodoInicio: formatarDataISO(dataInicio),
        periodoFim: formatarDataISO(dataFim),
        dados: filtrados,
      });
    }

    // ── DETALHE DE UM PEDIDO ESPECÍFICO (aberto a partir da tela de Pagamentos) ──
    if (req.method === "GET" && p === "/gsb/detalhe-pedido") {
      const user = await getSession(req);
      if (!user) return json(res, 401, { error: "Não autenticado" });
      if (!user.admin && !user.acesso_financeiro) return json(res, 403, { error: "Sem acesso financeiro" });
      const idPedidoCompra = (parsed.query.id || "").toString();
      if (!idPedidoCompra) return json(res, 400, { error: "Informe ?id=" });
      const dataRef = (parsed.query.data || "").toString();
      try {
        let dIni, dFim;
        let dataValida = null;
        if (dataRef) {
          // já sabemos a data exata do pedido (veio da tela de Pagamentos) — busca só perto dela,
          // bem mais rápido. Se a solicitação de origem for muito mais antiga, o buscarHistorico
          // segue os vínculos de id (lib/historicoCadeia) e traz a cadeia completa sozinho.
          const dataParte = dataRef.split(" ")[0].split("T")[0]; // remove hora, se vier junto (ex: "2026-09-02 00:00:00")
          const d = new Date(dataParte + "T00:00:00");
          if (!isNaN(d.getTime())) dataValida = d;
        }
        if (dataValida) {
          dIni = formatarDataGSB(somarDias(dataValida, -90));
          dFim = formatarDataGSB(somarDias(dataValida, 15));
        } else {
          const fim = new Date();
          const inicio = new Date();
          inicio.setDate(inicio.getDate() - 730);
          dIni = formatarDataGSB(inicio);
          dFim = formatarDataGSB(fim);
        }
        const dados = await buscarHistorico(dIni, dFim);
        const encontrado = dados.find(
          (s) => s.itens.some((it) => String(it.idPedidoCompra) === idPedidoCompra) || s.idSolicitacaoCompra === `pedido-${idPedidoCompra}`
        );
        if (!encontrado) return json(res, 404, { error: "Detalhe não encontrado nessa janela de datas" });
        return json(res, 200, encontrado);
      } catch (e) {
        return json(res, 500, { error: "Erro ao buscar detalhe: " + e.message });
      }
    }

    // ── SOLICITAÇÕES DE COMPRA ────────────────────────────
    if (req.method === "GET" && p === "/solicitacoes") {
      const user = await getSession(req);
      if (!user) return json(res, 401, { error: "Não autenticado" });
      const userId = escopoSomenteMeus(user, parsed.query) ? user.id : undefined;
      const out = await CACHE_SOLICITACOES.obter(chaveCacheSolicitacoes(userId), () => montarSolicitacoes(sbGet, { userId }));
      return json(res, 200, out);
    }

    if (req.method === "POST" && p === "/solicitacoes") {
      const user = await getSession(req);
      if (!user) return json(res, 401, { error: "Não autenticado" });
      const body = await readBody(req);
      if (!body.itens || !body.itens.length) return json(res, 400, { error: "Inclua ao menos um item" });
      if (!body.data_necessidade) return json(res, 400, { error: "Escolha a data que precisa dos itens" });
      if (!DESTINO_TIPOS.includes(body.destino_tipo) || !String(body.destino_nome || "").trim() || (body.destino_tipo !== "texto" && !body.destino_id)) {
        return json(res, 400, { error: "Informe o destino (ativo, área, local de estoque ou texto livre)" });
      }

      const cab = await sbInsert("solicitacoescompras", {
        id_filial: body.id_filial || null,
        filial_nome: body.filial_nome || null,
        filial_sigla: body.filial_sigla || null,
        id_setor: body.id_setor || null,
        setor_nome: body.setor_nome || null,
        obs: body.obs || null,
        data_necessidade: body.data_necessidade,
        destino_tipo: body.destino_tipo,
        destino_id: body.destino_id ? String(body.destino_id) : null,
        destino_nome: String(body.destino_nome).trim().slice(0, 200),
        user_id: user.id,
        solicitante_nome: user.nome,
        status: "pendente",
      });
      const solicitacaoId = cab[0].id;

      const itensPayload = body.itens.map((it) => ({
        solicitacao_id: solicitacaoId,
        id_produto: it.idProduto || null,
        descricao_produto: it.descricaoProduto,
        quantidade: it.quantidade,
        unidade: it.unidade || null,
        link_produto: it.linkProduto || null,
      }));
      const itensCriados = await sbInsert("solicitacoescompras_itens", itensPayload);

      // ids dos itens na mesma ordem enviada — o app usa isso pra anexar os arquivos de cada item
      return json(res, 200, { ok: true, id: solicitacaoId, itemIds: (itensCriados || []).map((r) => r.id) });
    }

    // ── ANEXOS: pede uma URL assinada pra subir o arquivo direto no Storage ──
    if (req.method === "POST" && p === "/anexos/upload-url") {
      const user = await getSession(req);
      if (!user) return json(res, 401, { error: "Não autenticado" });
      const body = await readBody(req);
      const itemId = Number(body.item_id) || null;
      let solicitacaoId = Number(body.solicitacao_id) || null;
      const tamanho = Number(body.tamanho) || 0;
      const nome = String(body.nome || "").trim();
      if ((!itemId && !solicitacaoId) || !nome) return json(res, 400, { error: "Informe item_id (ou solicitacao_id) e nome" });
      if (tamanho > ANEXO_MAX_BYTES) return json(res, 400, { error: "Arquivo acima de 50 MB" });

      if (itemId) {
        const itemRows = await sbGet("solicitacoescompras_itens", `id=eq.${itemId}&select=id,solicitacao_id`);
        const item = itemRows && itemRows[0];
        if (!item) return json(res, 404, { error: "Item não encontrado" });
        solicitacaoId = item.solicitacao_id;
      }
      const solicRows = await sbGet("solicitacoescompras", `id=eq.${solicitacaoId}&select=id,user_id`);
      const solic = solicRows && solicRows[0];
      if (!solic || (!user.admin && String(solic.user_id) !== String(user.id))) return json(res, 403, { error: "Sem permissão" });

      if (itemId) {
        const jaTem = await sbGet("solicitacoescompras_anexos", `item_id=eq.${itemId}&select=id`);
        if ((jaTem || []).length >= ANEXO_MAX_POR_ITEM) return json(res, 400, { error: `Máximo de ${ANEXO_MAX_POR_ITEM} arquivos por item` });
      } else {
        const jaTem = await sbGet("solicitacoescompras_anexos", `solicitacao_id=eq.${solicitacaoId}&item_id=is.null&select=id`);
        if ((jaTem || []).length >= ANEXO_MAX_POR_SOLICITACAO) return json(res, 400, { error: `Máximo de ${ANEXO_MAX_POR_SOLICITACAO} arquivos na solicitação` });
      }

      const caminho = `${solicitacaoId}/${itemId || "geral"}/${crypto.randomBytes(6).toString("hex")}-${nomeSeguroArquivo(nome)}`;
      const assinado = await sbStorageReq("POST", `/object/upload/sign/${BUCKET_ANEXOS}/${caminho}`, {});
      if (!assinado || !assinado.url) return json(res, 500, { error: "Não foi possível gerar a URL de upload" });

      const criado = await sbInsert("solicitacoescompras_anexos", {
        solicitacao_id: solicitacaoId,
        item_id: itemId,
        nome,
        tipo: body.tipo || null,
        tamanho: tamanho || null,
        caminho,
        transcricao: body.transcricao ? String(body.transcricao).slice(0, 5000) : null,
        user_id: user.id,
      });
      return json(res, 200, { id: criado[0].id, uploadUrl: `https://${SB_HOSTNAME}/storage/v1${assinado.url}` });
    }

    // ── ANEXOS: se o upload falhar no navegador, desfaz o registro ──
    if (req.method === "DELETE" && p.startsWith("/anexos/")) {
      const user = await getSession(req);
      if (!user) return json(res, 401, { error: "Não autenticado" });
      const id = p.split("/")[2];
      const rows = await sbGet("solicitacoescompras_anexos", `id=eq.${Number(id)}&select=id,caminho,user_id`);
      const a = rows && rows[0];
      if (!a) return json(res, 200, { ok: true });
      if (!user.admin && String(a.user_id) !== String(user.id)) return json(res, 403, { error: "Sem permissão" });
      await removerArquivosStorage([a.caminho]);
      await sbDelete("solicitacoescompras_anexos", `id=eq.${a.id}`);
      return json(res, 200, { ok: true });
    }

    // ── ANEXOS: URL temporária pra abrir/baixar o arquivo ──
    if (req.method === "GET" && p.startsWith("/anexos/") && p.endsWith("/url")) {
      const user = await getSession(req);
      if (!user) return json(res, 401, { error: "Não autenticado" });
      const id = Number(p.split("/")[2]);
      const rows = await sbGet("solicitacoescompras_anexos", `id=eq.${id}&select=id,nome,caminho,solicitacao_id`);
      const a = rows && rows[0];
      if (!a) return json(res, 404, { error: "Anexo não encontrado" });
      if (!user.admin) {
        const s = await sbGet("solicitacoescompras", `id=eq.${a.solicitacao_id}&select=user_id`);
        if (!s || !s[0] || String(s[0].user_id) !== String(user.id)) return json(res, 403, { error: "Sem permissão" });
      }
      const assinado = await sbStorageReq("POST", `/object/sign/${BUCKET_ANEXOS}/${a.caminho}`, { expiresIn: 300 });
      if (!assinado || !assinado.signedURL) return json(res, 500, { error: "Não foi possível gerar o link do arquivo" });
      return json(res, 200, { url: `https://${SB_HOSTNAME}/storage/v1${assinado.signedURL}`, nome: a.nome });
    }

    if (req.method === "PUT" && p.startsWith("/solicitacoes/")) {
      const user = await getSession(req);
      if (!user) return json(res, 401, { error: "Não autenticado" });
      const id = p.split("/")[2];
      const body = await readBody(req);
      const upd = {};
      if (body.status) upd.status = body.status;
      if (body.id_comprador) { upd.id_comprador = body.id_comprador; upd.comprador_nome = user.nome; }
      if (body.numero_solicitacao_gsb) upd.numero_solicitacao_gsb = body.numero_solicitacao_gsb;
      if (body.id_solicitacao_compra_gsb) upd.id_solicitacao_compra_gsb = body.id_solicitacao_compra_gsb;
      await sbPatch("solicitacoescompras", upd, `id=eq.${id}`);
      return json(res, 200, { ok: true });
    }

    if (req.method === "DELETE" && p.startsWith("/solicitacoes/")) {
      const user = await getSession(req);
      if (!user) return json(res, 401, { error: "Não autenticado" });
      const id = p.split("/")[2];
      const filtro = user.admin ? `id=eq.${id}` : `id=eq.${id}&user_id=eq.${user.id}&status=eq.pendente`;
      // apaga também os arquivos do Storage (o banco remove os registros em cascata)
      const alvo = await sbGet("solicitacoescompras", `${filtro}&select=id`);
      if (alvo && alvo[0]) {
        const anexos = await sbGet("solicitacoescompras_anexos", `solicitacao_id=eq.${alvo[0].id}&select=caminho`);
        await removerArquivosStorage((anexos || []).map((a) => a.caminho));
      }
      await sbDelete("solicitacoescompras", filtro);
      return json(res, 200, { ok: true });
    }

    // ── CONFIG (responsável por unidade que recebe as solicitações via WhatsApp) ──
    // Qualquer usuário logado pode LER quem é o responsável da unidade (precisa do nome/whatsapp p/ enviar).
    if (req.method === "GET" && p === "/config/responsavel") {
      const user = await getSession(req);
      if (!user) return json(res, 401, { error: "Não autenticado" });
      const filial = (parsed.query.filial || "").toString().toUpperCase();
      if (!FILIAIS_PERMITIDAS.includes(filial)) return json(res, 400, { error: "Filial inválida" });
      const chave = `responsavelComprasId_${filial}`;
      const cfgRows = await sbGet("config", `chave=eq.${chave}`);
      const id = cfgRows && cfgRows[0] && cfgRows[0].valor;
      if (!id) return json(res, 200, null);
      const uRows = await sbGet("usuarios", `id=eq.${id}&select=id,nome,whatsapp`);
      return json(res, 200, (uRows && uRows[0]) || null);
    }

    // Só admin pode TROCAR quem é o responsável de cada unidade
    if (req.method === "PUT" && p === "/config/responsavel") {
      const user = await getSession(req);
      if (!user || !user.admin) return json(res, 403, { error: "Somente admin" });
      const body = await readBody(req);
      const filial = (body.filial || "").toString().toUpperCase();
      if (!FILIAIS_PERMITIDAS.includes(filial)) return json(res, 400, { error: "Filial inválida" });
      const chave = `responsavelComprasId_${filial}`;
      const existe = await sbGet("config", `chave=eq.${chave}`);
      if (existe && existe[0]) {
        await sbPatch("config", { valor: String(body.user_id) }, `chave=eq.${chave}`);
      } else {
        await sbInsert("config", { chave, valor: String(body.user_id) });
      }
      return json(res, 200, { ok: true });
    }

    // ── ADMIN: gestão de usuários (mesma tabela da oficina) ──
    // ── DIAGNÓSTICO: por que um pedido específico não aparece no app ──
    if (req.method === "GET" && p === "/admin/debug-pedido") {
      const user = await getSession(req);
      if (!user || !user.admin) return json(res, 403, { error: "Somente admin" });
      const numero = (parsed.query.numero || "").toString().trim();
      if (!numero) return json(res, 400, { error: "Informe ?numero=" });

      const fim = new Date();
      const inicio = new Date();
      inicio.setDate(inicio.getDate() - 730); // 2 anos, bem largo, só pra achar o registro
      const dIni = formatarDataGSB(inicio);
      const dFim = formatarDataGSB(fim);

      try {
        const [pedidos, pedidosItens, itensSolic, headers, filiais] = await Promise.all([
          gsbGetRange("pedidoscompras", dIni, dFim),
          gsbGetRange("pedidoscomprasitens", dIni, dFim),
          gsbGetRange("solicitacoescomprasitens", dIni, dFim),
          gsbGetRange("solicitacoescompras", dIni, dFim),
          gsbGet("filiais"),
        ]);

        const filialMap = new Map((filiais || []).map((f) => [String(f.idFilial), f.siglaFilial]));
        const pedidosAchados = (pedidos || []).filter((p2) => String(p2.numeroPedido) === numero);

        const detalhe = pedidosAchados.map((p2) => {
          const itensDoPedido = (pedidosItens || []).filter((pi) => String(pi.idPedidoCompra) === String(p2.idPedidoCompra));
          const itensComOrigem = itensDoPedido.map((pi) => {
            const itemSolic = pi.idSolicitacaoCompraItem
              ? (itensSolic || []).find((is) => String(is.idSolicitacaoCompraItem) === String(pi.idSolicitacaoCompraItem))
              : null;
            const solicHeader = itemSolic
              ? (headers || []).find((h) => String(h.idSolicitacaoCompra) === String(itemSolic.idSolicitacaoCompra))
              : null;
            return {
              idProduto: pi.idProduto,
              quantidade: pi.quantidade,
              quantidadeEntregue: pi.quantidadeEntregue,
              idSolicitacaoCompraItem: pi.idSolicitacaoCompraItem || null,
              statusDoItemNaSolicitacao: itemSolic ? itemSolic.status : (pi.idSolicitacaoCompraItem ? "⚠️ item não encontrado na janela de 2 anos" : "sem vínculo (avulso)"),
              solicitacao: solicHeader ? { numero: solicHeader.numeroSolicitacao, data: solicHeader.dataSolicitacao, idFilial: solicHeader.idFilial } : null,
            };
          });
          return {
            idPedidoCompra: p2.idPedidoCompra,
            numeroPedido: p2.numeroPedido,
            statusPedido: p2.statusPedido,
            dataPedido: p2.dataPedido,
            idFilial: p2.idFilial,
            siglaFilial: filialMap.get(String(p2.idFilial)) || "⚠️ não é HGO/HBA — por isso não aparece no app",
            itens: itensComOrigem,
          };
        });

        return json(res, 200, {
          numeroBuscado: numero,
          janelaBuscada: `${dIni} até ${dFim}`,
          encontrados: detalhe.length,
          pedidos: detalhe,
        });
      } catch (e) {
        return json(res, 500, { error: "Erro ao investigar: " + e.message });
      }
    }

    if (req.method === "GET" && p === "/admin/debug-cotacao") {
      const user = await getSession(req);
      if (!user || !user.admin) return json(res, 403, { error: "Somente admin" });
      const numero = (parsed.query.numero || "").toString().trim();
      if (!numero) return json(res, 400, { error: "Informe ?numero= (número da cotação)" });

      const fim = new Date();
      const inicio = new Date();
      inicio.setDate(inicio.getDate() - 730);
      const dIni = formatarDataGSB(inicio);
      const dFim = formatarDataGSB(fim);

      try {
        const [cotacoes, cotacoesFornecedores, cotacoesProdutos, fichas] = await Promise.all([
          gsbGetRange("cotacoes", dIni, dFim),
          gsbGetRange("cotacoesfornecedores", dIni, dFim),
          gsbGetRange("cotacoesprodutos", dIni, dFim),
          gsbGet("fichas"),
        ]);

        const fichaNomeMap = new Map((fichas || []).map((f) => [String(f.idFicha), f.razao]));
        const cotAchadas = (cotacoes || []).filter((c) => String(c.numeroCotacao) === numero);

        const detalhe = cotAchadas.map((c) => {
          const fornecedoresDaCot = (cotacoesFornecedores || []).filter((cf) => String(cf.idCotacao) === String(c.idCotacao));
          const fornecedoresComItens = fornecedoresDaCot.map((cf) => {
            const itensDoFornecedor = (cotacoesProdutos || []).filter((cp) => String(cp.idCotacaoFornecedor) === String(cf.idCotacaoFornecedor));
            return {
              idCotacaoFornecedor: cf.idCotacaoFornecedor,
              idFicha: cf.idFicha,
              fornecedor: fichaNomeMap.get(String(cf.idFicha)) || null,
              observacao: cf.observacao || null,
              // todas as chaves cruas de um item de exemplo, pra ver se o nome do campo bate com o esperado
              chavesCrasDoItem: itensDoFornecedor[0] ? Object.keys(itensDoFornecedor[0]) : [],
              itensRaw: itensDoFornecedor.map((cp) => ({
                idProduto: cp.idProduto,
                numeroItem: cp.numeroItem,
                valorUnitario: cp.valorUnitario,
                statusAprovado: cp.statusAprovado,
                marcaObservacao: cp.marcaObservacao,
                // variações de nome que o GSB poderia estar usando, pra comparar
                MarcaObservacao: cp.MarcaObservacao,
                marca_observacao: cp.marca_observacao,
                marcaobservacao: cp.marcaobservacao,
              })),
            };
          });
          return {
            idCotacao: c.idCotacao,
            numeroCotacao: c.numeroCotacao,
            dataCotacao: c.dataCotacao,
            fornecedores: fornecedoresComItens,
          };
        });

        return json(res, 200, {
          numeroBuscado: numero,
          janelaBuscada: `${dIni} até ${dFim}`,
          encontrados: detalhe.length,
          cotacoes: detalhe,
        });
      } catch (e) {
        return json(res, 500, { error: "Erro ao investigar: " + e.message });
      }
    }

    if (req.method === "GET" && p === "/admin/usuarios") {
      const user = await getSession(req);
      if (!user || !user.admin) return json(res, 403, { error: "Somente admin" });
      const rows = await sbGet("usuarios", `select=id,nome,whatsapp,filial,status,admin,acesso_financeiro,id_funcionario_gsb&order=nome.asc`);
      return json(res, 200, rows || []);
    }

    // busca de funcionários do GSB pelo nome (para o admin vincular um usuário a um funcionário)
    if (req.method === "GET" && p === "/admin/funcionarios-gsb") {
      const user = await getSession(req);
      if (!user || !user.admin) return json(res, 403, { error: "Somente admin" });
      const q = tokensNomeSrv(parsed.query.q || "");
      if (!q.length) return json(res, 200, []);
      const achados = (CACHE.funcionarios || [])
        .filter((f) => { const t = tokensNomeSrv(f.nome).join(" "); return q.every((w) => t.includes(w)); })
        .slice(0, 15)
        .map((f) => ({ id: f.idFuncionario, nome: f.nome }));
      return json(res, 200, achados);
    }

    if (req.method === "PUT" && p.startsWith("/admin/usuarios/")) {
      const user = await getSession(req);
      if (!user || !user.admin) return json(res, 403, { error: "Somente admin" });
      const id = p.split("/")[3];
      const body = await readBody(req);
      const upd = {};
      if (body.status) upd.status = body.status;
      if (typeof body.admin === "boolean") upd.admin = body.admin;
      if (typeof body.acesso_financeiro === "boolean") upd.acesso_financeiro = body.acesso_financeiro;
      if (body.id_funcionario_gsb !== undefined) upd.id_funcionario_gsb = body.id_funcionario_gsb ? Number(body.id_funcionario_gsb) : null;
      await sbPatch("usuarios", upd, `id=eq.${id}`);
      return json(res, 200, { ok: true });
    }

    if (req.method === "DELETE" && p.startsWith("/admin/usuarios/")) {
      const user = await getSession(req);
      if (!user || !user.admin) return json(res, 403, { error: "Somente admin" });
      const id = p.split("/")[3];
      await sbDelete("usuarios", `id=eq.${id}`);
      return json(res, 200, { ok: true });
    }

    json(res, 404, { error: "Not found" });
  } catch (e) {
    console.error(e);
    json(res, 500, { error: e.message });
  }
});

// Trava: não sobe sem as rotas essenciais (lib/rotasEssenciais.js). Sem listen → deploy falha no Render.
{
  const { rotasFaltando, descreverRota } = require("./lib/rotasEssenciais");
  const faltando = rotasFaltando(require("fs").readFileSync(__filename, "utf8"));
  if (faltando.length) {
    console.error("Rotas essenciais ausentes no index.js:\n" + faltando.map((r) => "  - " + descreverRota(r)).join("\n"));
    process.exit(1);
  }
}
servidor.listen(PORT, () => console.log(`Compras proxy rodando na porta ${PORT}`));
