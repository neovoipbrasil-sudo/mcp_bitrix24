import { mask, onlyDigits, UFS, validateValue, isValidCNPJ, isValidCPF, isValidCpfCnpj } from '/formulario/shared/validators.js';
import { calcularPedido, tiposVoxDisponiveis, resolverPlanoVox, brl, contarNumerosPortabilidade, aparelhosDisponiveis } from '/formulario/shared/pricing.js';
import { validarPedido, ARQ_MAX_BYTES } from '/formulario/shared/validate-order.js';
import { montarResumo } from '/formulario/shared/summary.js';

const RASCUNHO = 'formulario-pedidos-rascunho-v1';
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2));

let catalogo = null;
const avisos = {}; // mensagens contextuais por chave (ex.: busca de CNPJ)

function pessoaVazia() { return { nome: '', celular: '', email: '' }; }
function enderecoVazio() { return { cep: '', logradouro: '', numero: '', complemento: '', bairro: '', cidade: '', uf: '' }; }
// Só o documento é digitado; tipo e nome vêm do servidor depois da identificação.
function origemVazia(documento = '') { return { documento, tipo: '', nome: '', cnpj: '' }; }
function novoPedido() {
  return {
    origem: origemVazia(),
    tipoPedido: '',
    cliente: {
      tipo: '',
      responsavelAditivo: pessoaVazia(),
      pf: { nome: '', cpf: '', nascimento: '', celular: '', email: '', endereco: enderecoVazio() },
      pj: { cnpj: '', razaoSocial: '', nomeFantasia: '', dataFundacao: '', indicadorIE: '', inscricaoEstadual: '', inscricaoMunicipal: '', simples: '', retencaoISS: '',
        socios: [{ nome: '', cpf: '', nascimento: '', celular: '', email: '' }], endereco: enderecoVazio() },
      contatos: { gestor: pessoaVazia(), financeiro: pessoaVazia(), tecnico: pessoaVazia(), testemunha: { nome: '', email: '' } },
    },
    produtos: '',
    temMsn: false,
    sel: { vox: false, phone: false, msn: false },
    fidelidade: '',
    aparelhos: { quer: null, locacao: {}, comodato: {}, venda: {} },
    frete: null,
    msn: { planoId: '', adicionais: {} },
    vox: { tipoId: '', linhas: '', planoPreId: '', ddd: '', adicionais: { quer: null, quantidade: '' } },
    querPortabilidade: null,
    portabilidades: [],
    phone: { licencas: {}, gravacao: { id: '90d', pacotes: '' }, discador: false, grupoCallCenter: false },
    conclusao: { vencimento: '', instalacao: '', observacoes: '', endereco: enderecoVazio() },
    arquivos: { documentos: [] },
  };
}
function novoBlocoPortabilidade() {
  return { cidade: '', uf: '', operadora: '', operadoraOutra: '', modo: 'lista', numeros: [''], faixa: { inicio: '', fim: '' },
    titular: { mesmoCliente: true, tipo: '', pf: { nome: '', cpf: '', celular: '', email: '' }, pj: { cnpj: '', razaoSocial: '', dataFundacao: '', indicadorIE: '', inscricaoEstadual: '', inscricaoMunicipal: '' } },
    tecnico: pessoaVazia(), fatura: [] };
}

const state = { pedido: novoPedido(), etapa: 0, erros: {}, envioId: uid(), enviando: false, resultado: null, clienteBitrix: null };
const ehAditivo = () => state.pedido.tipoPedido === 'aditivo';

// ------------------------------------------------------------------ utilidades de caminho
function get(obj, p) { return p.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj); }
function set(obj, p, v) {
  const ks = p.split('.');
  let o = obj;
  ks.slice(0, -1).forEach((k, i) => { if (o[k] == null) o[k] = /^\d+$/.test(ks[i + 1]) ? [] : {}; o = o[k]; });
  o[ks[ks.length - 1]] = v;
}

// ------------------------------------------------------------------ rascunho (sem anexos)
function salvarRascunho() {
  try {
    const copia = JSON.parse(JSON.stringify(state.pedido));
    copia.arquivos = { documentos: [] };
    copia.origem = origemVazia(copia.origem.documento);
    copia.portabilidades.forEach((b) => { b.fatura = []; });
    localStorage.setItem(RASCUNHO, JSON.stringify({ pedido: copia, etapa: state.etapa }));
  } catch { /* armazenamento indisponível */ }
}
function carregarRascunho() {
  try {
    const r = JSON.parse(localStorage.getItem(RASCUNHO) || 'null');
    if (r?.pedido) {
      state.pedido = { ...novoPedido(), ...r.pedido };
      const p = state.pedido;
      p.origem = origemVazia(p.origem?.documento); // identifica de novo ao abrir
      if (!r.pedido.sel) p.sel = { vox: ['vox', 'ambos'].includes(p.produtos), phone: ['phone', 'ambos'].includes(p.produtos), msn: !!p.temMsn };
      state.etapa = Number(r.etapa) || 0;
      return true;
    }
  } catch { /* ignora */ }
  return false;
}
function limparRascunho() { try { localStorage.removeItem(RASCUNHO); } catch { /* ignora */ } }

// ------------------------------------------------------------------ componentes
const TIPO_MASCARA = { cpf: mask.cpf, cnpj: mask.cnpj, cpfCnpj: mask.cpfCnpj, phone: mask.phone, phonePort: mask.phonePort, cep: mask.cep, date: mask.date, birth: mask.date };
const PLACEHOLDER = { cpf: '000.000.000-00', cnpj: '00.000.000/0000-00', cpfCnpj: 'Só números', phone: '+55 (61) 9 9999-9999', phonePort: '+55 (61) 3333-4444', cep: '00000-000', date: 'DD/MM/AAAA', birth: 'DD/MM/AAAA', ddd: '61', email: 'nome@empresa.com.br' };

function erroDe(path) { return state.erros[path]; }

function campo({ path, label, tipo = 'text', opcional = false, ajuda = '', readonly = false, extra = '', inputmode = '' }) {
  const v = get(state.pedido, path) ?? '';
  const err = erroDe(path);
  const im = inputmode || ({ cpf: 'numeric', cnpj: 'numeric', cpfCnpj: 'numeric', phone: 'tel', phonePort: 'tel', cep: 'numeric', date: 'numeric', birth: 'numeric', ddd: 'numeric', int: 'numeric', email: 'email' }[tipo] || 'text');
  const id = 'f_' + path.replace(/\./g, '_');
  const tag = tipo === 'textarea'
    ? `<textarea id="${id}" data-path="${path}" data-tipo="${tipo}" ${opcional ? 'data-opcional="1"' : ''}>${esc(v)}</textarea>`
    : `<input id="${id}" data-path="${path}" data-tipo="${tipo}" ${opcional ? 'data-opcional="1"' : ''} value="${esc(v)}" inputmode="${im}" placeholder="${esc(PLACEHOLDER[tipo] || '')}" ${readonly ? 'readonly' : ''} ${extra}>`;
  return `<div class="campo${err ? ' erro' : ''}">
    <label for="${id}">${esc(label)}${opcional ? ' <span class="opc">(opcional)</span>' : ''}</label>
    ${tag}
    ${err ? `<span class="msg-erro" role="alert">${esc(err)}</span>` : ajuda ? `<span class="ajuda">${ajuda}</span>` : ''}
  </div>`;
}

function opcoes({ path, label, itens, rerender = true, tipoValor = 'texto' }) {
  const atual = get(state.pedido, path);
  const err = erroDe(path);
  const name = 'r_' + path.replace(/\./g, '_');
  return `<fieldset class="grupo${err ? ' erro' : ''}">
    <legend>${esc(label)}</legend>
    <div class="opcoes">${itens.map((it) => {
      const val = typeof it === 'object' ? it.valor : it;
      const txt = typeof it === 'object' ? it.texto : it;
      return `<label><input type="radio" name="${name}" data-path="${path}" data-valor-tipo="${tipoValor}" value="${esc(String(val))}" ${String(atual) === String(val) ? 'checked' : ''} ${rerender ? 'data-rerender="1"' : ''}> ${esc(txt)}</label>`;
    }).join('')}</div>
    ${err ? `<span class="msg-erro" role="alert">${esc(err)}</span>` : ''}
  </fieldset>`;
}

function selecao({ path, label, itens, rerender = false, vazio = 'Selecione…' }) {
  const atual = String(get(state.pedido, path) ?? '');
  const err = erroDe(path);
  const id = 'f_' + path.replace(/\./g, '_');
  return `<div class="campo${err ? ' erro' : ''}">
    <label for="${id}">${esc(label)}</label>
    <select id="${id}" data-path="${path}" ${rerender ? 'data-rerender="1"' : ''}>
      <option value="">${esc(vazio)}</option>
      ${itens.map((it) => `<option value="${esc(String(it.valor))}" ${atual === String(it.valor) ? 'selected' : ''}>${esc(it.texto)}</option>`).join('')}
    </select>
    ${err ? `<span class="msg-erro" role="alert">${esc(err)}</span>` : ''}
  </div>`;
}

