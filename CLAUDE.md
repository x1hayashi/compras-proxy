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
- `GET /admin/debug-pagamentos`
- `GET /gsb/estoque/saldos`
- `GET /gsb/estoque/extrato`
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

(`…` = prefixo: `/solicitacoes/…` cobre `/solicitacoes/:id`; `/anexos/…/url` cobre `/anexos/:id/url`.)

Se precisar **mesmo** retirar ou renomear uma rota, atualize `lib/rotasEssenciais.js` e esta
lista **no mesmo commit**. Rota nova importante: acrescente nos dois.

## Trava do deploy (como funciona)
- `index.js`, logo antes do `listen`, lê o próprio fonte e chama `rotasFaltando`. Se faltar rota,
  imprime método + caminho e sai com código 1 **sem abrir a porta** → o Render marca o deploy
  como falho e mantém a versão anterior no ar.
- `npm start` também roda `prestart` (`scripts/check-rotas.js`) antes. Vale para os dois
  start commands possíveis no painel (`npm start` ou `node index.js`).
