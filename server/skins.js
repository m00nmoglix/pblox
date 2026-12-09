/**
 * skins.js — хранилище захваченных базовых скинов (assets/skins.json).
 */
import fs from 'node:fs/promises';
import path from 'node:path';

const SKINS_PATH = path.resolve('assets/skins.json');

function clampRgb(arr, fallback) {
  if (!Array.isArray(arr) || arr.length !== 3) return fallback;
  return arr.map((n) => Math.min(255, Math.max(0, Math.round(Number(n) || 0))));
}

export function normalizeSkin(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const name = String(raw.name ?? '').trim().slice(0, 48);
  if (!name) return null;
  const id = String(raw.id ?? name).replace(/[^\w-]/g, '_').slice(0, 48) || 'skin';

  const bc = raw.bodyColors ?? {};
  const bodyColors = {
    Head: clampRgb(bc.Head, [185, 168, 144]),
    Torso: clampRgb(bc.Torso, [42, 51, 80]),
    LeftArm: clampRgb(bc.LeftArm, [185, 168, 144]),
    RightArm: clampRgb(bc.RightArm, [185, 168, 144]),
    LeftLeg: clampRgb(bc.LeftLeg, [42, 51, 80]),
    RightLeg: clampRgb(bc.RightLeg, [42, 51, 80]),
  };

  const accessories = [];
  if (Array.isArray(raw.accessories)) {
    for (const a of raw.accessories) {
      if (!a || typeof a !== 'object') continue;
      const cf = Array.isArray(a.cframe) && a.cframe.length === 12
        ? a.cframe.map((n) => (Number.isFinite(Number(n)) ? Number(n) : 0))
        : [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1];
      const size = Array.isArray(a.size) && a.size.length === 3
        ? a.size.map((n) => Math.max(0.01, Number(n) || 1))
        : [1, 1, 1];
      const entry = {
        name: String(a.name ?? 'Accessory').slice(0, 64),
        attachTo: String(a.attachTo ?? 'Head').slice(0, 24),
        cframe: cf,
        size,
        color: clampRgb(a.color, [255, 255, 255]),
        transparency: Math.min(1, Math.max(0, Number(a.transparency) || 0)),
      };
      if (a.meshId && /^\d+$/.test(String(a.meshId))) {
        entry.meshId = String(a.meshId);
        if (Array.isArray(a.scale) && a.scale.length === 3) {
          entry.scale = a.scale.map((n) => Math.max(1e-5, Number(n) || 1));
        }
      }
      accessories.push(entry);
    }
  }

  const characterMeshes = [];
  if (Array.isArray(raw.characterMeshes)) {
    for (const cm of raw.characterMeshes) {
      if (!cm || typeof cm !== 'object') continue;
      if (cm.meshId && /^\d+$/.test(String(cm.meshId))) {
        characterMeshes.push({
          bodyPart: String(cm.bodyPart ?? ''),
          meshId: String(cm.meshId),
        });
      }
    }
  }

  return {
    id,
    name,
    capturedAt: raw.capturedAt ? String(raw.capturedAt) : new Date().toISOString(),
    bodyColors,
    accessories,
    characterMeshes,
  };
}

export async function getSkins() {
  try {
    const raw = await fs.readFile(SKINS_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed.skins) ? parsed.skins : [];
  } catch {
    return [];
  }
}

export async function saveSkin(rawSkin) {
  const skin = normalizeSkin(rawSkin);
  if (!skin) throw new Error('bad-skin');
  const list = await getSkins();
  const idx = list.findIndex((s) => s.id === skin.id);
  if (idx >= 0) list[idx] = skin;
  else list.push(skin);
  await fs.promises?.mkdir?.(path.dirname(SKINS_PATH), { recursive: true }).catch(() => {});
  await fs.mkdir(path.dirname(SKINS_PATH), { recursive: true });
  await fs.writeFile(SKINS_PATH, JSON.stringify({ skins: list }, null, 1), 'utf8');
  return { skin, skins: list };
}
