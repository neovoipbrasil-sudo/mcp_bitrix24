import { phoneVariants } from './normalize-phone.js';

// entityTypeId numérico que crm.entity.mergeBatch exige — 1 = Lead.
const LEAD_ENTITY_TYPE_ID = 1;

export const DEFAULT_LOOKBACK_HOURS = 48;

// A mesclagem de duplicados do MSN Talk (sync-timeline.js) só roda no
// momento em que ELE cria um lead. Quando o card do tráfego pago (Bravo Ads)
// chega depois — às vezes dias depois, em lote — nada o mescla com o lead que
// o MSN Talk já tinha criado (nem com um card anterior do próprio Bravo
// quando o cliente preenche o formulário de novo). Este job cobre esse
// sentido: olha os leads recém-criados pelos usuários de integração
// (createdByIds) e mescla cada um no lead ABERTO mais antigo que tenha o mesmo
// telefone ou e-mail e a mesma origem.
//
// Só leads abertos entram: mesclar com um lead convertido/perdido apagaria o
// card novo e perderia o contexto de um negócio já em andamento. A origem
// (SOURCE_ID) precisa ser a mesma para não juntar, por telefone de recepção
// compartilhado, empresas diferentes de listas de prospecção.
async function listAll(client, params) {
  const items = [];
  let start = 0;
  for (;;) {
    const res = await client.call('crm.lead.list', { ...params, start });
    items.push(...(res.result ?? []));
    if (res.next === undefined || res.next === null) return items;
    start = res.next;
  }
}

async function findRelatedOpenLeads(client, candidate) {
  const ids = new Set();
  const phones = (candidate.PHONE ?? []).map((p) => p.VALUE).filter(Boolean);
  const emails = (candidate.EMAIL ?? []).map((e) => e.VALUE).filter(Boolean);
  if (phones.length > 0) {
    const values = [...new Set(phones.flatMap((p) => phoneVariants(p)))];
    const res = await client.call('crm.duplicate.findbycomm', { type: 'PHONE', values });
    for (const id of res.result?.LEAD ?? []) ids.add(String(id));
  }
  if (emails.length > 0) {
    const res = await client.call('crm.duplicate.findbycomm', { type: 'EMAIL', values: emails });
    for (const id of res.result?.LEAD ?? []) ids.add(String(id));
  }
  ids.delete(String(candidate.ID));
  if (ids.size === 0) return [];

  return listAll(client, {
    filter: { ID: [...ids], STATUS_SEMANTIC_ID: 'P', SOURCE_ID: candidate.SOURCE_ID },
    select: ['ID'],
  });
}

export async function mergeDuplicateLeads({
  client,
  auditLog,
  createdByIds,
  dryRun = true,
  lookbackHours = DEFAULT_LOOKBACK_HOURS,
  skipKeys = new Set(),
  now = Date.now(),
}) {
  const since = new Date(now - lookbackHours * 3600 * 1000).toISOString();
  const candidates = await listAll(client, {
    filter: { '>=DATE_CREATE': since, STATUS_SEMANTIC_ID: 'P', CREATED_BY_ID: createdByIds },
    select: ['ID', 'SOURCE_ID', 'PHONE', 'EMAIL'],
    order: { ID: 'ASC' },
  });

  const result = { merged: 0, failed: 0, planned: [] };
  const handled = new Set();

  for (const candidate of candidates) {
    if (handled.has(String(candidate.ID))) continue;
    const related = await findRelatedOpenLeads(client, candidate);
    const ids = [...new Set([String(candidate.ID), ...related.map((l) => String(l.ID))])]
      .sort((a, b) => Number(a) - Number(b));
    if (ids.length < 2) continue;
    ids.forEach((id) => handled.add(id));

    const entityIds = ids.map(Number);
    const key = entityIds.join(',');
    if (skipKeys.has(key)) continue;

    if (dryRun) {
      result.planned.push(entityIds);
      auditLog.logAction({ tool: 'msntalk-merge-leads', params: { entityIds }, result: 'lead-merge-dry-run' });
      continue;
    }

    // O PRIMEIRO id da lista sobrevive e os demais são excluídos — por isso o
    // lead mais antigo (que já tem contato, etapa e conversa) vem primeiro.
    const res = await client.call('crm.entity.mergeBatch', {
      params: { entityTypeId: LEAD_ENTITY_TYPE_ID, entityIds },
    });
    if (res.result?.STATUS === 'SUCCESS') {
      result.merged += 1;
      auditLog.logAction({ tool: 'msntalk-merge-leads', params: { entityIds }, result: 'lead-merged' });
    } else {
      // Conflito que o Bitrix não resolve sozinho: alguém precisa mesclar na
      // interface. Guardamos a chave pra não repetir a tentativa a cada ciclo.
      skipKeys.add(key);
      result.failed += 1;
      console.error('msntalk: crm.entity.mergeBatch não concluiu automaticamente', entityIds, res.result);
      auditLog.logAction({ tool: 'msntalk-merge-leads', params: { entityIds }, result: 'lead-merge-conflict' });
    }
  }

  return result;
}

// Config do job a partir das variáveis de ambiente. Sem
// LEAD_MERGE_CREATED_BY_IDS o job fica desligado (null); começa sempre em
// simulação — só mescla de verdade com LEAD_MERGE_MODE=apply.
export function leadMergeConfigFromEnv(env) {
  const createdByIds = (env.LEAD_MERGE_CREATED_BY_IDS ?? '')
    .split(',').map((id) => id.trim()).filter(Boolean);
  if (createdByIds.length === 0) return null;
  return { createdByIds, dryRun: env.LEAD_MERGE_MODE !== 'apply' };
}
