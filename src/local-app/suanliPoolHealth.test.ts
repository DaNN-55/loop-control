import { describe, expect, it, vi } from 'vitest';
import type { MediaFetcher } from '../worker/mediaProviders.js';
import { selectSuanliPoolHealth } from './suanliPoolHealth.js';

const apiKey = 'a'.repeat(64);
const origin = (name: string) => `https://deployment-${name}-8765.550w.link`;
const credential = (baseUrl: string, key = apiKey) => JSON.stringify({ apiKey: key, baseUrl });
const candidate = (versionId: string, baseUrl = origin(versionId)) => ({ versionId, secret: credential(baseUrl) });
const admission = {
  ready: true, max_active_jobs: 1, min_disk_mib: 1024, min_free_inodes: 128,
  min_cgroup_memory_headroom_mib: 2048, cgroup_memory: 'limited',
};
const health = (overrides: Record<string, unknown> = {}) => ({ items: [], h3_gateway_version: 2, admission: { ...admission, ...overrides } });

describe('selectSuanliPoolHealth', () => {
  it('uses only an authenticated, uncached and non-redirecting GET to the canonical health endpoint', async () => {
    const fetcher = vi.fn<MediaFetcher>(async () => Response.json(health()));
    const result = await selectSuanliPoolHealth([candidate('one', `${origin('one').toUpperCase()}:443/`)], { fetcher, includeOrigins: true });
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(`${origin('one')}/v2/query/video_generation?page_num=1&page_size=1&admission=1`, {
      method: 'GET', headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
      redirect: 'manual', cache: 'no-store', signal: expect.any(AbortSignal),
    });
    expect(result).toEqual({ eligibleVersionIds: ['one'], eligible: [{ versionId: 'one', origin: origin('one') }], failures: [] });
    expect(JSON.stringify(result)).not.toContain(apiKey);
  });

  it('fails closed for canonical origin aliases and duplicate version IDs before any fetch', async () => {
    const fetcher = vi.fn<MediaFetcher>(async () => Response.json(health()));
    const result = await selectSuanliPoolHealth([
      candidate('first', origin('shared')),
      { versionId: 'second', secret: credential(`${origin('shared').toUpperCase()}:443/`, 'b'.repeat(64)) },
      candidate('repeat', origin('aaa')),
      candidate('repeat', origin('bbb')),
      candidate('third', origin('aaa')),
      candidate('unique'),
    ], { fetcher });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0][0]).toBe(`${origin('unique')}/v2/query/video_generation?page_num=1&page_size=1&admission=1`);
    expect(result).toEqual({ eligibleVersionIds: ['unique'], eligible: [{ versionId: 'unique' }], failures: [
      { versionId: 'first', reason: 'origin-alias' }, { versionId: 'second', reason: 'origin-alias' },
      { versionId: 'repeat', reason: 'duplicate-version' }, { versionId: 'repeat', reason: 'duplicate-version' },
      { versionId: 'third', reason: 'origin-alias' },
    ] });
  });

  it('rejects invalid credentials without sending authorization anywhere', async () => {
    const fetcher = vi.fn<MediaFetcher>(async () => Response.json(health()));
    const secrets = [
      apiKey, credential('https://example.com'), credential('https://127.0.0.1'),
      credential(`${origin('one')}.example.com`), credential(origin('one').replace('https:', 'http:')),
      credential(`${origin('one')}:8765`), credential(`${origin('one')}/private`),
      credential(`${origin('one')}/?q=1`), credential(`${origin('one')}/#fragment`),
      credential(origin('one').replace('//', '//user:pass@')), credential(origin('one'), 'not-a-key'),
    ];
    const result = await selectSuanliPoolHealth(secrets.map((secret, i) => ({ versionId: `v${i}`, secret })), { fetcher });
    expect(fetcher).not.toHaveBeenCalled();
    expect(result).toEqual({ eligibleVersionIds: [], eligible: [], failures: secrets.map((_, i) => ({ versionId: `v${i}`, reason: 'invalid-credential' })) });
  });

  it.each([
    ['legacy', { items: [] }, 'invalid-admission'],
    ['capability-only v2', { items: [], h3_gateway_version: 2 }, 'invalid-admission'],
    ['coerced version', { ...health(), h3_gateway_version: '2' }, 'invalid-admission'],
    ['future version', { ...health(), h3_gateway_version: 3 }, 'invalid-admission'],
    ['coerced readiness', health({ ready: 'true' }), 'invalid-admission'],
    ['busy', health({ ready: false, code: apiKey, message: apiKey }), 'not-ready'],
    ['unsupported concurrency', health({ max_active_jobs: 2 }), 'invalid-admission'],
    ['low disk floor', health({ min_disk_mib: 1023 }), 'insufficient-floor'],
    ['low inode floor', health({ min_free_inodes: 127 }), 'insufficient-floor'],
    ['low memory floor', health({ min_cgroup_memory_headroom_mib: 2047 }), 'insufficient-floor'],
    ['missing disk floor', health({ min_disk_mib: undefined }), 'insufficient-floor'],
    ['coerced memory floor', health({ min_cgroup_memory_headroom_mib: '2048' }), 'insufficient-floor'],
    ['fractional inode floor', health({ min_free_inodes: 128.5 }), 'insufficient-floor'],
    ['unsafe disk floor', health({ min_disk_mib: Number.MAX_SAFE_INTEGER + 1 }), 'insufficient-floor'],
    ['unlimited cgroup', health({ cgroup_memory: 'unlimited' }), 'unverified-cgroup'],
    ['unavailable cgroup', health({ cgroup_memory: 'unavailable' }), 'unverified-cgroup'],
    ['missing cgroup', health({ cgroup_memory: undefined }), 'unverified-cgroup'],
  ])('fails closed on %s', async (_name, payload, reason) => {
    const fetcher: MediaFetcher = async () => Response.json(payload);
    const result = await selectSuanliPoolHealth([candidate('one')], { fetcher, includeOrigins: true });
    expect(result).toEqual({ eligibleVersionIds: [], eligible: [], failures: [{ versionId: 'one', reason }] });
  });

  it('accepts strictly higher protection floors', async () => {
    const fetcher: MediaFetcher = async () => Response.json(health({ min_disk_mib: 2048, min_free_inodes: 256, min_cgroup_memory_headroom_mib: 4096 }));
    expect((await selectSuanliPoolHealth([candidate('one')], { fetcher })).eligibleVersionIds).toEqual(['one']);
  });

  it('rejects redirects, non-200 status, invalid JSON and oversized responses without leaking source data', async () => {
    const responses = [
      Response.redirect(`https://example.com/${apiKey}`, 302),
      Response.json(health(), { status: 401 }),
      Response.json(health(), { status: 201 }),
      new Response(`<html>${apiKey}</html>`),
      new Response(' '.repeat(8192) + JSON.stringify(health())),
      Response.json(health(), { headers: { 'content-length': '99999' } }),
    ];
    let next = 0;
    const fetcher: MediaFetcher = async () => {
      if (next < responses.length) return responses[next++];
      throw new Error(`${apiKey} ${origin('error')}`);
    };
    const ids = ['redirect', 'unauthorized', 'created', 'html', 'large', 'declared', 'error'];
    const reasons = ['http-status', 'http-status', 'http-status', 'invalid-admission', 'invalid-admission', 'invalid-admission', 'unreachable'];
    const result = await selectSuanliPoolHealth(ids.map(id => candidate(id)), { fetcher, includeOrigins: true });
    expect(result).toEqual({ eligibleVersionIds: [], eligible: [], failures: ids.map((versionId, i) => ({ versionId, reason: reasons[i] })) });
  });

  it('bounds concurrency and preserves input order when probes finish out of order', async () => {
    const pending = new Map<string, () => void>();
    const fetcher = vi.fn<MediaFetcher>((url) => new Promise<Response>(resolve => {
      pending.set(new URL(url).origin, () => resolve(Response.json(health())));
    }));
    const result = selectSuanliPoolHealth(['one', 'two', 'three'].map(id => candidate(id)), { fetcher, concurrency: 2 });
    expect([...pending.keys()]).toEqual([origin('one'), origin('two')]);
    pending.get(origin('two'))!();
    await vi.waitFor(() => expect(pending.has(origin('three'))).toBe(true));
    pending.get(origin('three'))!();
    pending.get(origin('one'))!();
    expect((await result).eligibleVersionIds).toEqual(['one', 'two', 'three']);
  });

  it('aborts hung requests and hung bodies without blocking subsequent health checks', async () => {
    vi.useFakeTimers();
    try {
      const signals: AbortSignal[] = [];
      const cancelBody = vi.fn();
      const fetcher = vi.fn<MediaFetcher>(async (url, init) => {
        signals.push(init!.signal!);
        if (new URL(url).origin === origin('headers')) return new Promise<Response>(() => {});
        if (new URL(url).origin === origin('body')) return new Response(new ReadableStream({ cancel: cancelBody }));
        return Response.json(health());
      });
      const result = selectSuanliPoolHealth(['headers', 'body', 'ready'].map(id => candidate(id)), { fetcher, timeoutMs: 25, concurrency: 1 });
      await vi.advanceTimersByTimeAsync(50);
      expect(await result).toEqual({ eligibleVersionIds: ['ready'], eligible: [{ versionId: 'ready' }], failures: [
        { versionId: 'headers', reason: 'timeout' }, { versionId: 'body', reason: 'timeout' },
      ] });
      expect(signals.map(signal => signal.aborted)).toEqual([true, true, false]);
      expect(cancelBody).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
