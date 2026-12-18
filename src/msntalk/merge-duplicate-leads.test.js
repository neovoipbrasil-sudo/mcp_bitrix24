import { describe, it, expect, vi } from 'vitest';
import { mergeDuplicateLeads, leadMergeConfigFromEnv } from './merge-duplicate-leads.js';

const NOW = new Date('2026-12-18T12:00:00Z').getTime();
const hoursAgo = (h) => new Date(NOW - h * 3600 * 1000).toISOString();

function lead(id, over = {}) {
  return {
    ID: String(id),
    SOURCE_ID: 'TRADE_SHOW',
    CREATED_BY_ID: '1114',
    STATUS_SEMANTIC_ID: 'P',
    DATE_CREATE: hoursAgo(1),
    PHONE: [],
    EMAIL: [],
    ...over,
  };
}
const phone = (v) => [{ VALUE: v }];
const email = (v) => [{ VALUE: v }];

// Bitrix falso: respeita os filtros que o job realmente usa.
function makeClient(leads, { mergeResult = { STATUS: 'SUCCESS' } } = {}) {
  const mergeCalls = [];
  const matches = (l, filter) => Object.entries(filter).every(([key, want]) => {
    if (key === '>=DATE_CREATE') return new Date(l.DATE_CREATE) >= new Date(want);
    const have = l[key];
    return Array.isArray(want) ? want.map(String).includes(String(have)) : String(have) === String(want);
  });
  const digits = (v) => String(v).replace(/\D/g, '');
  const call = vi.fn(async (method, params = {}) => {
    if (method === 'crm.lead.list') {
      return { result: leads.filter((l) => matches(l, params.filter ?? {})).map((l) => ({ ...l })) };
    }
    if (method === 'crm.duplicate.findbycomm') {
      const wanted = params.values.map((v) => (params.type === 'PHONE' ? digits(v) : String(v).toLowerCase()));
      const ids = leads
        .filter((l) => (params.type === 'PHONE' ? l.PHONE : l.EMAIL)
          .some((c) => wanted.includes(params.type === 'PHONE' ? digits(c.VALUE) : c.VALUE.toLowerCase())))
        .map((l) => Number(l.ID));
      return { result: ids.length ? { LEAD: ids } : [] };
    }
    if (method === 'crm.entity.mergeBatch') {
      mergeCalls.push(params.params.entityIds);
      return { result: mergeResult };
    }
    throw new Error(`unexpected ${method}`);
  });
  return { call, mergeCalls };
}

const run = (client, over = {}) => mergeDuplicateLeads({
  client,
  auditLog: { logAction: vi.fn() },
  createdByIds: ['1114'],
  dryRun: false,
  now: NOW,
  ...over,
});

