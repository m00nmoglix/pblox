/**
 * morphs.js — каталог морфов.
 *
 * Источник истины — assets/morphs.json (его пишет плагин-экспортёр в Studio).
 * Пока его нет, отдаём manifest из config/morph-picks.json с пустыми parts.
 *
 * Формат v2 (секции): морф = набор секций (UpperL, BodyTorso, HeadAcc…),
 * каждая крепится к своей точке тела; cframe частей — ОТНОСИТЕЛЬНО Middle
 * секции. scale — множитель к исходному размеру меша (MeshPart: Size/Initial,
 * SpecialMesh FileMesh: WP_Scale). shape — примитив (box/sphere/cylinder/wedge).
 *
 * Формат v1 (плоский parts) тоже читается: оборачивается в одну секцию "Root".
 */
import fs from 'node:fs/promises';
import path from 'node:path';

const MANIFEST_PATH = path.resolve('assets/morphs.json');
const PICKS_PATH = path.resolve('config/morph-picks.json');
const CDN = (process.env.ASSET_CDN_PREFIX || '').replace(/\/+$/, '');

let cache = null;
let cacheAt = 0;
const TTL_MS = CDN ? 600000 : 5000;

// Слоты = группы WowieMorphFrames: 1 грудь, 2 попа, 3 киска, 4 хуи,
// 5 животы, 6 типы тела, 7–9 аксессуары, flag — служебный (Remove Glow).
const SLOTS = new Set(['chest', 'butt', 'pussy', 'dick', 'belly', 'body', 'acc1', 'acc2', 'acc3', 'flag']);

// Старые имена слотов → новые (совместимость со старыми манифестами).
const SLOT_ALIASES = {
  head: 'acc2', neck: 'acc3', body: 'body', waist: 'acc1', seat: 'butt',
  tail: 'acc1', arms: 'body', legs: 'body',
};

function normalizeSlot(raw) {
  const s = String(raw ?? '').toLowerCase();
  if (SLOTS.has(s)) return s;
  if (SLOT_ALIASES[s]) return SLOT_ALIASES[s];
  return 'body';
}

const SHAPES = new Set(['box', 'sphere', 'cylinder', 'wedge']);

function numArray(v, len, fallback) {
  if (!Array.isArray(v) || v.length !== len) return fallback;
  return v.map((n) => (Number.isFinite(Number(n)) ? Number(n) : 0));
}

// meshId: числовой Roblox-ассет ИЛИ "union-<group>-<idx>" (реконструкция CSG).
const MESH_ID_RE = /^(\d+|union-[\w-]+)$/;

function normalizePart(p, sectionName = '') {
  if (!p || typeof p !== 'object') return null;
  const meshId = String(p.meshId ?? '');
  const shape = SHAPES.has(p.shape) ? p.shape : (meshId === 'box' ? 'box' : null);
  if (!MESH_ID_RE.test(meshId) && !shape) return null;

  const name = String(p.name ?? 'part').slice(0, 96);
  let colorSlot = Number.isInteger(Number(p.colorSlot)) ? Number(p.colorSlot) : null;
  if (colorSlot === null) {
    const m = /^color([1-8])$/i.exec(name);
    if (m) colorSlot = Number(m[1]);
    else if (/^Body/.test(sectionName)) colorSlot = 5;
  }

  const part = {
    name,
    // CFrame: 12 чисел Roblox (позиция + матрица 3x3), относительно Middle секции
    cframe: numArray(p.cframe, 12, [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]),
    size: numArray(p.size, 3, [1, 1, 1]).map((n) => Math.max(0.001, n)),
    color: Array.isArray(p.color) && p.color.length === 3
      ? p.color.map((n) => Math.min(255, Math.max(0, Math.round(Number(n) || 255))))
      : [255, 255, 255],
    ...(colorSlot >= 1 && colorSlot <= 8 ? { colorSlot } : {}),
    transparency: Math.min(1, Math.max(0, Number(p.transparency) || 0)),
    material: String(p.material ?? 'SmoothPlastic'),
  };
  if (MESH_ID_RE.test(meshId)) {
    part.meshId = meshId;
    // scale — множитель к исходному размеру меша; без него рендерим 1:1
    if (Array.isArray(p.scale) && p.scale.length === 3) {
      part.scale = p.scale.map((n) => Math.max(1e-6, Number(n) || 1));
    }
    if (p.isUnion) part.isUnion = true;
    if (p.specialMesh) part.specialMesh = true;
  } else {
    part.shape = shape;
    // meshScale — множитель примитива к Size парта (SpecialMesh Sphere и т.п.)
    if (Array.isArray(p.meshScale) && p.meshScale.length === 3) {
      part.meshScale = p.meshScale.map((n) => Math.max(0, Number(n) || 0));
    }
  }
  if (p.textureId && /^\d{1,20}$/.test(String(p.textureId))) {
    part.textureId = String(p.textureId);
  }
  if (p.sa && typeof p.sa === 'object') {
    const sa = {};
    if (p.sa.cm && /^\d{1,20}$/.test(String(p.sa.cm))) sa.cm = String(p.sa.cm);
    if (p.sa.nm && /^\d{1,20}$/.test(String(p.sa.nm))) sa.nm = String(p.sa.nm);
    if (p.sa.rm && /^\d{1,20}$/.test(String(p.sa.rm))) sa.rm = String(p.sa.rm);
    if (p.sa.mm && /^\d{1,20}$/.test(String(p.sa.mm))) sa.mm = String(p.sa.mm);
    if (p.sa.am) sa.am = String(p.sa.am).slice(0, 24);
    if (sa.cm || sa.nm || sa.rm || sa.mm) part.sa = sa;
  }
  if (Array.isArray(p.decals) && p.decals.length > 0) {
    part.decals = p.decals;
  }
  if (Array.isArray(p.effects) && p.effects.length > 0) {
    part.effects = p.effects;
  }
  return part;
}

