/**
 * assets.js — единая точка выдачи ассетов клиенту.
 *
 * Два источника, в порядке приоритета:
 *   1. локальный файл (assets/meshes/<id>.glb) — если плагин уже выкачал
 *   2. rbxassetid через Roblox CDN (только если в env есть куки)
 *
 * Куки НИКОГДА не уходят клиенту и НИКОГДА не пишутся в файл.
 * Наружу отдаём либо байты модели, либо JSON-ошибку с кодом.
 */
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseRobloxMeshAsync } from '../tools/rbmesh.js';
import { writeGLB } from '../tools/glb.js';
import { extractMeshFromContainer, extractCharacterMeshData, extractAccessoryData } from '../tools/rbxm.js';

const MESH_DIR = path.resolve('assets/meshes');
const CACHE_DIR = path.resolve('assets/cache');
const CDN = (process.env.ASSET_CDN_PREFIX || '').replace(/\/+$/, '');

async function fetchCdnBuffer(relPath) {
  if (!CDN) return null;
  try {
    const res = await fetch(`${CDN}/${relPath}`, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    return buf.length > 0 ? buf : null;
  } catch {
    return null;
  }
}
const ROBLOX_ASSET = 'https://assetdelivery.roblox.com/v1/asset/';

// Числовые id Roblox, реконструкции юнионов "union-*" ИЛИ базовые R6-меши "r6-*".
// Экранирование путей до того, как что-то откроем.
const ID_RE = /^(\d{1,20}|union-[a-zA-Z0-9_-]{1,48}|r6-[a-z0-9-]{1,24})$/;
export const isValidAssetId = (id) => ID_RE.test(String(id ?? ''));

let envCookieCache;
function readCookieFromEnvFile() {
  if (envCookieCache !== undefined) return envCookieCache;
  envCookieCache = null;
  const candidates = [
    path.resolve('.env'),
    path.resolve(import.meta.dirname, '../.env'),
  ];
  for (const p of candidates) {
    try {
      const txt = fsSync.readFileSync(p, 'utf8');
      for (const line of txt.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const m = trimmed.match(/^ROBLOX_COOKIE\s*=\s*(.+)$/);
        if (m) {
          let val = m[1].trim();
          if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
            val = val.slice(1, -1);
          }
          envCookieCache = val;
          return envCookieCache;
        }
      }
    } catch {
      // ignore missing .env
    }
  }
  return null;
}

function cookieHeader() {
  const raw = process.env.ROBLOX_COOKIE || readCookieFromEnvFile();
  if (!raw || raw.length < 50) return null;
  // Принимаем и "_|WARNING..." и полную строку с именем.
  const value = raw.startsWith('.ROBLOSECURITY=') ? raw.slice('.ROBLOSECURITY='.length) : raw;
  return `.ROBLOSECURITY=${value}`;
}

export const hasCredentials = () => cookieHeader() !== null;

