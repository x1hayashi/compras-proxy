// ── MONTAGEM DOS CARDS DO HISTÓRICO a partir das tabelas do GSB ──────────────
// Extraída do buscarHistorico (index.js) SEM mudança de lógica (o corpo é o mesmo texto, só com
// `CACHE.` → `cad.`): o buscarHistorico carrega as tabelas (janela de datas + completarCadeia) e chama
// esta função; a rota GET /gsb/detalhe-pedido usa a mesma função com as tabelas que o RPC
// `app_gsb_detalhe_pedido` (busca direta por id) devolve — assim o card sai no mesmo formato por
// construção. Módulo puro: sem rede e sem index.js.
//
// tabelas: { solicitacoescompras, solicitacoescomprasitens, cotacoes, cotacoeslistas, cotacoesfornecedores,
//            cotacoesprodutos, pedidoscompras, pedidoscomprasitens, pedidoscomprasdestinacoes, pagamentos,
//            notascomprasitens } (linhas no formato da API do GSB / app_gsb_tabela)
// opts.semente: ids da busca do período (lib/historicoCadeia); null = todos os cards entram
// opts.cobrancaCartao: Set de idTipoCobranca de cartão (idsCobrancaCartao)
// opts.cadastros: o CACHE do index.js (funcionarios, filiaisTodas, unidadesFaturamentos, fichas, setores,
//                 produtos, locaisEstoque, imobilizados, subareas, areas, anos)

const { criarResolvedorSetor, incluirSetorNome } = require("./setores");
const { normalizarObs, obsDaCotacao, obsDoPedido } = require("./obs");
const { destinosDoPedido } = require("./destinos");
const { cruzaSemente } = require("./historicoCadeia");
const { pagamentoCartaoAberto, grupoPedidoEntregue } = require("./cobrancaCartao");
const historicoNoCard = require("./historicoNoCard");
const { strLower, parseValorBR } = require("./valores");

function montarHistorico(tabelas, { semente = null, cobrancaCartao, cadastros } = {}) {
  const tab = tabelas || {};
  const headers = tab.solicitacoescompras;
  const itens = tab.solicitacoescomprasitens;
  const cotacoes = tab.cotacoes;
  const cotacoesListas = tab.cotacoeslistas;
  const cotacoesFornecedores = tab.cotacoesfornecedores;
  const cotacoesProdutos = tab.cotacoesprodutos;
  const pedidos = tab.pedidoscompras;
  const pedidosItens = tab.pedidoscomprasitens;
  const pedidosDestinacoes = tab.pedidoscomprasdestinacoes;
  const pagamentos = tab.pagamentos;
  const notasComprasItens = tab.notascomprasitens;
  const cad = cadastros || {};
  const funcionarios = cad.funcionarios;
  const filiais = cad.filiaisTodas;
  const unidadesFaturamentos = cad.unidadesFaturamentos;
  const fichas = cad.fichas;

  const funcMap = new Map((funcionarios || []).map((f) => [String(f.idFuncionario), f.nome]));
  const filialMap = new Map((filiais || []).map((f) => [String(f.idFilial), f.siglaFilial]));
  // idSetor -> nomeSetor (setor de consumo), pro filtro "Setor de consumo" do Histórico
  const nomeDoSetor = criarResolvedorSetor(cad.setores);
  const produtoMap = new Map(cad.produtos.map((p) => [String(p.idProduto), p]));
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
  const locaisEstoqueMap = new Map(cad.locaisEstoque.map((l) => [String(l.idLocalEstoque), l.siglaLocal || l.local || null]));
  const imobilizadosMap = new Map(cad.imobilizados.map((im) => [String(im.idImobilizado), im]));
  const subareasMap = new Map(cad.subareas.map((sa) => [String(sa.idSubArea), sa]));
  const areasMap = new Map(cad.areas.map((a) => [String(a.idArea), a.area || null]));
  const anosMap = new Map(cad.anos.map((an) => [String(an.idAno), an]));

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
    const aprovado = historicoNoCard.statusAprovado(it.status);
    const cot = itemParaCotacao.get(String(it.idSolicitacaoCompraItem)) || null;
    const ped = itemParaPedido.get(String(it.idSolicitacaoCompraItem)) || null;
    // só ignora o item se ele realmente não tem status relevante NEM progrediu pra cotação/pedido —
    // um texto de status diferente do esperado não pode fazer um pedido já existente sumir do app.
    // "Pendente" conta como aguardando aprovação (vai para o grupo "aberto").
    if (!historicoNoCard.itemEntraNoHistorico(it.status, cot || ped)) return;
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
    return historicoNoCard.grupoSemCotacaoNemPedido(itensDaSolic);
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
        idSolicitante: h.idSolicitante != null ? String(h.idSolicitante) : null,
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

module.exports = { montarHistorico };
