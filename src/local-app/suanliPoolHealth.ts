import type { MediaFetcher } from '../worker/mediaProviders.js';
import { suanliCapabilityPath, suanliVideoCredential } from '../worker/suanliVideoEndpoint.js';

export interface SuanliPoolHealthCandidate {
  versionId: string;
  secret: string;
}

export interface SuanliPoolHealthOptions {
  fetcher?: MediaFetcher;
  timeoutMs?: number;
  concurrency?: number;
  includeOrigins?: boolean;
}

export type SuanliPoolHealthFailure =
  | 'invalid-credential' | 'duplicate-version' | 'origin-alias'
  | 'http-status' | 'timeout' | 'unreachable' | 'invalid-admission'
  | 'not-ready' | 'insufficient-floor' | 'unverified-cgroup';

interface Eligible {
  versionId: string;
  origin?: string;
}

export interface SuanliPoolHealthResult {
  eligibleVersionIds: string[];
  eligible: Eligible[];
  failures: { versionId: string; reason: SuanliPoolHealthFailure }[];
}

const admissionPath = `${suanliCapabilityPath}&admission=1`;
const maxResponseBytes = 8 * 1024;
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const meetsFloor = (value: unknown, minimum: number) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum;

function admissionFailure(payload: unknown): SuanliPoolHealthFailure | undefined {
  if (!record(payload) || payload.h3_gateway_version !== 2 || !record(payload.admission)) return 'invalid-admission';
  const admission = payload.admission;
  if (admission.ready === false) return 'not-ready';
  if (admission.ready !== true || admission.max_active_jobs !== 1) return 'invalid-admission';
  // Pool policy requires at least the gateway's default protection floors.
  if (!meetsFloor(admission.min_disk_mib, 1024) || !meetsFloor(admission.min_free_inodes, 128) ||
      !meetsFloor(admission.min_cgroup_memory_headroom_mib, 2048)) return 'insufficient-floor';
  if (admission.cgroup_memory !== 'limited') return 'unverified-cgroup';
}

async function readAdmission(response: Response, signal: AbortSignal): Promise<unknown> {
  const declared = response.headers.get('content-length');
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > maxResponseBytes)) {
    void response.body?.cancel().catch(() => {});
    return undefined;
  }
  const reader = response.body?.getReader();
  if (!reader) return undefined;
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0;
  let text = '';
  try {
    while (!signal.aborted) {
      const chunk = await reader.read();
      if (chunk.done) return JSON.parse(text + decoder.decode());
      bytes += chunk.value.byteLength;
      if (bytes > maxResponseBytes) return undefined;
      text += decoder.decode(chunk.value, { stream: true });
    }
  } finally {
    signal.removeEventListener('abort', cancel);
    cancel();
  }
}

type Credential = ReturnType<typeof suanliVideoCredential>;

async function probe({ origin, apiKey }: Credential, fetcher: MediaFetcher, timeoutMs: number): Promise<SuanliPoolHealthFailure | undefined> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<'timeout'>(resolve => {
    timer = setTimeout(() => {
      resolve('timeout');
      controller.abort();
    }, timeoutMs);
  });
  try {
    return await Promise.race([timeout, (async (): Promise<SuanliPoolHealthFailure | undefined> => {
      let response: Response;
      try {
        response = await fetcher(origin + admissionPath, {
          method: 'GET',
          headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
          redirect: 'manual',
          cache: 'no-store',
          signal: controller.signal,
        });
      } catch {
        return 'unreachable';
      }
      if (controller.signal.aborted || response.status !== 200 || response.redirected) {
        void response.body?.cancel().catch(() => {});
        return 'http-status';
      }
      try {
        return admissionFailure(await readAdmission(response, controller.signal));
      } catch {
        return 'invalid-admission';
      }
    })()]);
  } finally {
    clearTimeout(timer);
  }
}

function bounded(value: number | undefined, fallback: number, maximum: number) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? Math.min(value, maximum) : fallback;
}

/** Read-only point-in-time health, not a reservation or permission to submit. */
export async function selectSuanliPoolHealth(candidates: readonly SuanliPoolHealthCandidate[], options: SuanliPoolHealthOptions = {}): Promise<SuanliPoolHealthResult> {
  const fetcher = options.fetcher ?? fetch;
  const concurrency = bounded(options.concurrency, 3, 8);
  const timeoutMs = bounded(options.timeoutMs, 8_000, 30_000);
  const versionCounts = new Map<string, number>();
  const originCounts = new Map<string, number>();
  const entries = candidates.map(({ versionId, secret }) => {
    versionCounts.set(versionId, (versionCounts.get(versionId) ?? 0) + 1);
    let credential: Credential | undefined;
    try {
      credential = suanliVideoCredential(secret);
      originCounts.set(credential.origin, (originCounts.get(credential.origin) ?? 0) + 1);
    } catch { /* Never forward the credential or parsing error. */ }
    return { versionId, credential, reason: undefined as SuanliPoolHealthFailure | undefined };
  });

  // Reject all aliases before probing so an origin never wins by input order.
  const probes = entries.flatMap(entry => {
    if (versionCounts.get(entry.versionId)! > 1) entry.reason = 'duplicate-version';
    else if (!entry.credential) entry.reason = 'invalid-credential';
    else if (originCounts.get(entry.credential.origin)! > 1) entry.reason = 'origin-alias';
    else return [{ entry, credential: entry.credential }];
    return [];
  });

  let next = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, probes.length) }, async () => {
    while (next < probes.length) {
      const { entry, credential } = probes[next++];
      entry.reason = await probe(credential, fetcher, timeoutMs);
    }
  }));

  const eligible: Eligible[] = [];
  const failures: SuanliPoolHealthResult['failures'] = [];
  for (const { versionId, credential, reason } of entries) {
    if (reason) failures.push({ versionId, reason });
    else eligible.push(options.includeOrigins && credential ? { versionId, origin: credential.origin } : { versionId });
  }
  return { eligibleVersionIds: eligible.map(({ versionId }) => versionId), eligible, failures };
}
