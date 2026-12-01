import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {performance} from 'node:perf_hooks';
import {parseArgs} from 'node:util';
import {loopControlOrigin, ownerClient, uuid} from './owner-client.mjs';

const provider = 'suanli';
const adapter = 'suanli_h3_video';
const model = 'MiniMax-H3-Turbo';
const callCommand = 'requestWorkspaceVisualCandidate';
const usage = `用法：
  node scripts/suanli/submit.mjs check --connection <制作服务连接UUID> [--fallback-connection <备用连接UUID>]
  node scripts/suanli/submit.mjs dispatch --connection <连接UUID> --episode <生产单UUID> --first-frame <首帧素材版本UUID> --prompt-file <提示词文本> --reservation-cents <分> [--target-item <镜头片段ID>] [--fallback-connection <备用连接UUID>] [--submit]
dispatch 默认预览。加 --submit 才正式下发。多镜头生产单须指定 --target-item。`;

const elapsed = start => Math.round(performance.now() - start) / 1000;

async function getConnections(client, ids) {
  const {connections} = await client.connections();
  return ids.map(connectionId => {
    const connection = connections?.find(item => item.id === connectionId);
    if (connection?.provider !== provider || connection.adapter !== adapter || !uuid.test(connection.current_version_id ?? '')) {
      throw Error(`制作服务中找不到可用的共绩 H3 连接 ${connectionId}。`);
    }
    return connection;
  });
}

async function verify(client, connection) {
  const started = performance.now();
  const result = await client.post('connections', 'verify', {connectionId: connection.id});
  const probeSeconds = elapsed(started);
  if (result.versionId !== connection.current_version_id) throw Error('制作服务连接版本已变化，请重新执行。');
  if (result.ready !== true || result.mode !== 'live') throw Error(`共绩探活未通过，未下发。${result.detail ?? result.code ?? ''}`);
  return {connectionId: connection.id, connectionVersionId: result.versionId, probeSeconds};
}

async function selectReadyConnection(client, connections) {
  const failedChecks = [];
  for (const connection of connections) {
    try {
      const ready = await verify(client, connection);
      return {...ready, switched: failedChecks.length > 0, failedChecks};
    } catch (error) {
      failedChecks.push({connectionId: connection.id, detail: error.message});
    }
  }
  throw Error('所有共绩 H3 探活未通过，未下发。' + failedChecks.map(item => `${item.connectionId}：${item.detail}`).join('；'));
}

function existingTask(workspace, targetItemId, request, allowedVersions) {
  const tasks = workspace.visualTasks?.filter(item => item.targetItemId === targetItemId && item.kind === 'video') ?? [];
  if (!tasks.length) return null;
  const matching = tasks.filter(item => {
    const generation = item.generation;
    return item.provider === provider && item.model === model &&
      generation?.firstFrameMaterialRevisionId === request.firstFrameMaterialRevisionId &&
      generation.prompt === request.prompt && generation.durationSeconds === request.durationSeconds &&
      allowedVersions.has(generation.selection?.connectionVersionId) &&
      (item.reservationCents == null || item.reservationCents === request.reservationCents);
  });
  if (matching.length !== 1) throw Error('该镜头已有生成记录，无法唯一匹配本次输入。请到生产单核对原任务。');
  return matching[0];
}

function taskReceipt(episodeId, task, reused, timings = {}) {
  return {
    state: reused ? 'existing' : 'queued', episodeId, taskId: task.taskId, status: task.status,
    connectionVersionId: task.generation?.selection?.connectionVersionId ?? null,
    providerTaskId: task.providerTaskId ?? null, submissionUnknown: task.submissionUnknown ?? false,
    reservationCents: task.reservationCents ?? null, timings,
  };
}

