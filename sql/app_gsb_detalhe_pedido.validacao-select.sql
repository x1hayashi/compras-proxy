-- ============================================================================================
-- Validação SOMENTE LEITURA de public.app_gsb_detalhe_pedido (gsb-dw). Só SELECT: nada é criado/alterado.
-- Pode rodar ANTES de aplicar a função. Troque o id no CTE `par` de cada bloco
-- (procure "← id do pedido"). Dica: rode dentro de `begin read only; ... rollback;` se quiser garantia extra.
--
-- Os blocos 1 e 2 assumem os nomes que o resto do app já usa: tabelas dw.<endpoint> e colunas de
-- ligação em snake_case (id_pedido_compra, id_solicitacao_compra_item, ...). O bloco 0 confere isso
-- em etl.endpoint — se algum nome divergir, ajuste os blocos 1/2 (a FUNÇÃO não depende disso: ela
-- traduz tudo via etl.endpoint).
-- ============================================================================================

-- ── 0) Tradução camelCase → snake_case das colunas de ligação (deve vir uma linha por par, sem NULL) ──
select e.endpoint, e.tabela, c.camel, e.cols_db[array_position(e.cols, c.camel)] as col_db
  from etl.endpoint e
  join (values
    ('pedidoscompras', 'idPedidoCompra'), ('pedidoscompras', 'idCotacao'),
    ('pedidoscomprasitens', 'idPedidoCompra'), ('pedidoscomprasitens', 'idPedidoCompraItem'),
    ('pedidoscomprasitens', 'idSolicitacaoCompraItem'), ('pedidoscomprasitens', 'idCotacaoLista'),
    ('solicitacoescomprasitens', 'idSolicitacaoCompraItem'), ('solicitacoescomprasitens', 'idSolicitacaoCompra'),
    ('solicitacoescompras', 'idSolicitacaoCompra'),
    ('cotacoeslistas', 'idCotacaoLista'), ('cotacoeslistas', 'idSolicitacaoCompraItem'), ('cotacoeslistas', 'idCotacao'),
    ('cotacoes', 'idCotacao'),
    ('cotacoesfornecedores', 'idCotacao'), ('cotacoesfornecedores', 'idCotacaoFornecedor'),
    ('cotacoesprodutos', 'idCotacaoFornecedor'),
    ('pedidoscomprasdestinacoes', 'idPedidoCompraItem'),
    ('notascomprasitens', 'idPedidoCompraItem'), ('notascomprasitens', 'idNotaCompra'),
    ('pagamentos', 'idPedidoCompra'), ('pagamentos', 'idNotaCompra')
  ) as c(endpoint, camel) on c.endpoint = e.endpoint
 order by 1, 3;

-- ── 1) Contagens por tabela que a função devolveria para o pedido (mesmo fechamento da função) ──
-- Comparações em bigint (sem cast nas colunas); `_chave = any(text[])` só nas buscas pela PK.
-- Para medir: ponha `explain (analyze, timing off, summary on)` antes do `with`.
with
par as (select 123456::bigint as id),   -- ← id do pedido (idPedidoCompra)
p   as (select t.* from dw.pedidoscompras t, par where t.deleted_at is null and t._chave = par.id::text),
pi0 as (select t.* from dw.pedidoscomprasitens t, par
         where t.deleted_at is null and t.id_pedido_compra = par.id and exists (select 1 from p)),
a_si as (select coalesce(array_agg(distinct id_solicitacao_compra_item) filter (where id_solicitacao_compra_item is not null), '{}'::bigint[]) as v from pi0),
a_cl as (select coalesce(array_agg(distinct id_cotacao_lista) filter (where id_cotacao_lista is not null), '{}'::bigint[]) as v from pi0),
a_pi as (select coalesce(array_agg(distinct id_pedido_compra_item) filter (where id_pedido_compra_item is not null), '{}'::bigint[]) as v from pi0),
si  as (select t.* from dw.solicitacoescomprasitens t, a_si where t.deleted_at is null and t._chave = any(a_si.v::text[])),
s   as (select t.* from dw.solicitacoescompras t where t.deleted_at is null
         and t._chave = any(array(select distinct id_solicitacao_compra::text from si where id_solicitacao_compra is not null))),
pit as (select t.* from dw.pedidoscomprasitens t, par, a_si where t.deleted_at is null and exists (select 1 from p)
         and (t.id_pedido_compra = par.id or t.id_solicitacao_compra_item = any(a_si.v))),
cl  as (select t.* from dw.cotacoeslistas t, a_si, a_cl where t.deleted_at is null
         and (t.id_solicitacao_compra_item = any(a_si.v) or t.id_cotacao_lista = any(a_cl.v))),
a_c as (select coalesce(array_agg(distinct v) filter (where v is not null), '{}'::bigint[]) as v
          from (select id_cotacao as v from cl union select id_cotacao from p) u),
