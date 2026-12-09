import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { installAccountAppearance, sanitizeAppearanceSettings } from '../server/account-appearance.js';
import { createAccountAppearance } from '../client/account-appearance.js';

function memoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, String(value)), removeItem: key => data.delete(key) };
}

async function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'account-appearance-'));
  const file = path.join(dir, 'users.json');
  fs.writeFileSync(file, JSON.stringify([
    { username: 'test-a', token: 'test-token-a', passHash: 'private' },
    { username: 'test-b', token: 'test-token-b', passHash: 'private' },
  ]));
  const app = express();
  app.use(express.json());
  installAccountAppearance(app, {
    readUsers: () => JSON.parse(fs.readFileSync(file, 'utf8')),
    writeUsers: users => fs.writeFileSync(file, JSON.stringify(users)),
  });
  const server = await new Promise(resolve => { const server = app.listen(0, '127.0.0.1', () => resolve(server)); });
  t.after(async () => { await new Promise(resolve => server.close(resolve)); fs.rmSync(dir, { recursive: true, force: true }); });
  const request = (url, options) => fetch(`http://127.0.0.1:${server.address().port}${url}`, options);
  function device(token, settings = {}) {
    const storage = memoryStorage({ 'morph-test:authToken': token, ...settings });
    const errors = [];
    const client = createAccountAppearance({ storage, request, onError: error => errors.push(error.message) });
    return { storage, client, errors };
  }
  return { request, device, file };
}

test('appearance endpoints require authentication and do not expose account secrets', async t => {
  const { request } = await fixture(t);
  assert.equal((await request('/api/account/appearance')).status, 401);
  assert.equal((await request('/api/account/appearance', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ settings: {} }) })).status, 401);
  const response = await request('/api/account/appearance', { headers: { Authorization: 'Bearer test-token-a' } });
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), { username: 'test-a', settings: null });
});

test('skin saved on one device loads on another and persists on disk', async t => {
  const { device, file } = await fixture(t);
  const first = device('test-token-a');
  await first.client.hydrate();
  const skin = JSON.stringify({ shirtId: '12345', accessories: [{ meshId: '67890' }] });
  first.storage.setItem('morph-test:robloxSkin', skin);
  first.storage.setItem('morph-test:col5', '#112233');
  first.storage.setItem('morph-test:equippedMorphs', JSON.stringify({ body: 'test-body' }));
  await first.client.flush();
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8'))[0].appearanceSettings['morph-test:robloxSkin'], skin);
  const second = device('test-token-a');
  await second.client.hydrate();
  assert.equal(second.storage.getItem('morph-test:robloxSkin'), skin);
  assert.equal(second.storage.getItem('morph-test:col5'), '#112233');
  assert.equal(second.storage.getItem('morph-test:equippedMorphs'), null);
  assert.deepEqual(first.errors.concat(second.errors), []);
});

test('switching accounts clears the previous account cache without migrating it', async t => {
  const { device, request } = await fixture(t);
  const user = device('test-token-b', {
    'morph-test:appearanceOwner': 'test-a', 'morph-test:robloxSkin': '{"shirtId":"private-a"}',
    'morph-test:col5': '#ffffff',
  });
  await user.client.hydrate();
  assert.equal(user.storage.getItem('morph-test:robloxSkin'), null);
  assert.equal(user.storage.getItem('morph-test:col5'), null);
  const response = await request('/api/account/appearance', { headers: { Authorization: 'Bearer test-token-b' } });
  assert.equal((await response.json()).settings, null);
});

test('legacy local appearance migrates once and cannot overwrite a saved account skin', async t => {
  const { device } = await fixture(t);
  const first = device('test-token-a', { 'morph-test:robloxSkin': '{"shirtId":"first"}' });
  await first.client.hydrate();
  const second = device('test-token-a', { 'morph-test:robloxSkin': '{"shirtId":"stale"}' });
  await second.client.hydrate();
  assert.equal(second.storage.getItem('morph-test:robloxSkin'), '{"shirtId":"first"}');
});

test('a save only changes the token owner and rejects oversized or invalid input', async t => {
  const { request, file } = await fixture(t);
  const put = settings => request('/api/account/appearance', {
    method: 'PUT', headers: { Authorization: 'Bearer test-token-a', 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'test-b', settings }),
  });
  assert.equal((await put({ 'morph-test:skin': '123', 'morph-test:authToken': 'ignored' })).status, 200);
  const users = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(users[0].appearanceSettings, { 'morph-test:skin': '123' });
  assert.equal(users[1].appearanceSettings, undefined);
  assert.equal((await put({ 'morph-test:skin': {} })).status, 400);
  assert.equal(sanitizeAppearanceSettings({ 'morph-test:skin': 'x'.repeat(40001) }), null);
  assert.equal(sanitizeAppearanceSettings({ 'morph-test:skin': 'я'.repeat(30000) }), null);
});

test('failed hydration cannot overwrite an account and saves stop after logout', async t => {
  const { device } = await fixture(t);
  const bad = device('invalid', { 'morph-test:robloxSkin': '{"shirtId":"stale"}' });
  await bad.client.hydrate();
  assert.equal(bad.storage.getItem('morph-test:robloxSkin'), null);
  assert.equal(bad.errors.length, 1);
  await bad.client.flush();
  assert.equal(bad.errors.length, 1);
  const good = device('test-token-a');
  await good.client.hydrate();
  good.storage.setItem('morph-test:skin', 'unsaved');
  good.storage.removeItem('morph-test:authToken');
  await good.client.flush();
  const fresh = device('test-token-a');
  await fresh.client.hydrate();
  assert.equal(fresh.storage.getItem('morph-test:skin'), null);
});
