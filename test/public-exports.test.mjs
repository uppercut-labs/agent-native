import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import * as core from '../dist/index.js';
import * as registry from '@uppercut-labs/agent-native/registry';

test('public registry subpath exposes registration APIs but no direct handler invocation', () => {
  assert.deepEqual(Object.keys(registry).sort(), [
    'CapabilityRegistryError',
    'bindCapability',
    'createCapabilityRegistry',
  ]);
  assert.equal('invokeBindingHandler' in registry, false);
  assert.equal('invokeRegisteredBinding' in registry, false);
});

test('package exports block direct imports of the internal binding invoker', async () => {
  await assert.rejects(import('@uppercut-labs/agent-native/dist/core/binding-internal.js'), {
    code: 'ERR_PACKAGE_PATH_NOT_EXPORTED',
  });
});

test('MCP stdio is its own subpath and keeps Node streams out of the remote MCP entry', async () => {
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(manifest.exports['./mcp/stdio'].import, './dist/mcp-stdio.js');
  assert.equal('serveMcpStdio' in core, false);
  for (const file of ['mcp.js', 'mcp-core.js']) {
    const source = await readFile(new URL(`../dist/${file}`, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /from ['"]node:/);
    assert.doesNotMatch(source, /@modelcontextprotocol\/server\/stdio/);
  }
});

test('the security subpath loads without optional peers, Node modules or an agent SDK', async () => {
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(manifest.exports['./security'].import, './dist/security.js');
  assert.equal('runInjectionScenario' in core, false);
  for (const file of ['security.js', 'security-scenarios.js', 'security-rule-scenarios.js']) {
    const source = await readFile(new URL(`../dist/${file}`, import.meta.url), 'utf8');
    assert.deepEqual(
      [...source.matchAll(/from ['"]([^'"]+)['"]/g)].filter(([, from]) => !from.startsWith('./')),
      [],
    );
  }
});

test('MCP Apps remains an optional isolated package surface', async () => {
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(manifest.exports['./mcp-apps'].import, './dist/mcp-apps.js');
  assert.equal(manifest.peerDependenciesMeta['@modelcontextprotocol/ext-apps'].optional, true);
  assert.equal('createMcpAppsHandler' in core, false);
});
