// Editor do catálogo do Bitrix24 com agente de IA.
//   npm run catalogo      →  http://localhost:3400
// No computador local escuta só em 127.0.0.1, sem login. Com CATALOGO_HOST=0.0.0.0 (Dockerfile.catalogo)
// exige CATALOGO_SENHA, porque quem acessa altera o catálogo do Bitrix24.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { loadEnv } from './lib/env.js';
import { criarLogin, mesmaOrigem, problemaDeConfiguracao } from './lib/auth.js';

loadEnv();
const cat = await import('./lib/catalogo.js');
const agente = await import('./lib/agente.js');

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.CATALOGO_PORT || 3400);
const HOST = process.env.CATALOGO_HOST || '127.0.0.1';
const SENHA = process.env.CATALOGO_SENHA;
const problema = problemaDeConfiguracao({ host: HOST, senha: SENHA });
if (problema) {
  console.error(problema);
  process.exit(1);
}
cat.carregarHistorico();

const app = express();
if (HOST !== '127.0.0.1') app.set('trust proxy', 1); // atrás do proxy do Easypanel: IP real e HTTPS corretos
app.get('/saude', (req, res) => res.json({ ok: true }));
app.use(mesmaOrigem);
if (SENHA) app.use(criarLogin({ senha: SENHA }));
app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(here, 'public')));

const rota = fn => async (req, res) => {
  try {
    res.json(await fn(req));
  } catch (err) {
    res.status(400).json({ erro: err.message });
  }
};

// Logo depois de iniciar o catálogo ainda não está na memória: espera a leitura (uma só, mesmo com vários pedidos).
let leitura = null;
const garantirCatalogo = async () => {
  if (cat.resumo().lidoEm) return;
  leitura ??= cat.recarregar().finally(() => { leitura = null; });
  await leitura;
};

app.get('/api/sessao', (req, res) => res.json({ login: Boolean(SENHA) }));
app.get('/api/catalogo', rota(async req => {
  if (req.query.recarregar) return cat.recarregar();
  await garantirCatalogo();
  return cat.resumo();
}));
app.get('/api/propostas', rota(async () => cat.listarPropostas()));
app.post('/api/propostas', rota(async req => {
  await garantirCatalogo();
  return cat.criarProposta({ ...req.body, origem: 'manual' });
}));
app.post('/api/propostas/planilha-precos', rota(async req => {
  await garantirCatalogo();
  return cat.propostaPlanilhaPrecos(req.body?.csv);
}));

app.post('/api/propostas/:id/aplicar', rota(async req => {
  const p = await cat.aplicarProposta(req.params.id);
  if (req.body?.conversaId) {
    const erros = p.resultados.filter(r => !r.ok).map(r => `${r.titulo}: ${r.erro}`);
    agente.registrarEvento(req.body.conversaId, `Proposta ${p.id} (${p.resumo}) foi APLICADA: ${p.resultados.filter(r => r.ok).length} ok${erros.length ? `, ${erros.length} com erro — ${erros.join('; ')}` : ''}.`);
  }
  return { proposta: p, catalogo: cat.resumo() };
}));
app.post('/api/propostas/:id/descartar', rota(async req => {
  const p = cat.descartarProposta(req.params.id);
  if (req.body?.conversaId) agente.registrarEvento(req.body.conversaId, `Proposta ${p.id} (${p.resumo}) foi DESCARTADA pela pessoa.`);
  return p;
}));
app.post('/api/propostas/:id/desfazer', rota(async req => {
  await garantirCatalogo();
  return cat.propostaDesfazer(req.params.id);
}));

app.post('/api/chat', rota(async req => {
  const { conversaId, texto } = req.body ?? {};
  if (!conversaId || !String(texto ?? '').trim()) throw new Error('mensagem vazia');
  await garantirCatalogo();
  const r = await agente.conversar(String(conversaId), String(texto));
  return { ...r, propostas: r.propostas.map(id => cat.getProposta(id)) };
}));
app.post('/api/chat/limpar', rota(async req => { agente.limparConversa(String(req.body?.conversaId)); return { ok: true }; }));

const URL_EDITOR = `http://localhost:${PORT}`;
// --abrir: abre o navegador quando o editor estiver pronto (usado pelo "Abrir editor.cmd").
const abrirNavegador = () => {
  if (process.argv.includes('--abrir') && process.platform === 'win32') spawn('cmd', ['/c', 'start', '', URL_EDITOR], { stdio: 'ignore' });
};

// O Express 5 chama este callback também quando a porta não pôde ser aberta.
app.listen(PORT, HOST, async err => {
  if (err?.code === 'EADDRINUSE') {
    const pagina = await fetch(URL_EDITOR, { signal: AbortSignal.timeout(5000) }).then(r => r.text()).catch(() => '');
    if (pagina.includes('<title>Catálogo Bitrix24</title>')) {
      console.log(`O editor já está aberto em ${URL_EDITOR}`);
      abrirNavegador();
      return;
    }
    console.error(`A porta ${PORT} está em uso por outro programa. Feche-o ou defina CATALOGO_PORT no .env com outro número.`);
    process.exitCode = 1;
    return;
  }
  if (err) throw err;
  console.log(`Editor do catálogo em ${URL_EDITOR}`);
  if (!process.env.ANTHROPIC_API_KEY) console.log('Aviso: ANTHROPIC_API_KEY vazio no .env — o chat com IA não vai funcionar.');
  abrirNavegador();
});
