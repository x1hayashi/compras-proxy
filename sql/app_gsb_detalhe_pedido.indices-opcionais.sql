-- ============================================================================================
-- ÍNDICES OPCIONAIS para public.app_gsb_detalhe_pedido (gsb-dw)
--
-- ⚠ ATENÇÃO: este arquivo ALTERA O SCHEMA `dw` (cria índices em tabelas do ETL).
--   Regra do projeto: não mexer em dw/etl/raw sem aprovação EXPLÍCITA do Shizuo.
--   É OPCIONAL: a função já funciona e já ganha tempo SEM estes índices (comparação em bigint,
--   scans sequenciais). Com eles, os passos da função viram buscas por índice.
--
-- Índices simples em bigint (a função compara `coluna = any($n::bigint[])`, sem cast na coluna).
-- Confira antes os nomes reais em etl.endpoint.cols_db (bloco 0 do arquivo de validação).
-- Em tabela grande e com o ETL escrevendo, prefira `create index concurrently` (fora de transação).
-- Reverter: drop index if exists dw.<nome>;  (um por linha abaixo)
-- ============================================================================================

create index if not exists pedidoscomprasitens_id_pedido_compra_idx            on dw.pedidoscomprasitens (id_pedido_compra);
create index if not exists pedidoscomprasitens_id_solicitacao_compra_item_idx  on dw.pedidoscomprasitens (id_solicitacao_compra_item);
create index if not exists cotacoeslistas_id_solicitacao_compra_item_idx       on dw.cotacoeslistas (id_solicitacao_compra_item);
create index if not exists cotacoesfornecedores_id_cotacao_idx                 on dw.cotacoesfornecedores (id_cotacao);
create index if not exists cotacoesprodutos_id_cotacao_fornecedor_idx          on dw.cotacoesprodutos (id_cotacao_fornecedor);
create index if not exists pedidoscomprasdestinacoes_id_pedido_compra_item_idx on dw.pedidoscomprasdestinacoes (id_pedido_compra_item);
create index if not exists notascomprasitens_id_pedido_compra_item_idx         on dw.notascomprasitens (id_pedido_compra_item);
create index if not exists pagamentos_id_pedido_compra_idx                     on dw.pagamentos (id_pedido_compra);
create index if not exists pagamentos_id_nota_compra_idx                       on dw.pagamentos (id_nota_compra);
