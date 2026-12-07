-- ============================================================================================
-- public.app_gsb_detalhe_pedido(p_id_pedido bigint) → jsonb
-- Banco: gsb-dw. Usado pelo compras-proxy em GET /gsb/detalhe-pedido (tela Pagamentos →
-- "Ver pedido" / "Ver cotação"). Veja sql/LEIA-ME.md.
--
-- Devolve SÓ as linhas da cadeia de UM pedido de compra, buscando por id, num objeto com uma chave por
-- tabela; cada chave é um array no MESMO formato do public.app_gsb_tabela (chaves camelCase do GSB,
-- valores `coluna::text`, só linhas com deleted_at is null, pagamentos/notascomprasitens com o mesmo
-- subconjunto de colunas):
--   { "solicitacoescompras": [...], "solicitacoescomprasitens": [...], "cotacoes": [...],
--     "cotacoeslistas": [...], "cotacoesfornecedores": [...], "cotacoesprodutos": [...],
--     "pedidoscompras": [...], "pedidoscomprasitens": [...], "pedidoscomprasdestinacoes": [...],
--     "pagamentos": [...], "notascomprasitens": [...] }
-- Pedido inexistente (ou id nulo/≤ 0) → NULL (o proxy cai no caminho antigo, por janela de datas).
--
-- Fechamento da cadeia a partir do pedido P (espelhado em JS por fecharCadeiaPorPedido, em
-- lib/detalhePedido.js — MANTENHA OS DOIS IGUAIS):
--   pedidoscompras            P (pela PK _chave)
--   pedidoscomprasitens       itens de P + todos os itens de pedido que apontam para os mesmos itens de
--                             solicitação (no card, quando um item de solicitação aparece em mais de um
--                             item de pedido, o último vence — precisa de todos para decidir igual)
--   solicitacoescomprasitens  itens de solicitação apontados pelos itens de P (PK)
--   solicitacoescompras       solicitações desses itens (PK)
--   cotacoeslistas            listas desses itens de solicitação + listas apontadas pelos itens de P
--   cotacoes                  cotações dessas listas + pedidoscompras.idCotacao de P (PK)
--   cotacoesfornecedores      fornecedores dessas cotações
--   cotacoesprodutos          propostas desses fornecedores (valores, statusAprovado, marcaObservacao)
--   pedidoscomprasdestinacoes destinações dos itens de P
--   notascomprasitens         itens de nota dos itens de P
--   pagamentos                idPedidoCompra = P  OU  idNotaCompra ∈ notas dos itens de P
--
-- Tabelas e colunas: lidas de etl.endpoint (endpoint, tabela, cols = camelCase do GSB, cols_db =
-- snake_case), a mesma tradução do app_gsb_tabela — nenhuma lista de colunas duplicada aqui (só o
-- subconjunto de pagamentos/notascomprasitens, igual ao app_gsb_tabela). As colunas de ligação também
-- são traduzidas por etl.endpoint (ex.: 'idPedidoCompra' → cols_db correspondente).
-- Comparações em BIGINT, sem cast nas colunas (as colunas de ligação do dw são bigint; a função confere
-- isso no catálogo e falha com mensagem clara se alguma mudar de tipo). Buscas pela PK usam
-- `_chave = any(text[])` (índice da PK; o cast é só no parâmetro): pedidoscompras, solicitacoescomprasitens,
-- solicitacoescompras e cotacoes. As demais são `coluna = any($n::bigint[])` — scan da tabela (ou índice,
-- se os opcionais de app_gsb_detalhe_pedido.indices-opcionais.sql forem criados); passos sem ids são pulados.
-- `::text` só aparece na SAÍDA (valores do jsonb, como o app_gsb_tabela). Cada array sai ordenado pelo id
-- numérico (_chave).
-- pedidoscomprasitens é lida 2x só quando o pedido tem item de solicitação (1ª leitura descobre os itens de
-- solicitação; a 2ª traz também os itens de outros pedidos que apontam para eles). Ler numa vez só exigiria
-- conhecer esses itens antes, o que não dá sem passar pela própria tabela.
--
-- Somente leitura (STABLE). Não altera nada em dw/etl/raw.
-- Reverter: drop function public.app_gsb_detalhe_pedido(bigint);
-- ============================================================================================