c   as (select t.* from dw.cotacoes t, a_c where t.deleted_at is null and t._chave = any(a_c.v::text[])),
cf  as (select t.* from dw.cotacoesfornecedores t, a_c where t.deleted_at is null and t.id_cotacao = any(a_c.v)),
cp  as (select t.* from dw.cotacoesprodutos t where t.deleted_at is null
         and t.id_cotacao_fornecedor = any(array(select id_cotacao_fornecedor from cf))),
pd  as (select t.* from dw.pedidoscomprasdestinacoes t, a_pi where t.deleted_at is null and t.id_pedido_compra_item = any(a_pi.v)),
ni  as (select t.* from dw.notascomprasitens t, a_pi where t.deleted_at is null and t.id_pedido_compra_item = any(a_pi.v)),
pg  as (select t.* from dw.pagamentos t, par where t.deleted_at is null and exists (select 1 from p)
         and (t.id_pedido_compra = par.id
              or t.id_nota_compra = any(array(select id_nota_compra from ni where id_nota_compra is not null))))
select 'pedidoscompras' as tabela, count(*) as linhas from p
union all select 'pedidoscomprasitens', count(*) from pit
union all select 'solicitacoescomprasitens', count(*) from si
union all select 'solicitacoescompras', count(*) from s
union all select 'cotacoeslistas', count(*) from cl
union all select 'cotacoes', count(*) from c
union all select 'cotacoesfornecedores', count(*) from cf
union all select 'cotacoesprodutos', count(*) from cp
union all select 'pedidoscomprasdestinacoes', count(*) from pd
union all select 'notascomprasitens', count(*) from ni
union all select 'pagamentos', count(*) from pg
union all select '(sanidade) _chave = id_pedido_compra::text', count(*) filter (where p._chave = p.id_pedido_compra::text) from p
union all select '(sanidade) itens de pedido c/ solicitação', (select cardinality(v) from a_si)
union all select '(sanidade) cotações distintas', (select cardinality(v) from a_c);

-- ── 2) Mesma coisa, só que listando os ids (para conferir com o card do caminho antigo) ──
with
par as (select 123456::bigint as id),   -- ← id do pedido (idPedidoCompra)
pi0 as (select t.* from dw.pedidoscomprasitens t, par where t.deleted_at is null and t.id_pedido_compra = par.id)
select 'itens do pedido' as o_que, string_agg(t._chave, ',' order by t._chave) as ids from pi0 t
union all
select 'itens de solicitação', string_agg(distinct id_solicitacao_compra_item::text, ',') from pi0
union all
select 'listas de cotação apontadas', string_agg(distinct id_cotacao_lista::text, ',') from pi0;

-- ── 2b) Tipos das colunas de ligação (a função exige bigint; deve listar só "bigint") ──
select c.table_name, c.column_name, c.data_type
  from information_schema.columns c
 where c.table_schema = 'dw'
   and (c.table_name, c.column_name) in (
     ('pedidoscomprasitens', 'id_pedido_compra'), ('pedidoscomprasitens', 'id_solicitacao_compra_item'),
     ('cotacoeslistas', 'id_solicitacao_compra_item'), ('cotacoeslistas', 'id_cotacao_lista'),
     ('cotacoesfornecedores', 'id_cotacao'), ('cotacoesprodutos', 'id_cotacao_fornecedor'),
     ('pedidoscomprasdestinacoes', 'id_pedido_compra_item'), ('notascomprasitens', 'id_pedido_compra_item'),
     ('pagamentos', 'id_pedido_compra'), ('pagamentos', 'id_nota_compra'))
 order by 1, 2;

-- ── 3) DEPOIS de aplicar a função: contagens que ela devolve (devem bater com o bloco 1) ──
-- select k as tabela, jsonb_array_length(v) as linhas
--   from jsonb_each(public.app_gsb_detalhe_pedido(123456)) as j(k, v)   -- ← id do pedido
--  order by 1;
--
-- Tempo: explain (analyze, buffers) select public.app_gsb_detalhe_pedido(123456);
--
-- ── 4) DEPOIS de aplicar: a linha do pedido sai idêntica à do app_gsb_tabela (deve dar true) ──
-- (assume que app_gsb_tabela devolve um array jsonb; usa o _ref_data do próprio pedido como janela)
-- with par as (select 123456::bigint as id),   -- ← id do pedido
-- ref as (select t._ref_data::date as d from dw.pedidoscompras t, par where t._chave = par.id::text)
-- select (select e from ref, jsonb_array_elements(public.app_gsb_tabela('pedidoscompras', ref.d, ref.d)) e, par
--          where e->>'idPedidoCompra' = par.id::text)
--      = (select public.app_gsb_detalhe_pedido(par.id)->'pedidoscompras'->0 from par) as linha_igual;
