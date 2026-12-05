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
// Velocidade: a 1ª página vai sozinha (tabelas pequenas = 1 request só); se vier cheia, as próximas
// saem em lotes de `paralelo` (padrão 4) páginas simultâneas, com offsets consecutivos. Para na
// primeira página com menos que pageSize; páginas depois dela são ignoradas. Ordem final = a da
// paginação em série.
const PARALELO_PADRAO = 4;
async function sbGetAll(get, table, query, opts = {}) {
  const pageSize = opts.pageSize || PAGE_SIZE_PADRAO;
  const paralelo = Math.max(1, opts.paralelo || PARALELO_PADRAO);
  const partes = query ? [query] : [];
  if (!/(^|&)order=/.test(query || "")) partes.push(`order=${opts.orderBy || "id"}.asc`);
  const base = partes.join("&");
  const pagina = (offset) => get(table, `${base}&limit=${pageSize}&offset=${offset}`);
  const primeira = (await pagina(0)) || [];
  const todas = [...primeira];
  if (primeira.length < pageSize) return todas;
  for (let offset = pageSize; ; offset += pageSize * paralelo) {
    const lote = await Promise.all(Array.from({ length: paralelo }, (_, i) => pagina(offset + i * pageSize)));
    for (const p of lote) {
      const linhas = p || [];
      todas.push(...linhas);
      if (linhas.length < pageSize) return todas;
    }
  }
}

// Busca `table` onde `coluna` está em `ids`, partindo os IDs em pedaços de `chunkSize`
// e paginando cada pedaço. `extraQuery` (ex.: "select=a,b") é anexado a cada request.
async function sbGetAllIn(get, table, coluna, ids, extraQuery, opts = {}) {
  const chunkSize = opts.chunkSize || CHUNK_IDS_PADRAO;
  const paralelo = Math.max(1, opts.paralelo || PARALELO_PADRAO);
  const lista = [...new Set(ids || [])];
  const pedacos = [];
  for (let i = 0; i < lista.length; i += chunkSize) pedacos.push(lista.slice(i, i + chunkSize));
  const buscar = (pedaco) => {
    const filtro = `${coluna}=in.(${pedaco.join(",")})`;
    return sbGetAll(get, table, extraQuery ? `${filtro}&${extraQuery}` : filtro, opts);
  };
  // até `paralelo` pedaços ao mesmo tempo; resultado na ordem dos pedaços
  const todas = [];
  for (let i = 0; i < pedacos.length; i += paralelo) {
    const lote = await Promise.all(pedacos.slice(i, i + paralelo).map(buscar));
    lote.forEach((linhas) => todas.push(...linhas));
  }
  return todas;
}

module.exports = { sbGetAll, sbGetAllIn, PAGE_SIZE_PADRAO, CHUNK_IDS_PADRAO, PARALELO_PADRAO };