function pessoa(prefix, { email = true, copiar = null } = {}) {
  return `<div class="linha">
    ${campo({ path: `${prefix}.nome`, label: 'Nome completo' })}
    ${campo({ path: `${prefix}.celular`, label: 'Celular', tipo: 'phone' })}
    ${email ? campo({ path: `${prefix}.email`, label: 'E-mail', tipo: 'email' }) : ''}
  </div>`;
}

function endereco(prefix, { copiar = '' } = {}) {
  const ufs = UFS.map((u) => ({ valor: u, texto: u }));
  return `${copiar}
  <div class="linha">
    ${campo({ path: `${prefix}.cep`, label: 'CEP', tipo: 'cep', ajuda: 'Digite o CEP: rua, bairro, cidade e UF são preenchidos sozinhos.', extra: `data-cep="${prefix}"` })}
    ${campo({ path: `${prefix}.logradouro`, label: 'Endereço (rua, avenida…)' })}
  </div>
  <div class="linha">
    ${campo({ path: `${prefix}.numero`, label: 'Número' })}
    ${campo({ path: `${prefix}.complemento`, label: 'Complemento', opcional: true })}
    ${campo({ path: `${prefix}.bairro`, label: 'Bairro' })}
  </div>
  <div class="linha">
    ${campo({ path: `${prefix}.cidade`, label: 'Cidade' })}
    ${selecao({ path: `${prefix}.uf`, label: 'UF', itens: ufs })}
  </div>`;
}

function arquivos(path, label, ajuda) {
  const lista = get(state.pedido, path) || [];
  const err = erroDe(path);
  const id = 'f_' + path.replace(/\./g, '_');
  return `<div class="campo${err ? ' erro' : ''}">
    <label for="${id}">${esc(label)}</label>
    <input id="${id}" type="file" multiple accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png" data-arquivo="${path}">
    ${lista.length ? `<ul class="arquivos">${lista.map((a) => `<li>${esc(a.nome)} (${(a.tamanho / 1024 / 1024).toFixed(1)} MB)</li>`).join('')}</ul>` : ''}
    ${err ? `<span class="msg-erro" role="alert">${esc(err)}</span>` : `<span class="ajuda">${esc(ajuda || 'PDF, JPG ou PNG, até 10 MB por arquivo.')}</span>`}
  </div>`;
}

const aviso = (tipo, html) => `<div class="aviso ${tipo}">${html}</div>`;
const botaoCopiar = (acao, texto) => `<button type="button" class="mini" data-acao="${acao}">${esc(texto)}</button>`;

// ------------------------------------------------------------------ etapas
const temVox = () => ['vox', 'ambos'].includes(state.pedido.produtos);
const temPhone = () => ['phone', 'ambos'].includes(state.pedido.produtos);
const temMsn = () => !!state.pedido.temMsn;
// Aparelhos (comprar, locar ou comodato) só aparecem com Neo Phone.
const temAparelhos = () => temPhone();
const qtdsAparelhos = () => {
  const ap = state.pedido.aparelhos || {};
  return { locacao: ap.locacao || ap.itens || {}, comodato: ap.comodato || {}, venda: ap.venda || {} };
};
const temItensAparelhos = () => Object.values(qtdsAparelhos()).some((g) => Object.values(g).some((q) => Number(q) > 0));
const planosMsnAtivos = () => (catalogo.msnTalk?.planos || []).filter((p) => p.ativo);

const ETAPAS = [
  { id: 'origem', titulo: 'Quem preenche', prefixos: ['origem'], render: etapaOrigem },
  { id: 'cliente', titulo: 'Cliente', prefixos: ['tipoPedido', 'cliente', 'arquivos'], render: etapaCliente },
  { id: 'produtos', titulo: 'Produtos', prefixos: ['produtos', 'fidelidade'], render: etapaProdutos },
  { id: 'vox', titulo: 'Neo Vox', prefixos: ['vox'], mostrar: temVox, render: etapaVox },
  { id: 'port', titulo: 'Portabilidade', prefixos: ['portabilidades', 'portabilidade', 'querPortabilidade'], mostrar: temVox, render: etapaPortabilidade },
  { id: 'phone', titulo: 'Neo Phone', prefixos: ['phone', 'gravacao'], mostrar: temPhone, render: etapaPhone },
  { id: 'aparelhos', titulo: 'Aparelhos', prefixos: ['aparelhos'], mostrar: temAparelhos, render: etapaAparelhos },
  { id: 'msn', titulo: 'MSN Talk', prefixos: ['msn'], mostrar: temMsn, render: etapaMsn },
  { id: 'conclusao', titulo: 'Conclusão', prefixos: ['conclusao', 'frete'], render: etapaConclusao },
  { id: 'resumo', titulo: 'Revisão e envio', prefixos: [], render: etapaResumo },
];
const etapasVisiveis = () => ETAPAS.filter((e) => !e.mostrar || e.mostrar());

const CLASSIFICACAO = { vendedor: 'Vendedor (Neo VoIP)', revenda: 'Revenda' };

function etapaOrigem() {
  const o = state.pedido.origem;
  const contato = [state.contato?.email, state.contato?.celular].filter(Boolean).join(' · ');
  return `<h2 class="titulo">Quem está preenchendo</h2>
  <p class="sub">Informe seu CPF ou CNPJ. O sistema identifica você e se é vendedor ou revenda.</p>
  <div class="linha">${campo({ path: 'origem.documento', label: 'Seu CPF ou CNPJ', tipo: 'cpfCnpj', extra: 'data-busca="ORIGEM"' })}</div>
  ${state.identificando ? aviso('info', 'Identificando…') : ''}
  ${o.tipo ? `<div id="identificado">${aviso('ok', `<b>${esc(o.nome)}</b><br>Classificação: <b>${CLASSIFICACAO[o.tipo]}</b>`)}
    ${contato ? `<p class="ajuda">O resumo do pedido vai para o contato cadastrado (${esc(contato)}). Se estiver desatualizado, avise o administrativo.</p>` : ''}</div>`
    : state.identificando ? '' : `<p>${botaoCopiar('identificar', 'Identificar')}</p>`}`;
}

function contatosHtml() {
  const c = state.pedido.cliente;
  const fonte = c.tipo === 'PF' ? 'Mesmo que o cliente' : 'Mesmo que o sócio principal';
  return ['gestor', 'financeiro', 'tecnico'].map((papel) => {
    const nome = { gestor: 'Gestor do contrato', financeiro: 'Responsável financeiro', tecnico: 'Responsável técnico' }[papel];
    return `<h3>${nome} ${botaoCopiar(`copiar-contato:${papel}`, fonte)}</h3>${pessoa(`cliente.contatos.${papel}`)}`;
  }).join('') + `<h3>Testemunha</h3>
  <div class="linha">${campo({ path: 'cliente.contatos.testemunha.nome', label: 'Nome completo' })}${campo({ path: 'cliente.contatos.testemunha.email', label: 'E-mail', tipo: 'email' })}</div>`;
}

function etapaClienteAditivo() {
  const c = state.pedido.cliente;
  const doc = c.tipo === 'PF'
    ? `<div class="linha">${campo({ path: 'cliente.pf.cpf', label: 'CPF do cliente', tipo: 'cpf', extra: 'data-busca="PF"' })}${campo({ path: 'cliente.pf.nome', label: 'Nome completo do cliente' })}</div>`
    : `<div class="linha">${campo({ path: 'cliente.pj.cnpj', label: 'CNPJ do cliente', tipo: 'cnpj', extra: 'data-busca="PJ"' })}${campo({ path: 'cliente.pj.razaoSocial', label: 'Razão social' })}</div>`;
  return `${aviso('info', 'Aditivo: o cliente já precisa estar cadastrado no Bitrix24. Informe o documento para localizarmos o cadastro e preencha só os itens novos nas próximas etapas.')}
  <h3>Cliente</h3>
  ${avisos.cliente || ''}${erroDe('clienteBitrix') ? aviso('erro', esc(erroDe('clienteBitrix'))) : ''}
  ${doc}
  <h3>Responsável pelo aditivo</h3>
  <p class="ajuda">Quem assina ou responde pelo aditivo do lado do cliente.</p>
  ${pessoa('cliente.responsavelAditivo')}`;
}

