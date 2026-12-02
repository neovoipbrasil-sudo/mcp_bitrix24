// Cálculo de preços do pedido. Isomórfico: o navegador mostra os valores enquanto o vendedor
// preenche, e o servidor recalcula tudo a partir do catálogo (nunca confia no valor do navegador).
import { onlyDigits } from './validators.js';

export const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

export const brl = (n) =>
  Number(n || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

const comDesconto = (cheio, pct) => round2(cheio * (1 - pct / 100));

export function tiposVoxDisponiveis(catalogo, { origemTipo }) {
  return catalogo.tiposVox.filter((t) => t.ativo && (!t.somenteRevenda || origemTipo === 'revenda'));
}

// Planos Ilimitado e Pós: escolhidos sozinhos pela fidelidade e quantidade de linhas.
// Pré: o vendedor escolhe o plano (nível de recarga).
export function resolverPlanoVox(catalogo, { tipoId, fidelidade, linhas, planoPreId }) {
  const tipo = catalogo.tiposVox.find((t) => t.id === tipoId && t.ativo);
  if (!tipo) return { erro: 'Escolha o tipo de plano Neo Vox.' };
  const n = Number(linhas);
  if (!Number.isInteger(n) || n < 1) return { tipo, erro: 'Informe a quantidade de linhas (número inteiro maior que zero).' };
  const ativos = catalogo.planosVox.filter((p) => p.tipo === tipoId && p.ativo);
  if (tipo.categoria === 'pre') {
    const plano = ativos.find((p) => p.id === planoPreId);
    return plano ? { tipo, plano } : { tipo, erro: 'Escolha o plano Pré (valor de recarga).' };
  }
  const daFidelidade = ativos.filter((p) => p.fidelidade === Number(fidelidade));
  if (!daFidelidade.length) return { tipo, erro: `Não há plano ${tipo.nome} com fidelidade de ${fidelidade} meses.` };
  const plano = daFidelidade.find((p) => n >= (p.minLinhas ?? 1) && (p.maxLinhas == null || n <= p.maxLinhas));
  if (!plano) return { tipo, erro: `Quantidade de linhas fora das faixas do ${tipo.nome}.` };
  return { tipo, plano };
}

// Conta os números de um bloco de portabilidade (lista ou faixa em sequência).
export function contarNumerosPortabilidade(bloco) {
  if (!bloco) return 0;
  if (bloco.modo === 'faixa') {
    const ini = onlyDigits(bloco.faixa?.inicio);
    const fim = onlyDigits(bloco.faixa?.fim);
    if (![12, 13].includes(ini.length) || ini.length !== fim.length) return 0;
    const diff = Number(fim) - Number(ini);
    return diff >= 0 ? diff + 1 : 0;
  }
  return (bloco.numeros || []).filter((x) => onlyDigits(x)).length;
}

// Taxa de ativação por linha Neo Vox, por categoria de plano (catálogos antigos só tinham "ativacaoPre").
export function valorAtivacao(catalogo, categoria) {
  const v = catalogo.ativacao?.[categoria];
  if (v != null) return Number(v) || 0;
  return Number(catalogo.ativacaoPre ?? 25) || 0;
}

export function precoEspecial(catalogo, { origem, planoId }) {
  if (origem?.tipo !== 'revenda') return null;
  const cnpj = onlyDigits(origem.cnpj);
  const esp = (catalogo.precosEspeciais || []).find((e) => onlyDigits(e.revendaCnpj) === cnpj && e.planoId === planoId);
  return esp ? Number(esp.preco) : null;
}

// Quais produtos o pedido tem. "produtos" = linhas/ramais ('ambos' | 'vox' | 'phone' | ''); MSN Talk à parte.
export function produtosDe(pedido) {
  return {
    vox: pedido.produtos === 'vox' || pedido.produtos === 'ambos',
    phone: pedido.produtos === 'phone' || pedido.produtos === 'ambos',
    msn: !!pedido.temMsn,
  };
}

// Aparelhos por modalidade:
//  - locação: precisa ter preço mensal no prazo da fidelidade;
//  - comodato: sem mensalidade, os marcados como "comodato" no catálogo (exige fidelidade);
//  - venda: pagamento único (entra na adesão), os que têm preço de venda.
export const MODALIDADES = { locacao: 'Locação', comodato: 'Comodato', venda: 'Venda' };
export function aparelhosDisponiveis(catalogo, fidelidade, modalidade = 'locacao') {
  const ativos = (catalogo.aparelhos || []).filter((a) => a.ativo);
  if (modalidade === 'venda') return ativos.filter((a) => a.precoVenda != null && Number(a.precoVenda) > 0);
  if (modalidade === 'comodato') return fidelidade ? ativos.filter((a) => a.comodato) : [];
  return ativos.filter((a) => a.precos?.[String(fidelidade)] != null);
}

// Quantidades escolhidas por modalidade (pedidos antigos guardavam só a locação em "itens").
export function quantidadesAparelhos(pedido) {
  const ap = pedido.aparelhos || {};
  return { locacao: ap.locacao || ap.itens || {}, comodato: ap.comodato || {}, venda: ap.venda || {} };
}

export function calcularPedido(catalogo, pedido) {
  const regras = catalogo.regras;
  const pct = Number(regras.descontoPercent) || 0;
  const fidelidade = Number(pedido.fidelidade) || null;
  const { vox: temVox, phone: temPhone, msn: temMsn } = produtosDe(pedido);
  const erros = [];
  // A instalação não é mais cobrada (só a ativação por unidade); o tipo de instalação segue como informação.
  const out = { vox: null, phone: null, portabilidade: null, aparelhos: null, frete: null, msn: null, instalacao: null, erros };

  if (temVox) {
    const v = pedido.vox || {};
    const { tipo, plano, erro } = resolverPlanoVox(catalogo, { ...v, fidelidade });
    if (erro) erros.push({ campo: 'vox', mensagem: erro });
    if (plano) {
      const linhas = Number(v.linhas);
      const isPre = tipo.categoria === 'pre';
      const especial = precoEspecial(catalogo, { origem: pedido.origem, planoId: plano.id });
      const cheio = especial ?? Number(plano.precoCheio);
      const unit = isPre ? cheio : comDesconto(cheio, pct);
      const qtdAdic = v.adicionais?.quer ? Number(v.adicionais.quantidade) || 0 : 0;
      const precoAdic = Number(catalogo.numeroAdicional[isPre ? 'semFidelidade' : String(plano.fidelidade)] ?? 0);
      const ddd = Number(onlyDigits(v.ddd));
      out.vox = {
        tipo: tipo.nome,
        categoria: tipo.categoria,
        plano: plano.nome,
        planoId: plano.id,
        fidelidade: isPre ? null : plano.fidelidade,
        linhas,
        precoCheio: cheio,
        descontoPercent: isPre ? 0 : pct,
        precoUnit: unit,
        totalLinhasCheio: round2(cheio * linhas),
        totalLinhas: round2(unit * linhas),
        descontoMensal: round2((cheio - unit) * linhas),
        adicionais: { quantidade: qtdAdic, precoUnit: precoAdic, total: round2(qtdAdic * precoAdic) },
        totalNumeros: linhas + qtdAdic,
        ativacao: round2(valorAtivacao(catalogo, tipo.categoria) * linhas),
        tarifas: plano.tarifas || null,
        ddd: ddd || null,
        cfop: ddd ? (ddd === Number(regras.cfop.ddd) ? regras.cfop.noDdd : regras.cfop.outros) : null,
      };
      out.vox.mensal = round2(out.vox.totalLinhas + out.vox.adicionais.total);
      if (fidelidade == null && !isPre) erros.push({ campo: 'fidelidade', mensagem: 'Escolha a fidelidade.' });
    }

    const blocos = pedido.portabilidades || [];
    if (blocos.length) {
      const porBloco = blocos.map(contarNumerosPortabilidade);
      const numeros = porBloco.reduce((a, b) => a + b, 0);
      const unit = Number(catalogo.portabilidade.precoPorNumero);
      out.portabilidade = { porBloco, numeros, precoUnit: unit, total: round2(numeros * unit), cobranca: catalogo.portabilidade.cobranca };
      if (out.vox && numeros > out.vox.totalNumeros) {
        erros.push({
          campo: 'portabilidade',
          mensagem: `Você está portando ${numeros} números, mas contratou ${out.vox.totalNumeros} (linhas + números adicionais). Aumente as linhas ou os números adicionais.`,
        });
      }
    }
  }

  if (temPhone) {
    const p = pedido.phone || {};
    if (!fidelidade) erros.push({ campo: 'fidelidade', mensagem: 'Escolha a fidelidade (Neo Phone exige 12, 24 ou 36 meses).' });
    const itens = catalogo.licencasPhone.filter((l) => l.ativo).map((l) => {
      const qtd = Number(p.licencas?.[l.id]) || 0;
      const cheio = Number(l.precos[String(fidelidade)] ?? 0);
      const unit = comDesconto(cheio, pct);
      return { id: l.id, nome: l.nome, quantidade: qtd, precoCheio: cheio, precoUnit: unit, totalCheio: round2(cheio * qtd), total: round2(unit * qtd), descontoPercent: pct };
    });
    const totalRamais = itens.reduce((a, i) => a + i.quantidade, 0);
    const comGravacao = itens.filter((i) => catalogo.licencasPhone.find((l) => l.id === i.id)?.incluiGravacao).reduce((a, i) => a + i.quantidade, 0);
    const standard = itens.filter((i) => catalogo.licencasPhone.find((l) => l.id === i.id)?.callCenter).reduce((a, i) => a + i.quantidade, 0);
    if (totalRamais < regras.minRamais) {
      erros.push({ campo: 'phone', mensagem: `O mínimo é de ${regras.minRamais} ramais por contrato (hoje: ${totalRamais}).` });
    }
    const grav = catalogo.gravacao.find((g) => g.id === p.gravacao?.id && g.ativo);
    const pacotes = grav && grav.preco > 0 ? Number(p.gravacao?.pacotes) || 0 : 0;
    if (grav && grav.preco > 0 && pacotes > comGravacao) {
      erros.push({ campo: 'gravacao', mensagem: `O número de pacotes de gravação (${pacotes}) não pode passar da soma das licenças Basic + Standard (${comGravacao}).` });
    }
    const gcObrigatorio = standard > regras.limiteStandardSemGrupoCallCenter;
    const gc = gcObrigatorio || !!p.grupoCallCenter;
    out.phone = {
      itens,
      totalRamais,
      licencasComGravacao: comGravacao,
      licencasStandard: standard,
      gravacao: grav ? { id: grav.id, nome: grav.nome, pacotes, precoUnit: grav.preco, total: round2(pacotes * grav.preco) } : null,
      discador: p.discador ? Number(catalogo.discador.preco) : 0,
      grupoCallCenter: gc ? Number(catalogo.grupoCallCenter.preco) : 0,
      grupoCallCenterObrigatorio: gcObrigatorio,
      fidelidade,
      ativacaoUnit: Number(catalogo.ativacaoPhone ?? 0),
      ativacao: round2(Number(catalogo.ativacaoPhone ?? 0) * totalRamais),
    };
    out.phone.totalLicencas = round2(itens.reduce((a, i) => a + i.total, 0));
    out.phone.totalLicencasCheio = round2(itens.reduce((a, i) => a + i.totalCheio, 0));
    out.phone.mensal = round2(out.phone.totalLicencas + (out.phone.gravacao?.total || 0) + out.phone.discador + out.phone.grupoCallCenter);
  }

  // Locação de aparelhos: mensalidade pelo prazo da fidelidade do contrato; frete cobrado uma vez.
  const ap = pedido.aparelhos || {};
  // Aparelhos (locação, comodato ou venda) só com Neo Phone.
  if (temPhone && ap.quer) {
    const qtds = quantidadesAparelhos(pedido);
    const itens = [];
    for (const modalidade of Object.keys(MODALIDADES)) {
      for (const a of aparelhosDisponiveis(catalogo, fidelidade, modalidade)) {
        const qtd = Number(qtds[modalidade]?.[a.id]) || 0;
        if (!qtd) continue;
        const unit = modalidade === 'locacao' ? Number(a.precos[String(fidelidade)]) : modalidade === 'venda' ? Number(a.precoVenda) : 0;
        itens.push({ id: a.id, nome: a.nome, categoria: a.categoria, modalidade, quantidade: qtd, precoUnit: unit, total: round2(unit * qtd) });
      }
    }
    const pediuSemFidelidade = !fidelidade && (Object.values(qtds.locacao).some((q) => Number(q) > 0) || Object.values(qtds.comodato).some((q) => Number(q) > 0));
    if (pediuSemFidelidade) erros.push({ campo: 'aparelhos', mensagem: 'Locação e comodato precisam de fidelidade (12, 24 ou 36 meses). Sem fidelidade, só venda.' });
    if (!itens.length) erros.push({ campo: 'aparelhos', mensagem: 'Informe a quantidade de ao menos um aparelho.' });
    const soma = (m) => round2(itens.filter((i) => i.modalidade === m).reduce((a, i) => a + i.total, 0));
    out.aparelhos = {
      itens, quantidade: itens.reduce((a, i) => a + i.quantidade, 0), fidelidade,
      mensal: soma('locacao'), venda: soma('venda'),
      itensLocacao: itens.filter((i) => i.modalidade === 'locacao'),
    };
    const f = pedido.frete;
    if (f && Number.isFinite(Number(f.valor))) out.frete = { servicoId: f.servicoId, nome: f.nome, prazo: f.prazo, valor: round2(Number(f.valor)) };
  }

  // MSN Talk: plano mensal + adicionais (sem desconto); implantação cobrada uma vez.
  if (temMsn) {
    const m = pedido.msn || {};
    const cat = catalogo.msnTalk || { planos: [], adicionais: [] };
    const plano = cat.planos.find((p) => p.id === m.planoId && p.ativo);
    if (!plano) erros.push({ campo: 'msn', mensagem: 'Escolha o plano MSN Talk.' });
    const adicionais = cat.adicionais.filter((a) => a.ativo).map((a) => {
      const qtd = Number(m.adicionais?.[a.id]) || 0;
      return { id: a.id, nome: a.nome, quantidade: qtd, precoUnit: Number(a.preco), total: round2(Number(a.preco) * qtd) };
    }).filter((a) => a.quantidade > 0);
    out.msn = plano ? {
      planoId: plano.id, plano: plano.nome, precoPlano: Number(plano.preco), adicionais,
      implantacao: Number(cat.implantacao?.preco ?? 0),
      mensal: round2(Number(plano.preco) + adicionais.reduce((a, x) => a + x.total, 0)),
      fidelidade,
    } : null;
  }

  const mensalVox = out.vox?.mensal || 0;
  const mensalPhone = out.phone?.mensal || 0;
  const mensalAparelhos = out.aparelhos?.mensal || 0;
  const mensalMsn = out.msn?.mensal || 0;
  const portUnica = out.portabilidade?.cobranca === 'unica' ? out.portabilidade.total : 0;
  const portMensal = out.portabilidade && out.portabilidade.cobranca !== 'unica' ? out.portabilidade.total : 0;
  out.mensal = round2(mensalVox + mensalPhone + mensalAparelhos + mensalMsn + portMensal);
  // Adesão: ativação por unidade (linhas e ramais) + portabilidade + frete + implantação do MSN Talk.
  out.adesao = round2((out.vox?.ativacao || 0) + (out.phone?.ativacao || 0) + portUnica + (out.aparelhos?.venda || 0) + (out.frete?.valor || 0) + (out.msn?.implantacao || 0));
  const mesesVox = out.vox ? out.vox.fidelidade || 1 : 0;
  const mesesPhone = out.phone ? fidelidade || 0 : 0;
  const mesesAparelhos = out.aparelhos ? fidelidade || 0 : 0;
  const mesesMsn = out.msn ? fidelidade || 1 : 0;
  out.totalContrato = round2((mensalVox + portMensal) * mesesVox + mensalPhone * mesesPhone + mensalAparelhos * mesesAparelhos + mensalMsn * mesesMsn + out.adesao);
  out.meses = Math.max(mesesVox, mesesPhone, mesesAparelhos, mesesMsn) || null;
  return out;
}
