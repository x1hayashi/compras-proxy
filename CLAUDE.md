# CLAUDE.md — compras-proxy

Regras para quem edita este repo (pessoa ou outro Claude). Motivo: o commit 9a62ce8 gravou uma
cópia antiga do `index.js` e apagou as rotas `/gsb/estoque/saldos` e `/gsb/estoque/extrato`.

## Antes de editar
- Sempre comece com `git pull` (ou parta da versão atual do GitHub).
- **Nunca** use uma cópia de arquivo vinda de conversa anterior: ela pode estar desatualizada.

## Ao editar
- Altere só os trechos necessários. **Não reescreva o `index.js` inteiro.**
- Não coloque chaves, tokens ou URLs com credencial em código, teste, commit ou neste arquivo.
  Credenciais ficam só nas env vars do Render.
- Não crie `render.yaml`: o serviço já está configurado no painel do Render.

## Antes do commit
1. `npm test` — tudo verde (inclui `test/rotasEssenciais.test.js`).
2. `npm run check:rotas` — confere as rotas essenciais.
3. `git diff --stat` — confira se nada inesperado foi apagado.
   **Desconfie de diffs com muitas linhas removidas** em `index.js`.

## Rotas essenciais (não podem sumir)
A fonte da verdade é `lib/rotasEssenciais.js` (a checagem usa exatamente essa lista):

- `POST /registrar`
- `POST /login`
- `GET /me`
- `GET /gsb/filiais`
- `GET /gsb/setores`
- `GET /gsb/unidades`
- `GET /gsb/produtos-busca`
- `GET /gsb/destinos-busca`
- `POST /gsb/atualizar-cache`
- `GET /gsb/historico-solicitacoes`
- `GET /gsb/duplicidade-decisoes`
- `PUT /gsb/duplicidade-decisoes`
- `DELETE /gsb/duplicidade-decisoes`
- `GET /gsb/vinculo-candidatas`
- `PUT /gsb/vinculo-solicitacao`
- `DELETE /gsb/vinculo-solicitacao`
- `PUT /gsb/vinculo-descarte`
- `DELETE /gsb/vinculo-descarte`
- `GET /gsb/historico-vinculos`
- `GET /admin/debug-pagamentos`
- `GET /gsb/estoque/saldos`
- `GET /gsb/estoque/extrato`
- `GET /gsb/estoque/grupos`
- `POST /gsb/estoque/grupos`
- `PUT /gsb/estoque/grupos/…`
- `DELETE /gsb/estoque/grupos/…`
- `GET /gsb/pagamentos-abertos`
- `GET /gsb/detalhe-pedido`
- `GET /solicitacoes`
- `POST /solicitacoes`
- `PUT /solicitacoes/…`
- `DELETE /solicitacoes/…`
- `POST /anexos/upload-url`
- `DELETE /anexos/…`
- `GET /anexos/…/url`
- `GET /config/responsavel`
- `PUT /config/responsavel`
- `GET /admin/debug-pedido`
- `GET /admin/debug-cotacao`
- `GET /admin/usuarios`
- `GET /admin/funcionarios-gsb`
- `PUT /admin/usuarios/…`
- `DELETE /admin/usuarios/…`

(`…` = prefixo: `/solicitacoes/…` cobre `/solicitacoes/:id`; `/anexos/…/url` cobre `/anexos/:id/url`;
`PUT /gsb/estoque/grupos/…` cobre `/:id` (renomear) e `/:id/produtos`, separados por regex no mesmo bloco.)

Se precisar **mesmo** retirar ou renomear uma rota, atualize `lib/rotasEssenciais.js` e esta
lista **no mesmo commit**. Rota nova importante: acrescente nos dois.

## Trava do deploy (como funciona)
- `index.js`, logo antes do `listen`, lê o próprio fonte e chama `rotasFaltando`. Se faltar rota,
  imprime método + caminho e sai com código 1 **sem abrir a porta** → o Render marca o deploy
  como falho e mantém a versão anterior no ar.
- `npm start` também roda `prestart` (`scripts/check-rotas.js`) antes. Vale para os dois
  start commands possíveis no painel (`npm start` ou `node index.js`).

## Escopo Minhas/Todas (`lib/escopo.js`, testado em `test/escopo.test.js`)
- `escopoSomenteMeus(user, query)` vale para **qualquer sessão autenticada**: `meus=0` → todas, `meus=1` → só as dela.
  Sem `meus`: admin vê todas; demais só as dele. Usado em `GET /solicitacoes`, `GET /gsb/historico-solicitacoes`
  e `GET /gsb/historico-vinculos`.
- É só visualização: valores/pagamento continuam ocultos sem admin/`acesso_financeiro`; escritas e exclusões
  mantêm as checagens próprias (admin, dono, pendente).
- `GET /anexos/:id/url` (leitura) é liberado a qualquer sessão, para abrir anexos de cards de outras pessoas em
  "Todas". Upload (`POST /anexos/upload-url`) e `DELETE /anexos/…` continuam só admin ou dono.

## Desempenho (tela inicial) — não desfazer sem motivo
- `json()` usa `lib/resposta.js`: gzip assíncrono (corpo ≥ 1 KB e `Accept-Encoding: gzip`),
  `Server-Timing: app;dur=…` (exposto no CORS) e log `[lenta]` (> 1,5 s; só método + caminho).
- `getSession` usa `lib/cacheSessao.js` (30 s, respeita `expira_em`, devolve cópia); limpo no
  `POST /login` e em `PUT/DELETE /admin/usuarios/…`.
- `GET /solicitacoes`: cache de 20 s por escopo (`chaveCacheSolicitacoes`), limpo em qualquer
  POST/PUT/DELETE de `/solicitacoes…`, `/anexos…` e `/gsb/vinculo-solicitacao`. Itens ‖ anexos em paralelo.