function etapaCliente() {
  const c = state.pedido.cliente;
  const tipoPedido = opcoes({ path: 'tipoPedido', label: 'É um contrato novo ou um aditivo (cliente que já tem contrato)?', itens: [{ valor: 'novo', texto: 'Contrato novo' }, { valor: 'aditivo', texto: 'Aditivo' }] });
  const tipoCliente = opcoes({ path: 'cliente.tipo', label: 'O cliente é Pessoa Física (CPF) ou Pessoa Jurídica (CNPJ)?', itens: [{ valor: 'PF', texto: 'Pessoa Física (CPF)' }, { valor: 'PJ', texto: 'Pessoa Jurídica (CNPJ)' }] });
  if (!state.pedido.tipoPedido) {
    return `<h2 class="titulo">Cliente</h2><p class="sub">Dados para o contrato e o cadastro no Bitrix24.</p>${tipoPedido}`;
  }
  if (ehAditivo()) {
    return `<h2 class="titulo">Cliente</h2><p class="sub">Aditivo de contrato.</p>${tipoPedido}${tipoCliente}${c.tipo ? etapaClienteAditivo() : ''}`;
  }
  let corpo = '';
  if (c.tipo === 'PF') {
    corpo = `<h3>Dados do cliente</h3>
    ${avisos.cliente || ''}
    <div class="linha">${campo({ path: 'cliente.pf.nome', label: 'Nome completo' })}${campo({ path: 'cliente.pf.cpf', label: 'CPF', tipo: 'cpf', extra: 'data-busca="PF"' })}</div>
    <div class="linha">${campo({ path: 'cliente.pf.nascimento', label: 'Data de nascimento', tipo: 'birth' })}${campo({ path: 'cliente.pf.celular', label: 'Celular', tipo: 'phone' })}${campo({ path: 'cliente.pf.email', label: 'E-mail', tipo: 'email' })}</div>
    <h3>Endereço de cobrança</h3>${endereco('cliente.pf.endereco')}
    ${contatosHtml()}
    <h3>Documentos</h3>${arquivos('arquivos.documentos', 'Cópia do RG ou CNH')}`;
  } else if (c.tipo === 'PJ') {
    const j = c.pj;
    corpo = `<h3>Dados da empresa</h3>
    ${avisos.cnpj || ''}${avisos.cliente || ''}
    <div class="linha">${campo({ path: 'cliente.pj.cnpj', label: 'CNPJ', tipo: 'cnpj', ajuda: 'Ao sair do campo, buscamos os dados na Receita (BrasilAPI).', extra: 'data-busca="PJ"' })}${campo({ path: 'cliente.pj.razaoSocial', label: 'Razão social' })}</div>
    <div class="linha">${campo({ path: 'cliente.pj.nomeFantasia', label: 'Nome fantasia' })}${campo({ path: 'cliente.pj.dataFundacao', label: 'Data de fundação', tipo: 'date' })}</div>
    ${opcoes({ path: 'cliente.pj.indicadorIE', label: 'Indicador de Inscrição Estadual', itens: ['Contribuinte', 'Contribuinte Isento', 'Não Contribuinte'] })}
    <div class="linha">
      ${j.indicadorIE === 'Contribuinte' ? campo({ path: 'cliente.pj.inscricaoEstadual', label: 'Inscrição estadual' }) : ''}
      ${campo({ path: 'cliente.pj.inscricaoMunicipal', label: 'Inscrição municipal', opcional: true })}
    </div>
    <div class="linha">
      ${opcoes({ path: 'cliente.pj.simples', label: 'Optante do Simples Nacional?', itens: ['Sim', 'Não'], rerender: false })}
      ${opcoes({ path: 'cliente.pj.retencaoISS', label: 'Realiza retenção de ISS?', itens: ['Sim', 'Não'], rerender: false })}
    </div>
    <h3>Sócios que assinam <span class="acao">${botaoCopiar('add-socio', '+ Adicionar sócio')}</span></h3>
    ${erroDe('cliente.pj.socios') ? aviso('erro', esc(erroDe('cliente.pj.socios'))) : ''}
    ${j.socios.map((s, i) => `<div class="bloco"><h4>${i === 0 ? 'Sócio principal' : `Sócio ${i + 1}`}${i > 0 ? `<button type="button" class="mini perigo" data-acao="rem-socio:${i}">Remover</button>` : ''}</h4>
      <div class="linha">${campo({ path: `cliente.pj.socios.${i}.nome`, label: 'Nome completo' })}${campo({ path: `cliente.pj.socios.${i}.cpf`, label: 'CPF', tipo: 'cpf' })}</div>
      <div class="linha">${campo({ path: `cliente.pj.socios.${i}.nascimento`, label: 'Data de nascimento', tipo: 'birth' })}${campo({ path: `cliente.pj.socios.${i}.celular`, label: 'Celular', tipo: 'phone' })}${campo({ path: `cliente.pj.socios.${i}.email`, label: 'E-mail', tipo: 'email' })}</div>
    </div>`).join('')}
    <h3>Endereço de cobrança</h3>${endereco('cliente.pj.endereco')}
    ${contatosHtml()}
    <h3>Documentos</h3>${arquivos('arquivos.documentos', 'Última alteração contratual + CNH/CPF dos sócios')}`;
  }
  return `<h2 class="titulo">Cliente</h2>
  <p class="sub">Dados para o contrato e o cadastro no Bitrix24.</p>
  ${tipoPedido}${tipoCliente}
  ${corpo}`;
}

function etapaProdutos() {
  const p = state.pedido;
  const algum = p.sel.vox || p.sel.phone || p.sel.msn;
  const fids = catalogo.regras.fidelidades.map((f) => ({ valor: String(f), texto: `${f} meses` }));
  if (p.sel.vox && !p.sel.phone && !p.sel.msn) fids.push({ valor: 'sem', texto: 'Sem fidelidade (somente planos Pré)' });
  const caixa = (k, texto, desabilitado = false) => `<label><input type="checkbox" data-sel="${k}" ${p.sel[k] ? 'checked' : ''} ${desabilitado ? 'disabled' : ''}> ${texto}</label>`;
  const semMsn = !planosMsnAtivos().length;
  return `<h2 class="titulo">Produtos</h2>
  <p class="sub">Marque tudo o que o cliente vai contratar. Só aparecem as etapas dos produtos escolhidos.</p>
  <fieldset class="grupo${erroDe('produtos') ? ' erro' : ''}"><legend>Quais produtos o cliente deseja?</legend>
    <div class="opcoes">${caixa('vox', 'Linhas (Neo Vox)')}${caixa('phone', 'Ramais (Neo Phone)')}${caixa('msn', 'MSN Talk', semMsn)}</div>
    ${erroDe('produtos') ? `<span class="msg-erro" role="alert">${esc(erroDe('produtos'))}</span>` : ''}
  </fieldset>
  ${semMsn ? '<p class="ajuda">MSN Talk: os planos ainda não têm preço no catálogo. O administrativo precisa preencher no painel.</p>' : ''}
  ${algum ? opcoes({ path: 'fidelidade', label: 'Fidelidade do contrato', itens: fids }) : ''}
  ${p.produtos === 'ambos' ? aviso('info', 'A fidelidade vale para o contrato inteiro. Exceção: se as linhas forem do plano <b>Pré</b>, elas ficam sem fidelidade e a fidelidade vale só para os ramais.') : ''}`;
}

function etapaVox() {
  const p = state.pedido;
  const v = p.vox;
  const semFid = p.fidelidade === 'sem';
  const tipos = tiposVoxDisponiveis(catalogo, { origemTipo: p.origem.tipo }).filter((t) => !semFid || t.categoria === 'pre');
  const tipo = tipos.find((t) => t.id === v.tipoId);
  const fidelidade = semFid ? null : Number(p.fidelidade);
  const res = tipo ? resolverPlanoVox(catalogo, { ...v, fidelidade }) : null;
  const pres = catalogo.planosVox.filter((x) => x.tipo === v.tipoId && x.ativo);
  const calc = calcularPedido(catalogo, pedidoParaEnvio()).vox;
  let detalhes = '';
  if (res?.plano && calc) {
    const t = calc.tarifas;
    detalhes = aviso('ok', `Plano: <b>${esc(calc.plano)}</b> — ${brl(calc.precoUnit)} por linha${calc.descontoPercent ? ` (cheio ${brl(calc.precoCheio)}, ${calc.descontoPercent}% de desconto)` : ''}.`);
    if (t) {
      const linhas = calc.categoria === 'pre'
        ? [['Local', t.local], ['Longa distância (LDN)', t.ldn], ['Móvel (VC1, VC2, VC3)', t.vc]]
        : [['Fixo local', t.fixoLocal], ['Fixo longa distância (LDN)', t.fixoLDN], ['Móvel local', t.movelLocal], ['Móvel longa distância', t.movelLDN]];
      detalhes += `<table class="tab"><thead><tr><th>Tarifa por minuto (consulta)</th><th class="num">Valor</th></tr></thead><tbody>${linhas.map(([k, x]) => `<tr><td>${k}</td><td class="num">R$ ${Number(x).toLocaleString('pt-BR', { minimumFractionDigits: 3 })}</td></tr>`).join('')}</tbody></table>`;
    }
  } else if (res?.erro && v.linhas) {
    detalhes = aviso('alerta', esc(res.erro));
  }
  const ldi = `<details><summary>Tarifas internacionais (LDI) — consulta</summary><div class="rolavel"><table class="tab"><thead><tr><th>Região</th><th>Países</th><th>Fixo</th><th>Móvel</th></tr></thead><tbody>
    ${(catalogo.ldi || []).map((l) => `<tr><td>${esc(l.grupo)}</td><td>${esc(l.regioes)}</td><td>${esc(l.fixo)}</td><td>${esc(l.movel)}</td></tr>`).join('')}</tbody></table></div></details>`;
  return `<h2 class="titulo">Neo Vox (linhas)</h2>
  <p class="sub">${semFid ? 'Sem fidelidade: só planos Pré.' : `Fidelidade: ${p.fidelidade} meses.`} Escolha o tipo e a quantidade de linhas: o plano certo é escolhido sozinho.</p>
  ${opcoes({ path: 'vox.tipoId', label: 'Tipo de plano', itens: tipos.map((t) => ({ valor: t.id, texto: t.nome })) })}
  ${erroDe('vox') ? aviso('erro', esc(erroDe('vox'))) : ''}
  ${tipo?.categoria === 'pre' ? selecao({ path: 'vox.planoPreId', label: 'Plano Pré (recarga mensal por linha)', itens: pres.map((x) => ({ valor: x.id, texto: `${x.nome} — ${brl(x.precoCheio)}` })), rerender: true }) : ''}
  <div class="linha">
    ${campo({ path: 'vox.linhas', label: 'Quantidade de linhas / SIP Trunk', tipo: 'int', extra: 'data-rerender-blur="1"' })}
    ${campo({ path: 'vox.ddd', label: 'DDD do cliente (CN)', tipo: 'ddd', ajuda: 'Define o CFOP da nota fiscal.' })}
  </div>
  ${detalhes}
  ${aviso('info', 'Cada linha (tronco) tem direito a 1 número (DID/DDR). Para mais números, contrate números adicionais.')}
  ${opcoes({ path: 'vox.adicionais.quer', label: 'Deseja números adicionais?', itens: [{ valor: 'true', texto: 'Sim' }, { valor: 'false', texto: 'Não' }], tipoValor: 'bool' })}
  ${v.adicionais.quer ? campo({ path: 'vox.adicionais.quantidade', label: 'Quantos números adicionais?', tipo: 'int' }) : ''}
  ${ldi}`;
}

