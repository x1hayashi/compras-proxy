// ── RESPOSTA JSON (gzip + Server-Timing + log de requisição lenta) ──
// Usado pelo json() do index.js. Função pura o bastante para testar com req/res falsos.
const zlib = require("zlib");
const { promisify } = require("util");
const gzipAsync = promisify(zlib.gzip);

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
  "Access-Control-Allow-Methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS",
  "Access-Control-Expose-Headers": "Server-Timing",
};
const MIN_GZIP_BYTES = 1024;
const LIMITE_LENTA_MS = 1500;

// "gzip", "gzip, deflate, br", "br;q=1, gzip;q=0.8" → true; "gzip;q=0", "identity", "" → false
function aceitaGzip(req) {
  const ae = String((req && req.headers && req.headers["accept-encoding"]) || "");
  return ae.split(",").some((parte) => {
    const [nome, ...params] = parte.trim().split(";").map((s) => s.trim());
    if (!/^(gzip|\*)$/i.test(nome)) return false;
    const q = params.find((p) => /^q=/i.test(p));
    return !q || Number(q.slice(2)) > 0;
  });
}

// Caminho sem query string (nunca loga token nem filtros).
function caminhoSemQuery(req) {
  return String((req && req.url) || "").split("?")[0].split("#")[0];
}

function duracaoMs(req, agora = Date.now) {
  const ini = req && typeof req.inicioMs === "number" ? req.inicioMs : null;
  return ini == null ? 0 : Math.max(0, agora() - ini);
}

function logSeLenta(req, ms, log = console.log) {
  if (ms > LIMITE_LENTA_MS) log(`[lenta] ${(req && req.method) || "?"} ${caminhoSemQuery(req)} ${ms}ms`);
}

// Escreve status + JSON. Comprime (gzip assíncrono) se o cliente aceitar e o corpo tiver ≥ 1 KB.
async function enviarJson(req, res, status, obj, { agora = Date.now, log = console.log } = {}) {
  const corpo = Buffer.from(JSON.stringify(obj === undefined ? null : obj), "utf8");
  let saida = corpo;
  const extra = {};
  if (corpo.length >= MIN_GZIP_BYTES) {
    extra["Vary"] = "Accept-Encoding";
    if (aceitaGzip(req)) {
      try {
        saida = await gzipAsync(corpo);
        extra["Content-Encoding"] = "gzip";
      } catch (e) {
        saida = corpo; // falhou a compressão: manda sem comprimir
      }
    }
  }
  if (res.headersSent || res.writableEnded) return;
  const ms = duracaoMs(req, agora);
  res.writeHead(status, {
    "Content-Type": "application/json",
    ...CORS,
    ...extra,
    "Content-Length": saida.length,
    "Server-Timing": `app;dur=${ms}`,
  });
  res.end(saida);
  logSeLenta(req, ms, log);
}

module.exports = { CORS, MIN_GZIP_BYTES, LIMITE_LENTA_MS, aceitaGzip, caminhoSemQuery, duracaoMs, logSeLenta, enviarJson };