create or replace function public.app_gsb_detalhe_pedido(p_id_pedido bigint)
returns jsonb
language plpgsql
stable
security definer
set search_path = dw, etl, pg_temp
as $fn$
declare
  -- mesmas tabelas permitidas do app_gsb_tabela (as 11 do Histórico)
  c_tabelas constant text[] := array[
    'solicitacoescompras', 'solicitacoescomprasitens', 'cotacoes', 'cotacoeslistas', 'cotacoesfornecedores',
    'cotacoesprodutos', 'pedidoscompras', 'pedidoscomprasitens', 'pedidoscomprasdestinacoes',
    'pagamentos', 'notascomprasitens'];
  -- mesmo subconjunto de colunas do app_gsb_tabela
  c_cols_pagamentos constant text[] := array['idPagamento', 'idPedidoCompra', 'idNotaCompra', 'valorAberto', 'valor', 'idTipoCobranca'];
  c_cols_notas constant text[] := array['idNotaCompraItem', 'idNotaCompra', 'idPedidoCompraItem', 'idProduto', 'quantidade'];
  -- colunas usadas em WHERE (comparadas em bigint, sem cast): têm de ser bigint no dw
  c_ligacoes constant text[] := array[
    'pedidoscomprasitens.idPedidoCompra', 'pedidoscomprasitens.idSolicitacaoCompraItem',
    'cotacoeslistas.idSolicitacaoCompraItem', 'cotacoeslistas.idCotacaoLista',
    'cotacoesfornecedores.idCotacao', 'cotacoesprodutos.idCotacaoFornecedor',
    'pedidoscomprasdestinacoes.idPedidoCompraItem', 'notascomprasitens.idPedidoCompraItem',
    'pagamentos.idPedidoCompra', 'pagamentos.idNotaCompra'];
  -- %1 = expressão jsonb da linha, %2 = tabela, %3 = filtro (usa $1 / $2)
  c_sql constant text :=
    'select coalesce(jsonb_agg(x.o order by x.k), ''[]''::jsonb) from ('
    || 'select %1$s as o, case when t._chave ~ ''^[0-9]+$'' then lpad(t._chave, 40, ''0'') else t._chave end as k '
    || 'from %2$s t where t.deleted_at is null and (%3$s)) x';

  v_meta jsonb := '{}'::jsonb;  -- endpoint → { rel, obj, c: { camelCase: snake_case } }
  r record;
  v_obj text;
  v_rel regclass;
  v_lig text;
  v_tipo regtype;

  v_p jsonb := '[]'; v_pi jsonb := '[]'; v_si jsonb := '[]'; v_s jsonb := '[]';
  v_cl jsonb := '[]'; v_c jsonb := '[]'; v_cf jsonb := '[]'; v_cp jsonb := '[]';
  v_pd jsonb := '[]'; v_ni jsonb := '[]'; v_pg jsonb := '[]';
  a_pi bigint[]; a_si bigint[]; a_cl bigint[]; a_s bigint[]; a_c bigint[]; a_cf bigint[]; a_nf bigint[];