- `sbGetAll`: 1ª página sozinha; se vier cheia, lotes de 4 páginas em paralelo (ordem preservada).
- Histórico: período padrão (`periodoEhPadrao`, ±1 dia) sai do `HIST_CACHE`; períodos customizados
  ficam 5 min em cache (6 entradas); `marcarDuplicatas(aplicarEscopo(…))` memoizado por versão + escopo.
  Decisões de duplicidade e vínculos do app continuam aplicados a cada resposta.
- Montagem dos cards do Histórico: `lib/montarHistorico.js` (extraída do `buscarHistorico`, que só carrega as tabelas).
- `GET /gsb/detalhe-pedido` (Pagamentos → Ver pedido/cotação): `lib/detalhePedido.js`. Primeiro o RPC por id
  `app_gsb_detalhe_pedido` do gsb-dw (`sql/`, ver `sql/LEIA-ME.md`) + `montarHistorico`; reserva = janela de datas
  de antes. RPC ausente memorizado 5 min; resposta 45 s em cache; `tiposcobrancas` 6 h (`TIPOS_COBRANCA`).
  O fechamento da cadeia da SQL tem espelho em JS (`fecharCadeiaPorPedido`): mude os dois juntos.

## Histórico GSB no card vinculado (`GET /gsb/historico-vinculos?ids=101,102&filial=HGO`)
- Lógica pura em `lib/historicoNoCard.js` (testada em `test/historicoNoCard.test.js`): casa o pedido do app com
  os cards do Histórico pelo id base (sem id: nº + filial; nunca outra filial), junta os cards `123-pX`, etapa mais
  adiantada (`NOMES_ETAPA`), pedidos, % entregue, valores, pagamento, notas (`notasPedido`, só campos que existirem
  em `notascomprasitens`) e `linhaDoTempo`. Sem propostas nem anexos.
- Sessão obrigatória, não exige admin. Lê só os ids pedidos (até 100) que o usuário vê (`escopoSomenteMeus` →
  `user_id`), da filial pedida e com vínculo. Sem admin/`acesso_financeiro`: sem valores nem pagamento.
- Fonte: `HIST_CACHE` (90 dias). Cache vazio → dispara `atualizarHistorico()` e responde `carregando:true` +
  `pendentes`. Fora do cache: UMA busca `buscarHistorico` na janela ref−30…ref+120 dias (até ~18 meses),
  memoizada 5 min (`HIST_VINCULOS_FALLBACK`); não achou → `naoEncontrados`.
- Resposta em cache 60 s (`CACHE_HIST_VINCULOS`), limpo junto com `CACHE_SOLICITACOES` (gravações de
  solicitações e de `/gsb/vinculo-solicitacao`).

## Grupos de produtos equivalentes do Estoque (`/gsb/estoque/grupos…`)
- Tabelas `estoque_grupos_equivalentes` e `estoque_grupos_equivalentes_itens` (SQL entregue à parte, banco do app).
  Lógica pura em `lib/gruposEstoque.js` (testada em `test/gruposEstoque.test.js`).
- `GET` (qualquer logado): `{ tabelaDisponivel, podeEditar (= admin), grupos:[{ id, nome, produtos, criadoPorNome,
  atualizadoEm }] }`. Sem tabela → 200 com `tabelaDisponivel:false` (nunca derruba o painel). Cache 60 s
  (`GRUPOS_ESTOQUE_CACHE`), limpo em toda escrita.
- Escritas **só admin** (403 "Somente admin" antes de tocar no banco): `POST` (nome 2–80, único sem caixa; 2+ produtos
  do estoque de uso), `PUT /:id` (renomear), `PUT /:id/produtos` (`adicionar`/`remover`), `DELETE /:id` (cascade).
  Produto em outro grupo / nome repetido → 409; tabela ausente → 503 `TABELA_AUSENTE`; corpo malformado → 400.

## Vínculo app ↔ solicitação GSB (`lib/vinculoGsb.js`, testado em `test/vinculoGsb.test.js`)
- Nº digitado: `validarNumeroSolicitacaoGsb` (só dígitos; texto → `texto_invalido`, datas → `data_invalida`) e
  `classificarVinculoGsb` contra o índice leve do GSB (`carregarIndiceGsb`: `app_gsb_tabela` de `solicitacoescompras` e
  `pedidoscompras` desde 2024-01-01, 15 min, limpo em `POST /gsb/atualizar-cache`; sem DW/erro → cards do `HIST_CACHE`,
  `parcial`, que não afirma "não encontrado"). Pedido → origem via `buscarSolicitacoesOrigemPedido` (Histórico, depois RPC).
- `PUT /solicitacoes/:id`: id (1 clique) ou nº; formato → 400, pedido/ambíguo → 409, não encontrado/excluída → salva só o
  nº com `aviso`. Mesmo nº em outra solicitação do app nunca bloqueia: `avisoDuplicidade`.
- Vínculo/desvínculo (`PUT/DELETE /gsb/vinculo-solicitacao`) e lista de candidatas: admin ou `pode_marcar_lancada` na
  mesma filial. Modal (`GET /gsb/vinculo-candidatas?idApp=`): quem vê a solicitação (`candidatasParaSolicitacaoModal`).
- Auto-vínculo (`executarAutoVinculoPendentes`, depois de cada `atualizarHistorico`): só `escolherAutoVinculo` (cobertura 1,
  pontuação ≥ 85, folga ≥ 15, solicitante não diferente, candidata livre). PATCH com filtro `status=eq.pendente&…is.null`,
  `comprador_nome = "Automático (GSB)"`. Desfazer um automático volta a pendente e grava descarte (não re-vincula).
