// Cotação de frete pelo CEP (Melhor Envio). Desligada (sem erro) enquanto MELHOR_ENVIO_TOKEN não estiver configurado.
// Variáveis: MELHOR_ENVIO_TOKEN (token da conta), MELHOR_ENVIO_SANDBOX=1 (ambiente de testes),
// MELHOR_ENVIO_USER_AGENT (ex.: "Formulario Pedidos Neo VoIP (pedidos@neovoip.com.br)" — exigido pela API).
import { onlyDigits } from './shared/validators.js';

const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

export function createFrete(env = process.env, { fetchImpl = fetch } = {}) {
  const token = env.MELHOR_ENVIO_TOKEN;
  if (!token) return { enabled: false, async cotar() { throw new Error('Cotação de frete não configurada.'); } };
  const host = env.MELHOR_ENVIO_SANDBOX === '1' ? 'https://sandbox.melhorenvio.com.br' : 'https://www.melhorenvio.com.br';
  const userAgent = env.MELHOR_ENVIO_USER_AGENT || 'Formulario de Pedidos';

  return {
    enabled: true,
    // itens: [{ id, quantidade, peso (kg), altura, largura, comprimento (cm), valorSeguro }]
    async cotar({ origemCep, destinoCep, itens }) {
      const de = onlyDigits(origemCep);
      const para = onlyDigits(destinoCep);
      if (de.length !== 8 || para.length !== 8) throw new Error('CEP inválido para a cotação.');
      const products = itens.filter((i) => i.quantidade > 0).map((i) => ({
        id: i.id, quantity: i.quantidade,
        weight: Number(i.peso) || 1, height: Number(i.altura) || 10, width: Number(i.largura) || 20, length: Number(i.comprimento) || 25,
        insurance_value: Number(i.valorSeguro) || 0,
      }));
      if (!products.length) throw new Error('Nenhum aparelho para cotar.');
      const r = await fetchImpl(`${host}/api/v2/me/shipment/calculate`, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'User-Agent': userAgent },
        body: JSON.stringify({ from: { postal_code: de }, to: { postal_code: para }, products }),
        signal: AbortSignal.timeout(20000),
      });
      const data = await r.json().catch(() => null);
      if (!r.ok || !Array.isArray(data)) throw new Error(`Melhor Envio respondeu ${r.status}${data?.message ? `: ${data.message}` : ''}`);
      return data
        .filter((s) => !s.error && Number(s.custom_price ?? s.price) > 0)
        .map((s) => ({
          servicoId: String(s.id),
          nome: `${s.company?.name ? `${s.company.name} ` : ''}${s.name}`.trim(),
          valor: round2(Number(s.custom_price ?? s.price)),
          prazo: Number(s.custom_delivery_time ?? s.delivery_time) || null,
        }))
        .sort((a, b) => a.valor - b.valor);
    },
  };
}

// Monta os itens da cotação a partir do pedido (aparelhos escolhidos) e do catálogo (peso/medidas).
// Todos os aparelhos enviados ao cliente (locação, comodato e venda) entram na cotação.
export function itensParaFrete(catalogo, pedido) {
  const ap = pedido.aparelhos || {};
  const total = {};
  for (const grupo of [ap.locacao || ap.itens || {}, ap.comodato || {}, ap.venda || {}]) {
    for (const [id, q] of Object.entries(grupo)) total[id] = (total[id] || 0) + (Number(q) || 0);
  }
  return (catalogo.aparelhos || []).filter((a) => total[a.id] > 0).map((a) => ({
    id: a.id, quantidade: total[a.id], peso: a.peso, altura: a.altura, largura: a.largura, comprimento: a.comprimento,
    valorSeguro: Number(a.precoVenda) || Number(catalogo.frete?.valorSeguroPorAparelho) || 0,
  }));
}