async function readLocal(id) {
  // Порядок: готовый .glb → готовый .obj → сырой Roblox .mesh → контейнер.
  for (const ext of ['glb', 'obj']) {
    try {
      const buf = await fs.readFile(path.join(MESH_DIR, `${id}.${ext}`));
      return { buf, ext };
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  }

  // Сырой .mesh прямо из Studio / assetdelivery — конвертим в .glb на месте.
  try {
    const raw = await fs.readFile(path.join(MESH_DIR, `${id}.mesh`));
    const glb = meshToGlb(raw);
    if (glb) return { buf: glb, ext: 'glb', convertedFrom: 'mesh' };
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }

  // .rbxm / .rbxmx из Studio (Save to File): вытаскиваем .mesh из контейнера.
  for (const ext of ['rbxm', 'rbxmx']) {
    try {
      const raw = await fs.readFile(path.join(MESH_DIR, `${id}.${ext}`));
      const inner = extractMeshFromContainer(raw);
      if (!inner) {
        console.warn(`[assets] ${id}.${ext}: меша внутри не нашлось`);
        continue;
      }
      const glb = await meshToGlb(inner);
      if (glb) return { buf: glb, ext: 'glb', convertedFrom: ext };
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  }

  if (CDN) {
    const buf = await fetchCdnBuffer(`meshes/${id}.glb`);
    if (buf) return { buf, ext: 'glb' };
  }

  return null;
}

/**
 * .mesh → .glb. Возвращает null, если формат не распознан.
 */
async function meshToGlb(raw) {
  try {
    const parsed = await parseRobloxMeshAsync(raw, { repair: true });
    return Buffer.from(writeGLB(parsed));
  } catch (err) {
    console.warn('[assets] .mesh не разобрался:', err.message);
    return null;
  }
}

async function readCache(id) {
  try {
    return await fs.readFile(path.join(CACHE_DIR, `${id}.bin`));
  } catch {
    return fetchCdnBuffer(`cache/${id}.bin`);
  }
}

async function writeCache(id, buf) {
  await fs.mkdir(CACHE_DIR, { recursive: true });
  await fs.writeFile(path.join(CACHE_DIR, `${id}.bin`), buf).catch(() => {});
}

/**
 * Тянет .rbxm/.mesh байты с Roblox. Возвращает { ok, status, buf, message }.
 * Никаких Promise.reject с куки в стеке — только код ошибки.
 */
async function fetchRemote(id, attempt = 0) {
  const cookie = cookieHeader();
  if (!cookie) return { ok: false, status: 503, message: 'no-credentials' };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    const res = await fetch(`${ROBLOX_ASSET}?id=${encodeURIComponent(id)}`, {
      headers: {
        Cookie: cookie,
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36',
        Accept: '*/*',
      },
      redirect: 'follow',
      signal: controller.signal,
    });

    if (res.status === 401 || res.status === 403) {
      return { ok: false, status: 401, message: 'credentials-rejected' };
    }
    if (res.status === 404) return { ok: false, status: 404, message: 'asset-not-found' };
    if (!res.ok) {
      if (attempt < 1 && (res.status === 429 || res.status >= 500)) {
        clearTimeout(timer);
        await new Promise((r) => setTimeout(r, 600));
        return fetchRemote(id, attempt + 1);
      }
      return { ok: false, status: 502, message: `upstream-${res.status}` };
    }

    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length === 0) return { ok: false, status: 502, message: 'empty-body' };
    const head = buf.subarray(0, 16).toString('latin1');
    if (/^(?:version\s+|v\d+\.\d{2})/.test(head)) {
      const glb = await meshToGlb(buf);
      if (glb) {
        await writeCache(id, glb);
        return { ok: true, status: 200, buf: glb, ext: 'glb' };
      }
    }
    await writeCache(id, buf);
    return { ok: true, status: 200, buf };
  } catch (err) {
    if (attempt < 1) {
      clearTimeout(timer);
      await new Promise((r) => setTimeout(r, 600));
      return fetchRemote(id, attempt + 1);
    }
    const message = err.name === 'AbortError' ? 'upstream-timeout' : 'upstream-error';
    return { ok: false, status: 504, message };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Главный вход. Возвращает { ok, status, buf?, message?, source? }.
 */
export async function getAsset(id) {
  if (!isValidAssetId(id)) return { ok: false, status: 400, message: 'bad-asset-id' };
  const key = String(id);

  const local = await readLocal(key);
  if (local) {
    return { ok: true, status: 200, buf: local.buf, source: 'local', ext: local.ext };
  }

  // Юнионы — только локальные реконструкции, в CDN их нет.
  if (key.startsWith('union-')) {
    return { ok: false, status: 404, message: 'union-not-reconstructed' };
  }

  const cached = await readCache(key);
  if (cached) {
    const head = cached.subarray(0, 16).toString('latin1');
    if (/^(?:version\s+|v\d+\.\d{2})/.test(head)) {
      const glb = await meshToGlb(cached);
      if (glb) {
        await writeCache(key, glb);
        return { ok: true, status: 200, buf: glb, source: 'cache', ext: 'glb' };
      }
    }
    return { ok: true, status: 200, buf: cached, source: 'cache', ext: cached.subarray(0, 4).toString('ascii') === 'glTF' ? 'glb' : undefined };
  }

  const remote = await fetchRemote(key);
  if (remote.ok) return { ...remote, source: 'remote' };
  return remote;
}

const r6BodyMeshCache = new Map();
const rbxAccessoryCache = new Map();

/**
 * По assetId части тела (Torso / Arm / Leg) возвращает { meshId, baseTextureId, overlayTextureId } или null.
 */
export async function resolveR6CharacterMeshData(assetId) {
  const key = String(assetId ?? '');
  if (!/^\d{1,20}$/.test(key)) return null;
  if (r6BodyMeshCache.has(key)) return r6BodyMeshCache.get(key);

  const cookie = cookieHeader();
  const headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36',
    Accept: '*/*',
  };
  if (cookie) headers.Cookie = cookie;
  try {
    const res = await fetch(`${ROBLOX_ASSET}?id=${encodeURIComponent(key)}`, {
      headers,
      redirect: 'follow',
      signal: AbortSignal.timeout(12000),
    });
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    const data = extractCharacterMeshData(buf);
    r6BodyMeshCache.set(key, data);
    return data;
  } catch {
    return null;
  }
}

/**
 * По assetId аксессуара Roblox возвращает { id, name, meshId, textureId, scale, attachmentName, attachmentCFrame } или null.
 */
export async function resolveAccessory(assetId) {
  const key = String(assetId ?? '');
  if (!/^\d{1,20}$/.test(key)) return null;
  if (rbxAccessoryCache.has(key)) return rbxAccessoryCache.get(key);

  const cookie = cookieHeader();
  const headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36',
    Accept: '*/*',
  };
  if (cookie) headers.Cookie = cookie;
  try {
    const res = await fetch(`${ROBLOX_ASSET}?id=${encodeURIComponent(key)}`, {
      headers,
      redirect: 'follow',
      signal: AbortSignal.timeout(12000),
    });
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    const parsed = extractAccessoryData(buf);
    const out = parsed ? { id: key, ...parsed } : null;
    rbxAccessoryCache.set(key, out);
    return out;
  } catch {
    return null;
  }
}

