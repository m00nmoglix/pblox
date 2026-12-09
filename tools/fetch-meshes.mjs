/**
 * fetch-meshes.mjs — скачивает все 37 meshId из манифеста в assets/meshes/*.glb
 *
 * Что делает:
 *   1. читает assets/morphs.json → meshIds
 *   2. тянет через assetdelivery (кука из process.env.ROBLOX_COOKIE)
 *   3. разбирает .rbxm/.mesh (RBX binary) → glTF (.glb)
 *
 * Запуск:
 *   cd web
 *   $env:ROBLOX_COOKIE="<значение>"
 *   node tools/fetch-meshes.mjs
 *
 * Либо через .env:  npm run fetch-meshes
 *
 * Формат Roblox mesh — версии 1..7, все с бинарным заголовком.
 * Разбор: tools/rbmesh.js
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseRobloxMesh } from './rbmesh.js';
import { writeGLB } from './glb.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const MESH_DIR = path.join(ROOT, 'assets/meshes');
const MANIFEST = path.join(ROOT, 'assets/morphs.json');
const ROBLOX_ASSET = 'https://assetdelivery.roblox.com/v1/asset/';

/** Читает .env вручную: --env-file бывает не у всех версий node. */
async function readEnvValue(key) {
  if (process.env[key]) return process.env[key];
  try {
    const raw = await fs.readFile(path.join(ROOT, '.env'), 'utf8');
    const match = raw.match(new RegExp(`^${key}=(.*)$`, 'm'));
    if (!match) return null;
    return match[1].replace(/\r$/, '').trim().replace(/^["']|["']$/g, '');
  } catch {
    return null;
  }
}

const cookie = await readEnvValue('ROBLOX_COOKIE');
if (!cookie) {
  console.error('нет ROBLOX_COOKIE — ни в окружении, ни в web/.env');
  console.error('добавь в web/.env строку:  ROBLOX_COOKIE=<значение из браузера>');
  process.exit(1);
}
const COOKIE_HEADER = cookie.startsWith('.ROBLOSECURITY=') ? cookie : `.ROBLOSECURITY=${cookie}`;

/**
 * Два способа достать байты:
 *   1. v2/assetId/<id> → JSON с подписанной ссылкой на rbxcdn (устойчивее)
 *   2. v1/asset/?id=<id> → прямой поток (проще, но чаще лимитит)
 * Пробуем оба, v2 первым.
 */
async function fetchAsset(id, attempt = 0) {
  const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36';

  // ── v2: подписанная ссылка ───────────────────────────────────────────
  try {
    const meta = await fetch(`https://assetdelivery.roblox.com/v2/assetId/${id}`, {
      headers: { Cookie: COOKIE_HEADER, 'User-Agent': UA },
      signal: AbortSignal.timeout(15000),
    });
    if (meta.ok) {
      const json = await meta.json();
      const loc = json.locations?.[0]?.location;
      if (loc) {
        const res = await fetch(loc, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(30000) });
        if (res.ok) {
          let buf = Buffer.from(await res.arrayBuffer());
          // rbxcdn отдаёт gzip с явным encoding=gzip в URL
          if (loc.includes('encoding=gzip')) {
            const { gunzipSync } = await import('node:zlib');
            try {
              buf = gunzipSync(buf);
            } catch {
              /* уже распаковано */
            }
          }
          if (buf.length > 64) return buf;
        }
      }
    } else if (meta.status === 401 || meta.status === 403) {
      if (attempt < 2) {
        await new Promise((r) => setTimeout(r, 1200));
        return fetchAsset(id, attempt + 1);
      }
      throw new Error('credentials-rejected');
    }
  } catch (err) {
    if (String(err.message) === 'credentials-rejected') throw err;
    // сеть — пробуем v1
  }

  // ── v1: прямой поток ────────────────────────────────────────────────
  const res = await fetch(`https://assetdelivery.roblox.com/v1/asset/?id=${id}`, {
    headers: { Cookie: COOKIE_HEADER, 'User-Agent': UA, Accept: '*/*' },
    redirect: 'follow',
    signal: AbortSignal.timeout(30000),
  });

  if ((res.status === 401 || res.status === 403) && attempt < 4) {
    await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
    return fetchAsset(id, attempt + 1);
  }
  if (res.status === 401 || res.status === 403) throw new Error('credentials-rejected');
  if (res.status === 404) throw new Error('asset-not-found');
  if (res.status === 429 && attempt < 5) {
    await new Promise((r) => setTimeout(r, 3000 * (attempt + 1)));
    return fetchAsset(id, attempt + 1);
  }
  if (!res.ok) throw new Error(`http-${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

/**
 * Сетевой слой CDN флапает (ConnectTimeoutError на отдельных нодах).
 * Оборачиваем с ретраями и паузой — без бесконечных повторов.
 */
async function fetchWithRetry(id, attempts = 3) {
  let lastErr = null;
  for (let i = 0; i < attempts; i += 1) {
    try {
      return await fetchAsset(id);
    } catch (err) {
      lastErr = err;
      const message = String(err?.message ?? '');
      const cause = String(err?.cause?.code ?? err?.cause?.message ?? '');
      const retryable =
        message.includes('fetch failed') ||
        cause.includes('CONNECT_TIMEOUT') ||
        cause.includes('UND_ERR') ||
        message.startsWith('http-5');
      if (!retryable) throw err;
      await new Promise((r) => setTimeout(r, 800 * (i + 1)));
    }
  }
  throw lastErr ?? new Error('fetch-failed');
}

/**
 * Roblox может отдать ZIP-архив (несколько ассетов) или голый mesh.
 * ZIP начинается с "PK\x03\x04".
 */
async function unwrap(buf) {
  if (buf.length > 4 && buf.readUInt32LE(0) === 0x04034b50) {
    // ZIP: ищем внутри файла с расширением .mesh
    const { default: AdmZip } = await import('adm-zip').catch(() => ({ default: null }));
    if (!AdmZip) return { buf, kind: 'zip-needs-adm-zip' };
    const zip = new AdmZip(buf);
    const entry = zip.getEntries().find((e) => /\.mesh$/i.test(e.entryName));
    if (!entry) return { buf, kind: 'zip-no-mesh' };
    return { buf: entry.getData(), kind: 'mesh' };
  }
  return { buf, kind: 'mesh' };
}

const manifest = JSON.parse(await fs.readFile(MANIFEST, 'utf8'));
const ids = manifest.meshIds ?? [];
await fs.mkdir(MESH_DIR, { recursive: true });

console.log(`мешей в манифесте: ${ids.length}`);

let ok = 0;
let skipped = 0;
let failed = 0;
const failures = [];

for (const [i, id] of ids.entries()) {
  const out = path.join(MESH_DIR, `${id}.glb`);
  try {
    await fs.access(out);
    skipped += 1;
    process.stdout.write(`\r[${i + 1}/${ids.length}] ${id} — уже есть        `);
    continue;
  } catch {
    /* нет файла — качаем */
  }

  try {
    const raw = await fetchWithRetry(id);
    const { buf, kind } = await unwrap(raw);
    if (kind !== 'mesh') throw new Error(kind);

    const parsed = parseRobloxMesh(buf, { repair: true });
    const glb = writeGLB(parsed);
    await fs.writeFile(out, glb);
    ok += 1;
    process.stdout.write(
      `\r[${i + 1}/${ids.length}] ${id} — ${parsed.vertices.length}v ${parsed.triangles.length}t ${(glb.length / 1024).toFixed(0)}KB ok     `,
    );
  } catch (err) {
    failed += 1;
    failures.push({ id, error: err.message });
    process.stdout.write(`\r[${i + 1}/${ids.length}] ${id} — FAIL ${err.message}     `);
  }

  // Пауза между запросами: assetdelivery лимитирует по сессии.
  await new Promise((r) => setTimeout(r, 350));
}

console.log('\n');
console.log(`готово: ${ok} скачано, ${skipped} уже было, ${failed} ошибок`);
if (failures.length) {
  console.log('\nошибки:');
  for (const f of failures) console.log(`  ${f.id}: ${f.error}`);
}
process.exit(failed === 0 ? 0 : 1);