import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {performance} from 'node:perf_hooks';
import {setTimeout as delay} from 'node:timers/promises';
import {parseArgs, promisify} from 'node:util';
import {ownerClient, loopControlOrigin, uuid} from './owner-client.mjs';

const run = promisify(execFile);
const pending = new Set(['ready', 'running', 'pending', 'retry_wait']);
const seconds = start => Math.round(performance.now() - start) / 1000;

async function verify(client, episodeId, artifact, file, size) {
  const started = performance.now();
  const bytes = await client.artifact(episodeId, artifact);
  if (bytes.length !== artifact.fileSize || createHash('sha256').update(bytes).digest('hex') !== artifact.sha256) throw Error('制品文件与登记的大小或 SHA-256 不一致。');
  await writeFile(file, bytes, {mode: 0o600});
  const opts = {timeout: 90_000, maxBuffer: 1_048_576};
  const {streams} = JSON.parse((await run(process.env.LOOP_FFPROBE || 'ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', file], opts)).stdout);
  const video = streams.find(stream => stream.codec_type === 'video');
  const audio = streams.find(stream => stream.codec_type === 'audio');
  if (!video || !audio || audio.codec_name !== 'aac' || !Number.isFinite(+video.duration) || Math.abs(+video.duration - 5) > 0.04 ||
      !Number.isFinite(+audio.duration) || Math.abs(+audio.duration - 5) > 0.12 || (size && (video.width !== size[0] || video.height !== size[1]))) {
    throw Error('制品未通过 5 秒画面、AAC 音轨或原片尺寸检查。');
  }
  const {stderr} = await run(process.env.LOOP_FFMPEG || 'ffmpeg', ['-nostdin', '-hide_banner', '-xerror', '-i', file, '-map', '0:v:0', '-map', '0:a:0', '-af', 'volumedetect', '-f', 'null', '-'], opts);
  const peak = Number(stderr.match(/max_volume:\s+(-?[\d.]+) dB/)?.[1]);
  if (!Number.isFinite(peak) || peak <= -58) throw Error('音轨未检测到有效音量。');
  return {sha256: artifact.sha256, relativePath: artifact.relativePath, width: video.width, height: video.height, videoSeconds: +video.duration, audioSeconds: +audio.duration, peakDb: peak, verificationSeconds: seconds(started)};
}

async function waitUntil(read, select, maxWait, label) {
  const deadline = performance.now() + maxWait;
  for (;;) {
    const snapshot = await read();
    const result = select(snapshot);
    if (result) return {snapshot, result};
    if (performance.now() >= deadline) throw Error(label + '等待超时，可用原生产单和任务 ID 续跑。');
    await delay(Math.min(3000, Math.max(0, deadline - performance.now())));
  }
}

function candidateFor(workspace, taskId) {
  const task = workspace.visualTasks?.find(item => item.taskId === taskId);
  if (task?.provider !== 'suanli' || task.kind !== 'video' || task.model !== 'MiniMax-H3-Turbo') throw Error('该任务不属于本生产单的共绩 H3 Turbo 视频。');
  if (task.submissionUnknown || task.invalidated) throw Error('原任务提交状态未知或已失效，需要核对原回执。');
  if (pending.has(task.status) || task.waitingForRetry) return null;
  if (task.status !== 'completed') throw Error(`原任务状态为 ${task.status}，共绩回执 ${task.providerTaskId ?? '暂无'}。`);
  const candidate = workspace.visualCandidates?.find(item => item.taskId === taskId && item.kind === 'video');
  if (!task.providerTaskId || !candidate || !['available', 'adopted'].includes(candidate.status)) throw Error('已完成的任务缺少可用或已采用的视频候选。');
  return {task, candidate};
}

