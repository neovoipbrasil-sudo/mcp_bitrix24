import { existsSync, readFileSync, writeFileSync, renameSync, mkdirSync, appendFileSync } from 'fs';
import path from 'path';
import { documentoRepetido } from './identificacao.js';

const DEFAULT_PATH = new URL('./catalogo-padrao.json', import.meta.url);

// Catálogo do formulário (planos, preços, vendedores, revendas, regras) num JSON no volume
// persistente. Na primeira execução copia o catálogo padrão. Cada gravação registra quem
// alterou e quando em <arquivo>.historico.jsonl, com o catálogo anterior completo.
export function createCatalogStore({ filePath, now = () => new Date() }) {
  const historyPath = filePath.replace(/\.json$/, '') + '.historico.jsonl';

  function ensureDir() {
    const dir = path.dirname(filePath);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  }

  function persist(data) {
    ensureDir();
    const tmp = filePath + '.tmp';
    writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf-8');
    renameSync(tmp, filePath);
  }

  function load() {
    if (!existsSync(filePath)) {
      const seeded = JSON.parse(readFileSync(DEFAULT_PATH, 'utf-8'));
      persist(seeded);
      return seeded;
    }
    return migrar(JSON.parse(readFileSync(filePath, 'utf-8')));
  }

  return {
    get: load,

    // Visão pública (qualquer um com o endereço recebe): sem a chave de acesso e sem dados de pessoas.
    getPublic() {
      const { vendedores, revendas, precosEspeciais, atualizadoPor, ...c } = load();
      return { ...c, regras: { ...c.regras, chaveAcesso: undefined } };
    },

    save(next, { usuario }) {
      const erro = validarCatalogo(next);
      if (erro) throw new Error(erro);
      const anterior = load();
      ensureDir();
      appendFileSync(historyPath, JSON.stringify({ quando: now().toISOString(), usuario, anterior }) + '\n', 'utf-8');
      persist({ ...next, versao: (Number(anterior.versao) || 0) + 1, atualizadoEm: now().toISOString(), atualizadoPor: usuario });
      return load();
    },

    history({ limit = 30 } = {}) {
      if (!existsSync(historyPath)) return [];
      return readFileSync(historyPath, 'utf-8').trim().split('\n').filter(Boolean)
        .map((l) => JSON.parse(l)).reverse().slice(0, limit)
        .map(({ quando, usuario, anterior }) => ({ quando, usuario, versao: anterior?.versao }));
    },
  };
}

// Catálogos gravados antes das mudanças de dezembro/2026 ganham os itens novos do catálogo padrão
// (aparelhos, frete, MSN Talk, ativação do Neo Phone) sem perder o que o administrador já editou.
export function migrar(c) {
  const versao = Number(c.esquema) || 1;
  if (versao >= 3) return c;
  const padrao = JSON.parse(readFileSync(DEFAULT_PATH, 'utf-8'));
  const m = versao >= 2 ? { ...c } : migrarPara2(c, padrao);
  // Esquema 3: aparelhos em comodato e venda. Completa os aparelhos existentes (sem sobrescrever o que o
  // admin editou) e acrescenta os modelos que só existem para venda.
  const existentes = new Map((m.aparelhos || []).map((a) => [a.id, a]));
  m.aparelhos = (m.aparelhos || []).map((a) => {
    const p = padrao.aparelhos.find((x) => x.id === a.id) || {};
    return { comodato: p.comodato ?? true, bitrixProdutoIdComodato: p.bitrixProdutoIdComodato ?? null, precoVenda: p.precoVenda ?? null, bitrixProdutoIdVenda: p.bitrixProdutoIdVenda ?? null, ...a };
  });
  for (const p of padrao.aparelhos) if (!existentes.has(p.id)) m.aparelhos.push(p);
  m.esquema = 3;
  return m;
}

function migrarPara2(c, padrao) {
  const m = { ...c, esquema: 2 };
  // Ativação por unidade em todos os planos Neo Vox (antes o Ilimitado não cobrava).
  m.ativacao = { pre: 25, pos: 25, ...(c.ativacao || {}), ilimitado: 25 };
  if (c.ativacaoPre != null && !c.ativacao) { m.ativacao.pre = Number(c.ativacaoPre); m.ativacao.pos = Number(c.ativacaoPre); }
  delete m.ativacaoPre;
  if (m.ativacaoPhone == null) m.ativacaoPhone = padrao.ativacaoPhone;
  // A instalação deixou de ser cobrada.
  m.regras = { ...c.regras, instalacao: { remota: 0, presencial: 0 } };
  for (const k of ['aparelhos', 'frete', 'msnTalk']) if (!m[k]) m[k] = padrao[k];
  m.produtosBitrix = { ...padrao.produtosBitrix, ...(c.produtosBitrix || {}) };
  return m;
}

const num = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;

export function validarCatalogo(c) {
  if (!c || typeof c !== 'object') return 'Catálogo inválido.';
  for (const k of ['regras', 'tiposVox', 'planosVox', 'licencasPhone', 'gravacao', 'vendedores', 'revendas']) {
    if (!c[k]) return `Catálogo sem a seção "${k}".`;
  }
  if (!num(c.regras.descontoPercent) || c.regras.descontoPercent > 100) return 'Desconto deve estar entre 0 e 100%.';
  const ids = new Set();
  for (const p of c.planosVox) {
    if (!p.id || !p.nome) return 'Todo plano precisa de código e nome.';
    if (ids.has(p.id)) return `Código de plano repetido: ${p.id}.`;
    ids.add(p.id);
    if (!num(p.precoCheio)) return `Preço inválido no plano ${p.nome}.`;
    if (!c.tiposVox.some((t) => t.id === p.tipo)) return `O plano ${p.nome} usa um tipo que não existe (${p.tipo}).`;
  }
  for (const l of c.licencasPhone) {
    for (const f of c.regras.fidelidades) if (!num(l.precos?.[String(f)])) return `Preço de ${f} meses inválido na ${l.nome}.`;
  }
  for (const v of [...c.vendedores, ...c.revendas]) {
    if (!v.id || !v.nome) return 'Todo vendedor/revenda precisa de código e nome.';
    if (!Number.isInteger(Number(v.bitrixUserId)) || Number(v.bitrixUserId) <= 0) return `ID do Bitrix inválido para ${v.nome}.`;
  }
  const repetido = documentoRepetido(c);
  if (repetido) return `${repetido[0]} e ${repetido[1]} estão com o mesmo CPF/CNPJ.`;
  return null;
}
