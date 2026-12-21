// Identifica quem preenche o formulário pelo CPF/CNPJ. Só roda no servidor: a lista de
// vendedores e revendas nunca vai para o navegador.
import { onlyDigits, isValidCpfCnpj } from './shared/validators.js';

const documentoDe = (pessoa) => onlyDigits(pessoa.documento || pessoa.cnpj);

// { tipo, pessoa } do cadastro ativo com esse documento, ou null.
export function identificar(catalogo, documento) {
  const doc = onlyDigits(documento);
  if (!isValidCpfCnpj(doc)) return null;
  for (const [tipo, lista] of [['revenda', catalogo.revendas], ['vendedor', catalogo.vendedores]]) {
    const pessoa = (lista || []).find((x) => x.ativo && documentoDe(x) === doc);
    if (pessoa) return { tipo, pessoa };
  }
  return null;
}

// Origem gravada no pedido: sempre a do cadastro, nunca a que o navegador mandou.
export function origemDoPedido({ tipo, pessoa }) {
  return {
    tipo, id: pessoa.id, nome: pessoa.nome, email: pessoa.email || '', celular: pessoa.celular || '',
    cnpj: tipo === 'revenda' ? documentoDe(pessoa) : '',
  };
}

function mascararEmail(email) {
  const [usuario, dominio] = String(email || '').split('@');
  return dominio ? `${usuario.slice(0, 2)}***@${dominio}` : '';
}
const mascararCelular = (celular) => (onlyDigits(celular).length >= 8 ? `•••• ${onlyDigits(celular).slice(-4)}` : '');

// O que o navegador recebe ao se identificar: o mínimo para a pessoa se reconhecer e o cálculo funcionar.
export function identificacaoPublica(catalogo, { tipo, pessoa }) {
  return {
    tipo, nome: pessoa.nome, email: mascararEmail(pessoa.email), celular: mascararCelular(pessoa.celular),
    precosEspeciais: tipo !== 'revenda' ? [] : (catalogo.precosEspeciais || [])
      .filter((e) => onlyDigits(e.revendaCnpj) === documentoDe(pessoa)).map(({ planoId, preco }) => ({ planoId, preco })),
  };
}

// Dois cadastros ativos com o mesmo documento deixariam a classificação ambígua.
export function documentoRepetido(catalogo) {
  const vistos = new Map();
  for (const x of [...catalogo.vendedores, ...catalogo.revendas]) {
    const doc = documentoDe(x);
    if (!x.ativo || !doc) continue;
    if (vistos.has(doc)) return [vistos.get(doc), x.nome];
    vistos.set(doc, x.nome);
  }
  return null;
}
