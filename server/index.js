/**
 * index.js — HTTP + WebSocket.
 *
 * HTTP:
 *   GET /api/health          — жив ли сервер + статус куки (без значения)
 *   GET /api/morphs          — каталог
 *   GET /api/morphs/:id      — один морф
 *   GET /api/asset/:id       — байты меша (сначала локально, потом CDN)
 *   GET /api/mesh-index      — все meshId разом (для предзагрузки)
 *   static: /               — web/client
 *
 * WS: /ws  (протокол в protocol.js)
 */
import express from 'express';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { parseEnv } from 'node:util';
import { installAccountAppearance } from './account-appearance.js';
import { WebSocketServer } from 'ws';

import { getAsset, getTexture, credentialStatus, hasCredentials, isValidAssetId, resolveR6CharacterMeshData, resolveAccessory } from './assets.js';

// Helper: fetch with exponential backoff retries for transient errors (e.g., 429, network issues).
async function fetchWithRetry(url, options = {}, retries = 3, backoff = 1000) {
  try {
    const response = await fetch(url, options);
    // Retry on rate limit (429) or server errors (5xx) or timeout (408).
    if (!response.ok && (response.status === 429 || (response.status >= 500 && response.status < 600) || response.status === 408)) {
      if (retries > 0) {
        const retryAfter = Number(response.headers.get('retry-after'));
        const waitMs = Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter * 1000, 10000) : backoff;
        console.warn(`Fetch failed ${response.status}, retrying ${retries} more times after ${waitMs}ms`);
        await new Promise((r) => setTimeout(r, waitMs));
        return fetchWithRetry(url, options, retries - 1, backoff * 2);
      }
    }
    return response;
  } catch (err) {
    if (retries > 0) {
      console.warn(`Fetch error ${err.message}, retrying ${retries} more times after ${backoff}ms`);
      await new Promise((r) => setTimeout(r, backoff));
      return fetchWithRetry(url, options, retries - 1, backoff * 2);
    }
    throw err;
  }
}

import { getManifest, getMorph, morphsBySlot, allMeshIds } from './morphs.js';
import { getSkins, saveSkin } from './skins.js';
import { createPlayer, sanitizeTransform, clampName, sanitizeRobloxSkin } from './state.js';
import { createGoatPlace } from './places/goat.js';
import { createSwordPlace, loadSwordWeapons, SWORD_MAPS, SWORD_PASSIVES } from './places/sword.js';

const PORT = Number(process.env.PORT || 8080);
const TICK_MS = 50; // 20 Гц, как в RoomSystem
const MAX_CLIENTS = 64;

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '64mb' }));

// ── HTTP API ────────────────────────────────────────────────────────────

app.get(['/login', '/register', '/home', '/avatar', '/games/:slug', '/games/:slug/play'], (_req, res) => {
  res.sendFile(path.resolve(process.cwd(), 'client', 'index.html'));
});

app.get('/api/health', async (_req, res) => {
  const creds = await credentialStatus();
  res.json({
    ok: true,
    uptime: Math.round(process.uptime()),
    clients: clients.size,
    morphs: (await getManifest()).morphs.length,
    assets: { credentials: creds, cdn: Boolean(process.env.ASSET_CDN_PREFIX) },
  });
});

let _morphsJsonBuf = null;
let _morphsGzBuf = null;
app.get('/api/morphs', async (req, res) => {
  if (!_morphsJsonBuf) {
    const manifest = await getManifest();
    _morphsJsonBuf = Buffer.from(JSON.stringify({
      builtFrom: manifest.builtFrom,
      exportedAt: manifest.exportedAt ?? null,
      morphs: manifest.morphs,
      bySlot: await morphsBySlot(),
    }));
    _morphsGzBuf = zlib.gzipSync(_morphsJsonBuf);
  }
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  if (String(req.headers['accept-encoding'] || '').includes('gzip')) {
    res.setHeader('Content-Encoding', 'gzip');
    return res.send(_morphsGzBuf);
  }
  res.send(_morphsJsonBuf);
});

app.get('/api/skins', async (_req, res) => {
  res.json({ skins: await getSkins() });
});