begin
  if p_id_pedido is null or p_id_pedido <= 0 then
    return null;
  end if;

  -- ── metadados de etl.endpoint: tabela, expressão da linha (cols[i] → t.cols_db[i]::text) e tradução ──
  for r in
    select e.endpoint, e.tabela, e.cols, e.cols_db
      from etl.endpoint e
     where e.endpoint = any(c_tabelas)
  loop
    v_rel := to_regclass(r.tabela);
    if v_rel is null then
      raise exception 'app_gsb_detalhe_pedido: tabela % (endpoint %) não encontrada', r.tabela, r.endpoint;
    end if;
    -- jsonb_build_object aceita até 100 argumentos: monta em blocos de 50 pares e junta com ||
    select string_agg('jsonb_build_object(' || g.pares || ')', ' || ' order by g.bloco)
      into v_obj
      from (
        select (n.ord - 1) / 50 as bloco,
               string_agg(format('%L, t.%I::text', n.col, n.col_db), ', ' order by n.ord) as pares
          from (
            select row_number() over (order by i) as ord, r.cols[i] as col, r.cols_db[i] as col_db
              from generate_subscripts(r.cols, 1) as i
             where (r.endpoint <> 'pagamentos' or r.cols[i] = any(c_cols_pagamentos))
               and (r.endpoint <> 'notascomprasitens' or r.cols[i] = any(c_cols_notas))
          ) n
         group by 1
      ) g;
    v_meta := v_meta || jsonb_build_object(r.endpoint, jsonb_build_object(
      'rel', v_rel::text,
      'oid', v_rel::oid,
      'obj', v_obj,
      'c', (select jsonb_object_agg(r.cols[i], r.cols_db[i]) from generate_subscripts(r.cols, 1) as i)));
  end loop;
  if (select count(*) from jsonb_object_keys(v_meta)) <> cardinality(c_tabelas) then
    raise exception 'app_gsb_detalhe_pedido: etl.endpoint sem alguma das tabelas %', c_tabelas;
  end if;
  -- colunas de ligação: existem e são bigint (a comparação é sem cast na coluna, para não perder desempenho)
  foreach v_lig in array c_ligacoes loop
    select a.atttypid::regtype into v_tipo
      from pg_catalog.pg_attribute a
     where a.attrelid = (v_meta #>> array[split_part(v_lig, '.', 1), 'oid'])::oid
       and a.attname = v_meta #>> array[split_part(v_lig, '.', 1), 'c', split_part(v_lig, '.', 2)]
       and a.attnum > 0 and not a.attisdropped;
    if v_tipo is null then
      raise exception 'app_gsb_detalhe_pedido: coluna de ligação % não encontrada (confira etl.endpoint)', v_lig;
    elsif v_tipo <> 'bigint'::regtype then
      raise exception 'app_gsb_detalhe_pedido: coluna de ligação % é % (esperado bigint) — ajuste a função', v_lig, v_tipo;
    end if;
  end loop;

  -- 1) o pedido (PK)
  execute format(c_sql, v_meta #>> '{pedidoscompras,obj}', v_meta #>> '{pedidoscompras,rel}', 't._chave = $1::text')
    into v_p using p_id_pedido;
  if jsonb_array_length(v_p) = 0 then
    return null;
  end if;

  -- 2) itens do pedido
  execute format(c_sql, v_meta #>> '{pedidoscomprasitens,obj}', v_meta #>> '{pedidoscomprasitens,rel}',
                 format('t.%I = $1', v_meta #>> '{pedidoscomprasitens,c,idPedidoCompra}'))
    into v_pi using p_id_pedido;
  a_pi := array(select distinct nullif(e->>'idPedidoCompraItem', '')::bigint from jsonb_array_elements(v_pi) e where nullif(e->>'idPedidoCompraItem', '') is not null);
  a_si := array(select distinct nullif(e->>'idSolicitacaoCompraItem', '')::bigint from jsonb_array_elements(v_pi) e where nullif(e->>'idSolicitacaoCompraItem', '') is not null);
  a_cl := array(select distinct nullif(e->>'idCotacaoLista', '')::bigint from jsonb_array_elements(v_pi) e where nullif(e->>'idCotacaoLista', '') is not null);

  -- 3) solicitação de origem: itens apontados (PK), solicitações (PK) e todos os itens de pedido desses itens
  if cardinality(a_si) > 0 then
    execute format(c_sql, v_meta #>> '{solicitacoescomprasitens,obj}', v_meta #>> '{solicitacoescomprasitens,rel}', 't._chave = any($1::text[])')
      into v_si using a_si;
    a_s := array(select distinct nullif(e->>'idSolicitacaoCompra', '')::bigint from jsonb_array_elements(v_si) e where nullif(e->>'idSolicitacaoCompra', '') is not null);
    if cardinality(a_s) > 0 then
      execute format(c_sql, v_meta #>> '{solicitacoescompras,obj}', v_meta #>> '{solicitacoescompras,rel}', 't._chave = any($1::text[])')
        into v_s using a_s;
    end if;
    execute format(c_sql, v_meta #>> '{pedidoscomprasitens,obj}', v_meta #>> '{pedidoscomprasitens,rel}',
                   format('t.%I = $1 or t.%I = any($2)',
                          v_meta #>> '{pedidoscomprasitens,c,idPedidoCompra}',
                          v_meta #>> '{pedidoscomprasitens,c,idSolicitacaoCompraItem}'))
      into v_pi using p_id_pedido, a_si;
  end if;

  -- 4) cotação de origem: listas (dos itens de solicitação e dos itens do pedido), cotações, fornecedores, propostas
  if cardinality(a_si) > 0 or cardinality(a_cl) > 0 then
    execute format(c_sql, v_meta #>> '{cotacoeslistas,obj}', v_meta #>> '{cotacoeslistas,rel}',
                   format('t.%I = any($1) or t.%I = any($2)',
                          v_meta #>> '{cotacoeslistas,c,idSolicitacaoCompraItem}',
                          v_meta #>> '{cotacoeslistas,c,idCotacaoLista}'))
      into v_cl using a_si, a_cl;
  end if;
  a_c := array(
    select distinct nullif(x, '')::bigint from (
      select e->>'idCotacao' as x from jsonb_array_elements(v_cl) e
      union all
      select e->>'idCotacao' from jsonb_array_elements(v_p) e
    ) u where nullif(x, '') is not null);
  if cardinality(a_c) > 0 then
    execute format(c_sql, v_meta #>> '{cotacoes,obj}', v_meta #>> '{cotacoes,rel}', 't._chave = any($1::text[])')
      into v_c using a_c;
    execute format(c_sql, v_meta #>> '{cotacoesfornecedores,obj}', v_meta #>> '{cotacoesfornecedores,rel}',
                   format('t.%I = any($1)', v_meta #>> '{cotacoesfornecedores,c,idCotacao}'))
      into v_cf using a_c;
    a_cf := array(select distinct nullif(e->>'idCotacaoFornecedor', '')::bigint from jsonb_array_elements(v_cf) e where nullif(e->>'idCotacaoFornecedor', '') is not null);
    if cardinality(a_cf) > 0 then
      execute format(c_sql, v_meta #>> '{cotacoesprodutos,obj}', v_meta #>> '{cotacoesprodutos,rel}',
                     format('t.%I = any($1)', v_meta #>> '{cotacoesprodutos,c,idCotacaoFornecedor}'))
        into v_cp using a_cf;
    end if;
  end if;

  -- 5) destinações e notas dos itens do pedido; pagamentos do pedido ou das notas
  if cardinality(a_pi) > 0 then
    execute format(c_sql, v_meta #>> '{pedidoscomprasdestinacoes,obj}', v_meta #>> '{pedidoscomprasdestinacoes,rel}',
                   format('t.%I = any($1)', v_meta #>> '{pedidoscomprasdestinacoes,c,idPedidoCompraItem}'))
      into v_pd using a_pi;
    execute format(c_sql, v_meta #>> '{notascomprasitens,obj}', v_meta #>> '{notascomprasitens,rel}',
                   format('t.%I = any($1)', v_meta #>> '{notascomprasitens,c,idPedidoCompraItem}'))
      into v_ni using a_pi;
  end if;
  a_nf := array(select distinct nullif(e->>'idNotaCompra', '')::bigint from jsonb_array_elements(v_ni) e where nullif(e->>'idNotaCompra', '') is not null);
  execute format(c_sql, v_meta #>> '{pagamentos,obj}', v_meta #>> '{pagamentos,rel}',
                 format('t.%I = $1 or t.%I = any($2)',
                        v_meta #>> '{pagamentos,c,idPedidoCompra}', v_meta #>> '{pagamentos,c,idNotaCompra}'))
    into v_pg using p_id_pedido, a_nf;

  return jsonb_build_object(
    'solicitacoescompras', v_s,
    'solicitacoescomprasitens', v_si,
    'cotacoes', v_c,
    'cotacoeslistas', v_cl,
    'cotacoesfornecedores', v_cf,
    'cotacoesprodutos', v_cp,
    'pedidoscompras', v_p,
    'pedidoscomprasitens', v_pi,
    'pedidoscomprasdestinacoes', v_pd,
    'pagamentos', v_pg,
    'notascomprasitens', v_ni);
end;
$fn$;

revoke all on function public.app_gsb_detalhe_pedido(bigint) from public, anon, authenticated;
grant execute on function public.app_gsb_detalhe_pedido(bigint) to service_role;

comment on function public.app_gsb_detalhe_pedido(bigint) is
  'compras-proxy: cadeia de um pedido de compra por id (formato do app_gsb_tabela). Ver sql/LEIA-ME.md no compras-proxy.';

-- Índices opcionais (alteram o schema dw — só com aprovação): sql/app_gsb_detalhe_pedido.indices-opcionais.sql
