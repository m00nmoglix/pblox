/**
 * smoke.mjs — проверка системы без браузера.
 *
 * 1. GET /api/health, /api/morphs, /api/morphs/:id
 * 2. два WS-клиента: join, snapshot, morph-бродкаст, tick с позицией
 * 3. POST /api/import валидация (отказ на мусор)
 *
 * Запуск: node tools/smoke.mjs
 */
const BASE = process.env.BASE || 'http://localhost:8080';
const WS_BASE = BASE.replace(/^http/, 'ws');

let passed = 0;
let failed = 0;

function check(name, condition, extra = '') {
  if (condition) {
    passed += 1;
    console.log(`  ok   ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL ${name}${extra ? ` — ${extra}` : ''}`);
  }
}

async function getJson(path) {
  const res = await fetch(BASE + path);
  const body = await res.json().catch(() => null);
  return { status: res.status, body };
}

function openClient(name) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${WS_BASE}/ws?name=${encodeURIComponent(name)}`);
    const events = [];
    ws.addEventListener('message', (e) => {
      try {
        events.push(JSON.parse(e.data));
      } catch {
        /* мусор игнорируем */
      }
    });
    ws.addEventListener('open', () => resolve({ ws, events }));
    ws.addEventListener('error', () => reject(new Error('ws-error')));
    setTimeout(() => reject(new Error('ws-timeout')), 5000);
  });
}

async function waitFor(events, predicate, ms = 3000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const hit = events.find(predicate);
    if (hit) return hit;
    await new Promise((r) => setTimeout(r, 25));
  }
  return null;
}

console.log('\n── HTTP ──');
const health = await getJson('/api/health');
check('health 200', health.status === 200);
check('health.ok', health.body?.ok === true);
check('morphs > 0', (health.body?.morphs ?? 0) > 0, `morphs=${health.body?.morphs}`);

const morphs = await getJson('/api/morphs');
check('morphs 200', morphs.status === 200);
check('морфов >= 10', (morphs.body?.morphs?.length ?? 0) >= 10, `got=${morphs.body?.morphs?.length}`);

const list = morphs.body?.morphs ?? [];
const groups = new Set(list.map((m) => m.group));
check('все 10 групп', groups.size === 10, `groups=${[...groups].join(',')}`);

const slots = new Set(list.map((m) => m.slot));
check('слоты разные', slots.size >= 4, `slots=${[...slots].join(',')}`);

const withParts = list.filter((m) => (m.sections ?? []).some((s) => s.parts.length > 0));
check('есть морф с частями', withParts.length > 0, `с частями=${withParts.length}`);
check(
  'cframe = 12 чисел',
  withParts.every((m) => m.sections.every((s) => s.parts.every((p) => Array.isArray(p.cframe) && p.cframe.length === 12))),
);

const firstId = withParts[0]?.id;
if (firstId) {
  const one = await getJson(`/api/morphs/${encodeURIComponent(firstId)}`);
  check('morph by id 200', one.status === 200);
  check('id совпал', one.body?.id === firstId);
}
const none = await getJson('/api/morphs/does-not-exist');
check('404 на несуществующий', none.status === 404);

const badAsset = await getJson('/api/asset/..%2F..%2Fetc%2Fpasswd');
check('патч-траверсал отбит', badAsset.status === 400 || badAsset.status === 404, `status=${badAsset.status}`);

console.log('\n── WebSocket ──');
const a = await openClient('tester-a');
check('клиент A подключился', a.ws.readyState === 1);

const welcomeA = await waitFor(a.events, (e) => e.t === 'welcome');
check('A получил welcome', Boolean(welcomeA));
check('welcome несёт id', typeof welcomeA?.you?.id === 'string');

const b = await openClient('tester-b');
const welcomeB = await waitFor(b.events, (e) => e.t === 'welcome');
check('B получил welcome', Boolean(welcomeB));

const joinSeenByA = await waitFor(a.events, (e) => e.t === 'join');
check('A видит join B', Boolean(joinSeenByA));

const snapshotB = await waitFor(b.events, (e) => e.t === 'snapshot');
check('B получил snapshot с A', Array.isArray(snapshotB?.players) && snapshotB.players.length >= 1);

a.ws.send(JSON.stringify({ t: 'move', position: [3, 0, -2], yaw: 1.2 }));
// Тик 20 Гц: ждём снапшот, где у A уже новая позиция, а не первый
// попавшийся (первый может быть до применения move).
const tick = await waitFor(
  b.events,
  (e) =>
    e.t === 'tick' &&
    e.players.some((p) => p.id === welcomeA.you.id && p.position[0] === 3 && p.position[2] === -2),
  4000,
);
check('B получает tick с A', Boolean(tick));
const me = tick?.players.find((p) => p.id === welcomeA.you.id);
check('позиция дошла', me?.position?.[0] === 3 && me?.position?.[2] === -2, JSON.stringify(me?.position ?? null));

const morphId = withParts[0]?.id;
const morphSlot = withParts[0]?.slot;
a.ws.send(JSON.stringify({ t: 'morph', slot: morphSlot, morphId }));
const morphSeen = await waitFor(b.events, (e) => e.t === 'morph' && e.morphId === morphId);
check('B видит morph A', Boolean(morphSeen), `slot=${morphSlot}`);

a.ws.send(JSON.stringify({ t: 'morph', slot: 'body', morphId: 'nope:nothing' }));
const errSeen = await waitFor(a.events, (e) => e.t === 'error' && e.code === 'morph-not-found');
check('отбит несуществующий морф', Boolean(errSeen));

a.ws.send(JSON.stringify({ t: 'morph', slot: 'nonsense', morphId: null }));
const badSlot = await waitFor(a.events, (e) => e.t === 'error' && e.code === 'bad-slot');
check('отбит мусорный слот', Boolean(badSlot));

a.ws.send(JSON.stringify({ t: 'move', position: [1e9, 1e9, 1e9], yaw: 0 }));
const clamped = await waitFor(b.events, (e) =>
  e.t === 'tick' && e.players.some((p) => p.id === welcomeA.you.id && p.position[0] <= 5000),
);
check('позиция клампится', Boolean(clamped));

b.ws.close();
const leaveSeen = await waitFor(a.events, (e) => e.t === 'leave');
check('A видит leave B', Boolean(leaveSeen));

a.ws.close();

console.log('\n── Импорт ──');
const badImport = await fetch(BASE + '/api/import', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ nope: true }),
});
check('импорт мусора отбит', badImport.status === 400, `status=${badImport.status}`);

console.log(`\n${failed === 0 ? 'ВСЁ ЗЕЛЁНОЕ' : 'ЕСТЬ ПАДЕНИЯ'}: ${passed} ok / ${failed} fail\n`);
process.exit(failed === 0 ? 0 : 1);