app.post('/api/skins', async (req, res) => {
  try {
    const raw = req.body?.skin ?? req.body;
    const { skin, skins } = await saveSkin(raw);
    console.log(`[skins] сохранён скин "${skin.name}" (${skin.accessories.length} акс.)`);
    res.json({ ok: true, skin, skins });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

const USER_PRESETS_PATH = path.resolve(process.cwd(), 'assets', 'user-presets.json');
function readUserPresets() {
  try {
    if (!fs.existsSync(USER_PRESETS_PATH)) return [];
    const arr = JSON.parse(fs.readFileSync(USER_PRESETS_PATH, 'utf8'));
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}
function writeUserPresets(list) {
  fs.mkdirSync(path.dirname(USER_PRESETS_PATH), { recursive: true });
  fs.writeFileSync(USER_PRESETS_PATH, JSON.stringify(list, null, 2));
}

const USERS_PATH = path.resolve(process.cwd(), 'assets', 'users.json');
function readUsers() {
  try {
    if (!fs.existsSync(USERS_PATH)) return [];
    const arr = JSON.parse(fs.readFileSync(USERS_PATH, 'utf8'));
    return Array.isArray(arr) ? arr : [];
  } catch { return []; }
}
function writeUsers(list) {
  fs.mkdirSync(path.dirname(USERS_PATH), { recursive: true });
  fs.writeFileSync(USERS_PATH, JSON.stringify(list, null, 2));
}
installAccountAppearance(app, { readUsers, writeUsers });
function hashPass(password, salt) {
  return crypto.scryptSync(String(password), salt, 32).toString('hex');
}
function sanitizeUser(u) {
  return { username: u.username, gender: u.gender || 'Female', birthday: u.birthday || null, createdAt: u.createdAt };
}

function turnstileConfig() {
  let config = {};
  try { config = parseEnv(fs.readFileSync(path.resolve(process.cwd(), '.env'), 'utf8')); }
  catch (err) { if (err.code !== 'ENOENT') console.warn('[captcha] Cannot read .env configuration'); }
  const siteKey = config.TURNSTILE_SITE_KEY || process.env.TURNSTILE_SITE_KEY;
  const secretKey = config.TURNSTILE_SECRET_KEY || process.env.TURNSTILE_SECRET_KEY;
  // Keep the existing development widget until a complete production pair is configured.
  if (siteKey && secretKey) return { siteKey, secretKey };
  return { siteKey: '1x00000000000000000000AA', secretKey: '1x0000000000000000000000000000000AA' };
}
const RECAPTCHA_SITE_KEY = process.env.RECAPTCHA_SITE_KEY || '6LeIxAcTAAAAAJcZVRqyHh71UMIEGNQ_MXjiZKhI';
const RECAPTCHA_SECRET_KEY = process.env.RECAPTCHA_SECRET_KEY || '6LeIxAcTAAAAAGG-vFI1TnRWxMZNFuojJ4WifJWe';

app.get('/api/auth/captcha', (_req, res) => {
  res.json({
    turnstileSiteKey: turnstileConfig().siteKey,
    recaptchaSiteKey: RECAPTCHA_SITE_KEY,
  });
});

async function verifyAuthCaptchas(body, remoteIp) {
  const mode = body?.captchaMode === 'recaptcha' ? 'recaptcha' : 'turnstile';
  if (mode === 'recaptcha') {
    const gToken = String(body?.gToken || '');
    if (!gToken) return 'Complete Google reCAPTCHA';
    const gForm = new URLSearchParams({ secret: RECAPTCHA_SECRET_KEY, response: gToken, remoteip: remoteIp || '' });
    const gRes = await fetch('https://www.google.com/recaptcha/api/siteverify', { method: 'POST', body: gForm });
    const gJson = await gRes.json();
    if (!gJson.success) return 'Google reCAPTCHA failed';
    return null;
  }

  const cfToken = String(body?.cfToken || '');
  if (!cfToken) return 'Complete Cloudflare Turnstile';
  const cfForm = new URLSearchParams({ secret: turnstileConfig().secretKey, response: cfToken, remoteip: remoteIp || '' });
  const cfRes = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body: cfForm });
  const cfJson = await cfRes.json();
  if (!cfJson.success) return 'Cloudflare Turnstile failed';
  return null;
}

app.post('/api/auth/register', async (req, res) => {
  const capErr = await verifyAuthCaptchas(req.body, req.ip);
  if (capErr) return res.status(400).json({ error: capErr });
  const username = String(req.body?.username || '').trim().slice(0, 24);
  const password = String(req.body?.password || '');
  const gender = req.body?.gender === 'Male' ? 'Male' : req.body?.gender === 'Female' ? 'Female' : null;
  const birthday = req.body?.birthday || null;
  if (username.length < 3) return res.status(400).json({ error: 'Username must be at least 3 characters' });
  if (!/^[a-zA-Z0-9_.-]+$/.test(username)) return res.status(400).json({ error: 'Use letters, numbers, _ . - only' });
  if (password.length < 4) return res.status(400).json({ error: 'Password must be at least 4 characters' });
  const bMatch = String(birthday || '').match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (!bMatch) return res.status(400).json({ error: 'Valid date of birth is required (18+)' });
  const bDate = new Date(Number(bMatch[1]), Number(bMatch[2]) - 1, Number(bMatch[3]));
  const now = new Date();
  let age = now.getFullYear() - bDate.getFullYear();
  const mDiff = now.getMonth() - bDate.getMonth();
  if (mDiff < 0 || (mDiff === 0 && now.getDate() < bDate.getDate())) age--;
  if (Number.isNaN(bDate.getTime()) || age < 18) {
    return res.status(400).json({ error: 'You must be 18 or older to register' });
  }

  const users = readUsers();
  if (users.some((u) => u.username.toLowerCase() === username.toLowerCase())) {
    return res.status(409).json({ error: 'Username already taken' });
  }
  const salt = crypto.randomBytes(16).toString('hex');
  const token = crypto.randomBytes(24).toString('hex');
  const user = {
    username,
    salt,
    passHash: hashPass(password, salt),
    gender,
    birthday,
    token,
    createdAt: Date.now(),
  };
  users.push(user);
  writeUsers(users);
  res.json({ ok: true, token, user: sanitizeUser(user) });
});

function findUserByToken(users, token) {
  if (!token) return null;
  return users.find((u) => u.token === token || (Array.isArray(u.tokens) && u.tokens.includes(token))) || null;
}

app.post('/api/auth/login', async (req, res) => {
  const host = String(req.headers.host || '').split(':')[0].toLowerCase();
  const isLocalhost = (host === 'localhost' || host === '127.0.0.1') && !req.headers['x-forwarded-for'];
  if (!isLocalhost) {
    const capErr = await verifyAuthCaptchas(req.body, req.ip);
    if (capErr) return res.status(400).json({ error: capErr });
  }
  const username = String(req.body?.username || '').trim();
  const password = String(req.body?.password || '');
  const users = readUsers();
  const user = users.find((u) => u.username.toLowerCase() === username.toLowerCase());
  if (!user || hashPass(password, user.salt) !== user.passHash) {
    return res.status(401).json({ error: 'Invalid username or password' });
  }
  const newToken = crypto.randomBytes(24).toString('hex');
  const prev = Array.isArray(user.tokens) ? user.tokens : (user.token ? [user.token] : []);
  user.tokens = [...prev.slice(-9), newToken];
  user.token = newToken;
  writeUsers(users);
  res.json({ ok: true, token: newToken, user: sanitizeUser(user) });
});

app.get('/api/auth/me', (req, res) => {
  const auth = String(req.headers.authorization || '');
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!token) return res.status(401).json({ error: 'unauthorized' });
  const user = findUserByToken(readUsers(), token);
  if (!user) return res.status(401).json({ error: 'unauthorized' });
  res.json({ ok: true, user: sanitizeUser(user) });
});

app.post('/api/auth/logout', (req, res) => {
  const auth = String(req.headers.authorization || '');
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (token) {
    const users = readUsers();
    const user = findUserByToken(users, token);
    if (user) {
      if (Array.isArray(user.tokens)) user.tokens = user.tokens.filter((t) => t !== token);
      if (user.token === token) user.token = user.tokens?.[user.tokens.length - 1] || null;
      writeUsers(users);
    }
  }
  res.json({ ok: true });
});

const GAME_STATS_PATH = path.resolve(process.cwd(), 'assets', 'game-stats.json');
function normalizeGameEntry(d, defCreated = '11/26/2026', defSize = 22) {
  return {
    visits: Number(d?.visits) || 0,
    favorites: Array.isArray(d?.favorites) ? d.favorites : [],
    likes: Array.isArray(d?.likes) ? d.likes : [],
    dislikes: Array.isArray(d?.dislikes) ? d.dislikes : [],
    created: d?.created || defCreated,
    updated: d?.updated || '12/03/2026',
    serverSize: Number(d?.serverSize) || defSize,
  };
}
function readAllGameStats() {
  try {
    if (fs.existsSync(GAME_STATS_PATH)) {
      const raw = JSON.parse(fs.readFileSync(GAME_STATS_PATH, 'utf8'));
      if (raw && typeof raw.visits === 'number') {
        return {
          goat: normalizeGameEntry(raw, '11/26/2026', 22),
          sword: normalizeGameEntry(null, '12/03/2026', 24),
        };
      }
      return {
        goat: normalizeGameEntry(raw?.goat, '11/26/2026', 22),
        sword: normalizeGameEntry(raw?.sword, '12/03/2026', 24),
      };
    }
  } catch { }
  return {
    goat: normalizeGameEntry(null, '11/26/2026', 22),
    sword: normalizeGameEntry(null, '12/03/2026', 24),
  };
}
function writeAllGameStats(all) {
  fs.mkdirSync(path.dirname(GAME_STATS_PATH), { recursive: true });
  fs.writeFileSync(GAME_STATS_PATH, JSON.stringify(all, null, 2));
}
function getAuthUsername(req) {
  const auth = String(req.headers.authorization || '');
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!token) return null;
  return findUserByToken(readUsers(), token)?.username || null;
}
function formatGameStats(s, username, slug = 'goat') {
  const totalVotes = s.likes.length + s.dislikes.length;
  const ratingPct = totalVotes > 0 ? Math.round((s.likes.length / totalVotes) * 100) : 100;
  const active = [...clients.values()].filter((p) => (p.place || 'goat') === slug).length;
  return {
    active,
    visits: s.visits,
    favoritesCount: s.favorites.length,
    likesCount: s.likes.length,
    dislikesCount: s.dislikes.length,
    ratingPct,
    userFav: username ? s.favorites.includes(username) : false,
    userVote: username ? (s.likes.includes(username) ? 'like' : s.dislikes.includes(username) ? 'dislike' : null) : null,
    created: s.created,
    updated: s.updated,
    serverSize: s.serverSize,
  };
}

