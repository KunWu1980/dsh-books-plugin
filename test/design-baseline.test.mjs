/** Static guards for the shared DSH plugin design baseline (see DSH插件设计基线-草案.md). */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const client = fs.readFileSync(fileURLToPath(new URL('../client.js', import.meta.url)), 'utf8');

test('C-01/C-02: only public theme tokens; no internal aliases', () => {
  for (const bad of ['label-tertiary', 'alias-link', 'button-primary-fill', 'label-primary-foreground']) {
    assert.ok(!client.includes(bad), `client should not reference ${bad}`);
  }
  assert.equal(client.includes("faint: 'var(--dsw-alias-label-secondary)'"), true);
});

test('C-03: no auxiliary text under 12px and host font-size fallback is present', () => {
  assert.ok(!/(?:font-size:\s*|fontSize:\s*)(9|10|11)(?:px)?\b/.test(client));
  assert.equal(client.includes('font-size:max(12px,1em)'), true);
});

test('N-05: no native confirm; category deletion uses an accessible dialog', () => {
  assert.equal(client.includes('window.confirm'), false);
  assert.equal(client.includes("role: 'alertdialog'"), true);
  assert.equal(client.includes('confirmDeleteCat'), true);
});

test('focus outline is not suppressed; async feedback and timeouts exist', () => {
  assert.equal(client.includes('outline:none'), false);
  assert.equal(client.includes("role: 'alert'"), true);
  assert.equal(client.includes("role: 'status'"), true);
  assert.equal(client.includes('AbortSignal.timeout(120000)'), true);
});

test('control semantics: every button declares type=button; mode switch exposes pressed state', () => {
  const buttons = (client.match(/h\('button'/g) || []).length;
  const typed = (client.match(/type: 'button'/g) || []).length;
  assert.equal(buttons, typed, 'every h(button) declares type: button');
  assert.equal(client.includes("'aria-pressed': mode === 'local' ? 'true' : 'false'"), true);
  assert.equal(client.includes("'aria-pressed': mode === 'online' ? 'true' : 'false'"), true);
  assert.equal(client.includes("'aria-busy': status === 'loading' ? 'true' : undefined"), true);
});
