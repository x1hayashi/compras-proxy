// ── PAGINAÇÃO DO SUPABASE / POSTGREST ────────────────────────
// O PostgREST do Supabase devolve no máximo 1000 linhas por request (max-rows). Sem paginar,
// tudo que passa disso é cortado em silêncio. Estes helpers buscam todas as páginas e, para
// filtros `coluna=in.(...)`, partem a lista de IDs em pedaços para não estourar o tamanho da URL.
//
// São funções puras: recebem a função que faz o GET (ex.: sbGet do index.js), o que permite
// testar sem bater no Supabase.

const PAGE_SIZE_PADRAO = 1000;
const CHUNK_IDS_PADRAO = 200;

// Busca todas as páginas de `table` respeitando a query já passada (filtros, select, order).
// Se a query não tiver `order=`, ordena por id para a paginação ser estável entre as páginas.
async function sbGetAll(get, table, query, opts = {}) {
  const pageSize = opts.pageSize || PAGE_SIZE_PADRAO;
  const partes = query ? [query] : [];
  if (!/(^|&)order=/.test(query || "")) partes.push(`order=${opts.orderBy || "id"}.asc`);
  const base = partes.join("&");
  const todas = [];
  for (let offset = 0; ; offset += pageSize) {
    const pagina = (await get(table, `${base}&limit=${pageSize}&offset=${offset}`)) || [];
    todas.push(...pagina);
    if (pagina.length < pageSize) break;
  }
  return todas;
}

// Busca `table` onde `coluna` está em `ids`, partindo os IDs em pedaços de `chunkSize`
// e paginando cada pedaço. `extraQuery` (ex.: "select=a,b") é anexado a cada request.
async function sbGetAllIn(get, table, coluna, ids, extraQuery, opts = {}) {
  const chunkSize = opts.chunkSize || CHUNK_IDS_PADRAO;
  const lista = [...new Set(ids || [])];
  const todas = [];
  for (let i = 0; i < lista.length; i += chunkSize) {
    const pedaco = lista.slice(i, i + chunkSize);
    const filtro = `${coluna}=in.(${pedaco.join(",")})`;
    const query = extraQuery ? `${filtro}&${extraQuery}` : filtro;
    todas.push(...(await sbGetAll(get, table, query, opts)));
  }
  return todas;
}

module.exports = { sbGetAll, sbGetAllIn, PAGE_SIZE_PADRAO, CHUNK_IDS_PADRAO };