function submitKey(workspaceId, targetItemId) {
  const hex = createHash('sha256').update(JSON.stringify(['suanli-initial-dispatch', workspaceId, targetItemId])).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

async function dispatch(client, values, ids, prompt, reservationCents) {
  const episodeId = values.episode;
  const read = () => client.workspace(episodeId);
  const workspace = await read();
  const clip = values['target-item'] ? workspace.clips?.find(item => item.itemId === values['target-item']) :
    workspace.clips?.length === 1 ? workspace.clips[0] : null;
  if (!clip) throw Error('请指定当前工作区中明确的镜头片段。');
  if (workspace.stale) throw Error('生产单工作区已失效，请先核对当前脚本和分镜。');
  const connections = await getConnections(client, ids);
  const allowedVersions = new Set(connections.map(connection => connection.current_version_id));
  const request = {
    targetItemId: clip.itemId,
    firstFrameMaterialRevisionId: values['first-frame'], prompt, durationSeconds: 5, reservationCents,
  };
  const existing = current => existingTask(current, clip.itemId, request, allowedVersions);
  const previous = existing(workspace);
  if (previous) return taskReceipt(episodeId, previous, true);
  const health = await selectReadyConnection(client, connections);
  const started = performance.now();
  const selection = {capability: 'video', provider, adapter, model, connectionVersionId: health.connectionVersionId};
  const callData = {episodeId, workspaceId: workspace.id, expectedRevision: workspace.revision, ...request, selection};
  const proposal = await client.command(workspace, 'prepareWorkspaceCall', {callCommand, callData});
  const preparationSeconds = elapsed(started);
  if (!uuid.test(proposal.confirmationId ?? '') || proposal.summary?.provider !== provider ||
      proposal.summary.model !== model || proposal.summary.reservationCents !== reservationCents) {
    throw Error('费用确认与本次参数不一致，未下发。');
  }
  if (!values.submit) return {state: 'preview', episodeId, targetItemId: clip.itemId, health, summary: proposal.summary, preparationSeconds};
  const confirmationStarted = performance.now();
  try {
    await client.command(workspace, 'confirmWorkspaceCall', {confirmationId: proposal.confirmationId, reservationCents}, submitKey(workspace.id, clip.itemId));
  } catch (error) {
    // Another process may have committed or the response may have been lost.
    const saved = await read().then(existing, () => null);
    if (saved) return taskReceipt(episodeId, saved, true, {probeSeconds: health.probeSeconds, preparationSeconds});
    throw error;
  }
  const task = existing(await read());
  if (!task) throw Error('未能读取下发回执，请先回到生产单检查现有任务。');
  return {
    ...taskReceipt(episodeId, task, false, {probeSeconds: health.probeSeconds, preparationSeconds, confirmationSeconds: elapsed(confirmationStarted)}),
    health,
    confirmedReservationCents: proposal.summary.reservationCents,
  };
}

async function main() {
  const {positionals, values} = parseArgs({allowPositionals: true, options: {
    connection: {type: 'string'}, episode: {type: 'string'}, 'first-frame': {type: 'string'},
    'target-item': {type: 'string'}, 'prompt-file': {type: 'string'}, 'reservation-cents': {type: 'string'},
    'fallback-connection': {type: 'string', multiple: true}, submit: {type: 'boolean'}, help: {type: 'boolean'},
  }});
  if (values.help) return console.log(usage);
  const [action] = positionals;
  const ids = [values.connection, ...(values['fallback-connection'] ?? [])];
  if (positionals.length !== 1 || !['check', 'dispatch'].includes(action) ||
      ids.some(id => !uuid.test(id ?? '')) || new Set(ids).size !== ids.length) throw Error(usage);
  if (action === 'check') {
    if (Object.keys(values).some(key => !['connection', 'fallback-connection'].includes(key))) throw Error(usage);
    const client = await ownerClient(loopControlOrigin());
    return console.log(JSON.stringify({state: 'ready', ...await selectReadyConnection(client, await getConnections(client, ids))}, null, 2));
  }
  const reservationCents = Number(values['reservation-cents']);
  if (!uuid.test(values.episode ?? '') || !uuid.test(values['first-frame'] ?? '') || !values['prompt-file'] ||
      !/^[1-9]\d*$/.test(values['reservation-cents'] ?? '') || !Number.isSafeInteger(reservationCents)) throw Error(usage);
  const prompt = (await readFile(values['prompt-file'], 'utf8')).trim();
  if (!prompt || prompt.length > 1500) throw Error('提示词须为 1 至 1500 字。');
  const client = await ownerClient(loopControlOrigin());
  console.log(JSON.stringify(await dispatch(client, values, ids, prompt, reservationCents), null, 2));
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