app.get('/api/game/:slug', (req, res) => {
  const slug = req.params.slug === 'sword' ? 'sword' : 'goat';
  const all = readAllGameStats();
  res.json(formatGameStats(all[slug], getAuthUsername(req), slug));
});

app.post('/api/game/:slug/visit', (req, res) => {
  const slug = req.params.slug === 'sword' ? 'sword' : 'goat';
  const all = readAllGameStats();
  all[slug].visits += 1;
  writeAllGameStats(all);
  res.json(formatGameStats(all[slug], getAuthUsername(req), slug));
});

app.post('/api/game/:slug/vote', (req, res) => {
  const slug = req.params.slug === 'sword' ? 'sword' : 'goat';
  const username = getAuthUsername(req);
  if (!username) return res.status(401).json({ error: 'unauthorized' });
  const action = String(req.body?.action || '');
  const all = readAllGameStats();
  const s = all[slug];
  if (action === 'fav') {
    const idx = s.favorites.indexOf(username);
    if (idx >= 0) s.favorites.splice(idx, 1);
    else s.favorites.push(username);
  } else if (action === 'like') {
    s.dislikes = s.dislikes.filter((u) => u !== username);
    const idx = s.likes.indexOf(username);
    if (idx >= 0) s.likes.splice(idx, 1);
    else s.likes.push(username);
  } else if (action === 'dislike') {
    s.likes = s.likes.filter((u) => u !== username);
    const idx = s.dislikes.indexOf(username);
    if (idx >= 0) s.dislikes.splice(idx, 1);
    else s.dislikes.push(username);
  }
  writeAllGameStats(all);
  res.json(formatGameStats(s, username, slug));
});

app.get('/api/presets', (_req, res) => {
  res.json({ presets: readUserPresets() });
});

