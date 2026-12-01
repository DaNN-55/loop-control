import {parseArgs} from 'node:util';

const origin = 'https://openapi.suanli.cn';
const usage = `用法：
  node scripts/suanli/platform.mjs inventory [--gpu 5090]
  node scripts/suanli/platform.mjs nodes --tenant <租户数字 ID> --deployment <部署数字 ID> [--page 1]
  node scripts/suanli/platform.mjs billing --from <RFC3339> --to <RFC3339> [--range day] [--deployment <部署数字 ID>] [--page 1]

凭据通过环境变量 SUANLI_OPENAPI_TOKEN 提供，使用共绩平台 Token 模式。
每次输出一页账单或节点，total 是本次查询的可用总条数。`;

async function query(path, parameters, token) {
  const url = new URL(path, origin);
  url.search = new URLSearchParams(parameters);
  const response = await fetch(url, {
    headers: {token, version: '1.0.0', timestamp: String(Date.now()), Accept: 'application/json'},
    signal: AbortSignal.timeout(20_000), redirect: 'error',
  });
  if (!response.ok) throw Error(`共绩 HTTP ${response.status} (${path})`);
  const body = await response.json();
  if (!(body.code === '0000' || body.code === 0) || !Array.isArray(body.data?.results) || !Number.isFinite(body.data.count)) {
    const code = /^[a-z0-9]{1,12}$/i.test(String(body.code)) ? String(body.code) : 'unknown';
    throw Error(`共绩返回业务错误或响应格式改变 (${path}，业务码 ${code})`);
  }
  return body.data;
}

function normalizeInventory(results, gpu) {
  const target = gpu?.toLowerCase();
  return results.filter(item => !target || [item.gpu_name, item.device_name].some(value => String(value ?? '').toLowerCase().includes(target)))
    .flatMap(item => (item.regions ?? []).map(region => ({
      sku: item.device_name, gpu: item.gpu_name, gpuCount: item.gpu_count,
      region: region.region, regionName: region.region_name, inventory: region.inventory,
      platformPrice: region.price, platformDiscountPrice: region.discount_price,
    })));
}

function normalizeBilling(results, deployment) {
  return results.filter(item => !deployment || String(item.task_id) === deployment).map(item => ({
    deploymentId: item.task_id, taskName: item.task_name, taskType: item.task_type,
    billedYuan: Number.isFinite(item.billing_coin) ? item.billing_coin / 100_000 : null,
    discountYuan: Number.isFinite(item.discount_coin) ? item.discount_coin / 100_000 : null,
  }));
}

async function main() {
  const {positionals, values} = parseArgs({allowPositionals: true, options: {
    gpu: {type: 'string'}, tenant: {type: 'string'}, deployment: {type: 'string'},
    from: {type: 'string'}, to: {type: 'string'}, range: {type: 'string'}, page: {type: 'string'},
    help: {type: 'boolean'},
  }});
  if (values.help) return console.log(usage);
  const [command] = positionals;
  const fields = {inventory: ['gpu'], nodes: ['tenant', 'deployment', 'page'], billing: ['from', 'to', 'range', 'deployment', 'page']};
  if (positionals.length !== 1 || !Object.hasOwn(fields, command) || Object.keys(values).some(key => !fields[command].includes(key))) throw Error(usage);
  const id = value => /^[1-9]\d*$/.test(value ?? '');
  const page = values.page ?? '1';
  if (!id(page) || (values.deployment !== undefined && !id(values.deployment))) throw Error('页码和部署 ID 须为正整数。');
  const token = process.env.SUANLI_OPENAPI_TOKEN;
  if (!token) throw Error('请配置 SUANLI_OPENAPI_TOKEN（共绩平台 Open API，Token 模式）。');
  const send = (dataset, results, extra = {}) => console.log(JSON.stringify({
    observedAt: new Date().toISOString(), command,
    ...extra, total: dataset.count, returned: results.length, results,
  }, null, 2));
  if (command === 'inventory') {
    const data = await query('/api/deployment/resource/search', {task_type: 'Deployment', device_type: 'GpuDevice'}, token);
    return send(data, normalizeInventory(data.results, values.gpu));
  }
  const pagination = {page, page_size: '50'};
  if (command === 'nodes') {
    if (!id(values.tenant) || !id(values.deployment)) throw Error('查询节点需要 --tenant 和 --deployment 数字 ID。');
    const data = await query('/api/deployment/task/points', {tenant_id: values.tenant, task_id: values.deployment, ...pagination}, token);
    return send(data, data.results.map(item => ({
      nodeId: item.point_id, status: item.status, region: item.region, regionName: item.region_name,
      gpu: item.resource?.gpu_name, platformRunTime: item.runing_time, platformBilledValue: item.billing_value,
    })), {page: +page, pageSize: +pagination.page_size});
  }
  const {from, to, range = 'day'} = values;
  const rfc3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
  if (!rfc3339.test(from ?? '') || !rfc3339.test(to ?? '') || !(Date.parse(from) < Date.parse(to)) || !['hour', 'day', 'week', 'month'].includes(range)) throw Error('请提供有效的 RFC3339 起止时间与账单粒度。');
  const data = await query('/api/billing/get_task_billing_record', {start_time: from, end_time: to, range, ...pagination}, token);
  send(data, normalizeBilling(data.results, values.deployment), {page: +page, pageSize: +pagination.page_size, deploymentFilter: values.deployment});
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