async function finish(client, episodeId, taskId, {deliver, resumeDownload, wait, rate}) {
  const read = () => client.workspace(episodeId);
  let resumedDownload = false;
  if (resumeDownload) {
    const workspace = await read();
    const task = workspace.visualTasks?.find(item => item.taskId === taskId);
    if (task?.provider === 'suanli' && task.model === 'MiniMax-H3-Turbo' && task.kind === 'video' &&
        task.canResume && task.providerTaskId && !task.submissionUnknown && !task.invalidated) {
      await client.command(workspace, 'retryWorkspaceVisualCandidate', {candidateId: task.id});
      resumedDownload = true;
    }
  }
  const waitStart = performance.now();
  const {snapshot, result: {task, candidate}} = await waitUntil(read, workspace => candidateFor(workspace, taskId), wait, '自动取回');
  const waitSeconds = seconds(waitStart);
  let workspace = snapshot;
  const temporary = await mkdtemp(join(tmpdir(), 'loop-suanli-'));
  const file = join(temporary, 'video.mp4');
  try {
    const source = await verify(client, episodeId, candidate, file, [768, 1344]);
    let adoptSeconds, exportSeconds, confirmSeconds, deliveryWaitSeconds;
    let output = workspace.exports?.find(item => item.current);
    if (deliver) {
      const clip = workspace.clips?.[0];
      if (workspace.stale || workspace.clips?.length !== 1 || clip.itemId !== candidate.targetItemId || Math.abs((candidate.currentDurationSeconds ?? Infinity) - 5) > 0.04) throw Error('交付只适用于当前单镜头、匹配原任务的工作区。');
      if (candidate.status === 'available') {
        if (workspace.editorAuthority === 'native' || clip.source || output || !workspace.readiness?.placeholders.includes(clip.itemId)) throw Error('工作区已有编辑或画面，请在生产单内选择成片。');
        const started = performance.now();
        const {adoptionId} = await client.command(workspace, 'prepareWorkspaceVisualCandidate', {candidateId: candidate.id, durationPolicy: 'keep-target'});
        workspace = await client.command(workspace, 'adoptWorkspaceVisualCandidate', {candidateId: candidate.id, adoptionId});
        adoptSeconds = seconds(started);
      }
      if (workspace.visualCandidates?.find(item => item.id === candidate.id)?.status !== 'adopted') throw Error('工作区当前画面未采用指定的视频。');
      output = workspace.exports?.find(item => item.current && item.status === 'ready');
      if (!output) {
        const started = performance.now();
        workspace = await client.command(workspace, 'exportWorkspace');
        output = workspace.exports?.find(item => item.current);
        exportSeconds = seconds(started);
      }
      if (!output || output.status !== 'ready' || !output.artifact || !output.checks.every(check => check.passed)) throw Error('生产单的当前导出未通过检查。');
    }
    const final = output?.status === 'ready' && output.artifact ? await verify(client, episodeId, output.artifact, file) : null;
    let delivery = workspace.deliveries?.find(item => item.exportId === output?.id);
    if (deliver && (!output.confirmed || !delivery)) {
      const started = performance.now();
      workspace = await client.command(workspace, 'completeWorkspaceExport', {exportId: output.id, expectedExportSha256: final.sha256, expectedContentSha256: workspace.contentSha256});
      confirmSeconds = seconds(started);
      delivery = workspace.deliveries?.find(item => item.exportId === output.id);
    }
    const delivered = item => item?.status === 'completed' && item.verified;
    if (deliver && !delivered(delivery)) {
      const started = performance.now();
      ({result: delivery} = await waitUntil(read, value => {
        const item = value.deliveries?.find(record => record.exportId === output.id);
        if (item && !pending.has(item.status) && !delivered(item)) throw Error('交付任务失败，请查看生产单中的原交付记录。');
        return delivered(item) ? item : null;
      }, wait, '交付'));
      deliveryWaitSeconds = seconds(started);
    }
    const interval = (from, to) => from && to && Date.parse(to) >= Date.parse(from) ? (Date.parse(to) - Date.parse(from)) / 1000 : null;
    const submittedToSaved = interval(task.createdAt, task.completedAt);
    return {
      episodeId, taskId, providerTaskId: task.providerTaskId, resumedDownload, source, final,
      state: delivered(delivery) && final ? 'delivered' : 'audited', exportId: output?.id, deliveryId: delivery?.id,
      timings: {submittedAt: task.createdAt, dispatchStartedAt: task.dispatchStartedAt ?? null, savedAt: task.completedAt ?? null,
        queueBeforeDispatchSeconds: interval(task.createdAt, task.dispatchStartedAt), dispatchToSavedSeconds: interval(task.dispatchStartedAt, task.completedAt),
        submittedToSavedSeconds: submittedToSaved, waitSeconds, adoptSeconds, exportSeconds, confirmSeconds, deliveryWaitSeconds},
      costs: {reservationCents: task.reservationCents, yuanPerSecond: rate, submittedToSavedEstimateYuan: rate && submittedToSaved !== null ? Number((rate * submittedToSaved).toFixed(4)) : null},
    };
  } finally {
    await rm(temporary, {force: true, recursive: true});
  }
}

async function main() {
  const {values, positionals} = parseArgs({allowPositionals: true, options: {
    deliver: {type: 'boolean'}, 'resume-download': {type: 'boolean'}, 'wait-seconds': {type: 'string', default: '600'}, 'yuan-per-second': {type: 'string'}, help: {type: 'boolean'},
  }});
  if (values.help) return console.log('用法：node scripts/suanli/deliver.mjs [--deliver] [--resume-download] [--wait-seconds 600] [--yuan-per-second 0.000903] <生产单 UUID> <现有视频任务 UUID>');
  const [episodeId, taskId] = positionals;
  const waitSeconds = +values['wait-seconds'], rate = values['yuan-per-second'] === undefined ? null : +values['yuan-per-second'];
  if (positionals.length !== 2 || !uuid.test(episodeId) || !uuid.test(taskId) || !Number.isFinite(waitSeconds) || waitSeconds < 0 || (rate !== null && (!Number.isFinite(rate) || rate <= 0))) throw Error('请输入有效的生产单 ID、现有视频任务 ID、等待时间和费率。');
  console.log(JSON.stringify(await finish(await ownerClient(loopControlOrigin()), episodeId, taskId, {deliver: !!values.deliver, resumeDownload: !!values['resume-download'], wait: waitSeconds * 1000, rate}), null, 2));
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