describe('mergeDuplicateLeads', () => {
  it('mescla o lead novo do Bravo no lead aberto mais antigo com o mesmo telefone (o mais antigo sobrevive)', async () => {
    const client = makeClient([
      lead(7301, { CREATED_BY_ID: '6', DATE_CREATE: hoursAgo(100), PHONE: phone('+5511920446395') }),
      lead(7364, { PHONE: phone('5511920446395') }),
    ]);
    const res = await run(client);
    expect(client.mergeCalls).toEqual([[7301, 7364]]);
    expect(res.merged).toBe(1);
  });

  it('em modo simulação não mescla nada e registra o que faria', async () => {
    const client = makeClient([
      lead(7301, { CREATED_BY_ID: '6', DATE_CREATE: hoursAgo(100), PHONE: phone('5511920446395') }),
      lead(7364, { PHONE: phone('5511920446395') }),
    ]);
    const auditLog = { logAction: vi.fn() };
    const res = await run(client, { dryRun: true, auditLog });
    expect(client.mergeCalls).toEqual([]);
    expect(res.merged).toBe(0);
    expect(res.planned).toEqual([[7301, 7364]]);
    expect(auditLog.logAction).toHaveBeenCalledWith(expect.objectContaining({ result: 'lead-merge-dry-run' }));
  });

  it('casa celular de 8 dígitos (formato antigo) com o de 9 dígitos', async () => {
    const client = makeClient([
      lead(10, { CREATED_BY_ID: '6', DATE_CREATE: hoursAgo(50), PHONE: phone('551192044639') }),
      lead(20, { PHONE: phone('5511992044639') }),
    ]);
    await run(client);
    expect(client.mergeCalls).toEqual([[10, 20]]);
  });

  it('casa por e-mail quando o telefone é diferente', async () => {
    const client = makeClient([
      lead(10, { CREATED_BY_ID: '6', DATE_CREATE: hoursAgo(50), PHONE: phone('5511911111111'), EMAIL: email('A@x.com') }),
      lead(20, { PHONE: phone('5511922222222'), EMAIL: email('a@x.com') }),
    ]);
    await run(client);
    expect(client.mergeCalls).toEqual([[10, 20]]);
  });

  it('ignora leads já fechados, convertidos ou perdidos do mesmo telefone', async () => {
    const client = makeClient([
      lead(10, { STATUS_SEMANTIC_ID: 'S', DATE_CREATE: hoursAgo(50), PHONE: phone('5511920446395') }),
      lead(11, { STATUS_SEMANTIC_ID: 'F', DATE_CREATE: hoursAgo(50), PHONE: phone('5511920446395') }),
      lead(20, { PHONE: phone('5511920446395') }),
    ]);
    await run(client);
    expect(client.mergeCalls).toEqual([]);
  });

  it('ignora lead de outra origem com o mesmo telefone (ex: lista de prospecção)', async () => {
    const client = makeClient([
      lead(10, { SOURCE_ID: 'UC_8LRC4G', CREATED_BY_ID: '6', DATE_CREATE: hoursAgo(50), PHONE: phone('5511920446395') }),
      lead(20, { PHONE: phone('5511920446395') }),
    ]);
    await run(client);
    expect(client.mergeCalls).toEqual([]);
  });

  it('só considera como novos os leads criados pelos usuários configurados e dentro da janela', async () => {
    const client = makeClient([
      lead(10, { DATE_CREATE: hoursAgo(300), PHONE: phone('5511920446395') }),
      lead(20, { CREATED_BY_ID: '6', PHONE: phone('5511920446395') }),
      lead(30, { DATE_CREATE: hoursAgo(300), PHONE: phone('5511933333333') }),
      lead(31, { CREATED_BY_ID: '1114', DATE_CREATE: hoursAgo(300), PHONE: phone('5511933333333') }),
    ]);
    await run(client);
    expect(client.mergeCalls).toEqual([]);
  });

  it('junta três leads do mesmo cliente numa única mesclagem, sobrevivendo o mais antigo', async () => {
    const client = makeClient([
      lead(7301, { CREATED_BY_ID: '6', DATE_CREATE: hoursAgo(100), PHONE: phone('5593981092909') }),
      lead(7320, { PHONE: phone('5593981092909') }),
      lead(7324, { PHONE: phone('5593981092909') }),
    ]);
    const res = await run(client);
    expect(client.mergeCalls).toEqual([[7301, 7320, 7324]]);
    expect(res.merged).toBe(1);
  });

  it('não tenta de novo uma mesclagem que o Bitrix recusou (conflito)', async () => {
    const leads = [
      lead(10, { CREATED_BY_ID: '6', DATE_CREATE: hoursAgo(50), PHONE: phone('5511920446395') }),
      lead(20, { PHONE: phone('5511920446395') }),
    ];
    const client = makeClient(leads, { mergeResult: { STATUS: 'CONFLICT' } });
    const skipKeys = new Set();
    const auditLog = { logAction: vi.fn() };
    const first = await run(client, { skipKeys, auditLog });
    const second = await run(client, { skipKeys, auditLog });
    expect(first.failed).toBe(1);
    expect(second.failed).toBe(0);
    expect(client.mergeCalls).toHaveLength(1);
    expect(auditLog.logAction).toHaveBeenCalledWith(expect.objectContaining({ result: 'lead-merge-conflict' }));
  });

  it('não faz nada quando não há lead novo', async () => {
    const client = makeClient([lead(10, { DATE_CREATE: hoursAgo(300), PHONE: phone('5511920446395') })]);
    const res = await run(client);
    expect(res).toEqual({ merged: 0, failed: 0, planned: [] });
  });
});

describe('leadMergeConfigFromEnv', () => {
  it('fica desligado sem LEAD_MERGE_CREATED_BY_IDS', () => {
    expect(leadMergeConfigFromEnv({})).toBeNull();
    expect(leadMergeConfigFromEnv({ LEAD_MERGE_CREATED_BY_IDS: ' , ' })).toBeNull();
  });

  it('lê os IDs separados por vírgula e começa em simulação', () => {
    expect(leadMergeConfigFromEnv({ LEAD_MERGE_CREATED_BY_IDS: '1114, 762' }))
      .toEqual({ createdByIds: ['1114', '762'], dryRun: true });
  });

  it('só aplica de verdade com LEAD_MERGE_MODE=apply', () => {
    expect(leadMergeConfigFromEnv({ LEAD_MERGE_CREATED_BY_IDS: '1114', LEAD_MERGE_MODE: 'apply' }).dryRun).toBe(false);
    expect(leadMergeConfigFromEnv({ LEAD_MERGE_CREATED_BY_IDS: '1114', LEAD_MERGE_MODE: 'qualquer' }).dryRun).toBe(true);
  });
});
