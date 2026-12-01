// ── DESTINOS DO PEDIDO (título dos cards de pedido no Histórico) ──────────────
// Fonte: `pedidoscomprasdestinacoes`, já convertida em texto no index.js por
// `textoDestino` / `destinoPorItemPedido` (📦 local de estoque, 🚜 imobilizado, 🌱 área/ano).
// Aqui só agregamos os textos prontos por pedido:
//   - conta por ITEM do pedido: o mesmo destino repetido no mesmo item conta 1;
//     dois destinos distintos no mesmo item contam +1 cada;
//   - ordena pela quantidade de itens com aquele destino (desc); empate mantém a ordem de aparição;
//   - junta com ", ". Sem destino → null.
// Fica fora do index.js para ser testável sem subir o servidor.

// destinosPorItem: array com um elemento por item do pedido; cada elemento é um array
// de textos de destino daquele item (ou um texto solto). Entrada nula/não-array → null.
function destinosDoPedido(destinosPorItem) {
  if (!Array.isArray(destinosPorItem)) return null;
  const contagem = new Map(); // texto -> { nItens, firstIndex }
  let ordem = 0;
  destinosPorItem.forEach((doItem) => {
    const lista = Array.isArray(doItem) ? doItem : [doItem];
    const vistosNoItem = new Set();
    lista.forEach((d) => {
      if (d == null) return;
      const texto = String(d).trim();
      if (!texto || vistosNoItem.has(texto)) return;
      vistosNoItem.add(texto);
      const atual = contagem.get(texto);
      if (atual) atual.nItens += 1;
      else contagem.set(texto, { nItens: 1, firstIndex: ordem++ });
    });
  });
  if (!contagem.size) return null;
  return [...contagem.entries()]
    .sort((a, b) => b[1].nItens - a[1].nItens || a[1].firstIndex - b[1].firstIndex)
    .map(([texto]) => texto)
    .join(", ");
}

module.exports = { destinosDoPedido };