function etapaPortabilidade() {
  const p = state.pedido;
  const ops = [...catalogo.regras.operadoras, 'Outra'].map((x) => ({ valor: x, texto: x }));
  const ufs = UFS.map((u) => ({ valor: u, texto: u }));
  const calc = calcularPedido(catalogo, pedidoParaEnvio());
  const blocos = p.portabilidades.map((b, i) => {
    const pre = `portabilidades.${i}`;
    const qtd = contarNumerosPortabilidade(b);
    const t = b.titular;
    let numeros;
    if (b.modo === 'faixa') {
      numeros = `<div class="linha">${campo({ path: `${pre}.faixa.inicio`, label: 'Primeiro número da sequência', tipo: 'phonePort' })}${campo({ path: `${pre}.faixa.fim`, label: 'Último número da sequência', tipo: 'phonePort' })}</div>`;
    } else {
      numeros = b.numeros.map((_, j) => `<div class="linha">${campo({ path: `${pre}.numeros.${j}`, label: `Número ${j + 1}`, tipo: 'phonePort', ajuda: 'Fixo (8 dígitos) ou celular (9 dígitos), com DDD.' })}
        ${b.numeros.length > 1 ? `<div class="campo"><label>&nbsp;</label><button type="button" class="mini perigo" data-acao="rem-numero:${i}:${j}">Remover número</button></div>` : ''}</div>`).join('')
        + `<p>${botaoCopiar(`add-numero:${i}`, '+ número')}</p>${erroDe(`${pre}.numeros`) ? aviso('erro', esc(erroDe(`${pre}.numeros`))) : ''}`;
    }
    let titular = '';
    if (!t.mesmoCliente) {
      titular = opcoes({ path: `${pre}.titular.tipo`, label: 'O titular atual é Pessoa Física ou Jurídica?', itens: [{ valor: 'PF', texto: 'Pessoa Física (CPF)' }, { valor: 'PJ', texto: 'Pessoa Jurídica (CNPJ)' }] });
      if (t.tipo === 'PF') titular += `<div class="linha">${campo({ path: `${pre}.titular.pf.nome`, label: 'Nome completo do titular' })}${campo({ path: `${pre}.titular.pf.cpf`, label: 'CPF do titular', tipo: 'cpf' })}</div>
        <div class="linha">${campo({ path: `${pre}.titular.pf.celular`, label: 'Celular do titular', tipo: 'phone' })}${campo({ path: `${pre}.titular.pf.email`, label: 'E-mail do titular', tipo: 'email' })}</div>`;
      if (t.tipo === 'PJ') titular += `<div class="linha">${campo({ path: `${pre}.titular.pj.cnpj`, label: 'CNPJ da empresa titular', tipo: 'cnpj' })}${campo({ path: `${pre}.titular.pj.razaoSocial`, label: 'Razão social' })}${campo({ path: `${pre}.titular.pj.dataFundacao`, label: 'Data de fundação', tipo: 'date' })}</div>
        ${opcoes({ path: `${pre}.titular.pj.indicadorIE`, label: 'Indicador de Inscrição Estadual', itens: ['Contribuinte', 'Contribuinte Isento', 'Não Contribuinte'] })}
        <div class="linha">${t.pj.indicadorIE === 'Contribuinte' ? campo({ path: `${pre}.titular.pj.inscricaoEstadual`, label: 'Inscrição estadual' }) : ''}${campo({ path: `${pre}.titular.pj.inscricaoMunicipal`, label: 'Inscrição municipal', opcional: true })}</div>`;
    }
    return `<div class="bloco">
      <h4>Portabilidade ${i + 1} · ${qtd} número(s) <button type="button" class="mini perigo" data-acao="rem-port:${i}">Remover bloco</button></h4>
      <div class="linha">${campo({ path: `${pre}.cidade`, label: 'Cidade de origem das linhas' })}${selecao({ path: `${pre}.uf`, label: 'UF', itens: ufs })}</div>
      <div class="linha">${selecao({ path: `${pre}.operadora`, label: 'Operadora de origem', itens: ops, rerender: true })}${b.operadora === 'Outra' ? campo({ path: `${pre}.operadoraOutra`, label: 'Qual operadora?' }) : ''}</div>
      ${opcoes({ path: `${pre}.modo`, label: 'Como informar os números?', itens: [{ valor: 'lista', texto: 'Um por um' }, { valor: 'faixa', texto: 'Faixa em sequência (primeiro e último)' }] })}
      ${numeros}
      <h3>Titular atual das linhas</h3>
      ${opcoes({ path: `${pre}.titular.mesmoCliente`, label: 'Os dados do titular da última fatura são os mesmos do cliente?', itens: [{ valor: 'true', texto: 'Sim' }, { valor: 'false', texto: 'Não' }], tipoValor: 'bool' })}
      ${titular}
      ${arquivos(`${pre}.fatura`, 'Cópia da última fatura (legível, em nome do titular atual)')}
      <h3>Contato técnico da portabilidade ${botaoCopiar(`copiar-tecnico:${i}`, 'Mesmo que o responsável técnico')}</h3>
      ${pessoa(`${pre}.tecnico`)}
    </div>`;
  }).join('');
  return `<h2 class="titulo">Portabilidade</h2>
  ${aviso('info', `<b>Atenção</b><ol>
    <li>A portabilidade só pode ser feita com os mesmos dados do titular atual da fatura.</li>
    <li>Troca de titularidade só depois da portabilidade (aí precisamos dos dados do titular atual e do novo).</li>
    <li>É obrigatório enviar a última fatura, legível, em nome do titular atual.</li>
    <li>Informe corretamente os dados do titular e os números.</li>
    <li>Apenas números fixos podem ser portados.</li></ol>`)}
  ${opcoes({ path: 'querPortabilidade', label: 'Deseja fazer portabilidade de algum número?', itens: [{ valor: 'true', texto: 'Sim' }, { valor: 'false', texto: 'Não' }], tipoValor: 'bool' })}
  ${p.querPortabilidade ? `${aviso('info', 'Portabilidade no mesmo estado do endereço de instalação entra no card do Neo Vox. Portabilidade de outro estado vira um card separado no Bitrix24 (um por estado).')}${blocos}
    <p>${botaoCopiar('add-port', '+ Adicionar portabilidade')}</p>
    ${erroDe('portabilidade') ? aviso('erro', esc(erroDe('portabilidade'))) : calc.portabilidade ? aviso('ok', `Total: ${calc.portabilidade.numeros} número(s) a portar de ${calc.vox?.totalNumeros ?? 0} contratados (linhas + adicionais).`) : ''}` : ''}`;
}

