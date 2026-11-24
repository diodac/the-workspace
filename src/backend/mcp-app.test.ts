import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readMcpApps } from '../shared/mcp-app';

const id = '50fc8c33-859e-4bbc-9b50-eeab23820ce3';
const session = '2090df09-af7c-4e16-a746-a82349b560cb';
const url = `http://localhost:8378/?session=${session}`;
const app = { id, url, server: 'example-metrics', tool: 'get_sample_metric' };

test('MCP views accept only the adapter session URL format and deduplicate session IDs', () => {
  const rejected = [
    `http://localhost.evil.test:8378/?session=${session}`,
    `http://localhost@evil.test:8378/?session=${session}`,
    `https://localhost:8378/?session=${session}`,
    `http://localhost:8378/admin?session=${session}`,
    `http://localhost:8378/?session=${session}&redirect=/admin`,
    `http://localhost:65536/?session=${session}`,
    `http://localhost:8378/?session=not-a-token`,
    `${url}\n`,
    'file:///tmp/chart.html',
  ];
  const otherId = 'cd31c6b5-d7b4-462d-8221-4f49c55a3c19';
  assert.deepEqual(readMcpApps(rejected.map(url => ({ ...app, url }))), []);
  assert.deepEqual(readMcpApps([app, { ...app, tool: 'other' }, { ...app, id: `${id}\n` }, { ...app, id: otherId }]), [app, { ...app, id: otherId }]);
});
