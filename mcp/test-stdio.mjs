import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import test from 'node:test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const serverPath = path.join(root, 'mcp', 'stdio-server.mjs');

function roundTrip(messages) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [serverPath], { cwd: root, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`stdio server exited ${code}: ${stderr}`));
        return;
      }
      try {
        resolve(stdout.trim() ? stdout.trim().split(/\r?\n/).map((line) => JSON.parse(line)) : []);
      } catch (error) {
        reject(error);
      }
    });
    child.stdin.end(`${messages.map((message) => JSON.stringify(message)).join('\n')}\n`);
  });
}

test('initialize negotiates supported protocol versions', async () => {
  const responses = await roundTrip([
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } },
    { jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '2999-01-01' } },
    { jsonrpc: '2.0', id: 3, method: 'initialize', params: {} },
  ]);
  assert.equal(responses.length, 3);
  assert.equal(responses[0].result.protocolVersion, '2025-03-26');
  assert.equal(responses[1].result.protocolVersion, '2025-11-25');
  assert.equal(responses[2].result.protocolVersion, '2025-11-25');
  assert.equal(responses[0].result.serverInfo.name, 'ascendus');
});

test('tools/list exposes the five read-only tools', async () => {
  const [response] = await roundTrip([
    { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
  ]);
  assert.deepEqual(
    response.result.tools.map((tool) => tool.name),
    ['search_startups', 'top_growth', 'fan_favorites', 'startup_profile', 'sector_stats'],
  );
  const search = response.result.tools.find((tool) => tool.name === 'search_startups');
  assert.deepEqual(search.inputSchema.properties.corridor.enum, [
    'photon-mountain',
    'space-peak',
    'fusion-canyon',
    'genome-basin',
    'aero-plateau',
    'therma-mesa',
    'elsewhere',
  ]);
  for (const text of ['photonmountain.co', 'spacepeak.co', 'fusioncanyon.co', 'genomebasin.co', 'aeroplateau.co', 'thermamesa.co']) {
    assert.ok(search.inputSchema.properties.corridor.description.includes(text), text);
  }
});

test('search_startups returns a bounded company result', async () => {
  const [response] = await roundTrip([
    { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'search_startups', arguments: { limit: 1 } } },
  ]);
  assert.equal(response.result.structuredContent.count, 1);
  assert.equal(response.result.structuredContent.companies.length, 1);
  assert.ok(response.result.structuredContent.companies[0].id);
});

test('fan_favorites reports collecting status', async () => {
  const [response] = await roundTrip([
    { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'fan_favorites', arguments: {} } },
  ]);
  assert.equal(response.result.structuredContent.status, 'collecting');
  assert.equal(response.result.structuredContent.min_ratings, 10);
  assert.deepEqual(response.result.structuredContent.entries, []);
});