function etapaPhone() {
  const p = state.pedido;
  const calc = calcularPedido(catalogo, pedidoParaEnvio()).phone;
  const fid = Number(p.fidelidade);
  const linhasLic = catalogo.licencasPhone.filter((l) => l.ativo).map((l) => {
    const cheio = l.precos[String(fid)];
    const item = calc?.itens.find((i) => i.id === l.id);
    return `<div class="linha">${campo({ path: `phone.licencas.${l.id}`, label: `${l.nome} — ${brl(item?.precoUnit ?? 0)} por ramal (cheio ${brl(cheio)})`, tipo: 'int', opcional: true })}</div>`;
  }).join('');
  const gravs = catalogo.gravacao.filter((g) => g.ativo).map((g) => ({ valor: g.id, texto: g.preco ? `${g.nome} = ${brl(g.preco)} por pacote` : g.nome }));
  const grav = catalogo.gravacao.find((g) => g.id === p.phone.gravacao.id);
  const gcObrig = calc?.grupoCallCenterObrigatorio;
  return `<h2 class="titulo">Neo Phone (ramais)</h2>
  <p class="sub">Fidelidade: ${fid} meses. Preços já com ${catalogo.regras.descontoPercent}% de desconto.</p>
  ${aviso('alerta', `O mínimo é de <b>${catalogo.regras.minRamais} ramais</b> por contrato.`)}
  ${erroDe('phone') ? aviso('erro', esc(erroDe('phone'))) : ''}
  ${linhasLic}
  ${calc ? aviso('ok', `Total: ${calc.totalRamais} ramal(is) · ${brl(calc.totalLicencas)} por mês em licenças.`) : ''}
  <h3>Gravação de chamadas adicional</h3>
  <p class="ajuda">Basic e Standard já incluem 90 dias. Pacotes extras: até ${calc?.licencasComGravacao ?? 0} (soma das licenças Basic + Standard).</p>
  ${opcoes({ path: 'phone.gravacao.id', label: 'Pacote de gravação', itens: gravs })}
  ${grav?.preco ? campo({ path: 'phone.gravacao.pacotes', label: 'Quantos pacotes?', tipo: 'int' }) : ''}
  ${erroDe('gravacao') ? aviso('erro', esc(erroDe('gravacao'))) : ''}
  <h3>Adicionais</h3>
  <div class="opcoes">
    <label><input type="checkbox" data-path="phone.discador" ${p.phone.discador ? 'checked' : ''}> Discador automático mensal — ${brl(catalogo.discador.preco)}</label>
    <label><input type="checkbox" data-path="phone.grupoCallCenter" ${p.phone.grupoCallCenter || gcObrig ? 'checked' : ''} ${gcObrig ? 'disabled' : ''}> Módulo "Grupo Call Center" — ${brl(catalogo.grupoCallCenter.preco)}</label>
  </div>
  ${gcObrig ? aviso('info', `Com mais de ${catalogo.regras.limiteStandardSemGrupoCallCenter} licenças Standard, o Grupo Call Center é obrigatório e já foi incluído.`) : ''}`;
}

function etapaAparelhos() {
  const p = state.pedido;
  const fid = p.fidelidade === 'sem' ? null : Number(p.fidelidade);
  const tabela = (modalidade, titulo, preco, vazio) => {
    const disp = aparelhosDisponiveis(catalogo, fid, modalidade);
    if (!disp.length) return `<h3>${titulo}</h3>${aviso('info', vazio)}`;
    return `<h3>${titulo}</h3><div class="rolavel"><table class="tab"><thead><tr><th>Aparelho</th><th class="num">Valor</th><th>Quantidade</th></tr></thead><tbody>
      ${disp.map((a) => `<tr><td>${esc(a.nome)}<br><span class="ajuda">${esc(a.categoria || '')}</span></td><td class="num">${preco(a)}</td>
        <td style="max-width:120px">${campo({ path: `aparelhos.${modalidade}.${a.id}`, label: '', tipo: 'int' })}</td></tr>`).join('')}</tbody></table></div>`;
  };
  const listas = p.aparelhos.quer ? [
    tabela('locacao', `Locação${fid ? ` (${fid} meses)` : ''}`, (a) => `${brl(a.precos[String(fid)])}/mês`, fid ? `Não há aparelho para locação em ${fid} meses.` : 'Locação precisa de fidelidade (12, 24 ou 36 meses).'),
    tabela('comodato', `Comodato${fid ? ` (${fid} meses)` : ''}`, () => 'Sem mensalidade', fid ? 'Não há aparelho liberado para comodato.' : 'Comodato precisa de fidelidade (12, 24 ou 36 meses).'),
    tabela('venda', 'Venda (pagamento único)', (a) => brl(a.precoVenda), 'Não há aparelho à venda no catálogo.'),
  ].join('') : '';
  return `<h2 class="titulo">Aparelhos</h2>
  <p class="sub">Telefones IP, conversores (ATA) e headsets para o Neo Phone: <b>locação</b> (mensalidade pelo prazo da fidelidade), <b>comodato</b> (sem mensalidade, devolvido no fim do contrato) ou <b>venda</b> (pagamento único na adesão). O frete é calculado na Conclusão, pelo CEP de instalação.</p>
  ${opcoes({ path: 'aparelhos.quer', label: 'O cliente vai comprar, locar ou receber aparelhos em comodato?', itens: [{ valor: 'true', texto: 'Sim' }, { valor: 'false', texto: 'Não' }], tipoValor: 'bool' })}
  ${erroDe('aparelhos') ? aviso('erro', esc(erroDe('aparelhos'))) : ''}
  ${listas}`;
}

function etapaMsn() {
  const cat = catalogo.msnTalk || { planos: [], adicionais: [] };
  const planos = planosMsnAtivos();
  const adic = cat.adicionais.filter((a) => a.ativo);
  return `<h2 class="titulo">MSN Talk</h2>
  <p class="sub">Plano mensal, adicionais e implantação (cobrança única de ${brl(cat.implantacao?.preco || 0)}).</p>
  ${erroDe('msn') ? aviso('erro', esc(erroDe('msn'))) : ''}
  ${opcoes({ path: 'msn.planoId', label: 'Plano MSN Talk', itens: planos.map((x) => ({ valor: x.id, texto: `${x.nome} — ${brl(x.preco)}/mês` })) })}
  ${adic.length ? `<h3>Adicionais (opcional)</h3>${adic.map((a) => `<div class="linha">${campo({ path: `msn.adicionais.${a.id}`, label: `${a.nome} — ${brl(a.preco)} cada`, tipo: 'int', opcional: true })}</div>`).join('')}` : ''}`;
}

function blocoFrete() {
  const p = state.pedido;
  const temItens = p.aparelhos?.quer && temItensAparelhos();
  if (!temAparelhos() || !temItens) return '';
  if (!catalogo.freteDisponivel) return `<h3>Frete dos aparelhos</h3>${aviso('info', 'A cotação automática de frete ainda não está configurada. O frete será calculado pelo administrativo.')}`;
  const opcoesFrete = state.opcoesFrete || [];
  return `<h3>Frete dos aparelhos</h3>
  <p class="ajuda">Cotação para o CEP do endereço de instalação.</p>
  <p><button type="button" class="mini" data-acao="calcular-frete">${opcoesFrete.length ? 'Calcular de novo' : 'Calcular frete'}</button></p>
  ${state.erroFrete ? aviso('erro', esc(state.erroFrete)) : ''}${erroDe('frete') ? aviso('erro', esc(erroDe('frete'))) : ''}
  ${opcoesFrete.length ? opcoes({ path: 'freteId', label: 'Escolha o frete', itens: opcoesFrete.map((o) => ({ valor: o.servicoId, texto: `${o.nome} — ${brl(o.valor)}${o.prazo ? ` (${o.prazo} dias úteis)` : ''}` })) }) : ''}`;
}

function etapaConclusao() {
  const p = state.pedido;
  const fonte = p.cliente.tipo === 'PF' ? 'cliente.pf.endereco' : 'cliente.pj.endereco';
  return `<h2 class="titulo">Conclusão do pedido</h2>
  ${ehAditivo() ? '' : `<div class="linha">${selecao({ path: 'conclusao.vencimento', label: 'Dia de vencimento da fatura', itens: catalogo.regras.vencimentos.map((d) => ({ valor: d, texto: `Dia ${d}` })) })}</div>`}
  ${opcoes({ path: 'conclusao.instalacao', label: 'Instalação do serviço (sem custo)', itens: [{ valor: 'remota', texto: 'Remota (todo o Brasil)' }, { valor: 'presencial', texto: 'Presencial (consultar disponibilidade)' }] })}
  ${campo({ path: 'conclusao.observacoes', label: 'Observações importantes do projeto', tipo: 'textarea' })}
  <h3>Endereço de instalação ${ehAditivo() ? '' : `<span class="acao">${botaoCopiar(`copiar-endereco:${fonte}`, 'Mesmo endereço de cobrança')}</span>`}</h3>
  ${endereco('conclusao.endereco')}
  ${blocoFrete()}`;
}