app.post('/api/presets', (req, res) => {
  try {
    const raw = req.body || {};
    const name = String(raw.name || '').trim().slice(0, 48);
    if (!name) return res.status(400).json({ error: 'name-required' });
    const slots = raw.slots && typeof raw.slots === 'object' ? raw.slots : {};
    const list = readUserPresets();
    const preset = {
      id: `pub-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      name,
      author: String(raw.author || 'Player').trim().slice(0, 24) || 'Player',
      slots,
      createdAt: Date.now(),
    };
    list.unshift(preset);
    if (list.length > 200) list.length = 200;
    writeUserPresets(list);
    res.json({ ok: true, preset, presets: list });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/morphs/:id', async (req, res) => {
  const morph = await getMorph(String(req.params.id));
  if (!morph) return res.status(404).json({ error: 'morph-not-found' });
  res.json(morph);
});

app.get('/api/mesh-index', async (_req, res) => {
  const manifest = await getManifest();
  const ids = allMeshIds(manifest.morphs);
  res.json({ count: ids.length, ids, credentials: hasCredentials() });
});

app.get('/api/asset/:id', async (req, res) => {
  const id = String(req.params.id);
  if (!isValidAssetId(id)) return res.status(400).json({ error: 'bad-asset-id' });

  const asset = await getAsset(id);
  if (!asset.ok) {
    // Никогда не отражаем upstream-тело: там может быть HTML с куки-эхом.
    return res.status(asset.status).json({ error: asset.message, assetId: id });
  }
  // .obj — текст; .glb — бинарь. Отдаём правильный тип, чтобы браузер
  // не пытался показать объект как файл.
  const isObj = asset.ext === 'obj';
  res.setHeader('Content-Type', isObj ? 'text/plain; charset=utf-8' : 'application/octet-stream');
  res.setHeader('Cache-Control', 'no-cache');
  // immutable нельзя: содержимое по тому же id меняется (бокс → настоящий меш),
  // а force-cache в браузере иначе навсегда приклеит старую ошибку/заглушку.
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('X-Asset-Source', asset.source);
  if (asset.ext) res.setHeader('X-Asset-Ext', asset.ext);
  res.send(asset.buf);
});

app.get('/api/texture/:id', async (req, res) => {
  const id = String(req.params.id);
  const tex = await getTexture(id);
  if (!tex.ok) {
    return res.status(tex.status).json({ error: tex.message, textureId: id });
  }
  res.setHeader('Content-Type', 'image/png');
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.setHeader('X-Asset-Source', tex.source);
  res.send(tex.buf);
});

const BRICK_RGB = {
  1: [242, 243, 243], 5: [215, 197, 154], 9: [232, 186, 200], 18: [204, 142, 105], 21: [196, 40, 28],
  23: [13, 105, 172], 24: [245, 205, 48], 26: [27, 42, 53], 28: [40, 127, 71], 37: [75, 151, 75],
  38: [160, 95, 53], 102: [110, 153, 202], 104: [107, 50, 124], 105: [226, 155, 64], 106: [218, 133, 65],
  119: [164, 189, 71], 125: [234, 184, 146], 135: [116, 134, 157], 141: [39, 70, 45], 151: [120, 144, 130],
  153: [149, 121, 119], 192: [105, 64, 40], 194: [163, 162, 165], 199: [99, 95, 98], 208: [229, 228, 223],
  217: [124, 92, 70], 226: [253, 234, 141], 301: [80, 109, 84], 315: [9, 137, 207], 321: [167, 94, 155],
  330: [255, 152, 220], 352: [238, 196, 182], 1001: [248, 248, 248], 1002: [205, 205, 205], 1003: [17, 17, 17],
  1004: [255, 0, 0], 1006: [180, 128, 255], 1007: [163, 75, 75], 1008: [193, 190, 66], 1009: [255, 255, 0],
  1010: [0, 0, 255], 1011: [0, 32, 96], 1012: [33, 84, 185], 1013: [4, 175, 236], 1014: [170, 85, 0],
  1015: [170, 0, 170], 1016: [255, 102, 204], 1017: [255, 175, 0], 1018: [18, 238, 212], 1019: [0, 255, 255],
  1020: [0, 255, 0], 1021: [58, 125, 21], 1022: [127, 142, 100], 1023: [140, 91, 159], 1024: [175, 221, 255],
  1025: [255, 201, 201], 1026: [177, 167, 255], 1027: [159, 243, 233], 1028: [204, 255, 204], 1029: [255, 255, 204],
  1030: [255, 204, 153], 1031: [98, 37, 209], 1032: [255, 0, 191],
};
const bcRgb = (id) => BRICK_RGB[Number(id)] || [234, 184, 146];

const rblxSkinCache = new Map();

app.get('/api/roblox-skin/:username', async (req, res) => {
  const username = String(req.params.username || '').trim();
  if (!/^[A-Za-z0-9_]{2,20}$/.test(username)) {
    return res.status(400).json({ error: 'bad-username' });
  }
  const cacheKey = username.toLowerCase();
  if (rblxSkinCache.has(cacheKey)) {
    return res.json(rblxSkinCache.get(cacheKey));
  }
  const headers = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36' };
  const rawCookie = process.env.ROBLOX_COOKIE;
  if (rawCookie && rawCookie.length >= 50) {
    headers.Cookie = rawCookie.startsWith('.ROBLOSECURITY=') ? rawCookie : `.ROBLOSECURITY=${rawCookie}`;
  }
  try {
    const uRes = await fetchWithRetry('https://users.roblox.com/v1/usernames/users', {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ usernames: [username], excludeBannedUsers: false }),
      signal: AbortSignal.timeout(20000),
    });
    if (!uRes.ok) return res.status(502).json({ error: `users-http-${uRes.status}` });
    const uData = await uRes.json();
    const user = uData?.data?.[0];
    if (!user?.id) return res.status(404).json({ error: 'user-not-found' });

    let avRes = await fetchWithRetry(`https://avatar.roblox.com/v2/avatar/users/${user.id}/avatar`, {
      headers,
      signal: AbortSignal.timeout(20000),
    });
    if (!avRes.ok) {
      avRes = await fetchWithRetry(`https://avatar.roblox.com/v1/users/${user.id}/avatar`, {
        headers,
        signal: AbortSignal.timeout(20000),
      });
    }
    if (!avRes.ok) return res.status(502).json({ error: `avatar-http-${avRes.status}` });
    const av = await avRes.json();
    const hexRgb = (hex, fallback) => {
      if (typeof hex !== 'string') return fallback;
      const h = hex.replace('#', '');
      if (h.length !== 6) return fallback;
      return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
    };
    const bc = av.bodyColors || {};
    const bc3 = av.bodyColor3s || {};
    const assets = Array.isArray(av.assets) ? av.assets : [];
    const findAsset = (type) => assets.find((a) => a.assetType?.name === type)?.id ?? null;

    const bodyAssetEntries = [
      ['Torso', findAsset('Torso')],
      ['LeftArm', findAsset('LeftArm') || findAsset('Left Arm')],
      ['RightArm', findAsset('RightArm') || findAsset('Right Arm')],
      ['LeftLeg', findAsset('LeftLeg') || findAsset('Left Leg')],
      ['RightLeg', findAsset('RightLeg') || findAsset('Right Leg')],
    ];
    const r6BodyMeshes = {};
    const accAssets = assets.filter((a) => /^(?:Hat|.*Accessory)$/i.test(a.assetType?.name || ''));
    const [, resolvedAcc] = await Promise.all([
      Promise.all(
        bodyAssetEntries.map(async ([limb, assetId]) => {
          r6BodyMeshes[limb] = assetId ? await resolveR6CharacterMeshData(assetId) : null;
        }),
      ),
      Promise.all(accAssets.map((a) => resolveAccessory(a.id))),
    ]);

    const payload = {
      ok: true,
      userId: user.id,
      name: user.name,
      bodyColors: {
        head: hexRgb(bc3.headColor3, bcRgb(bc.headColorId)),
        torso: hexRgb(bc3.torsoColor3, bcRgb(bc.torsoColorId)),
        leftArm: hexRgb(bc3.leftArmColor3, bcRgb(bc.leftArmColorId)),
        rightArm: hexRgb(bc3.rightArmColor3, bcRgb(bc.rightArmColorId)),
        leftLeg: hexRgb(bc3.leftLegColor3, bcRgb(bc.leftLegColorId)),
        rightLeg: hexRgb(bc3.rightLegColor3, bcRgb(bc.rightLegColorId)),
      },
      r6BodyMeshes,
      shirtId: findAsset('Shirt'),
      pantsId: findAsset('Pants'),
      tshirtId: findAsset('TShirt'),
      faceId: findAsset('Face'),
      accessories: resolvedAcc.filter(Boolean),
    };
    rblxSkinCache.set(cacheKey, payload);
    res.json(payload);
  } catch (err) {
    res.status(504).json({ error: err.message || 'roblox-fetch-failed' });
  }
});

