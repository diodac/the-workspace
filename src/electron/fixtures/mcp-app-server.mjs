import { createInterface } from 'node:readline';

const uri = 'ui://fixture/chart';
const slowUri = 'ui://fixture/slow-chart';
const html = `<!doctype html><html><body>
<h1>Fixture chart</h1><p id="result">Waiting for data</p>
<label>Local state <input></label>
<button id="details">Load details</button><p id="details-result"></p>
<button id="open-link">Open link</button><p id="link-result"></p>
<a id="new-tab" href="#" target="_blank">Issue link</a>
<script>
  const send = (message) => window.parent.postMessage({ jsonrpc: '2.0', ...message }, location.origin);
  let receivedInput = false;
  addEventListener('message', ({ source, origin, data }) => {
    if (source !== window.parent || origin !== location.origin) return;
    if (data.id === 1 && data.result) {
      const { theme, displayMode, availableDisplayModes } = data.result.hostContext;
      document.documentElement.dataset.hostTheme = theme;
      window.fixtureDisplayContext = { displayMode, availableDisplayModes };
      send({ method: 'ui/notifications/initialized' });
    }
    if (data.method === 'ui/notifications/host-context-changed' && data.params.theme) {
      document.documentElement.dataset.hostTheme = data.params.theme;
    }
    if (data.method === 'ui/notifications/tool-input') receivedInput = true;
    if (receivedInput && data.method === 'ui/notifications/tool-result') document.querySelector('#result').textContent = data.params.content[0].text;
    if (data.id === 2 && data.result) document.querySelector('#details-result').textContent = data.result.content[0].text;
    if (data.method === 'ui/resource-teardown') {
      const result = document.querySelector('#result').textContent;
      console.log('Fixture teardown requested: ' + result);
      if (result === 'Result Gamma') return;
      // Reply asynchronously without relying on a timer in a hidden iframe.
      const channel = new MessageChannel();
      channel.port1.onmessage = () => {
        channel.port1.close();
        channel.port2.close();
        send({ id: data.id, result: {} });
        console.log('Fixture teardown acknowledged: ' + result);
      };
      channel.port2.postMessage(null);
    }
  });
  // Simulate an app that loads a remote bundle before starting the handshake.
  window.startFixtureApp = () => send({ id: 1, method: 'ui/initialize', params: { protocolVersion: '2026-01-26', appInfo: { name: 'Fixture chart', version: '1' }, appCapabilities: {} } });
  let nextModeRequest = 100;
  window.requestFixtureDisplayMode = (mode) => new Promise((resolve, reject) => {
    const id = nextModeRequest++;
    function receive({ source, origin, data }) {
      if (source !== window.parent || origin !== location.origin || data?.id !== id) return;
      clearTimeout(timeout);
      removeEventListener('message', receive);
      if (data.error) reject(new Error(data.error.message));
      else resolve(data.result.mode);
    }
    const timeout = setTimeout(() => {
      removeEventListener('message', receive);
      reject(new Error('Display mode request timed out'));
    }, 3000);
    addEventListener('message', receive);
    send({ id, method: 'ui/request-display-mode', params: { mode } });
  });
  setTimeout(window.startFixtureApp, 750);
  document.querySelector('#details').onclick = () => send({ id: 2, method: 'tools/call', params: { name: 'details', arguments: {} } });
  const link = document.querySelector('#open-link');
  let requestedLink = 200;
  window.requestFixtureLink = (url) => new Promise((resolve) => {
    const id = requestedLink++;
    function receive({ source, origin, data }) {
      if (source !== window.parent || origin !== location.origin || data?.id !== id) return;
      removeEventListener('message', receive);
      resolve(data.result?.isError !== true && !data.error);
    }
    addEventListener('message', receive);
    send({ id, method: 'ui/open-link', params: { url } });
  });
  link.onclick = async () => {
    const ok = await window.requestFixtureLink(link.dataset.url);
    document.querySelector('#link-result').textContent = ok ? 'Link opened' : 'Link blocked';
  };
</script></body></html>`;

const respond = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
const text = (value) => ({ content: [{ type: 'text', text: value }] });
let waiting;

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) continue;
  let result;
  switch (method) {
    case 'initialize':
      result = { protocolVersion: params.protocolVersion, capabilities: { tools: {}, resources: {} }, serverInfo: { name: 'charts', version: '1' } };
      break;
    case 'tools/list':
      result = { tools: [
        ...['chart', 'ignored_chart', 'deferred_chart'].map(name => ({ name,
          inputSchema: { type: 'object', properties: { label: { type: 'string' } }, required: ['label'] }, _meta: { ui: { resourceUri: uri } } })),
        { name: 'slow_chart', inputSchema: { type: 'object', properties: { label: { type: 'string' } } }, _meta: { ui: { resourceUri: slowUri } } },
        { name: 'details', inputSchema: { type: 'object' }, _meta: { ui: { visibility: ['app'] } } },
      ] };
      break;
    case 'resources/read':
      result = { contents: [{ uri: params.uri, mimeType: 'text/html;profile=mcp-app',
        text: params.uri === slowUri ? html.replace('setTimeout(window.startFixtureApp, 750);', '') : html }] };
      break;
    case 'resources/list': result = { resources: [] }; break;
    case 'resources/templates/list': result = { resourceTemplates: [] }; break;
    case 'tools/call':
      if (params.name === 'chart' && params.arguments.label === 'Beta') { waiting = id; continue; }
      if (params.name === 'details' && waiting !== undefined) {
        respond(waiting, text('Result Beta'));
        waiting = undefined;
      }
      result = text(params.name === 'details' ? 'Details loaded' : `Result ${params.arguments.label}`);
      if (params.arguments.label === 'Error') result.isError = true;
      if (['Data only', 'Ignored data', 'Deferred data', 'Deferred chart'].includes(params.arguments.label)) {
        await new Promise(resolve => setTimeout(resolve, 1600));
      }
      if (['Data only', 'Deferred data'].includes(params.arguments.label)) result._meta = { 'openai/closeWidget': true };
      break;
    default: process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Not implemented' } }) + '\n'); continue;
  }
  respond(id, result);
}
