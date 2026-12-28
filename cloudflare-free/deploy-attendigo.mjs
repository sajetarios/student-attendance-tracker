// Production Cloudflare inspection, secret sync, parity check, and route cutover helper.
// Uses CLOUDFLARE_API_TOKEN (api.cloudflare.com) and optional RENDER_API_KEY (api.render.com).
// Never prints secret values, tokens, or database connection strings.
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const CF_API = 'https://api.cloudflare.com/client/v4';
const RENDER_API = 'https://api.render.com/v1';
const EXPECTED_ACCOUNT_HD_HASH = '14af6338a4e5af8bfac78f1385526cff90812815c5f8e73c78144a71d0e97207';
const RENDER_SERVICE_ID = 'srv-dbq25k6k1f9s73dd36i0';
const WORKER_NAME = 'attendigo-api';
const ZONE_NAME = 'attendigo.tech';

const SECRETS_TO_SYNC_FROM_RENDER = [
  'ATTENDIGO_AI_CONFIG_ENCRYPTION_KEY_V1',
  'PARENT_PUSH_VAPID_PUBLIC_KEY',
  'PARENT_PUSH_VAPID_PRIVATE_KEY'
];

function sha256(str) {
  return createHash('sha256').update(str).digest('hex');
}

async function cfRequest(path, { method = 'GET', body, token = process.env.CLOUDFLARE_API_TOKEN } = {}) {
  if (!token) throw new Error('CLOUDFLARE_API_TOKEN is not set');
  const headers = { Authorization: `Bearer ${token}` };
  let payload = body;
  if (body && !(body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(CF_API + path, {
    method,
    headers,
    body: payload,
    redirect: 'error',
    signal: AbortSignal.timeout(30000)
  });
  const json = await res.json();
  if (!res.ok || !json.success) {
    const codes = (json.errors || []).map(e => `${e.code}:${e.message}`).join('; ');
    throw new Error(`Cloudflare ${method} ${path} failed (HTTP ${res.status}): ${codes || 'unknown error'}`);
  }
  return json.result;
}

async function renderEnvVars(token = process.env.RENDER_API_KEY) {
  if (!token) throw new Error('RENDER_API_KEY is not set');
  const res = await fetch(`${RENDER_API}/services/${RENDER_SERVICE_ID}/env-vars?limit=100`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(20000)
  });
  if (!res.ok) throw new Error(`Render API failed (HTTP ${res.status})`);
  const items = await res.json();
  return new Map(items.map(i => [i.envVar.key, i.envVar.value]));
}

export async function discover() {
  const accounts = await cfRequest('/accounts?per_page=20');
  let matchedAccount = null;
  let matchedHyperdrive = null;

  for (const acc of accounts) {
    const hds = await cfRequest(`/accounts/${acc.id}/hyperdrive/configs`).catch(() => []);
    for (const hd of hds) {
      if (sha256(`${acc.id}:${hd.id}`) === EXPECTED_ACCOUNT_HD_HASH) {
        matchedAccount = acc;
        matchedHyperdrive = hd;
        break;
      }
    }
    if (matchedAccount) break;
  }

  if (!matchedAccount || !matchedHyperdrive) {
    throw new Error('Could not locate verified AttendiGo Cloudflare account and Hyperdrive binding');
  }

  const [settings, subdomain, deployments, zones] = await Promise.all([
    cfRequest(`/accounts/${matchedAccount.id}/workers/scripts/${WORKER_NAME}/settings`).catch(() => null),
    cfRequest(`/accounts/${matchedAccount.id}/workers/scripts/${WORKER_NAME}/subdomain`).catch(() => null),
    cfRequest(`/accounts/${matchedAccount.id}/workers/scripts/${WORKER_NAME}/deployments`).catch(() => null),
    cfRequest(`/zones?name=${ZONE_NAME}`).catch(() => [])
  ]);

  const zone = zones[0] || null;
  const [routes, dns] = zone
    ? await Promise.all([
        cfRequest(`/zones/${zone.id}/workers/routes`).catch(() => []),
        cfRequest(`/zones/${zone.id}/dns_records?per_page=50`).catch(() => [])
      ])
    : [[], []];

  return {
    accountId: matchedAccount.id,
    accountName: matchedAccount.name,
    hyperdriveId: matchedHyperdrive.id,
    hyperdriveName: matchedHyperdrive.name,
    hyperdriveCachingDisabled: matchedHyperdrive.caching?.disabled === true,
    workerSubdomain: subdomain,
    workerBindings: (settings?.bindings || []).map(b => ({
      name: b.name,
      type: b.type,
      class_name: b.class_name,
      id: b.type === 'hyperdrive' ? b.id : undefined,
      text: b.type === 'plain_text' ? b.text : undefined
    })),
    activeDeployment: deployments?.deployments?.[0]?.versions || [],
    zoneId: zone?.id || null,
    zoneStatus: zone?.status || null,
    workerRoutes: routes.map(r => ({ id: r.id, pattern: r.pattern, script: r.script })),
    dnsRecords: dns.map(d => ({ id: d.id, type: d.type, name: d.name, proxied: d.proxied, content: d.type === 'TXT' ? '[redacted]' : d.content }))
  };
}

export async function syncMissingSecrets(accountId, existingBindings) {
  const existingSecrets = new Set(
    existingBindings.filter(b => b.type === 'secret_text').map(b => b.name)
  );
  const renderMap = await renderEnvVars();
  const synced = [];
  const skipped = [];
  for (const name of SECRETS_TO_SYNC_FROM_RENDER) {
    if (existingSecrets.has(name)) {
      skipped.push(name);
      continue;
    }
    const value = renderMap.get(name);
    if (!value) continue;
    await cfRequest(`/accounts/${accountId}/workers/scripts/${WORKER_NAME}/secrets`, {
      method: 'PUT',
      body: { name, text: value, type: 'secret_text' }
    });
    synced.push(name);
  }
  return { synced, skipped, preserved: [...existingSecrets] };
}

export async function setPublicRoutes(zoneId, enable) {
  const existing = await cfRequest(`/zones/${zoneId}/workers/routes`);
  const targetPatterns = [`${ZONE_NAME}/*`, `www.${ZONE_NAME}/*`];
  const results = [];
  if (enable) {
    for (const pattern of targetPatterns) {
      const found = existing.find(r => r.pattern === pattern);
      if (found) {
        if (found.script !== WORKER_NAME) {
          const updated = await cfRequest(`/zones/${zoneId}/workers/routes/${found.id}`, {
            method: 'PUT',
            body: { pattern, script: WORKER_NAME }
          });
          results.push({ action: 'updated', pattern, id: updated.id });
        } else {
          results.push({ action: 'unchanged', pattern, id: found.id });
        }
      } else {
        const created = await cfRequest(`/zones/${zoneId}/workers/routes`, {
          method: 'POST',
          body: { pattern, script: WORKER_NAME }
        });
        results.push({ action: 'created', pattern, id: created.id });
      }
    }
  } else {
    for (const route of existing) {
      if (targetPatterns.includes(route.pattern) && route.script === WORKER_NAME) {
        await cfRequest(`/zones/${zoneId}/workers/routes/${route.id}`, { method: 'DELETE' });
        results.push({ action: 'deleted', pattern: route.pattern, id: route.id });
      }
    }
  }
  return results;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cmd = process.argv[2] || 'inspect';
  (async () => {
    const info = await discover();
    if (cmd === 'inspect') {
      console.log(JSON.stringify(info, null, 2));
    } else if (cmd === 'sync-secrets') {
      const res = await syncMissingSecrets(info.accountId, info.workerBindings);
      console.log(JSON.stringify(res, null, 2));
    } else if (cmd === 'enable-routes') {
      if (!info.zoneId) throw new Error(`Zone ${ZONE_NAME} not found`);
      const res = await setPublicRoutes(info.zoneId, true);
      console.log(JSON.stringify(res, null, 2));
    } else if (cmd === 'disable-routes') {
      if (!info.zoneId) throw new Error(`Zone ${ZONE_NAME} not found`);
      const res = await setPublicRoutes(info.zoneId, false);
      console.log(JSON.stringify(res, null, 2));
    } else {
      throw new Error('Unknown command: ' + cmd);
    }
  })().catch(err => {
    console.error(err.message);
    process.exitCode = 1;
  });
}