/**
 * Загружает текстуру (Decal / Texture / MeshPart.TextureID / Particle) из Roblox CDN с кэшем на диск.
 */
export async function getTexture(id) {
  const key = String(id ?? '');
  if (!/^\d{1,20}$/.test(key)) return { ok: false, status: 400, message: 'bad-texture-id' };

  const texPath = path.join(CACHE_DIR, `${key}.tex`);
  try {
    const cached = await fs.readFile(texPath);
    if (cached.length > 0) return { ok: true, status: 200, buf: cached, source: 'cache' };
  } catch { /* miss */ }

  if (CDN) {
    const cdnTex = await fetchCdnBuffer(`cache/${key}.tex`);
    if (cdnTex) return { ok: true, status: 200, buf: cdnTex, source: 'cdn' };
  }

  const cookie = cookieHeader();
  const texHeaders = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36',
    Accept: '*/*',
  };
  if (cookie) texHeaders.Cookie = cookie;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch(`${ROBLOX_ASSET}?id=${encodeURIComponent(key)}`, {
      headers: texHeaders,
      redirect: 'follow',
      signal: controller.signal,
    });
    if (res.status === 401 || res.status === 403) return { ok: false, status: 401, message: 'credentials-rejected' };
    if (res.status === 404) return { ok: false, status: 404, message: 'texture-not-found' };
    if (!res.ok) return { ok: false, status: 502, message: `upstream-${res.status}` };

    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length === 0) return { ok: false, status: 502, message: 'empty-body' };
    // Если это XML-шаблон (Shirt / Pants / Face), вытаскиваем внутренний id текстуры
    if (buf.slice(0, 16).toString('utf8').includes('<roblox')) {
      const xml = buf.toString('utf8');
      const m = xml.match(/(?:rbxassetid:\/\/|[?&]id=)(\d{4,20})/);
      if (m && m[1] !== key) {
        return getTexture(m[1]);
      }
    }
    await fs.mkdir(CACHE_DIR, { recursive: true });
    await fs.writeFile(texPath, buf).catch(() => {});
    return { ok: true, status: 200, buf, source: 'remote' };
  } catch (err) {
    return { ok: false, status: 504, message: err.name === 'AbortError' ? 'upstream-timeout' : 'upstream-error' };
  } finally {
    clearTimeout(timer);
  }
}

/** Проверка состояния куки, без утечки значения. */
export async function credentialStatus() {
  const cookie = cookieHeader();
  if (!cookie) return { configured: false, valid: false, reason: 'not-set' };

  try {
    const res = await fetch('https://users.roblox.com/v1/users/authenticated', {
      headers: { Cookie: cookie, Accept: 'application/json' },
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return { configured: true, valid: false, reason: `http-${res.status}` };
    const data = await res.json();
    return { configured: true, valid: true, userId: data.id, name: data.name };
  } catch {
    return { configured: true, valid: false, reason: 'network' };
  }
}

export { MESH_DIR, CDN };