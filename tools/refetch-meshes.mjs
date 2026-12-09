/**
 * refetch-meshes.mjs — перекачивает меши манифеста и переконвертирует их
 * актуальным парсером (tools/rbmesh.js по спеке FileMesh).
 *
 * В отличие от fetch-meshes.mjs НЕ пропускает существующие .glb:
 * старые файлы могли быть собраны сломанным конвертером (фан-триангуляция,
 * LOD-мусор, неверный масштаб v1). Сырые байты кэшируются в assets/cache,
 * повторный прогон не ходит в сеть.
 *
 * Запуск:  cd web && npm run refetch-meshes
 * Только локально (без сети): node tools/refetch-meshes.mjs --offline
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseRobloxMesh } from './rbmesh.js';
import { writeGLB } from './glb.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const MESH_DIR = path.join(ROOT, 'assets/meshes');
const CACHE_DIR = path.join(ROOT, 'assets/cache');
const MANIFEST = path.join(ROOT, 'assets/morphs.json');
const PROGRESS_PATH = path.join(ROOT, 'assets/.refetch-progress.json');
const OFFLINE = process.argv.includes('--offline');

async function writeProgress(data) {
  await fs.writeFile(PROGRESS_PATH, JSON.stringify({ ...data, updatedAt: Date.now() })).catch(() => {});
}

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
const COOKIE_HEADER = cookie
  ? (cookie.startsWith('.ROBLOSECURITY=') ? cookie : `.ROBLOSECURITY=${cookie}`)
  : null;

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36';

async function fetchAsset(id, attempt = 0) {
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
          if (loc.includes('encoding=gzip')) {
            const { gunzipSync } = await import('node:zlib');
            try { buf = gunzipSync(buf); } catch { /* уже распаковано */ }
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
  }

  const res = await fetch(`https://assetdelivery.roblox.com/v1/asset/?id=${id}`, {
    headers: { Cookie: COOKIE_HEADER, 'User-Agent': UA },
    signal: AbortSignal.timeout(30000),
  });
  if (res.status === 401 || res.status === 403) throw new Error('credentials-rejected');
  if (res.status === 404) throw new Error('asset-not-found');
  if (res.status === 429 && attempt < 5) {
    await new Promise((r) => setTimeout(r, 3000 * (attempt + 1)));
    return fetchAsset(id, attempt + 1);
  }
  if (!res.ok) throw new Error(`http-${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}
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

async function unwrap(buf) {
  if (buf.length > 4 && buf.readUInt32LE(0) === 0x04034b50) {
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
await fs.mkdir(CACHE_DIR, { recursive: true });

console.log(`мешей в манифесте: ${ids.length}${OFFLINE ? ' (offline)' : ''}`);

let ok = 0, cached = 0, failed = 0;
const failures = [];
const report = [];

await writeProgress({ running: true, done: 0, total: ids.length, ok: 0, failed: 0, currentId: null });

for (const [i, id] of ids.entries()) {
  const out = path.join(MESH_DIR, `${id}.glb`);
  const cachePath = path.join(CACHE_DIR, `${id}.bin`);
  try {
    let raw = null;
    try {
      raw = await fs.readFile(cachePath);
      cached += 1;
    } catch {
      if (OFFLINE) throw new Error('no-cache-offline');
      if (!COOKIE_HEADER) throw new Error('no-credentials');
      raw = await fetchWithRetry(id);
      await fs.writeFile(cachePath, raw).catch(() => {});
      await new Promise((r) => setTimeout(r, 350));
    }

    const { buf, kind } = await unwrap(raw);
    if (kind !== 'mesh') throw new Error(kind);

    const parsed = parseRobloxMesh(buf);
    const glb = writeGLB(parsed);
    await fs.writeFile(out, glb);
    ok += 1;
    const line = `${id}: ${parsed.version} ${parsed.vertices.length}v ${parsed.triangles.length}t ${(glb.length / 1024).toFixed(0)}KB`;
    report.push(line);
    console.log(`[${i + 1}/${ids.length}] ${line}`);
  } catch (err) {
    failed += 1;
    failures.push({ id, error: err.message });
    console.log(`[${i + 1}/${ids.length}] ${id} — FAIL ${err.message}`);
  }
  await writeProgress({ running: true, done: i + 1, total: ids.length, ok, failed, currentId: id });
}

await writeProgress({ running: false, done: ids.length, total: ids.length, ok, failed, currentId: null });

console.log(`\nготово: ${ok} сконвертировано (${cached} из кэша), ${failed} ошибок`);
if (failures.length) {
  console.log('\nошибки:');
  for (const f of failures) console.log(`  ${f.id}: ${f.error}`);
}
await fs.writeFile(path.join(ROOT, 'logs', 'refetch-report.json'), JSON.stringify({ ok, cached, failed, failures, report }, null, 2)).catch(() => {});
process.exit(failed === 0 ? 0 : 1);