/** Приводит любую запись к стабильной форме. Не доверяем внешним полям. */
function normalizeMorph(entry, groupKey) {
  const group = String(entry.group ?? groupKey ?? '0');
  const name = String(entry.name ?? '').trim();
  if (!name) return null;

  let sections = [];
  if (Array.isArray(entry.sections)) {
    for (const sec of entry.sections) {
      if (!sec || typeof sec !== 'object') continue;
      const secName = String(sec.name ?? 'Root').slice(0, 48);
      const parts = (Array.isArray(sec.parts) ? sec.parts : [])
        .map((p) => normalizePart(p, secName))
        .filter(Boolean);
      if (parts.length > 0) {
        const outSec = { name: secName, parts };
        if (sec.smartBone && typeof sec.smartBone === 'object') {
          outSec.smartBone = sec.smartBone;
        }
        if (Array.isArray(sec.effects) && sec.effects.length > 0) {
          outSec.effects = sec.effects;
        }
        sections.push(outSec);
      }
    }
  } else if (Array.isArray(entry.parts)) {
    // v1: плоский список → одна секция
    const parts = entry.parts.map((p) => normalizePart(p, 'Root')).filter(Boolean);
    if (parts.length > 0) sections.push({ name: 'Root', parts });
  }

  return {
    id: `${group}:${name}`,
    group,
    name,
    slot: normalizeSlot(entry.slot),
    kind: ['affix', 'replacement', 'tombstone'].includes(entry.kind) ? entry.kind : 'affix',
    sections,
    note: typeof entry.note === 'string' ? entry.note.slice(0, 240) : undefined,
    ...(entry.controls && typeof entry.controls === 'object' ? { controls: entry.controls } : {}),
  };
}

async function loadPicks() {
  const raw = await fs.readFile(PICKS_PATH, 'utf8');
  const picks = JSON.parse(raw);
  const morphs = [];
  for (const [group, def] of Object.entries(picks.groups ?? {})) {
    const morph = normalizeMorph(
      {
        group,
        name: def.pick,
        slot: def.slot,
        kind: def.kind,
        parts: [],
        note: 'экспорт ещё не выполнен — parts пустые',
      },
      group,
    );
    if (morph) morphs.push(morph);
  }
  return { builtFrom: 'config/morph-picks.json', morphs };
}

export async function getManifest({ fresh = false } = {}) {
  const now = Date.now();
  if (!fresh && cache && now - cacheAt < TTL_MS) return cache;

  let result;
  try {
    let raw = null;
    try {
      raw = await fs.readFile(MANIFEST_PATH, 'utf8');
    } catch (err) {
      if (err.code !== 'ENOENT' || !CDN) throw err;
      const res = await fetch(`${CDN}/morphs.json`, { signal: AbortSignal.timeout(30000) });
      if (!res.ok) throw new Error(`cdn-morphs-${res.status}`);
      raw = await res.text();
    }
    const parsed = JSON.parse(raw);
    const list = Array.isArray(parsed.morphs) ? parsed.morphs : [];
    const morphs = [];
    for (const entry of list) {
      const morph = normalizeMorph(entry, entry.group);
      if (morph) morphs.push(morph);
    }
    result = {
      builtFrom: 'assets/morphs.json',
      exportedAt: parsed.exportedAt ?? null,
      morphs,
    };
  } catch (err) {
    if (err.code !== 'ENOENT') {
      console.warn('[morphs] morphs.json не читается:', err.message);
    }
    result = await loadPicks();
  }

  cache = result;
  cacheAt = now;
  return result;
}

export async function getMorph(id) {
  const { morphs } = await getManifest();
  return morphs.find((m) => m.id === id) ?? null;
}

/** Морфы по слоту — клиенту проще строить панели. */
export async function morphsBySlot() {
  const { morphs } = await getManifest();
  const out = {};
  for (const m of morphs) {
    (out[m.slot] ??= []).push(m.id);
  }
  return out;
}

export function allMeshIds(morphs) {
  const ids = new Set();
  for (const m of morphs) {
    for (const sec of m.sections ?? []) {
      for (const p of sec.parts) {
        if (p.meshId) ids.add(p.meshId);
      }
    }
  }
  return [...ids];
}