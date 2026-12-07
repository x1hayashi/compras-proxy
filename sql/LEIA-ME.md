# SQL do gsb-dw usado pelo compras-proxy

## `app_gsb_detalhe_pedido.sql`: detalhe de um pedido por id

**Para que serve.** Na tela *Pagamentos em aberto*, os botões **Ver pedido** e **Ver cotação** chamam
`GET /gsb/detalhe-pedido?id=<idPedidoCompra>&data=<data>`. Até agora o proxy lia a janela de datas
inteira de 11 tabelas (cerca de 34 mil linhas por clique), completava a cadeia, montava todos os cards
e só então procurava o pedido. A função `public.app_gsb_detalhe_pedido(p_id_pedido bigint) → jsonb`
devolve **só as linhas da cadeia daquele pedido**: o pedido, os itens, as destinações, as notas e os
pagamentos, a cotação de origem (fornecedores e propostas) e a solicitação de origem. As linhas saem
no mesmo formato do `app_gsb_tabela` (lê `etl.endpoint` e devolve os valores como `coluna::text`).
O card é montado pelo mesmo código do Histórico, então o formato da resposta não muda.

- É somente leitura (`STABLE`, `SECURITY DEFINER`, `search_path = dw, etl, pg_temp`).
- Não cria nada em `dw`, `etl` nem `raw`. A função fica em `public`.
- Permissão: só `service_role` (o mesmo ACL do `app_gsb_tabela`).
- Compara as colunas de ligação em **bigint, sem cast na coluna**. As buscas pela PK usam `_chave`
  (com índice). `::text` aparece só nos valores de saída. Se alguma coluna de ligação deixar de ser
  bigint, a função falha com uma mensagem clara.
- Pedido inexistente → `NULL`.

### Como aplicar (Boss, no gsb-dw, projeto `pnmyqaxoodbenjohrfvm`)
1. (Opcional, antes) Rode os blocos 0 a 2b de `app_gsb_detalhe_pedido.validacao-select.sql` com um
   id real. São só SELECTs. O bloco 0 confere os nomes das colunas em `etl.endpoint`; o bloco 1 mostra
   quantas linhas a função vai devolver (com `explain analyze` na frente, mede o tempo); o 2b confere
   que as colunas de ligação são bigint.
2. Cole `app_gsb_detalhe_pedido.sql` no **SQL Editor** e rode, ou crie uma migration com o mesmo
   conteúdo. O arquivo tem só `create or replace function`, `revoke`/`grant` e `comment`.
3. (Opcional, depois) Rode os blocos 3 e 4 do arquivo de validação. As contagens devem bater com o
   bloco 1, e a linha do pedido deve sair igual à do `app_gsb_tabela`.

Não precisa reiniciar o proxy.

### Índices opcionais (`app_gsb_detalhe_pedido.indices-opcionais.sql`)
Este arquivo **altera o schema `dw`**: cria 9 índices simples em bigint nas colunas de ligação. Pela
regra do projeto, só aplique com **aprovação explícita do Shizuo**. É opcional: sem os índices a
função funciona e já é mais rápida que o caminho antigo (scans sequenciais com comparação em bigint).
Para reverter, use `drop index if exists dw.<nome>;`.

### Como reverter
```sql
drop function public.app_gsb_detalhe_pedido(bigint);
```
O proxy volta sozinho ao caminho antigo (veja abaixo).

### Como o proxy se comporta
| Situação | O que acontece |
|---|---|
| Antes de aplicar (função não existe) | O 1º clique recebe "função não existe" (PGRST202/404). O proxy registra um aviso curto, **lembra disso por 5 min** e usa o caminho antigo (janela `data−90…data+15` dias, ou 730 dias sem `data`). A resposta é a mesma de hoje. |
| Depois de aplicar | Uma chamada ao RPC (timeout de 10 s) e o card montado na hora. O `data` da URL é ignorado nesse caminho. |
| RPC com erro ou timeout, ou volta sem o pedido | Aviso no log e caminho antigo, como antes. |
| `DW_SUPABASE_URL`/`DW_SUPABASE_KEY` ausentes | Só o caminho antigo, como antes. |

Nos dois caminhos, a mesma resposta fica 45 s em cache por id (os dois botões usam a mesma rota). Os
tipos de cobrança (usados para "Aguardando cartão") ficam 6 h em cache. O `POST /gsb/atualizar-cache`
limpa os dois caches.

### Manter em sincronia
O fechamento da cadeia está espelhado em JS: `fecharCadeiaPorPedido` em `lib/detalhePedido.js`. Os
testes (`test/detalhePedido.test.js`) usam esse espelho para provar que o card por id é igual ao
card do caminho antigo. **Se mudar a SQL, mude o espelho, e vice-versa.**
