// @vitest-environment node
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {it, expect} from 'vitest';

const exec = promisify(execFile);

async function call(args, path, query, results) {
  const fake = `globalThis.fetch = async (url, init) => {
    const assert = (await import('node:assert/strict')).default;
    assert.equal(url.origin, 'https://openapi.suanli.cn');
    assert.equal(url.pathname, ${JSON.stringify(path)});
    assert.deepEqual(Object.fromEntries(url.searchParams), ${JSON.stringify(query)});
    assert.equal(init.method ?? 'GET', 'GET');
    assert.equal(init.headers.token, 'fixture-cloud-token');
    assert.equal(init.headers.version, '1.0.0');
    return Response.json({code: '0000', data: {count: ${results.length}, results: ${JSON.stringify(results)}}});
  };`;
  const {stdout} = await exec(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(fake), 'scripts/suanli/platform.mjs', ...args], {
    env: {...process.env, SUANLI_OPENAPI_TOKEN: 'fixture-cloud-token'}, timeout: 5000,
  });
  return JSON.parse(stdout);
}

it('queries cloud inventory, node state and settled billing without issuing a mutation', async () => {
  const inventory = await call(['inventory', '--gpu', '5090'], '/api/deployment/resource/search', {task_type: 'Deployment', device_type: 'GpuDevice'}, [
    {gpu_name: 'RTX 5090', gpu_count: 1, regions: [{region: 'region-a', inventory: 0}, {region: 'region-b', inventory: 3}]},
    {gpu_name: 'H20', regions: [{region: 'region-a', inventory: 4}]},
  ]);
  expect(inventory.results.map(item => [item.region, item.inventory])).toEqual([['region-a', 0], ['region-b', 3]]);
  const nodes = await call(['nodes', '--tenant', '1', '--deployment', '2'], '/api/deployment/task/points', {tenant_id: '1', task_id: '2', page: '1', page_size: '50'}, [
    {point_id: 3, status: 'Running', runing_time: 180, billing_value: 4500},
  ]);
  expect(nodes.results[0]).toMatchObject({nodeId: 3, status: 'Running', platformBilledValue: 4500});
  const from = '2026-11-27T00:00:00+08:00', to = '2026-11-28T00:00:00+08:00';
  const billing = await call(['billing', '--from', from, '--to', to, '--deployment', '2', '--page', '2'], '/api/billing/get_task_billing_record', {
    start_time: from, end_time: to, range: 'day', page: '2', page_size: '50',
  }, [{task_id: 1, billing_coin: 100000}, {task_id: 2, billing_coin: 35000, discount_coin: 5000}]);
  expect(billing).toMatchObject({total: 2, returned: 1, results: [{deploymentId: 2, billedYuan: 0.35, discountYuan: 0.05}]});
});