app.get('/api/roblox-accessory/:id', async (req, res) => {
  const id = String(req.params.id || '').trim();
  if (!/^\d{1,20}$/.test(id)) return res.status(400).json({ error: 'bad-id' });
  const acc = await resolveAccessory(id);
  if (!acc) return res.status(404).json({ error: 'accessory-not-found' });
  res.json({ ok: true, accessory: acc });
});

app.get('/api/roblox-body/:id', async (req, res) => {
  const id = String(req.params.id || '').trim();
  if (!/^\d{1,20}$/.test(id)) return res.status(400).json({ error: 'bad-id' });
  const data = await resolveR6CharacterMeshData(id);
  if (!data) return res.status(404).json({ error: 'not-r6-body-part' });
  res.json({ ok: true, data });
});

// ── Приём манифеста из Studio ───────────────────────────────────────────
// Studio-плагин не имеет файловой системы, поэтому он шлёт JSON сюда,
// а сервер пишет его в assets/morphs.json.
let importQueue = Promise.resolve();
app.post('/api/import', (req, res) => {
  importQueue = importQueue.then(() => handleImport(req, res)).catch((err) => {
    if (!res.headersSent) res.status(500).json({ error: err.message || 'import-failed' });
  });
});

async function handleImport(req, res) {
  const body = req.body;
  if (!body || !Array.isArray(body.morphs)) {
    return res.status(400).json({ error: 'bad-manifest' });
  }
  if (body.morphs.length > 4000) {
    return res.status(413).json({ error: 'too-many-morphs' });
  }

  const target = path.resolve('assets/morphs.json');
  await fs.promises.mkdir(path.dirname(target), { recursive: true });

  let finalBody = body;
  if (body.append) {
    let prev = { version: 2, morphs: [] };
    try {
      prev = JSON.parse(await fs.promises.readFile(target, 'utf8'));
    } catch { }
    const byKey = new Map();
    for (const m of prev.morphs ?? []) {
      byKey.set(`${m.group}:${m.name}`, m);
    }
    for (const m of body.morphs) {
      byKey.set(`${m.group}:${m.name}`, m);
    }
    finalBody = {
      ...prev,
      ...body,
      append: undefined,
      morphs: [...byKey.values()],
    };
  }
  await fs.promises.writeFile(target, JSON.stringify(finalBody, null, 1), 'utf8');

  const meshes = new Set();
  let parts = 0;
  for (const m of body.morphs) {
    // v2: sections[].parts; v1: плоский parts
    const sections = Array.isArray(m.sections) ? m.sections : [{ parts: m.parts ?? [] }];
    for (const sec of sections) {
      for (const p of sec.parts ?? []) {
        parts += 1;
        if (p.meshId && /^\d+$/.test(String(p.meshId))) meshes.add(String(p.meshId));
      }
    }
  }

  // Сбрасываем кэш каталога, чтобы клиент увидел новый манифест сразу.
  const manifest = await getManifest({ fresh: true });

  console.log(`[import] ${body.morphs.length} морфов, ${parts} частей, ${meshes.size} мешей`);
  res.json({
    ok: true,
    morphs: manifest.morphs.length,
    parts,
    meshIds: [...meshes],
  });
}