function etapaResumo() {
  if (state.resultado) {
    const r = state.resultado;
    return `<h2 class="titulo">Pedido enviado</h2>
    ${r.bitrixFalhou
      ? aviso('alerta', `Pedido <b>${esc(r.pedidoId)}</b> recebido e salvo. O Bitrix24 não respondeu agora; o administrativo vai concluir a gravação pelo painel. <b>Não precisa enviar de novo.</b>`)
      : aviso('ok', `Pedido <b>${esc(r.pedidoId)}</b> gravado no Bitrix24.`)}
    ${r.cards.length ? `<h3>Cards criados</h3>
    <ul class="cards-criados">${r.cards.map((c) => `<li>${c.url ? `<a href="${esc(c.url)}" target="_blank" rel="noopener">${esc(c.titulo)} (#${c.id})</a>` : `${esc(c.titulo)} (#${c.id})`}</li>`).join('')}</ul>` : ''}
    <p class="ajuda">${r.email?.enviado ? 'O resumo foi enviado para o seu e-mail cadastrado.' : 'O resumo por e-mail não pôde ser enviado agora. O pedido está salvo no painel do administrativo.'}</p>
    <p><button type="button" class="pri" data-acao="novo">Fazer outro pedido</button></p>`;
  }
  const pedido = pedidoParaEnvio();
  const calc = calcularPedido(catalogo, pedido);
  const secoes = montarResumo(pedido, calc);
  const anexos = [...state.pedido.arquivos.documentos, ...state.pedido.portabilidades.flatMap((b) => b.fatura)];
  return `<h2 class="titulo">Revise antes de enviar</h2>
  <p class="sub">Confira tudo. Para corrigir, use “Voltar” ou clique na etapa no topo.</p>
  ${state.erroEnvio ? aviso('erro', state.erroEnvio) : ''}
  <div class="resumo">${secoes.map((s) => `<section><h4>${esc(s.titulo)}</h4><dl>${s.linhas.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl></section>`).join('')}
  <section><h4>Anexos</h4><ul class="arquivos">${anexos.map((a) => `<li>${esc(a.nome)}</li>`).join('') || '<li>Nenhum</li>'}</ul></section></div>`;
}

// ------------------------------------------------------------------ pedido "limpo" para cálculo/envio
function pedidoParaEnvio() {
  const p = JSON.parse(JSON.stringify(state.pedido));
  p.fidelidade = p.fidelidade === 'sem' || p.fidelidade === '' ? null : Number(p.fidelidade);
  if (!['vox', 'ambos'].includes(p.produtos)) { delete p.vox; p.portabilidades = []; }
  if (!p.querPortabilidade) p.portabilidades = [];
  if (!['phone', 'ambos'].includes(p.produtos)) delete p.phone;
  if (!p.temMsn) delete p.msn;
  if (!['phone', 'ambos'].includes(p.produtos) || !p.aparelhos?.quer) { p.aparelhos = { quer: false, locacao: {}, comodato: {}, venda: {} }; p.frete = null; }
  else if (p.aparelhos.itens) { p.aparelhos.locacao = { ...p.aparelhos.itens, ...(p.aparelhos.locacao || {}) }; delete p.aparelhos.itens; }
  delete p.sel;
  delete p.freteId;
  if (p.vox) p.vox.linhas = onlyDigits(p.vox.linhas) ? Number(onlyDigits(p.vox.linhas)) : '';
  if (p.cliente.tipo === 'PF') delete p.cliente.pj; else if (p.cliente.tipo === 'PJ') delete p.cliente.pf;
  if (p.tipoPedido === 'aditivo') {
    // Aditivo: só a identificação do cliente e o responsável; o resto vem do cadastro no Bitrix24.
    delete p.cliente.contatos;
    p.arquivos = { documentos: [] };
    p.conclusao.vencimento = '';
  } else {
    delete p.cliente.responsavelAditivo;
  }
  (p.portabilidades || []).forEach((b) => {
    if (b.modo === 'faixa') b.numeros = []; else b.faixa = { inicio: '', fim: '' };
    if (b.operadora !== 'Outra') b.operadoraOutra = '';
  });
  delete p.querPortabilidade;
  return p;
}

// ------------------------------------------------------------------ render
function renderPassos() {
  const vis = etapasVisiveis();
  $('#passos').innerHTML = vis.map((e, i) => `<li class="${i === state.etapa ? 'atual' : i < state.etapa ? 'feito' : ''}">${i < state.etapa ? `<a href="#" data-ir="${i}" style="color:inherit;text-decoration:none">${i + 1}. ${esc(e.titulo)}</a>` : `${i + 1}. ${esc(e.titulo)}`}</li>`).join('');
}

function renderPainel() {
  if (!catalogo) return;
  const c = calcularPedido(catalogo, pedidoParaEnvio());
  const linhas = [];
  const o = state.pedido.origem;
  if (c.vox) linhas.push(['Neo Vox / mês', brl(c.vox.mensal)]);
  if (c.phone) linhas.push(['Neo Phone / mês', brl(c.phone.mensal)]);
  if (c.portabilidade) linhas.push([`Portabilidade (${c.portabilidade.numeros})`, brl(c.portabilidade.total)]);
  if (c.aparelhos?.mensal) linhas.push(['Locação de aparelhos / mês', brl(c.aparelhos.mensal)]);
  if (c.aparelhos?.venda) linhas.push(['Venda de aparelhos', brl(c.aparelhos.venda)]);
  if (c.msn) linhas.push(['MSN Talk / mês', brl(c.msn.mensal)]);
  const ativacao = (c.vox?.ativacao || 0) + (c.phone?.ativacao || 0);
  if (ativacao) linhas.push(['Ativação', brl(ativacao)]);
  // Frete sempre visível quando há aparelho: o valor depois de cotado, ou "a calcular".
  if (c.aparelhos?.quantidade) linhas.push(['Frete dos aparelhos', c.frete?.valor != null ? brl(c.frete.valor) : 'a calcular']);
  if (c.msn?.implantacao) linhas.push(['Implantação MSN Talk', brl(c.msn.implantacao)]);
  $('#painel').innerHTML = `${o.tipo ? `<p class="quem"><span>${CLASSIFICACAO[o.tipo]}</span>${esc(o.nome)}</p>` : ''}<h2>Valores do pedido</h2>${linhas.length ? `<dl>${linhas.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join('')}
    <dt class="total">Valor mensal</dt><dd class="total">${brl(c.mensal)}</dd>
    <dt>Adesão (única)</dt><dd>${brl(c.adesao)}</dd>
    <dt class="total">Total do contrato${c.meses ? ` (${c.meses} meses)` : ''}</dt><dd class="total">${brl(c.totalContrato)}</dd></dl>` : '<p class="vazio">Os valores aparecem aqui conforme você escolhe os produtos.</p>'}`;
}

function render({ foco } = {}) {
  const vis = etapasVisiveis();
  if (state.etapa >= vis.length) state.etapa = vis.length - 1;
  const etapa = vis[state.etapa];
  $('#etapa').innerHTML = etapa.render();
  renderPassos();
  renderPainel();
  $('#voltar').style.visibility = state.etapa === 0 || state.resultado ? 'hidden' : 'visible';
  const ultimo = etapa.id === 'resumo';
  $('#avancar').style.display = state.resultado ? 'none' : '';
  $('#avancar').textContent = ultimo ? (state.enviando ? 'Enviando…' : 'Confirmar e enviar') : 'Próximo';
  $('#avancar').disabled = state.enviando;
  if (foco) $(`[data-path="${foco}"]`)?.focus();
  salvarRascunho();
}

// ------------------------------------------------------------------ validação por etapa
function errosDaEtapa(etapa) {
  if (!etapa.prefixos.length) return {};
  const { erros } = validarPedido(catalogo, pedidoParaEnvio());
  const out = {};
  for (const e of erros) {
    if (etapa.prefixos.some((p) => e.campo === p || e.campo.startsWith(p + '.'))) out[e.campo] = out[e.campo] || e.mensagem;
  }
  const p = state.pedido;
  if (etapa.id === 'produtos' && p.produtos && !p.fidelidade) out.fidelidade = 'Escolha a fidelidade.';
  if (etapa.id === 'cliente' && !p.tipoPedido) out.tipoPedido = 'Informe se é contrato novo ou aditivo.';
  if (etapa.id === 'cliente' && p.tipoPedido === 'aditivo' && p.cliente.tipo) {
    const doc = onlyDigits(p.cliente.tipo === 'PF' ? p.cliente.pf.cpf : p.cliente.pj.cnpj);
    const b = state.clienteBitrix;
    if (b?.doc === doc && b.encontrado === false) out.clienteBitrix = 'Cliente não encontrado no Bitrix24 com esse documento. Confira o CPF/CNPJ ou faça como contrato novo.';
    else if (doc && b?.doc !== doc) out.clienteBitrix = 'Aguarde a busca do cliente no Bitrix24 (saia do campo do documento).';
  }
  if (etapa.id === 'vox' && p.vox.adicionais.quer == null) out['vox.adicionais.quer'] = 'Responda se deseja números adicionais.';
  if (etapa.id === 'aparelhos' && p.aparelhos.quer == null) out['aparelhos.quer'] = 'Responda se o cliente vai locar aparelhos.';
  if (etapa.id === 'port') {
    if (p.querPortabilidade == null) out.querPortabilidade = 'Responda se deseja portabilidade.';
    if (p.querPortabilidade && !p.portabilidades.length) out.portabilidade = 'Adicione ao menos um bloco de portabilidade.';
  }
  return out;
}

function avancar() {
  const vis = etapasVisiveis();
  const etapa = vis[state.etapa];
  if (etapa.id === 'origem' && !state.pedido.origem.tipo && isValidCpfCnpj(state.pedido.origem.documento)) return void identificar(); // mostra a classificação antes de seguir
  if (etapa.id === 'resumo') return enviar();
  state.erros = errosDaEtapa(etapa);
  if (Object.keys(state.erros).length) {
    render();
    const primeiro = $('.campo.erro input, .campo.erro select, .campo.erro textarea, .grupo.erro input, .aviso.erro');
    primeiro?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    if (primeiro?.focus) primeiro.focus({ preventScroll: true });
    return;
  }
  state.etapa++;
  render();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

async function enviar() {
  // Revalida tudo antes de enviar (todas as etapas).
  const todos = {};
  for (const e of etapasVisiveis()) Object.assign(todos, errosDaEtapa(e));
  if (Object.keys(todos).length) {
    state.erros = todos;
    const idx = etapasVisiveis().findIndex((e) => e.prefixos.some((p) => Object.keys(todos).some((k) => k === p || k.startsWith(p + '.'))));
    state.etapa = Math.max(0, idx);
    render();
    return;
  }
  state.enviando = true;
  state.erroEnvio = null;
  render();
  try {
    const res = await fetch('/formulario/api/pedidos', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ envioId: state.envioId, pedido: pedidoParaEnvio() }) });
    const data = await res.json().catch(() => ({}));
    if (res.status === 422 && data.erros) {
      state.erros = Object.fromEntries(data.erros.map((e) => [e.campo, e.mensagem]));
      state.erroEnvio = `O servidor encontrou problemas: ${data.erros.slice(0, 5).map((e) => esc(e.mensagem)).join(' · ')}`;
    } else if (!res.ok) {
      state.erroEnvio = esc(data.erro || 'Falha ao enviar. Tente de novo.');
    } else {
      state.resultado = data;
      limparRascunho();
    }
  } catch {
    state.erroEnvio = 'Sem conexão com o servidor. Seus dados continuam aqui; tente enviar de novo.';
  } finally {
    state.enviando = false;
    render();
  }
}

// ------------------------------------------------------------------ buscas externas
async function buscarCEP(prefix) {
  const cep = onlyDigits(get(state.pedido, `${prefix}.cep`));
  if (cep.length !== 8) return;
  try {
    const r = await fetch(`https://viacep.com.br/ws/${cep}/json/`);
    const d = await r.json();
    if (d.erro) { state.erros[`${prefix}.cep`] = 'CEP não encontrado.'; render(); return; }
    set(state.pedido, `${prefix}.logradouro`, d.logradouro || get(state.pedido, `${prefix}.logradouro`));
    set(state.pedido, `${prefix}.bairro`, d.bairro || get(state.pedido, `${prefix}.bairro`));
    set(state.pedido, `${prefix}.cidade`, d.localidade || '');
    set(state.pedido, `${prefix}.uf`, d.uf || '');
    delete state.erros[`${prefix}.cep`];
    render({ foco: `${prefix}.numero` });
  } catch { /* sem internet: segue manual */ }
}

const isoParaBr = (iso) => (iso && /^\d{4}-\d{2}-\d{2}/.test(iso) ? iso.slice(0, 10).split('-').reverse().join('/') : '');

async function buscarCNPJ() {
  const cnpj = onlyDigits(state.pedido.cliente.pj.cnpj);
  if (!isValidCNPJ(cnpj)) return;
  avisos.cnpj = aviso('info', 'Consultando o CNPJ na Receita…');
  render();
  try {
    const r = await fetch(`https://brasilapi.com.br/api/cnpj/v1/${cnpj}`);
    if (!r.ok) throw new Error(String(r.status));
    const d = await r.json();
    const j = state.pedido.cliente.pj;
    j.razaoSocial = d.razao_social || j.razaoSocial;
    j.nomeFantasia = d.nome_fantasia || j.nomeFantasia || d.razao_social || '';
    j.dataFundacao = isoParaBr(d.data_inicio_atividade) || j.dataFundacao;
    if (d.opcao_pelo_simples === true) j.simples = 'Sim';
    else if (d.opcao_pelo_simples === false) j.simples = 'Não';
    if (d.cep) {
      const e = j.endereco;
      e.cep = mask.cep(String(d.cep));
      e.logradouro = [d.descricao_tipo_de_logradouro, d.logradouro].filter(Boolean).join(' ');
      e.numero = d.numero || e.numero;
      e.complemento = d.complemento || e.complemento;
      e.bairro = d.bairro || e.bairro;
      e.cidade = d.municipio ? d.municipio.toLowerCase().replace(/(^|\s)\S/g, (s) => s.toUpperCase()) : e.cidade;
      e.uf = d.uf || e.uf;
    }
    avisos.cnpj = aviso('ok', `Dados da Receita preenchidos (${esc(d.descricao_situacao_cadastral || 'situação não informada')}). Confira e corrija se precisar.`);
  } catch {
    avisos.cnpj = aviso('alerta', 'Não foi possível consultar a Receita agora. Preencha os dados manualmente.');
  }
  render({ foco: 'cliente.pj.nomeFantasia' });
}

async function buscarNoBitrix(tipo) {
  const doc = onlyDigits(tipo === 'PJ' ? state.pedido.cliente.pj.cnpj : state.pedido.cliente.pf.cpf);
  if (tipo === 'PJ' ? !isValidCNPJ(doc) : !isValidCPF(doc)) return;
  try {
    const r = await fetch(`/formulario/api/cliente?tipo=${tipo}&doc=${doc}`);
    const d = await r.json();
    state.clienteBitrix = d.indisponivel ? null : { doc, encontrado: !!d.cadastro };
    delete state.erros.clienteBitrix;
    if (ehAditivo()) {
      avisos.cliente = d.indisponivel ? aviso('alerta', 'Não foi possível consultar o Bitrix24 agora. Tente de novo em instantes.')
        : d.cadastro ? aviso('ok', 'Cliente encontrado no Bitrix24. O aditivo será ligado a esse cadastro.') : '';
      if (!d.indisponivel && !d.cadastro) state.erros.clienteBitrix = 'Cliente não encontrado no Bitrix24 com esse documento. Confira o CPF/CNPJ ou faça como contrato novo.';
    } else {
      avisos.cliente = d.encontrado
        ? aviso('info', `Este cliente já está no Bitrix24${d.lead ? ' (lead encontrado: será convertido)' : ''}. O pedido será ligado ao cadastro existente.`)
        : '';
    }
    render();
  } catch { /* opcional */ }
}

// ------------------------------------------------------------------ ações
function copiarPessoa(destino, fonte) {
  for (const k of ['nome', 'celular', 'email']) set(state.pedido, `${destino}.${k}`, get(state.pedido, `${fonte}.${k}`) || '');
}

function acao(nome) {
  const p = state.pedido;
  const [cmd, a, b] = nome.split(':');
  if (cmd === 'copiar-contato') copiarPessoa(`cliente.contatos.${a}`, p.cliente.tipo === 'PF' ? 'cliente.pf' : 'cliente.pj.socios.0');
  if (cmd === 'add-socio') p.cliente.pj.socios.push({ nome: '', cpf: '', nascimento: '', celular: '', email: '' });
  if (cmd === 'rem-socio') p.cliente.pj.socios.splice(Number(a), 1);
  if (cmd === 'add-port') p.portabilidades.push(novoBlocoPortabilidade());
  if (cmd === 'rem-port') p.portabilidades.splice(Number(a), 1);
  if (cmd === 'add-numero') p.portabilidades[Number(a)].numeros.push('');
  if (cmd === 'rem-numero') p.portabilidades[Number(a)].numeros.splice(Number(b), 1);
  if (cmd === 'copiar-tecnico') copiarPessoa(`portabilidades.${a}.tecnico`, 'cliente.contatos.tecnico');
  if (cmd === 'copiar-endereco') set(p, 'conclusao.endereco', { ...get(p, a) });
  if (cmd === 'identificar') return void identificar();
  if (cmd === 'calcular-frete') return void calcularFrete();
  if (cmd === 'novo') {
    state.pedido = novoPedido(); state.etapa = 0; state.erros = {}; state.resultado = null; state.envioId = uid();
    Object.keys(avisos).forEach((k) => delete avisos[k]);
  }
  render();
}

// Pergunta ao servidor quem é o dono do CPF/CNPJ. Retorna true se identificou.
let identificacaoEmCurso = null;
function identificar({ silencioso = false } = {}) {
  const documento = state.pedido.origem.documento;
  if (identificacaoEmCurso?.documento === documento) return identificacaoEmCurso.promessa;
  const promessa = (async () => {
    let erro = isValidCpfCnpj(documento) ? null : 'Informe um CPF ou CNPJ válido.';
    let d = null;
    if (!erro) {
      state.identificando = true;
      delete state.erros['origem.documento'];
      if (!silencioso) render();
      try {
        const r = await fetch('/formulario/api/identificar', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ documento }) });
        d = await r.json().catch(() => ({}));
        if (!r.ok) erro = d.erro || 'Não foi possível identificar agora. Tente de novo.';
      } catch {
        erro = 'Sem conexão para identificar. Tente de novo.';
      }
      state.identificando = false;
    }
    identificacaoEmCurso = null;
    if (state.pedido.origem.documento !== documento) { if (!silencioso) render(); return false; } // mudou enquanto consultava
    if (erro) {
      state.erros['origem.documento'] = erro;
    } else {
      const cnpj = d.tipo === 'revenda' ? onlyDigits(documento) : '';
      state.pedido.origem = { documento, tipo: d.tipo, nome: d.nome, cnpj };
      state.contato = { email: d.email, celular: d.celular };
      catalogo.precosEspeciais = d.precosEspeciais.map((e) => ({ ...e, revendaCnpj: cnpj }));
      // Plano exclusivo de revenda não vale para vendedor.
      const v = state.pedido.vox;
      if (v.tipoId && !tiposVoxDisponiveis(catalogo, { origemTipo: d.tipo }).some((t) => t.id === v.tipoId)) v.tipoId = '';
    }
    if (!silencioso) render();
    return !erro;
  })();
  if (state.identificando) identificacaoEmCurso = { documento, promessa };
  return promessa;
}

