/**
 * state.js — состояние одного «мира».
 *
 * Игрок: id, name, position, yaw, morph (id морфа на слот).
 * Слоты независимы: на одном теле висят neck + waist + head одновременно.
 */
const SLOTS = ['chest', 'butt', 'pussy', 'dick', 'belly', 'body', 'acc1', 'acc2', 'acc3', 'flag'];
const MAX_NAME = 24;

export function clampName(raw, fallback = 'guest') {
  const s = String(raw ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return (s || fallback).slice(0, MAX_NAME);
}

export function createPlayer(id, name) {
  return {
    id,
    name: clampName(name, `guest-${id.slice(0, 4)}`),
    position: [0, 0, 0],
    yaw: 0,
    morphs: Object.fromEntries(SLOTS.map((s) => [s, null])),
    palette: {},
    skinId: '',
    robloxSkin: null,
    emote: null,
    sync: null,
    joinedAt: Date.now(),
  };
}

/** Проверяет палитру цветов игрока (ключи 1..8 → hex #rrggbb). */
export function sanitizePalette(input) {
  if (!input || typeof input !== 'object') return null;
  const out = {};
  for (const [k, v] of Object.entries(input)) {
    const slot = Number(k);
    if (!Number.isInteger(slot) || slot < 1 || slot > 8) continue;
    if (typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v)) {
      out[slot] = v.toLowerCase();
    }
  }
  return out;
}

const LIMB_KEYS = ['Head', 'Torso', 'LeftArm', 'RightArm', 'LeftLeg', 'RightLeg'];
const BODY_KEYS = ['Torso', 'LeftArm', 'RightArm', 'LeftLeg', 'RightLeg'];
const clampId = (v) => (v == null || v === '' ? null : String(v).slice(0, 32));

export function sanitizeRobloxSkin(input) {
  if (!input || typeof input !== 'object') return null;
  const out = {
    bodyColors: {},
    r6BodyMeshes: {},
    shirtId: clampId(input.shirtId),
    pantsId: clampId(input.pantsId),
    tshirtId: clampId(input.tshirtId),
    faceId: clampId(input.faceId),
    baseTorsoStyle: input.baseTorsoStyle === 'female' ? 'female' : 'male',
    autoUvAll: Boolean(input.autoUvAll),
    morphTextureMode: ['overlay', 'underlay', 'off'].includes(input.morphTextureMode) ? input.morphTextureMode : (input.morphTexturesEnabled === false ? 'off' : 'overlay'),
    morphTexturesEnabled: ['overlay', 'underlay', 'off'].includes(input.morphTextureMode) ? input.morphTextureMode !== 'off' : input.morphTexturesEnabled !== false,
    uvPartPrefs: {},
    accessories: [],
  };
  if (input.uvPartPrefs && typeof input.uvPartPrefs === 'object') {
    for (const [k, v] of Object.entries(input.uvPartPrefs)) {
      if (typeof k === 'string' && k.length <= 80 && ['auto', 'off', 'shirt', 'pants', 'both'].includes(v)) {
        out.uvPartPrefs[k] = v;
      }
    }
  }
  if (input.bodyColors && typeof input.bodyColors === 'object') {
    for (const k of LIMB_KEYS) {
      const c = input.bodyColors[k];
      if (Array.isArray(c) && c.length === 3) {
        out.bodyColors[k] = c.map((n) => Math.max(0, Math.min(255, Math.round(Number(n) || 0))));
      }
    }
  }
  if (input.r6BodyMeshes && typeof input.r6BodyMeshes === 'object') {
    for (const k of BODY_KEYS) {
      const m = input.r6BodyMeshes[k];
      if (!m) continue;
      if (typeof m === 'string') {
        out.r6BodyMeshes[k] = { meshId: clampId(m), baseTextureId: null, overlayTextureId: null };
      } else if (typeof m === 'object' && m.meshId) {
        out.r6BodyMeshes[k] = {
          meshId: clampId(m.meshId),
          baseTextureId: clampId(m.baseTextureId),
          overlayTextureId: clampId(m.overlayTextureId),
        };
      }
    }
  }
  if (Array.isArray(input.accessories)) {
    for (const acc of input.accessories.slice(0, 25)) {
      if (!acc || typeof acc !== 'object' || !acc.meshId) continue;
      out.accessories.push({
        id: clampId(acc.id),
        name: String(acc.name || 'Accessory').slice(0, 64),
        meshId: clampId(acc.meshId),
        textureId: clampId(acc.textureId),
        scale: Array.isArray(acc.scale) && acc.scale.length === 3 ? acc.scale.map((n) => Number(n) || 1) : [1, 1, 1],
        attachmentName: String(acc.attachmentName || 'HatAttachment').slice(0, 48),
        attachmentCFrame: Array.isArray(acc.attachmentCFrame) && acc.attachmentCFrame.length === 12
          ? acc.attachmentCFrame.map((n) => Number(n) || 0)
          : null,
      });
    }
  }
  return out;
}

/** Ограничиваем доверие к клиенту: негоциация координат в разумных рамках. */
export function sanitizeTransform(input) {
  if (!input || typeof input !== 'object') return null;
  const p = input.position;
  if (!Array.isArray(p) || p.length !== 3) return null;
  const position = p.map((n) => {
    const v = Number(n);
    return Number.isFinite(v) ? Math.max(-5000, Math.min(5000, v)) : 0;
  });
  const yaw = Number(input.yaw);
  return {
    position,
    yaw: Number.isFinite(yaw) ? ((yaw % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2) : 0,
  };
}

export function applyMorph(player, slot, morphId) {
  if (!SLOTS.includes(slot)) return false;
  if (morphId === null) {
    player.morphs[slot] = null;
    return true;
  }
  if (typeof morphId !== 'string') return false;
  player.morphs[slot] = morphId;
  return true;
}

export { SLOTS };
