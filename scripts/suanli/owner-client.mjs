import {randomUUID} from 'node:crypto';

export const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

export function loopControlOrigin() {
  const url = new URL(process.env.LOOP_CONTROL_ORIGIN ?? 'http://127.0.0.1:5174');
  if (url.href !== url.origin + '/' || url.protocol !== 'http:' || !['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)) throw Error('Loop Control 地址须为本机 HTTP 服务的根地址。');
  return url.origin;
}

export async function ownerClient(origin) {
  let session = process.env.LOOP_OWNER_SESSION;
  const headers = () => session ? {Cookie: 'loop_owner_session=' + session} : {};
  const request = async (path, init = {}) => {
    const response = await fetch(origin + path, {
      ...init, redirect: 'error', signal: AbortSignal.timeout(330_000),
      headers: {...headers(), ...init.headers},
    });
    if (!response.ok) throw Error(`Loop Control HTTP ${response.status}：${(await response.json().catch(() => ({}))).error ?? path}`);
    return response;
  };
  let identity;
  if (session) {
    if (!/^[\da-f]{64}$/.test(session)) throw Error('LOOP_OWNER_SESSION 格式不正确。');
    identity = await (await request('/api/local/session')).json();
  } else {
    const email = process.env.LOOP_OWNER_EMAIL, password = process.env.LOOP_OWNER_PASSWORD;
    if (!email || !password) throw Error('请配置 LOOP_OWNER_EMAIL 和 LOOP_OWNER_PASSWORD，或提供有效的 LOOP_OWNER_SESSION。');
    const response = await request('/api/local/login', {method: 'POST', headers: {Origin: origin, 'Content-Type': 'application/json'}, body: JSON.stringify({email, password})});
    identity = await response.json();
    session = response.headers.getSetCookie().join(';').match(/loop_owner_session=([\da-f]{64})/)?.[1];
  }
  if (!session || !identity.csrfToken) throw Error('无法取得所有者会话。');
  async function post(path, command, data, idempotencyKey = randomUUID()) {
    return (await request('/api/local/' + path, {
      method: 'POST',
      headers: {Origin: origin, 'Content-Type': 'application/json', 'X-CSRF-Token': identity.csrfToken},
      body: JSON.stringify({command, data, idempotencyKey}),
    })).json();
  }
  return {
    post,
    async connections() {
      return (await request('/api/local/connections')).json();
    },
    async workspace(episodeId) {
      const {workspace} = await (await request('/api/local/episodes/' + episodeId + '/workspace')).json();
      if (!workspace || workspace.episodeId !== episodeId) throw Error('生产单不存在或没有制作工作区。');
      return workspace;
    },
    async command(workspace, command, args = {}, idempotencyKey) {
      const {episodeId, id: workspaceId, revision: expectedRevision} = workspace;
      return post('episode-commands', command, {episodeId, workspaceId, expectedRevision, ...args}, idempotencyKey);
    },
    async artifact(episodeId, {relativePath, sha256}) {
      const query = new URLSearchParams({episode: episodeId, path: relativePath, sha256});
      return Buffer.from(await (await request('/_local-artifact?' + query)).arrayBuffer());
    },
  };
}