// ── Приём реконструированных юнионов из Studio ──────────────────────────
// CSG-геометрия юнионов недоступна через assetdelivery; Studio сканирует
// поверхность raycast'ами и присылает триангулированный меш (marching cubes).
// Формат: { group, meshes: { "<key>": { v:[[x,y,z]...], t:[[a,b,c]...], ext:[3] } } }
// key = "u<номер>" — стабильный WID узла (порядок обхода может плавать).
// Сохраняем как assets/meshes/union-<group>-<key>.glb через tools/glb.js.
app.post('/api/union-meshes', async (req, res) => {
  const body = req.body;
  if (!body || !body.group || !body.meshes || typeof body.meshes !== 'object') {
    return res.status(400).json({ error: 'bad-union-payload' });
  }
  const group = String(body.group).replace(/[^\w-]/g, '');
  const { writeGLB } = await import('../tools/glb.js');
  const dir = path.resolve('assets/meshes');
  await fs.promises.mkdir(dir, { recursive: true });

  let saved = 0;
  const errors = [];
  for (const [idx, mesh] of Object.entries(body.meshes)) {
    try {
      if (!Array.isArray(mesh.v) || !Array.isArray(mesh.t) || mesh.v.length < 4 || mesh.t.length < 2) {
        throw new Error('empty-mesh');
      }
      const vertices = mesh.v.map((p) => ({
        px: Number(p[0]) || 0, py: Number(p[1]) || 0, pz: Number(p[2]) || 0,
        nx: 0, ny: 0, nz: 0, u: 0, v: 0,
      }));
      const triangles = mesh.t.map((t) => [Number(t[0]), Number(t[1]), Number(t[2])]);

      // Реконструкция сканирует ExtentsSize юниона (реальная геометрия),
      // а манифест несёт SZ парта — они могут расходиться (напр. грудь
      // 5/1.0 Female: part 1.2×1.56×1.2, геометрия 0.47×0.61×0.47).
      // Нормализуем вершины к габариту part.size (mesh.sz), чтобы меш
      // рендерился точно в размере парта, как MeshPart в движке.
      let sz = null;
      if (Array.isArray(mesh.sz) && mesh.sz.length === 3 && mesh.sz.every((n) => Number(n) > 0.001)) {
        sz = mesh.sz.map(Number);
      } else if (Array.isArray(mesh.ext) && mesh.ext.length === 3) {
        sz = mesh.ext.map(Number); // фолбэк: собственный габарит реконструкции
      }
      if (sz) {
        let minX = Infinity, minY = Infinity, minZ = Infinity;
        let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
        for (const v of vertices) {
          if (v.px < minX) minX = v.px;
          if (v.py < minY) minY = v.py;
          if (v.pz < minZ) minZ = v.pz;
          if (v.px > maxX) maxX = v.px;
          if (v.py > maxY) maxY = v.py;
          if (v.pz > maxZ) maxZ = v.pz;
        }
        const ex = maxX - minX, ey = maxY - minY, ez = maxZ - minZ;
        const kx = ex > 1e-6 ? sz[0] / ex : 1;
        const ky = ey > 1e-6 ? sz[1] / ey : 1;
        const kz = ez > 1e-6 ? sz[2] / ez : 1;
        const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2, cz = (minZ + maxZ) / 2;
        for (const v of vertices) {
          v.px = (v.px - cx) * kx;
          v.py = (v.py - cy) * ky;
          v.pz = (v.pz - cz) * kz;
        }
      }

      // нормали пересчитает writeGLB по граням (nx=ny=nz=0 → авто)
      const glb = writeGLB({ vertices, triangles });
      const safeIdx = String(idx).replace(/[^\w-]/g, '');
      await fs.promises.writeFile(path.join(dir, `union-${group}-${safeIdx}.glb`), glb);
      saved += 1;
    } catch (err) {
      errors.push({ idx, error: err.message });
    }
  }
  console.log(`[union-meshes] группа ${group}: ${saved} мешей сохранено, ${errors.length} ошибок`);
  res.json({ ok: true, group, saved, errors });
});

// ── Приём разобранных CSG-деревьев юнионов из Studio ────────────────────
// Формат: { group, unions: { "u5": { kind:"union", children:[...] }, ... } }
// Собирает точную геометрию через three-bvh-csg и сохраняет как .glb.
app.post('/api/union-parts', async (req, res) => {
  const body = req.body;
  if (!body || !body.group || !body.unions || typeof body.unions !== 'object') {
    return res.status(400).json({ error: 'bad-union-parts-payload' });
  }
  const group = String(body.group).replace(/[^\w-]/g, '');
  const { buildUnionCSG } = await import('../tools/union-csg.js');
  const { writeGLB } = await import('../tools/glb.js');
  const dir = path.resolve('assets/meshes');
  await fs.promises.mkdir(dir, { recursive: true });

  let saved = 0;
  const errors = [];
  for (const [key, tree] of Object.entries(body.unions)) {
    try {
      const { vertices, triangles } = buildUnionCSG(tree);
      const glb = writeGLB({ vertices, triangles });
      const safeKey = String(key).replace(/[^\w-]/g, '');
      await fs.promises.writeFile(path.join(dir, `union-${group}-${safeKey}.glb`), glb);
      saved += 1;
    } catch (err) {
      errors.push({ key, error: err.message });
    }
  }
  console.log(`[union-parts] группа ${group}: ${saved} юнионов собрано, ${errors.length} ошибок`);
  res.json({ ok: true, group, saved, errors });
});

// Статус фоновой докачки/конвертации мешей (refetch-meshes.mjs).
app.get('/api/refetch-status', async (_req, res) => {
  const progressPath = path.resolve('assets/.refetch-progress.json');
  try {
    const raw = await fs.promises.readFile(progressPath, 'utf8');
    const data = JSON.parse(raw);
    const fresh = Number.isFinite(data.updatedAt) && Date.now() - data.updatedAt < 30_000;
    res.json({ ...data, running: Boolean(data.running && fresh) });
  } catch {
    res.json({ running: false });
  }
});

// Проверка, какие меши уже лежат локально, а какие придётся тянуть.
app.get('/api/mesh-status', async (_req, res) => {
  const manifest = await getManifest();
  const ids = allMeshIds(manifest.morphs);
  const probe = await Promise.all(
    ids.map(async (id) => {
      const asset = await getAsset(id).catch(() => ({ ok: false }));
      return { id, ok: Boolean(asset.ok), source: asset.source ?? null, error: asset.message ?? null };
    }),
  );
  res.json({
    total: probe.length,
    ready: probe.filter((p) => p.ok).length,
    entries: probe,
    credentials: hasCredentials(),
  });
});

app.get('/api/r6-anims', async (_req, res) => {
  try {
    const raw = await fs.promises.readFile(path.resolve('assets/r6-anims.json'), 'utf8');
    res.type('application/json').send(raw);
  } catch {
    res.status(404).json({ error: 'r6-anims-not-found' });
  }
});