function lerArquivos(input) {
  const path = input.dataset.arquivo;
  const files = [...input.files];
  const ruins = files.filter((f) => !['application/pdf', 'image/jpeg', 'image/png'].includes(f.type) || f.size > ARQ_MAX_BYTES);
  if (ruins.length) {
    state.erros[path] = `${ruins.map((f) => f.name).join(', ')}: envie PDF, JPG ou PNG de até 10 MB.`;
    render();
    return;
  }
  Promise.all(files.map((f) => new Promise((ok, erro) => {
    const r = new FileReader();
    r.onload = () => ok({ nome: f.name, tipo: f.type, tamanho: f.size, base64: String(r.result).split(',')[1] });
    r.onerror = erro;
    r.readAsDataURL(f);
  }))).then((lista) => {
    set(state.pedido, path, lista);
    delete state.erros[path];
    render();
  });
}

// ------------------------------------------------------------------ eventos
// Produtos marcados → "produtos" (linhas/ramais) + "temMsn".
function escolherProduto(k, marcado) {
  const p = state.pedido;
  p.sel = { ...p.sel, [k]: marcado };
  p.produtos = p.sel.vox && p.sel.phone ? 'ambos' : p.sel.vox ? 'vox' : p.sel.phone ? 'phone' : '';
  p.temMsn = !!p.sel.msn;
  if (p.fidelidade === 'sem' && !(p.sel.vox && !p.sel.phone && !p.sel.msn)) p.fidelidade = '';
  delete state.erros.produtos;
  limparFrete();
  render();
}

