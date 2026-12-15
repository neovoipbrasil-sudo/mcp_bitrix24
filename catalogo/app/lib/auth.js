// Login por senha única (CATALOGO_SENHA), usado quando o editor roda fora do computador local.
import crypto from 'node:crypto';
import express from 'express';

const COOKIE = 'cat_sessao';
const SESSAO_MS = 12 * 60 * 60 * 1000;
const MAX_FALHAS = 10;
const JANELA_FALHAS_MS = 15 * 60 * 1000;
export const SENHA_MINIMA = 12;

const ehLocal = host => ['127.0.0.1', 'localhost', '::1'].includes(host);

/** Motivo para não iniciar, ou null. Fora de localhost a senha é obrigatória. */
export function problemaDeConfiguracao({ host, senha }) {
  if (!senha) return ehLocal(host) ? null : 'CATALOGO_SENHA não definida. Fora do computador local o editor só liga com senha.';
  if (senha.length < SENHA_MINIMA) return `CATALOGO_SENHA precisa ter pelo menos ${SENHA_MINIMA} caracteres.`;
  return null;
}

/** Recusa POST vindo de outro site (o navegador sempre manda Origin nesses casos). */
export function mesmaOrigem(req, res, next) {
  const origem = req.get('origin');
  if (!origem || ['GET', 'HEAD'].includes(req.method)) return next();
  let host = null;
  try { host = new URL(origem).host; } catch { /* "null" ou inválida */ }
  if (host === req.get('host')) return next();
  res.status(403).json({ erro: 'Origem não permitida' });
}

const resumoSha = s => crypto.createHash('sha256').update(String(s ?? '')).digest();

function lerCookie(req) {
  for (const parte of String(req.get('cookie') ?? '').split(';')) {
    const [nome, valor] = parte.trim().split('=');
    if (nome === COOKIE) return valor;
  }
  return null;
}

const pagina = erro => `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Entrar · Catálogo Bitrix24</title><style>
:root{color-scheme:light dark;font:15px system-ui,"Segoe UI",sans-serif}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:light-dark(#f6f7f9,#111418);color:light-dark(#1d2330,#e6e9ef)}
form{width:min(340px,90vw);display:grid;gap:12px;padding:24px;border-radius:8px;border:1px solid light-dark(#dde1e7,#2f3540);background:light-dark(#fff,#191d23)}
h1{font-size:17px;margin:0}label{display:grid;gap:4px}
input,button{font:inherit;padding:8px 10px;border-radius:6px;border:1px solid light-dark(#dde1e7,#2f3540)}
button{background:#2f6fde;color:#fff;border-color:#2f6fde;cursor:pointer}p{margin:0;color:light-dark(#c23a3a,#ef6b6b)}
</style></head><body><form method="post" action="/entrar"><h1>Catálogo de produtos e serviços</h1>
${erro ? `<p role="alert">${erro}</p>` : ''}<label>Senha<input type="password" name="senha" autocomplete="current-password" required autofocus></label>
<button>Entrar</button></form></body></html>`;

/** Middleware que barra tudo até a pessoa entrar. Sessões em memória: reiniciar o serviço pede login de novo. */
export function criarLogin({ senha, agora = () => Date.now() }) {
  const esperado = resumoSha(senha);
  const sessoes = new Map(); // token -> validade
  const falhas = new Map();  // ip -> { n, desde }
  const r = express.Router();

  const cookie = (req, valor, ms) =>
    `${COOKIE}=${valor}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(ms / 1000)}${req.secure ? '; Secure' : ''}`;

  r.use((req, res, next) => { res.set({ 'X-Frame-Options': 'DENY', 'Cache-Control': 'no-store' }); next(); });

  r.post('/entrar', express.urlencoded({ extended: false, limit: '10kb' }), (req, res) => {
    for (const [ip, f] of falhas) if (agora() - f.desde >= JANELA_FALHAS_MS) falhas.delete(ip);
    for (const [t, validade] of sessoes) if (validade < agora()) sessoes.delete(t);
    const f = falhas.get(req.ip);
    if (f?.n >= MAX_FALHAS) return res.status(429).send(pagina('Muitas tentativas. Aguarde 15 minutos.'));
    if (!crypto.timingSafeEqual(resumoSha(req.body?.senha), esperado)) {
      falhas.set(req.ip, f ? { ...f, n: f.n + 1 } : { n: 1, desde: agora() });
      return res.status(401).send(pagina('Senha incorreta.'));
    }
    falhas.delete(req.ip);
    const token = crypto.randomBytes(32).toString('hex');
    sessoes.set(token, agora() + SESSAO_MS);
    res.append('Set-Cookie', cookie(req, token, SESSAO_MS)).redirect(303, '/');
  });

  r.post('/sair', (req, res) => {
    sessoes.delete(lerCookie(req));
    res.append('Set-Cookie', cookie(req, '', 0)).redirect(303, '/');
  });

  r.use((req, res, next) => {
    const validade = sessoes.get(lerCookie(req));
    if (validade && validade >= agora()) return next();
    if (req.path.startsWith('/api/')) return res.status(401).json({ erro: 'Sessão expirada. Entre de novo.' });
    res.status(401).send(pagina());
  });
  return r;
}