let _wowieRawBuf = null;
let _wowieGzBuf = null;
const ASSET_CDN_PREFIX = (process.env.ASSET_CDN_PREFIX || '').replace(/\/+$/, '');
app.get('/api/wowie-anims', async (req, res) => {
  try {
    const localPath = path.resolve('assets/wowie-anims.json');
    if (fs.existsSync(localPath)) {
      if (!_wowieRawBuf) {
        _wowieRawBuf = await fs.promises.readFile(localPath);
        _wowieGzBuf = zlib.gzipSync(_wowieRawBuf);
      }
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      if (String(req.headers['accept-encoding'] || '').includes('gzip')) {
        res.setHeader('Content-Encoding', 'gzip');
        return res.send(_wowieGzBuf);
      }
      return res.send(_wowieRawBuf);
    }
    if (ASSET_CDN_PREFIX) {
      const upstream = await fetch(`${ASSET_CDN_PREFIX}/wowie-anims.json`, { signal: AbortSignal.timeout(30000) });
      if (!upstream.ok) return res.status(upstream.status).json({ error: 'wowie-anims-cdn-error' });
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      const buf = Buffer.from(await upstream.arrayBuffer());
      if (String(req.headers['accept-encoding'] || '').includes('gzip')) {
        res.setHeader('Content-Encoding', 'gzip');
        return res.send(zlib.gzipSync(buf));
      }
      return res.send(buf);
    }
    res.status(404).json({ error: 'wowie-anims-not-found' });
  } catch {
    res.status(404).json({ error: 'wowie-anims-not-found' });
  }
});

app.post('/api/import-map', async (req, res) => {
  const body = req.body;
  if (!body || !Array.isArray(body.parts)) {
    return res.status(400).json({ error: 'bad-map-payload' });
  }
  const target = path.resolve('assets/map-alley.json');
  await fs.promises.mkdir(path.dirname(target), { recursive: true });
  await fs.promises.writeFile(target, JSON.stringify(body), 'utf8');
  console.log(`[map] сохранена карта: ${body.parts.length} частей, ${body.lights?.length ?? 0} источников света`);
  res.json({ ok: true, parts: body.parts.length });
});

app.get(['/assets/sword-mesh.json', '/assets/sword-texture.png'], (req, res) => {
  res.sendFile(path.resolve('assets', path.basename(req.path)));
});

app.get('/assets/sword-audio/:name', (req, res) => {
  if (!['equip.audio', 'slash.audio', 'lunge.audio'].includes(req.params.name)) return res.sendStatus(404);
  res.type('audio/ogg').sendFile(path.resolve('assets/sword-audio', req.params.name));
});

app.get('/api/sword/config', (_req, res) => {
  res.json({
    weapons: loadSwordWeapons(),
    passives: SWORD_PASSIVES,
    maps: SWORD_MAPS,
  });
});

app.get('/api/map', async (req, res) => {
  const place = req.query.place === 'sword' ? 'sword' : 'goat';
  if (place === 'sword') {
    const rawMap = String(req.query.map || places.sword?.getCurrentMap?.() || 'crossroads').replace(/[^a-z0-9-]/gi, '').toLowerCase();
    const candidates = [`assets/maps/sword/${rawMap}.json`, 'assets/maps/sword/crossroads.json', 'assets/map-sword.json'];
    for (const file of candidates) {
      try {
        const raw = await fs.promises.readFile(path.resolve(file), 'utf8');
        return res.type('application/json').send(raw);
      } catch { }
    }
    return res.status(404).json({ error: 'map-not-found' });
  }
  try {
    const raw = await fs.promises.readFile(path.resolve('assets/map-alley.json'), 'utf8');
    res.type('application/json').send(raw);
  } catch {
    res.status(404).json({ error: 'map-not-found' });
  }
});

app.post('/api/import-room/:slug', async (req, res) => {
  const slug = String(req.params.slug || '').replace(/[^a-z0-9_-]/gi, '').toLowerCase();
  const body = req.body;
  if (!slug || !body || !Array.isArray(body.parts)) {
    return res.status(400).json({ error: 'bad-room-payload' });
  }
  const target = path.resolve('assets/rooms', `${slug}.json`);
  await fs.promises.mkdir(path.dirname(target), { recursive: true });
  await fs.promises.writeFile(target, JSON.stringify(body), 'utf8');
  console.log(`[room] сохранена комната ${slug}: ${body.parts.length} частей, ${body.lights?.length ?? 0} огней`);
  res.json({ ok: true, slug, parts: body.parts.length });
});

app.get('/api/room/:slug', async (req, res) => {
  const slug = String(req.params.slug || '').replace(/[^a-z0-9_-]/gi, '').toLowerCase();
  if (!slug) return res.status(400).json({ error: 'bad-slug' });
  try {
    const raw = await fs.promises.readFile(path.resolve('assets/rooms', `${slug}.json`), 'utf8');
    res.type('application/json').send(raw);
  } catch {
    res.status(404).json({ error: 'room-not-found' });
  }
});

app.post('/api/import-morphs-batch', async (req, res) => {
  const incoming = req.body?.morphs;
  if (!Array.isArray(incoming)) return res.status(400).json({ error: 'bad-morphs-payload' });
  const target = path.resolve('assets/morphs.json');
  const raw = await fs.promises.readFile(target, 'utf8');
  const doc = JSON.parse(raw);
  const arr = Array.isArray(doc) ? doc : (doc.morphs || []);
  const exist = new Set(arr.map((m) => `${m.group}/${m.name}`));
  let added = 0;
  for (const m of incoming) {
    const key = `${m.group}/${m.name}`;
    if (!exist.has(key)) {
      exist.add(key);
      arr.push(m);
      added++;
    }
  }
  await fs.promises.writeFile(target, JSON.stringify(doc), 'utf8');
  console.log(`[morphs] добавлено ${added} новых морфов (всего ${arr.length})`);
  res.json({ ok: true, added, total: arr.length });
});