function limparFrete() {
  state.pedido.frete = null;
  state.pedido.freteId = '';
  state.opcoesFrete = null;
  state.erroFrete = null;
}

async function calcularFrete() {
  const p = state.pedido;
  state.erroFrete = null;
  const cep = onlyDigits(p.conclusao.endereco?.cep);
  if (cep.length !== 8) { state.erroFrete = 'Preencha o CEP do endereço de instalação antes de calcular o frete.'; return render(); }
  try {
    const r = await fetch('/formulario/api/frete', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cep, aparelhos: qtdsAparelhos() }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) state.erroFrete = d.erro || 'Não foi possível calcular o frete.';
    else { state.opcoesFrete = d.opcoes; p.frete = null; p.freteId = ''; }
  } catch {
    state.erroFrete = 'Sem conexão para calcular o frete. Tente de novo.';
  }
  render();
}

function bind() {
  const etapaEl = $('#etapa');
  etapaEl.addEventListener('input', (ev) => {
    const el = ev.target;
    if (!el.dataset.path || el.type === 'radio' || el.type === 'checkbox' || el.tagName === 'SELECT') return;
    const tipo = el.dataset.tipo;
    let v = el.value;
    if (TIPO_MASCARA[tipo]) v = TIPO_MASCARA[tipo](v);
    if (tipo === 'int') v = onlyDigits(v).slice(0, 5);
    if (tipo === 'ddd') v = onlyDigits(v).slice(0, 2);
    if (v !== el.value) el.value = v;
    set(state.pedido, el.dataset.path, v);
    if (el.dataset.path === 'origem.documento' && state.pedido.origem.tipo) { state.pedido.origem = origemVazia(v); $('#identificado')?.remove(); }
    if (/^aparelhos\.(locacao|comodato|venda|itens)\./.test(el.dataset.path) || el.dataset.path === 'conclusao.endereco.cep') limparFrete();
    renderPainel();
    salvarRascunho();
  });

  etapaEl.addEventListener('change', (ev) => {
    const el = ev.target;
    if (el.dataset.arquivo) return lerArquivos(el);
    if (el.dataset.sel) return escolherProduto(el.dataset.sel, el.checked);
    if (!el.dataset.path) return;
    let v = el.type === 'checkbox' ? el.checked : el.value;
    if (el.dataset.valorTipo === 'bool') v = v === 'true';
    set(state.pedido, el.dataset.path, v);
    delete state.erros[el.dataset.path];
    if (el.dataset.path === 'tipoPedido' || el.dataset.path === 'cliente.tipo') { delete avisos.cliente; state.clienteBitrix = null; delete state.erros.clienteBitrix; }
    if (el.dataset.path === 'freteId') state.pedido.frete = (state.opcoesFrete || []).find((o) => o.servicoId === el.value) || null;
    if (el.dataset.path === 'aparelhos.quer' || el.dataset.path === 'fidelidade') limparFrete();
    if (el.dataset.path === 'fidelidade' || el.dataset.path === 'vox.tipoId') state.pedido.vox.planoPreId = el.dataset.path === 'vox.tipoId' ? '' : state.pedido.vox.planoPreId;
    if (el.dataset.rerender || el.type === 'checkbox' || el.tagName === 'SELECT') render();
    else { renderPainel(); salvarRascunho(); }
  });

  etapaEl.addEventListener('focusout', (ev) => {
    const el = ev.target;
    const path = el.dataset?.path;
    if (!path || !el.dataset.tipo || el.type === 'radio') return;
    const msg = validateValue(el.dataset.tipo === 'int' || el.dataset.tipo === 'textarea' ? 'text' : el.dataset.tipo, el.value, { required: false });
    const atual = state.erros[path];
    if (msg) state.erros[path] = msg; else delete state.erros[path];
    if (el.dataset.cep && !msg) return void buscarCEP(el.dataset.cep);
    if (el.dataset.busca === 'ORIGEM' && !msg) { if (el.value && !state.pedido.origem.tipo) identificar(); return; }
    if (el.dataset.busca === 'PJ' && !msg) { buscarCNPJ(); buscarNoBitrix('PJ'); return; }
    if (el.dataset.busca === 'PF' && !msg) { buscarNoBitrix('PF'); return; }
    if (el.dataset.rerenderBlur) return render();
    if (msg !== atual) {
      const box = el.closest('.campo');
      box.classList.toggle('erro', !!msg);
      box.querySelector('.msg-erro')?.remove();
      box.querySelector('.ajuda')?.classList.toggle('oculto', !!msg);
      if (msg) box.insertAdjacentHTML('beforeend', `<span class="msg-erro" role="alert">${esc(msg)}</span>`);
    }
  });

  etapaEl.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-acao]');
    if (b) { ev.preventDefault(); acao(b.dataset.acao); }
  });

  $('#passos').addEventListener('click', (ev) => {
    const a = ev.target.closest('[data-ir]');
    if (!a) return;
    ev.preventDefault();
    state.etapa = Number(a.dataset.ir);
    state.erros = {};
    render();
  });

  $('#voltar').addEventListener('click', () => { state.etapa = Math.max(0, state.etapa - 1); state.erros = {}; render(); window.scrollTo({ top: 0 }); });
  $('#avancar').addEventListener('click', avancar);
  $('#form').addEventListener('submit', (ev) => ev.preventDefault());
  etapaEl.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && ev.target.dataset.busca === 'ORIGEM') { ev.preventDefault(); avancar(); } });
}

async function iniciar() {
  const res = await fetch('/formulario/api/catalogo');
  if (!res.ok) {
    $('#etapa').innerHTML = aviso('erro', 'Não foi possível carregar o formulário. Abra pelo link que você recebeu ou atualize a página.');
    return;
  }
  catalogo = await res.json();
  if (carregarRascunho() && !(isValidCpfCnpj(state.pedido.origem.documento) && await identificar({ silencioso: true }))) state.etapa = 0;
  bind();
  render();
}

iniciar();
