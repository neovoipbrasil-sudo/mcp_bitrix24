import { describe, it, expect } from 'vitest';
import express from 'express';
import request from 'supertest';
import { criarLogin, mesmaOrigem, problemaDeConfiguracao } from './auth.js';

const SENHA = 'senha-de-teste-123';
function montar(opcoes = {}) {
  const app = express();
  app.set('trust proxy', 1);
  app.use(mesmaOrigem, criarLogin({ senha: SENHA, ...opcoes }));
  app.get('/api/x', (req, res) => res.json({ ok: true }));
  app.post('/api/x', (req, res) => res.json({ ok: true }));
  app.get('/', (req, res) => res.send('EDITOR'));
  return app;
}
const entrar = (app, senha = SENHA) => request(app).post('/entrar').type('form').send({ senha });
const cookieDe = r => r.headers['set-cookie'][0].split(';')[0];

describe('login do editor de catálogo', () => {
  it('barra API e página sem sessão', async () => {
    const app = montar();
    expect((await request(app).get('/api/x')).status).toBe(401);
    expect((await request(app).post('/api/x')).status).toBe(401);
    const p = await request(app).get('/');
    expect(p.status).toBe(401);
    expect(p.text).not.toContain('EDITOR');
  });
  it('senha certa libera, sair encerra', async () => {
    const app = montar();
    const r = await entrar(app);
    expect(r.status).toBe(303);
    const cookie = cookieDe(r);
    expect((await request(app).get('/api/x').set('Cookie', cookie)).status).toBe(200);
    await request(app).post('/sair').set('Cookie', cookie);
    expect((await request(app).get('/api/x').set('Cookie', cookie)).status).toBe(401);
  });
  it('cookie é Secure atrás de HTTPS', async () => {
    const r = await entrar(montar()).set('X-Forwarded-Proto', 'https');
    expect(r.headers['set-cookie'][0]).toMatch(/HttpOnly; SameSite=Strict.*; Secure/);
  });
  it('sessão expira em 12 horas', async () => {
    let t = 0;
    const app = montar({ agora: () => t });
    const cookie = cookieDe(await entrar(app));
    t = 12 * 3600_000 + 1;
    expect((await request(app).get('/api/x').set('Cookie', cookie)).status).toBe(401);
  });
  it('bloqueia depois de 10 erros e libera após 15 minutos', async () => {
    let t = 0;
    const app = montar({ agora: () => t });
    for (let i = 0; i < 10; i++) expect((await entrar(app, 'errada')).status).toBe(401);
    expect((await entrar(app)).status).toBe(429);
    t = 15 * 60_000;
    expect((await entrar(app)).status).toBe(303);
  });
  it('recusa POST de outro site', async () => {
    const app = montar();
    const cookie = cookieDe(await entrar(app));
    const post = origem => request(app).post('/api/x').set({ Cookie: cookie, Host: 'cat.exemplo', Origin: origem });
    expect((await post('https://mau.exemplo')).status).toBe(403);
    expect((await post('null')).status).toBe(403);
    expect((await post('https://cat.exemplo')).status).toBe(200);
  });
  it('exige senha forte fora do computador local', () => {
    expect(problemaDeConfiguracao({ host: '127.0.0.1' })).toBeNull();
    expect(problemaDeConfiguracao({ host: '0.0.0.0' })).toMatch(/não definida/);
    expect(problemaDeConfiguracao({ host: '0.0.0.0', senha: 'curta' })).toMatch(/pelo menos/);
    expect(problemaDeConfiguracao({ host: '0.0.0.0', senha: SENHA })).toBeNull();
  });
});