app.post('/api/import-union-batch', async (req, res) => {
  const items = req.body?.items;
  if (!Array.isArray(items)) return res.status(400).json({ error: 'bad-union-payload' });
  const target = path.resolve('assets/unions-map.json');
  let cur = {};
  try { cur = JSON.parse(await fs.promises.readFile(target, 'utf8')); } catch { }
  for (const it of items) {
    if (!cur[it.key]) cur[it.key] = [];
    cur[it.key].push({ n: it.n, id: it.id || null, sz: it.sz });
  }
  await fs.promises.writeFile(target, JSON.stringify(cur), 'utf8');
  res.json({ ok: true, keys: Object.keys(cur).length });
});

app.use(express.static(path.resolve('client'), {
  extensions: ['html'],
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('.js')) res.setHeader('Cache-Control', 'no-store');
  },
}));

// ── WebSocket ───────────────────────────────────────────────────────────

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

const clients = new Map(); // ws -> player

const send = (ws, msg) => {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
};

const broadcast = (msg, except = null, place = null) => {
  const payload = JSON.stringify(msg);
  for (const [ws, p] of clients.entries()) {
    if (ws !== except && ws.readyState === ws.OPEN) {
      if (place && (p.place || 'goat') !== place) continue;
      ws.send(payload);
    }
  }
};

const places = {
  goat: createGoatPlace({ clients, send, broadcast }),
  sword: createSwordPlace({ clients, send, broadcast }),
};

let nextId = 1;

wss.on('connection', (ws, req) => {
  if (clients.size >= MAX_CLIENTS) {
    send(ws, { t: 'error', code: 'server-full' });
    ws.close(1013, 'server-full');
    return;
  }

  const url = new URL(req.url, 'http://localhost');
  const requestedPlace = url.searchParams.get('place') || 'goat';
  const place = places[requestedPlace] ? requestedPlace : 'goat';
  const placeHandler = places[place];

  let wanted = clampName(url.searchParams.get('name'), `guest-${nextId}`);
  const existingNames = new Set([...clients.values()].map((p) => p.name.toLowerCase()));
  if (existingNames.has(wanted.toLowerCase())) {
    let suffix = 2;
    while (existingNames.has(`${wanted.slice(0, 19)} #${suffix}`.toLowerCase())) suffix++;
    wanted = `${wanted.slice(0, 19)} #${suffix}`;
  }
  const player = createPlayer(`p${nextId++}`, wanted);
  player.place = place;
  placeHandler.initPlayer?.(player);
  clients.set(ws, player);

  send(ws, { t: 'welcome', you: player, tickMs: TICK_MS, place });

  const others = [...clients.values()].filter((p) => p.id !== player.id && p.place === place);
  send(ws, { t: 'snapshot', players: others });
  broadcast({ t: 'join', you: player }, ws, place);
  placeHandler.onJoin?.(ws, player);

  ws.on('message', async (raw) => {
    let msg;
    try {
      msg = JSON.parse(String(raw));
    } catch {
      return send(ws, { t: 'error', code: 'bad-json' });
    }
    if (!msg || typeof msg !== 'object') return;

    switch (msg.t) {
      case 'move': {
        const next = sanitizeTransform(msg);
        if (!next) return;
        if (player.dead || player.downed) return;
        player.position = next.position;
        player.yaw = next.yaw;
        return;
      }

      case 'robloxSkin': {
        player.robloxSkin = sanitizeRobloxSkin(msg.skin);
        broadcast({ t: 'robloxSkin', id: player.id, skin: player.robloxSkin }, ws, player.place);
        return;
      }

      case 'emote': {
        const eid = msg.emote?.id ? String(msg.emote.id).slice(0, 64) : null;
        const spd = Number(msg.emote?.speed);
        player.emote = eid ? { id: eid, speed: Number.isFinite(spd) ? Math.max(0.1, Math.min(5, spd)) : 1 } : null;
        broadcast({ t: 'emote', id: player.id, emote: player.emote }, ws, player.place);
        return;
      }

      case 'toolEquip': {
        if (placeHandler.onToolEquip) {
          placeHandler.onToolEquip(ws, player, msg.toolId);
          return;
        }
        player.equippedTool = msg.toolId ? String(msg.toolId).slice(0, 64) : null;
        broadcast({ t: 'toolEquip', id: player.id, toolId: player.equippedTool }, ws, player.place);
        return;
      }

      case 'chat': {
        const text = String(msg.text ?? '').replace(/[ -]/g, '').trim().slice(0, 240);
        if (!text) return;
        broadcast({ t: 'chat', id: player.id, name: player.name, text }, null, player.place);
        return;
      }

      case 'ping':
        send(ws, { t: 'pong', at: Date.now() });
        return;
    }

    await placeHandler.onMessage(ws, player, msg);
  });

  ws.on('close', () => {
    clients.delete(ws);
    placeHandler.onDisconnect?.(player);
    broadcast({ t: 'leave', id: player.id }, null, player.place);
  });

  ws.on('error', () => {
    clients.delete(ws);
  });
});

// Тик: только позиции по каждому плейсу отдельно.
setInterval(() => {
  if (clients.size === 0) return;
  for (const place of Object.keys(places)) {
    const players = [...clients.values()]
      .filter((p) => (p.place || 'goat') === place)
      .map((p) => ({
        id: p.id,
        position: p.position.map((n) => Math.round(n * 100) / 100),
        yaw: Math.round(p.yaw * 1000) / 1000,
      }));
    if (players.length > 0) broadcast({ t: 'tick', players }, null, place);
  }
}, TICK_MS);

server.listen(PORT, () => {
  console.log(`[morph-test] http://localhost:${PORT}`);
  console.log(`[morph-test] ws://localhost:${PORT}/ws`);
  if (!hasCredentials()) {
    console.log('[morph-test] ROBLOX_COOKIE не задан — ассеты только из assets/meshes');
  }
});

export { app, server, wss };
