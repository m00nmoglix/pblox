/**
 * avatar.js — тело R6 (как BOTTemplate в игре) и слоты-группы.
 *
 * Тело: Torso 2×2×1, Head 2×1×1 (сфера-цилиндр как в R6), руки/ноги 1×2×1.
 * 1 студ = 1 unit three. Оси Roblox: Y вверх, -Z вперёд — совпадают с three.
 *
 * Слоты = группы WowieMorphFrames:
 *   chest(1) butt(2) pussy(3) dick(4) belly(5) body(6) acc1(7) acc2(8) acc3(9) flag
 * Слот — контейнер на корне аватара; секции морфа крепятся ВНУТРИ слота
 * к точкам тела (SECTION_MOUNT ниже — копия M6D_NODES/STATIC/LIMB из MainServer).
 */
import * as THREE from 'three';
import { loadMesh } from './meshes.js';
import { loadRobloxTexture } from './effects.js';
import { createMorphUvCopy, setMorphCopyMode, restoreMorphCopy } from './morph-uv-copy.js';

export const SLOT_NAMES = ['chest', 'butt', 'pussy', 'dick', 'belly', 'body', 'acc1', 'acc2', 'acc3', 'flag'];

/**
 * Крепления секций — точная копия логики MainServer:
 *  M6D_NODES: C0 от Torso (Size 2,2,1): Rod/Orbs (0,-1,-0.5),
 *    UpperL (-0.25,1,-0.5), UpperR (0.25,1,-0.5),
 *    LowerL (-0.25,-1,0.5), LowerR (0.25,-1,0.5)
 *  STATIC_NODES: центр Torso (0,0,0)
 *  LIMB_NODES: центры конечностей (Torso center y=2 в мире):
 *    ArmL (-1.5,0,0)→мир(-1.5,2,0), LegL (-0.5,-2,0)→мир(-0.5,0+1? нет)
 * В мире: Torso центр (0,2,0); Left Arm центр (-1.5,2,0); Left Leg центр (-0.5,1,0)?
 * R6: ноги от y=0 до y=2 → центр (±0.5,1,0). Head центр (0,3.5,0).
 * Все координаты ниже — в системе корня аватара (пол = y0).
 */
export const SECTION_MOUNT = {
  // M6D_NODES (C0 относительно Torso центра (0,3,0))
  Rod: [0, 2, -0.5],
  Orbs: [0, 2, -0.5],
  AccRod: [0, 2, -0.5],
  UpperL: [-0.25, 4, -0.5],
  UpperR: [0.25, 4, -0.5],
  LowerL: [-0.25, 2, 0.5],
  LowerR: [0.25, 2, 0.5],
  // STATIC_NODES — центр Torso
  UpperStatic: [0, 3, 0],
  UpperStaticA: [0, 3, 0],
  UpperStaticB: [0, 3, 0],
  LowerStatic: [0, 3, 0],
  LowerStaticA: [0, 3, 0],
  LowerStaticB: [0, 3, 0],
  RearStatic: [0, 3, 0],
  TorsoAcc: [0, 3, 0],
  Cage: [0, 3, 0],
  // LIMB_NODES — центры конечностей (ноги y=1, торс/руки y=3, голова y=4.5)
  ArmL: [-1.5, 3, 0],
  ArmR: [1.5, 3, 0],
  LegL: [-0.5, 1, 0],
  LegR: [0.5, 1, 0],
  HeadAcc: [0, 4.5, 0],
  BodyLeftArm: [-1.5, 3, 0],
  BodyRightArm: [1.5, 3, 0],
  BodyLeftLeg: [-0.5, 1, 0],
  BodyRightLeg: [0.5, 1, 0],
  BodyTorso: [0, 3, 0],
  // фолбэк для неизвестных секций
  Root: [0, 3, 0],
};

const MAT = {
  skin: new THREE.MeshStandardMaterial({ color: 0xb9a890, roughness: 0.78, metalness: 0.02 }),
  cloth: new THREE.MeshStandardMaterial({ color: 0x2a3350, roughness: 0.9, metalness: 0 }),
  eye: new THREE.MeshStandardMaterial({ color: 0x0b1020, roughness: 0.3 }),
};

function box(parent, name, size, pos, mat = MAT.skin) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size), mat);
  mesh.name = name;
  mesh.position.set(...pos);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

function applyRobloxTemplateUVs(mesh, meshId, transformMat = null, { isAccessory = false } = {}) {
  if (meshId === 'r6-head' || meshId === 'Head' || !mesh.geometry) return;
  const geom = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone();
  const pos = geom.getAttribute('position');
  if (!pos || pos.count < 3) return;
  const isTorso = meshId === 'r6-torso' || meshId === 'r6-girl-torso' || meshId === 'Torso';
  const isLeft = meshId === 'r6-leftarm' || meshId === 'r6-leftleg' || meshId === 'LeftArm' || meshId === 'LeftLeg';
  const rects = isTorso
    ? {
      front: [231, 74, 128, 128],
      back: [427, 74, 128, 128],
      left: [361, 74, 64, 128],
      right: [165, 74, 64, 128],
      top: [231, 8, 128, 64],
      bottom: [231, 204, 128, 64],
    }
    : isLeft
      ? {
        front: [308, 355, 64, 128],
        back: [440, 355, 64, 128],
        left: [374, 355, 64, 128],
        right: [506, 355, 64, 128],
        top: [308, 289, 64, 64],
        bottom: [308, 485, 64, 64],
      }
      : {
        front: [217, 355, 64, 128],
        back: [85, 355, 64, 128],
        left: [19, 355, 64, 128],
        right: [151, 355, 64, 128],
        top: [217, 289, 64, 64],
        bottom: [217, 485, 64, 64],
      };
  const halfW = isTorso ? 1.0 : 0.5;
  let minX = -halfW, maxX = halfW, minY = -1, maxY = 1, minZ = -0.5, maxZ = 0.5;
  if (transformMat && !isAccessory) {
    minX = Infinity; maxX = -Infinity;
    minY = Infinity; maxY = -Infinity;
    minZ = Infinity; maxZ = -Infinity;
    const tmp = new THREE.Vector3();
    for (let i = 0; i < pos.count; i++) {
      tmp.fromBufferAttribute(pos, i).applyMatrix4(transformMat);
      if (tmp.x < minX) minX = tmp.x; if (tmp.x > maxX) maxX = tmp.x;
      if (tmp.y < minY) minY = tmp.y; if (tmp.y > maxY) maxY = tmp.y;
      if (tmp.z < minZ) minZ = tmp.z; if (tmp.z > maxZ) maxZ = tmp.z;
    }
    if (maxX - minX < 1e-4) { minX = -halfW; maxX = halfW; }
    if (maxY - minY < 1e-4) { minY = -1; maxY = 1; }
    if (maxZ - minZ < 1e-4) { minZ = -0.5; maxZ = 0.5; }
  }
  const spanX = maxX - minX;
  const spanY = maxY - minY;
  const spanZ = maxZ - minZ;
  const ctrX = (minX + maxX) * 0.5;
  const ctrZ = (minZ + maxZ) * 0.5;
  // Use limb-local origin (0,0) and core R6 half-extents when inside bounds
  // so asymmetric protrusions (breasts, hips, thighs) don't shift the center.
  const originInside = minX < -0.1 && maxX > 0.1 && minZ < -0.1 && maxZ > 0.1;
  const refCtrX = originInside ? 0 : ctrX;
  const refCtrZ = originInside ? 0 : ctrZ;
  const refHalfX = originInside ? halfW : (spanX * 0.5 || 1);
  const refHalfZ = originInside ? 0.5 : (spanZ * 0.5 || 1);
  const cylT = (x, z) => {
    const dx = (x - refCtrX) / refHalfX;
    const dz = (z - refCtrZ) / refHalfZ;
    const ax = Math.abs(dx), az = Math.abs(dz);
    // Clamp s <= 1.0: projects rounded corners (s < 1) to ±1 without pinching protrusions (s > 1).
    const s = Math.min(1.0, Math.max(ax, az)) || 1;
    const px = Math.max(-1, Math.min(1, dx / s));
    const pz = Math.max(-1, Math.min(1, dz / s));
    if (az >= ax) {
      return dz <= 0 ? (1 - px) * 0.5 : 2 + (px + 1) * 0.5;
    }
    return dx <= 0 ? 1 + (pz + 1) * 0.5 : 3 + (1 - pz) * 0.5;
  };

  const uv = new Float32Array(pos.count * 2);
  const clamp01 = (v) => Math.max(0, Math.min(1, v));
  const vA = new THREE.Vector3();
  const vB = new THREE.Vector3();
  const vC = new THREE.Vector3();
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  const nrm = new THREE.Vector3();
  const pts = [vA, vB, vC];
  const pad = transformMat ? 1.5 : 0;
  const cylFaces = ['front', 'left', 'back', 'right'];
  for (let i = 0; i + 2 < pos.count; i += 3) {
    vA.fromBufferAttribute(pos, i);
    vB.fromBufferAttribute(pos, i + 1);
    vC.fromBufferAttribute(pos, i + 2);
    if (transformMat) {
      vA.applyMatrix4(transformMat);
      vB.applyMatrix4(transformMat);
      vC.applyMatrix4(transformMat);
    }
    e1.subVectors(vB, vA);
    e2.subVectors(vC, vA);
    nrm.crossVectors(e1, e2).normalize();
    let face = 'front';
    let useCyl = false;
    let faceIdx = 0;
    let tVerts = null;
    if (transformMat && isAccessory) {
      if (Math.abs(nrm.x) > 0.85) face = nrm.x < 0 ? 'left' : 'right';
      else if (Math.abs(nrm.y) > 0.96) face = nrm.y > 0 ? 'top' : 'bottom';
      else face = nrm.z > 0.05 ? 'back' : 'front';
    } else if (transformMat) {
      const cy = (vA.y + vB.y + vC.y) / 3;
      const isTopCap = nrm.y > 0.88 && cy > maxY - spanY * 0.12;
      const isBotCap = nrm.y < -0.88 && cy < minY + spanY * 0.12;
      if (isTopCap || isBotCap) {
        face = isTopCap ? 'top' : 'bottom';
      } else {
        useCyl = true;
        const t0 = cylT(vA.x, vA.z);
        let t1 = cylT(vB.x, vB.z);
        let t2 = cylT(vC.x, vC.z);
        if (t1 - t0 > 2) t1 -= 4; else if (t1 - t0 < -2) t1 += 4;
        if (t2 - t0 > 2) t2 -= 4; else if (t2 - t0 < -2) t2 += 4;
        let tMid = (t0 + t1 + t2) / 3;
        if (tMid < 0) tMid += 4;
        if (tMid >= 4) tMid -= 4;
        faceIdx = Math.min(3, Math.floor(tMid));
        face = cylFaces[faceIdx];
        tVerts = [t0, t1, t2];
      }
    } else {
      const anx = Math.abs(nrm.x), any = Math.abs(nrm.y), anz = Math.abs(nrm.z);
      if (anz >= anx && anz >= any) face = nrm.z < 0 ? 'front' : 'back';
      else if (anx >= any) face = nrm.x < 0 ? 'left' : 'right';
      else face = nrm.y > 0 ? 'top' : 'bottom';
    }
    const [rx, ry, rw, rh] = rects[face];
    for (let k = 0; k < 3; k++) {
      const idx = i + k;
      const x = pts[k].x, y = pts[k].y, z = pts[k].z;
      let tx = 0, ty = 0;
      if (useCyl) {
        let dt = tVerts[k] - faceIdx;
        if (dt > 2) dt -= 4;
        if (dt < -2) dt += 4;
        tx = dt;
        ty = (maxY - y) / spanY;
      } else if (face === 'front') { tx = (maxX - x) / spanX; ty = (maxY - y) / spanY; }
      else if (face === 'back') { tx = (x - minX) / spanX; ty = (maxY - y) / spanY; }
      else if (face === 'left') { tx = (z - minZ) / spanZ; ty = (maxY - y) / spanY; }
      else if (face === 'right') { tx = (maxZ - z) / spanZ; ty = (maxY - y) / spanY; }
      else if (face === 'top') { tx = (maxX - x) / spanX; ty = (maxZ - z) / spanZ; }
      else { tx = (maxX - x) / spanX; ty = (z - minZ) / spanZ; }
      uv[idx * 2] = (rx + pad + clamp01(tx) * (rw - pad * 2)) / 585;
      uv[idx * 2 + 1] = (ry + pad + clamp01(ty) * (rh - pad * 2)) / 559;
    }
  }
  geom.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  if (!geom.getAttribute('normal')) geom.computeVertexNormals();
  mesh.geometry = geom;
}

export function createAvatar() {
  const root = new THREE.Group();
  root.name = 'avatar';

  const skinMat = MAT.skin.clone();
  const limbMats = {
    Head: skinMat,
    Torso: MAT.cloth.clone(),
    LeftArm: skinMat.clone(),
    RightArm: skinMat.clone(),
    LeftLeg: MAT.cloth.clone(),
    RightLeg: MAT.cloth.clone(),
  };

  // R6-тело (размеры BOTTemplate): ноги 1×2×1 (y=0..2, центр 1), Torso 2×2×1 (y=2..4, центр 3)
  const torso = new THREE.Group();
  torso.name = 'torso';
  torso.position.set(0, 3, 0);
  root.add(torso);
  const chestGroup = new THREE.Group();
  chestGroup.name = 'chest';
  torso.add(chestGroup);
  const chestFallback = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 1, 12, 12, 8), limbMats.Torso);
  chestFallback.name = 'chest-fallback';
  chestFallback.castShadow = true;
  chestFallback.receiveShadow = true;
  chestGroup.add(chestFallback);

  // Head: R6 голова, центр y=4.5
  const head = new THREE.Group();
  head.name = 'head';
  head.position.set(0, 1.5, 0); // относительно torso: 3+1.5=4.5
  torso.add(head);
  const skullGroup = new THREE.Group();
  skullGroup.name = 'skull';
  head.add(skullGroup);
  const skull = new THREE.Mesh(new THREE.CylinderGeometry(0.6, 0.6, 1.2, 20), limbMats.Head);
  skull.name = 'skull-fallback';
  skull.castShadow = true;
  skullGroup.add(skull);

  // руки 1×2×1, центры (±1.5, 0, 0) относительно torso
  const limbs = {};
  const limbBodyMeshes = {};
  for (const side of [-1, 1]) {
    const name = side < 0 ? 'armL' : 'armR';
    const mat = side < 0 ? limbMats.LeftArm : limbMats.RightArm;
    const g = new THREE.Group();
    g.name = name;
    g.position.set(side * 1.5, 0, 0);
    torso.add(g);
    const bodyGrp = new THREE.Group();
    bodyGrp.name = `${name}:body`;
    g.add(bodyGrp);
    box(bodyGrp, `${name}-fallback`, [1, 2, 1], [0, 0, 0], mat);
    limbs[name] = g;
    limbBodyMeshes[name] = bodyGrp;
  }
  // ноги 1×2×1, центры (±0.5, -2, 0) относительно torso
  for (const side of [-1, 1]) {
    const name = side < 0 ? 'legL' : 'legR';
    const mat = side < 0 ? limbMats.LeftLeg : limbMats.RightLeg;
    const g = new THREE.Group();
    g.name = name;
    g.position.set(side * 0.5, -2, 0);
    torso.add(g);
    const bodyGrp = new THREE.Group();
    bodyGrp.name = `${name}:body`;
    g.add(bodyGrp);
    box(bodyGrp, `${name}-fallback`, [1, 2, 1], [0, 0, 0], mat);
    limbs[name] = g;
    limbBodyMeshes[name] = bodyGrp;
  }

  // Подгружаем официальные R6-меши Roblox (head, torso, leftarm, rightarm, leftleg, rightleg)
  const r6Parts = [
    ['r6-head', skullGroup, limbMats.Head],
    ['r6-torso', chestGroup, limbMats.Torso],
    ['r6-leftarm', limbBodyMeshes.armL, limbMats.LeftArm],
    ['r6-rightarm', limbBodyMeshes.armR, limbMats.RightArm],
    ['r6-leftleg', limbBodyMeshes.legL, limbMats.LeftLeg],
    ['r6-rightleg', limbBodyMeshes.legR, limbMats.RightLeg],
  ];
  for (const [meshId, targetGroup, mat] of r6Parts) {
    loadMesh(meshId)
      .then(({ object }) => {
        const clone = object.clone(true);
        clone.traverse((n) => {
          if (n.isMesh) {
            applyRobloxTemplateUVs(n, meshId);
            n.material = mat;
            n.castShadow = true;
            n.receiveShadow = true;
          }
        });
        for (const old of [...targetGroup.children]) {
          targetGroup.remove(old);
          old.geometry?.dispose?.();
        }
        targetGroup.add(clone);
      })
      .catch(() => { });
  }

  const nodes = { root, torso, head };

  const skinAccGroup = new THREE.Group();
  skinAccGroup.name = 'skin:accessories';
  root.add(skinAccGroup);

  // Слоты-контейнеры: секции крепятся к соответствующим частям тела (torso/head/limbs).
  const slots = new Map();
  for (const slotName of SLOT_NAMES) {
    const container = new THREE.Group();
    container.name = `slot:${slotName}`;
    root.add(container);
    slots.set(slotName, { container, sections: [], parentName: 'root' });
  }

  return {
    root, nodes, slots, limbs, limbBodyMeshes, skinMat, limbMats,
    skinAccGroup, skinAccessories: [],
    chest: chestGroup,
    chestGroup,
    baseTorsoStyle: 'male',
  };
}

/**
 * Применяет R6 CharacterMesh-ы для базового тела скина (или сбрасывает в blocky male, если null/R15).
 */
export async function applySkinR6BodyMeshes(avatar, r6BodyMeshes) {
  if (!avatar) return;
  avatar.r6BodyMeshes = r6BodyMeshes ? { ...r6BodyMeshes } : {};
  const targets = [
    ['Torso', avatar.chestGroup, 'r6-torso'],
    ['LeftArm', avatar.limbBodyMeshes?.armL, 'r6-leftarm'],
    ['RightArm', avatar.limbBodyMeshes?.armR, 'r6-rightarm'],
    ['LeftLeg', avatar.limbBodyMeshes?.legL, 'r6-leftleg'],
    ['RightLeg', avatar.limbBodyMeshes?.legR, 'r6-rightleg'],
  ];
  await Promise.all(
    targets.map(async ([limbKey, group, fallbackId]) => {
      if (!group) return;
      const entry = avatar.r6BodyMeshes[limbKey];
      const customId = typeof entry === 'string' ? entry : entry?.meshId || null;
      const baseTex = typeof entry === 'object' ? entry?.baseTextureId : null;
      const overTex = typeof entry === 'object' ? entry?.overlayTextureId : null;
      const hasCharTex = Boolean(baseTex || overTex);
      const meshId = customId || fallbackId;
      try {
        const { object } = await loadMesh(meshId);
        const clone = object.clone(true);
        const mat = avatar.limbMats?.[limbKey];
        clone.traverse((n) => {
          if (!n.isMesh || n.userData?._isBodyTexOverlay) return;
          if (hasCharTex) {
            // Keep original geometry/UV for overlay texture ON TOP of clothing
            const origGeom = n.geometry.clone();
            // Base mesh gets 585x559 template UV for Shirt/Pants/T-Shirt
            applyRobloxTemplateUVs(n, customId ? limbKey : meshId, customId ? new THREE.Matrix4() : null);
            if (mat) n.material = mat;
            // Overlay mesh with original CharacterMesh UV renders [baseTex, overTex] ON TOP of clothing
            const ovMat = new THREE.MeshStandardMaterial({
              roughness: 0.72,
              metalness: 0.04,
              transparent: true,
              depthWrite: false,
              polygonOffset: true,
              polygonOffsetFactor: -1,
              polygonOffsetUnits: -1,
            });
            const ov = new THREE.Mesh(origGeom, ovMat);
            ov.name = '_bodyTexOverlay';
            ov.userData._isBodyTexOverlay = true;
            ov.userData.limbKey = limbKey;
            const skinColor = mat?.userData?.skinColor ?? mat?.color;
            applyCompositeClothingToMaterial(ovMat, skinColor, [baseTex, overTex], { flipY: true, transparentOnly: true });
            n.add(ov);
          } else {
            applyRobloxTemplateUVs(n, customId ? limbKey : meshId, customId ? new THREE.Matrix4() : null);
            if (mat) n.material = mat;
          }
          n.castShadow = true;
          n.receiveShadow = true;
        });
        for (const old of [...group.children]) {
          group.remove(old);
          old.geometry?.dispose?.();
        }
        group.add(clone);
      } catch {
        // Если кастомный меш недоступен — откатываемся на blocky R6
        if (customId) {
          try {
            const { object } = await loadMesh(fallbackId);
            const clone = object.clone(true);
            const mat = avatar.limbMats?.[limbKey];
            clone.traverse((n) => {
              if (n.isMesh) {
                applyRobloxTemplateUVs(n, fallbackId);
                if (mat) n.material = mat;
                n.castShadow = true;
                n.receiveShadow = true;
              }
            });
            for (const old of [...group.children]) {
              group.remove(old);
              old.geometry?.dispose?.();
            }
            group.add(clone);
          } catch { /* ignore */ }
        }
      }
    }),
  );
}

const ACC_ATTACHMENTS = {
  HatAttachment: ['head', [0, 0.6, 0]],
  HairAttachment: ['head', [0, 0.6, 0]],
  FaceAttachment: ['head', [0, 0, -0.6]],
  FaceFrontAttachment: ['head', [0, 0, -0.6]],
  FaceCenterAttachment: ['head', [0, 0, 0]],
  NeckAttachment: ['torso', [0, 1, 0]],
  ShouldersAttachment: ['torso', [0, 1, 0]],
  LeftCollarAttachment: ['torso', [-1, 1, 0]],
  RightCollarAttachment: ['torso', [1, 1, 0]],
  BodyAttachment: ['torso', [0, 0, 0]],
  BodyFrontAttachment: ['torso', [0, 0, -0.5]],
  BodyBackAttachment: ['torso', [0, 0, 0.5]],
  WaistAttachment: ['torso', [0, -1, 0]],
  WaistCenterAttachment: ['torso', [0, -1, 0]],
  WaistFrontAttachment: ['torso', [0, -1, -0.5]],
  WaistBackAttachment: ['torso', [0, -1, 0.5]],
  LeftShoulderAttachment: ['armL', [0, 1, 0]],
  RightShoulderAttachment: ['armR', [0, 1, 0]],
};

export function clearSkinAccessories(avatar) {
  if (!avatar) return;
  for (const child of [...(avatar.skinAccessories ?? [])]) {
    child.parent?.remove(child);
    disposeTree(child);
  }
  avatar.skinAccessories = [];
}

export function removeSkinAccessory(avatar, accId) {
  if (!avatar?.skinAccessories) return;
  const keep = [];
  for (const child of avatar.skinAccessories) {
    if (String(child.userData?.accId) === String(accId)) {
      child.parent?.remove(child);
      disposeTree(child);
    } else {
      keep.push(child);
    }
  }
  avatar.skinAccessories = keep;
}

export async function addSkinAccessory(avatar, acc) {
  if (!avatar || !acc?.meshId) return null;
  removeSkinAccessory(avatar, acc.id);
  try {
    const { object } = await loadMesh(acc.meshId);
    const clone = object.clone(true);
    if (Array.isArray(acc.scale)) clone.scale.set(acc.scale[0] || 1, acc.scale[1] || 1, acc.scale[2] || 1);
    const mat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.72,
      metalness: 0.04,
      side: THREE.DoubleSide,
      map: acc.textureId ? loadRobloxTexture(acc.textureId, { flipY: false }) : null,
    });
    clone.traverse((n) => {
      if (n.isMesh) {
        n.material = mat;
        n.castShadow = true;
        n.receiveShadow = true;
      }
    });
    const [nodeKey, attPos] = ACC_ATTACHMENTS[acc.attachmentName] || ACC_ATTACHMENTS.HatAttachment;
    const host = nodeKey === 'head'
      ? avatar.nodes.head
      : nodeKey === 'torso'
        ? avatar.nodes.torso
        : nodeKey === 'armL'
          ? avatar.limbs.armL
          : avatar.limbs.armR;
    const wrap = new THREE.Group();
    wrap.userData.accId = acc.id;
    wrap.userData.accName = acc.name || acc.id;
    wrap.userData.acc = { ...acc };
    wrap.matrixAutoUpdate = false;
    const limbMat = new THREE.Matrix4().makeTranslation(attPos[0], attPos[1], attPos[2]);
    const cf = Array.isArray(acc.attachmentCFrame) && acc.attachmentCFrame.length === 12
      ? acc.attachmentCFrame
      : [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1];
    const [px, py, pz, r00, r01, r02, r10, r11, r12, r20, r21, r22] = cf;
    const handleAtt = new THREE.Matrix4().set(
      r00, r01, r02, px,
      r10, r11, r12, py,
      r20, r21, r22, pz,
      0, 0, 0, 1,
    );
    wrap.matrix.multiplyMatrices(limbMat, handleAtt.invert());
    wrap.add(clone);
    host.add(wrap);
    (avatar.skinAccessories ||= []).push(wrap);
    return wrap;
  } catch (err) {
    console.warn('[acc] failed to load accessory:', acc?.id, acc?.meshId, err);
    return null;
  }
}

export function updateAvatarFace(avatar, faceId) {
  const headNode = avatar?.nodes?.head;
  if (!headNode) return;
  const oldFace = headNode.getObjectByName('rblxFaceDecal');
  if (oldFace) oldFace.removeFromParent();
  avatar.faceId = faceId || null;
  const fid = faceId || 144075659;
  const faceMat = new THREE.MeshStandardMaterial({
    map: loadRobloxTexture(fid, { flipY: true }),
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
  });
  const facePlane = new THREE.Mesh(new THREE.PlaneGeometry(0.95, 0.95), faceMat);
  facePlane.name = 'rblxFaceDecal';
  facePlane.position.set(0, 0, -0.61);
  facePlane.rotation.set(0, Math.PI, 0);
  headNode.add(facePlane);
}

/**
 * Переключает базовый R6 торс между 'male' (r6-torso) и 'female' (r6-girl-torso).
 */
export async function setBaseTorsoStyle(avatar, style = 'male') {
  if (!avatar?.chestGroup) return;
  const targetId = style === 'female' ? 'r6-girl-torso' : 'r6-torso';
  avatar.baseTorsoStyle = style === 'female' ? 'female' : 'male';
  try {
    const { object } = await loadMesh(targetId);
    const clone = object.clone(true);
    clone.traverse((n) => {
      if (n.isMesh) {
        applyRobloxTemplateUVs(n, targetId);
        n.material = avatar.limbMats.Torso;
        n.castShadow = true;
        n.receiveShadow = true;
      }
    });
    for (const old of [...avatar.chestGroup.children]) {
      avatar.chestGroup.remove(old);
      old.geometry?.dispose?.();
    }
    avatar.chestGroup.add(clone);
  } catch { /* ignore */ }
}

const ATTACH_POS = {
  Head: [0, 4.5, 0],
  Torso: [0, 3, 0],
  'Left Arm': [-1.5, 3, 0],
  'Right Arm': [1.5, 3, 0],
  'Left Leg': [-0.5, 1, 0],
  'Right Leg': [0.5, 1, 0],
};

const SECTION_LIMB = {
  ArmL: 'LeftArm', BodyLeftArm: 'LeftArm',
  ArmR: 'RightArm', BodyRightArm: 'RightArm',
  LegL: 'LeftLeg', BodyLeftLeg: 'LeftLeg',
  LegR: 'RightLeg', BodyRightLeg: 'RightLeg',
  HeadAcc: 'Head',
};

export function limbKeyForSection(sectionName) {
  return SECTION_LIMB[sectionName] ?? 'Torso';
}

function slotSections(slot) {
  return slot.sections && slot.sections.length > 0 ? slot.sections : slot.container.children;
}

/**
 * Определяет, является ли часть UV-морфа композитной (кожа + одежда на одном меше).
 */
export function classifyCompositeUvPart(morphName, sectionName, partName) {
  if (!/uv/i.test(String(morphName || ''))) return null;
  if (!/^(?:Part|NewMeshedPart|MeshPart)$/i.test(String(partName || ''))) return null;
  const s = String(sectionName || '');
  if (/^(?:BodyLeftLeg|BodyRightLeg|LegL|LegR)/i.test(s)) return 'pants';
  if (/^(?:BodyLeftArm|BodyRightArm|ArmL|ArmR)/i.test(s)) return 'shirt';
  return 'both';
}

/**
 * Рисует цвет кожи + слои одежды (PNG) на canvas и применяет к материалу.
 */
export function applyCompositeClothingToMaterial(mat, skinColor, texIds, { flipY = false, tshirtId = null, transparentOnly = false, tintColor = null } = {}) {
  if (!mat) return;
  const col = skinColor?.isColor ? skinColor.clone() : new THREE.Color(0xb9a890);
  const tint = tintColor ? (tintColor.isColor ? tintColor.clone() : new THREE.Color(tintColor)) : null;
  mat.userData.skinColor = col.clone();
  mat.transparent = Boolean(transparentOnly);
  mat.depthWrite = !transparentOnly;
  mat.polygonOffset = Boolean(transparentOnly);
  if (transparentOnly) {
    mat.polygonOffsetFactor = -4;
    mat.polygonOffsetUnits = -4;
  }
  mat.opacity = 1;
  mat.alphaTest = 0;

  const ids = (texIds || []).filter(Boolean);
  if (ids.length === 0 && !tshirtId) {
    mat.userData._clothReqId = (mat.userData._clothReqId || 0) + 1;
    mat.map = null;
    if (transparentOnly) {
      mat.opacity = 0;
    } else {
      mat.color.copy(col);
    }
    mat.needsUpdate = true;
    return;
  }

  // Set immediate TextureLoader map so shader compiles with USE_MAP from frame 0
  if (ids.length > 0) {
    mat.map = loadRobloxTexture(ids[ids.length - 1], { flipY });
    mat.color.setRGB(1, 1, 1);
    mat.needsUpdate = true;
  }

  const reqId = (mat.userData._clothReqId = (mat.userData._clothReqId || 0) + 1);
  const loadImg = (id) =>
    new Promise((resolve) => {
      if (!id) return resolve(null);
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = `/api/texture/${encodeURIComponent(id)}`;
    });

  Promise.all([Promise.all(ids.map(loadImg)), loadImg(tshirtId)]).then(([imgs, tshirtImg]) => {
    if (mat.userData._clothReqId !== reqId) return;
    const loaded = imgs.filter(Boolean);
    if (loaded.length === 0 && !tshirtImg) {
      if (transparentOnly) {
        mat.map = null;
        mat.opacity = 0;
        mat.needsUpdate = true;
      }
      return;
    }
    const w0 = (loaded[0]?.naturalWidth) || 585;
    const h0 = (loaded[0]?.naturalHeight) || 559;
    const isMob = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
    const scale = isMob ? Math.min(1, 256 / Math.max(w0, h0)) : 1;
    const w = Math.max(64, Math.round(w0 * scale));
    const h = Math.max(64, Math.round(h0 * scale));
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d');
    if (!transparentOnly) {
      const rgbOut = { r: 0, g: 0, b: 0 };
      col.getRGB(rgbOut, THREE.SRGBColorSpace);
      const r = Math.round(rgbOut.r * 255);
      const g = Math.round(rgbOut.g * 255);
      const b = Math.round(rgbOut.b * 255);
      ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
      ctx.fillRect(0, 0, w, h);
    }
    for (const img of loaded) {
      if (tint) {
        const tmp = document.createElement('canvas');
        tmp.width = w;
        tmp.height = h;
        const tctx = tmp.getContext('2d');
        tctx.drawImage(img, 0, 0, w, h);
        tctx.globalCompositeOperation = 'multiply';
        const trgb = { r: 0, g: 0, b: 0 };
        tint.getRGB(trgb, THREE.SRGBColorSpace);
        tctx.fillStyle = `rgb(${Math.round(trgb.r * 255)}, ${Math.round(trgb.g * 255)}, ${Math.round(trgb.b * 255)})`;
        tctx.fillRect(0, 0, w, h);
        tctx.globalCompositeOperation = 'destination-in';
        tctx.drawImage(img, 0, 0, w, h);
        ctx.drawImage(tmp, 0, 0, w, h);
      } else {
        ctx.drawImage(img, 0, 0, w, h);
      }
    }
    if (tshirtImg) {
      ctx.drawImage(tshirtImg, (231 / 585) * w, (74 / 559) * h, (128 / 585) * w, (128 / 559) * h);
    }
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.flipY = flipY;
    mat.map = tex;
    mat.color.setRGB(1, 1, 1);
    mat.needsUpdate = true;
  });
}

/**
 * Определяет, является ли часть UV-морфа слоем одежды ('shirt' | 'pants' | null).
 */
export function classifyUvClothingPart(morphName, sectionName, partName) {
  const p = String(partName || '');
  const s = String(sectionName || '');
  const m = String(morphName || '');
  if (!/cloth|pocket|shirt|pant|chest/i.test(p)) return null;
  if (/bcloth|lbcloth|rbcloth|cloth2|pocketpants|clothpants|torsopants|^pant$/i.test(p)) return 'pants';
  if (/rcloth|pocketshirt|leftpocket|rightpocket|torsoshirt/i.test(p)) return 'shirt';
  if (/^(?:BodyLeftLeg|BodyRightLeg|LegL|LegR|LowerL|LowerR|LowerStatic)/i.test(s)) return 'pants';
  if (/^(?:BodyLeftArm|BodyRightArm|ArmL|ArmR)/i.test(s)) return 'shirt';
  if (/pants/i.test(m) && !/shirt/i.test(m)) return 'pants';
  if (/cloth|leftchest|rightchest/i.test(p)) return 'shirt';
  return null;
}

/**
 * Возвращает список всех надетых кожаных частей (colorSlot === 5) для настройки UV по частям.
 */
export function listAvatarSkinParts(avatar) {
  const out = [];
  if (!avatar?.slots) return out;
  for (const limbKey of ['Torso', 'LeftArm', 'RightArm', 'LeftLeg', 'RightLeg']) {
    out.push({ key: `r6:${limbKey}:${limbKey}`, slotName: 'r6', secName: 'R6', partName: limbKey, defaultOn: true });
  }
  const seen = new Set();
  for (const [slotName, slot] of avatar.slots.entries()) {
    if (slotName === 'dick' || slotName === 'pussy') continue;
    for (const section of slotSections(slot)) {
      const secName = (section.name ?? '').replace(/^section:/, '');
      section.traverse((node) => {
        if (!node.isMesh || !node.material) return;
        if (node.userData?._isAutoUvOverlay || node.userData?._isBodyTexOverlay) return;
        const pName = node.userData?.partName || node.name || 'part';
        const key = `${slotName}:${secName}:${pName}`;
        if (seen.has(key)) return;
        seen.add(key);
        const defaultOn = Boolean(
          node.userData?.uvClothKind ||
          node.userData?.uvCompositeKind ||
          (node.userData?.colorSlot === 5 && avatar.autoUvAll),
        );
        out.push({ key, slotName, secName, partName: pName, defaultOn });
      });
    }
  }
  return out;
}

/**
 * Включает или выключает автоматическую 585x559 UV-развёртку на все надетые морфы кожи (кроме dick/pussy).
 */
export function setAvatarAutoUv(avatar, enabled) {
  if (!avatar?.slots) return;
  avatar.autoUvAll = Boolean(enabled);
  avatar.root.updateMatrixWorld(true);
  const hostByLimb = {
    Torso: avatar.nodes?.torso,
    LeftArm: avatar.limbs?.armL,
    RightArm: avatar.limbs?.armR,
    LeftLeg: avatar.limbs?.legL,
    RightLeg: avatar.limbs?.legR,
  };
  const invHost = new THREE.Matrix4();
  const relMat = new THREE.Matrix4();
  const shirtId = avatar.clothing?.shirtId || null;
  const pantsId = avatar.clothing?.pantsId || null;
  const prefs = avatar.uvPartPrefs || {};

  for (const [slotName, slot] of avatar.slots.entries()) {
    if (slotName === 'dick' || slotName === 'pussy') continue;
    let hasExplicitUvCloth = false;
    for (const sec of slotSections(slot)) {
      sec.traverse((n) => {
        if (n.isMesh && (n.userData?.uvClothKind || n.userData?.uvCompositeKind)) {
          hasExplicitUvCloth = true;
        }
      });
      if (hasExplicitUvCloth) break;
    }
    for (const section of slotSections(slot)) {
      const secName = (section.name ?? '').replace(/^section:/, '');
      const limbKey = limbKeyForSection(secName);
      const host = hostByLimb[limbKey] ?? avatar.nodes?.torso;
      const limbMat = avatar.limbMats?.[limbKey];
      const skinColor = limbMat?.userData?.skinColor ?? limbMat?.color;
      if (host) invHost.copy(host.matrixWorld).invert();

      section.traverse((node) => {
        if (!node.isMesh || !node.material) return;
        if (node.userData?._isAutoUvOverlay || node.userData?._isBodyTexOverlay) return;
        if (node.userData?.uvClothKind || node.userData?.uvCompositeKind || node.material.userData?._saOverlayTexId) return;

        const isSkinSlot = node.userData?.colorSlot === 5;
        const pName = node.userData?.partName || node.name || 'part';
        const partKey = `${slotName}:${secName}:${pName}`;
        const pref = prefs[partKey]; // undefined | 'off' | 'shirt' | 'pants' | 'both'
        const active = isSkinSlot
          ? (pref ? pref !== 'off' : (hasExplicitUvCloth ? false : avatar.autoUvAll))
          : Boolean(pref && pref !== 'off');

        if (active) {
          if (!node.userData._origGeometry) {
            node.userData._origGeometry = node.geometry;
            node.userData._origMap = node.material.map || null;
            node.userData._origColor = node.material.color.clone();
            node.userData._autoUvOverlay = createMorphUvCopy(node);
            node.material = new THREE.MeshStandardMaterial({
              side: node.material.side,
              roughness: node.material.roughness ?? 0.72,
              metalness: node.material.metalness ?? 0.04,
            });
            try {
              const isAccessory = !/^Body/i.test(secName);
              if (host) {
                relMat.multiplyMatrices(invHost, node.matrixWorld);
                applyRobloxTemplateUVs(node, limbKey, relMat, { isAccessory });
              } else {
                applyRobloxTemplateUVs(node, limbKey, null, { isAccessory });
              }
            } catch (err) {
              console.warn('[auto-uv] geometry skipped:', err);
            }
          }
          const texMode = avatar.morphTextureMode || (avatar.morphTexturesEnabled === false ? 'off' : 'underlay');
          setMorphCopyMode(node.userData._autoUvOverlay, texMode);
          const defaultKind = limbKey === 'LeftArm' || limbKey === 'RightArm'
            ? 'shirt'
            : limbKey === 'LeftLeg' || limbKey === 'RightLeg'
              ? 'pants'
              : 'both';
          const kind = (pref && pref !== 'off' && pref !== 'auto') ? pref : defaultKind;
          node.userData.autoUvKind = kind;
          const ids = kind === 'shirt' ? [shirtId] : kind === 'pants' ? [pantsId] : [pantsId, shirtId];
          const tshirtId = avatar.clothing?.tshirtId || null;
          const baseCol = isSkinSlot ? skinColor : (node.userData._origColor || node.material.color);
          applyCompositeClothingToMaterial(node.material, baseCol, ids, {
            flipY: false,
            transparentOnly: texMode === 'underlay',
            tshirtId: limbKey === 'Torso' ? tshirtId : null,
          });
        } else if (node.userData?.autoUvKind) {
          const ov = node.userData._autoUvOverlay;
          if (ov) {
            restoreMorphCopy(ov);
            ov.removeFromParent();
            node.material.dispose();
            node.material = ov.material;
            delete node.userData._autoUvOverlay;
          }
          if (node.userData._origGeometry) {
            if (node.geometry !== node.userData._origGeometry) {
              node.geometry?.dispose?.();
              node.geometry = node.userData._origGeometry;
            }
            delete node.userData._origGeometry;
          }
          delete node.userData.autoUvKind;
          node.material.userData._clothReqId = (node.material.userData._clothReqId || 0) + 1;
          node.material.map = node.userData._origMap || null;
          delete node.userData._origMap;
          const restoreCol = isSkinSlot ? skinColor : node.userData._origColor;
          if (restoreCol) node.material.color.copy(restoreCol);
          delete node.userData._origColor;
          node.material.needsUpdate = true;
        }
      });
    }
  }
}

export function setAvatarMorphTextures(avatar, enabled) {
  setAvatarMorphTextureMode(avatar, enabled ? 'overlay' : 'off');
}

export function setAvatarMorphTextureMode(avatar, mode) {
  const normalized = mode === 'overlay' || mode === 'off' ? mode : 'underlay';
  avatar.morphTextureMode = normalized;
  avatar.morphTexturesEnabled = normalized !== 'off';
  for (const slot of avatar.slots.values()) {
    for (const section of slotSections(slot)) {
      section.traverse((node) => {
        if (node.userData?._isAutoUvOverlay) setMorphCopyMode(node, normalized);
      });
    }
  }
  refreshMorphClothing(avatar);
}

/**
 * Применяет текстуры одежды (Shirt / Pants) к UV-слоям надетых морфов.
 */
export function refreshMorphClothing(avatar) {
  if (!avatar?.slots) return;
  const shirtId = avatar.clothing?.shirtId || null;
  const pantsId = avatar.clothing?.pantsId || null;
  const prefs = avatar.uvPartPrefs || {};

  if (avatar.limbMats) {
    const tshirtId = avatar.clothing?.tshirtId || null;
    const limbGroups = {
      Torso: avatar.chestGroup,
      LeftArm: avatar.limbBodyMeshes?.armL,
      RightArm: avatar.limbBodyMeshes?.armR,
      LeftLeg: avatar.limbBodyMeshes?.legL,
      RightLeg: avatar.limbBodyMeshes?.legR,
    };
    for (const limbKey of ['Torso', 'LeftArm', 'RightArm', 'LeftLeg', 'RightLeg']) {
      const mat = avatar.limbMats[limbKey];
      if (!mat) continue;
      const pref = prefs[`r6:${limbKey}:${limbKey}`];
      const bodyEntry = avatar.r6BodyMeshes?.[limbKey];
      const baseTex = typeof bodyEntry === 'object' ? bodyEntry?.baseTextureId : null;
      const overTex = typeof bodyEntry === 'object' ? bodyEntry?.overlayTextureId : null;
      const defaultIds = (limbKey === 'LeftArm' || limbKey === 'RightArm')
        ? [shirtId]
        : (limbKey === 'LeftLeg' || limbKey === 'RightLeg')
          ? [pantsId]
          : [shirtId];
      const clothIds = pref === 'off'
        ? []
        : pref === 'shirt'
          ? [shirtId]
          : pref === 'pants'
            ? [pantsId]
            : pref === 'both'
              ? [pantsId, shirtId]
              : defaultIds;
      const skinColor = mat.userData?.skinColor ?? mat.color;
      const ids = pref === 'off' ? [] : clothIds;
      applyCompositeClothingToMaterial(mat, skinColor, ids, {
        flipY: false,
        tshirtId: limbKey === 'Torso' && pref !== 'off' ? tshirtId : null,
      });
      if (baseTex || overTex) {
        limbGroups[limbKey]?.traverse((n) => {
          if (n.isMesh && n.userData?._isBodyTexOverlay) {
            applyCompositeClothingToMaterial(n.material, skinColor, [baseTex, overTex], {
              flipY: true,
              transparentOnly: true,
            });
          }
        });
      }
    }
  }

  for (const [slotName, slot] of avatar.slots.entries()) {
    for (const section of slotSections(slot)) {
      const secName = (section.name ?? '').replace(/^section:/, '');
      const limbMat = avatar.limbMats?.[limbKeyForSection(secName)];
      const skinColor = limbMat?.userData?.skinColor ?? limbMat?.color;
      section.traverse((node) => {
        if (!node.isMesh || !node.material) return;
        if (node.userData?._isAutoUvOverlay) return;
        const pName = node.userData?.partName || node.name || 'part';
        const pref = prefs[`${slotName}:${secName}:${pName}`];
        if (node.userData?.autoUvKind && !node.material.userData?._saOverlayTexId) {
          const kind = (pref && pref !== 'off' && pref !== 'auto') ? pref : node.userData.autoUvKind;
          const ids = pref === 'off' ? [] : kind === 'shirt' ? [shirtId] : kind === 'pants' ? [pantsId] : [pantsId, shirtId];
          const limbKey = limbKeyForSection(secName);
          const tshirtId = avatar.clothing?.tshirtId || null;
          const baseCol = node.userData?.colorSlot === 5 ? skinColor : (node.userData._origColor || node.material.color);
          applyCompositeClothingToMaterial(node.material, baseCol, ids, {
            flipY: false,
            transparentOnly: (avatar.morphTextureMode || 'underlay') === 'underlay',
            tshirtId: limbKey === 'Torso' && pref !== 'off' ? tshirtId : null,
          });
        }
        const compKind = node.userData?.uvCompositeKind;
        if (compKind) {
          const ids = pref === 'off'
            ? []
            : pref === 'shirt'
              ? [shirtId]
              : pref === 'pants'
                ? [pantsId]
                : pref === 'both'
                  ? [pantsId, shirtId]
                  : (compKind === 'shirt' ? [shirtId] : compKind === 'pants' ? [pantsId] : [pantsId, shirtId]);
          applyCompositeClothingToMaterial(node.material, skinColor, ids, { flipY: false });
          return;
        }
        const kind = node.userData?.uvClothKind;
        if (!kind) return;
        node.material.userData._clothReqId = (node.material.userData._clothReqId || 0) + 1;
        if (pref === 'off') {
          node.visible = false;
          return;
        }
        if (pref === 'both') {
          node.visible = Boolean(shirtId || pantsId);
          node.material.transparent = true;
          node.material.opacity = 1;
          node.material.alphaTest = 0.02;
          node.material.depthWrite = false;
          node.material.polygonOffset = true;
          node.material.polygonOffsetFactor = -3;
          applyCompositeClothingToMaterial(node.material, skinColor, [pantsId, shirtId], {
            flipY: false,
            transparentOnly: true,
          });
          return;
        }
        const effKind = (pref === 'shirt' || pref === 'pants') ? pref : kind;
        const texId = effKind === 'shirt' ? shirtId : pantsId;
        if (texId) {
          node.visible = true;
          node.material.map = loadRobloxTexture(texId, { flipY: false });
          node.material.color.setRGB(1, 1, 1);
          node.material.transparent = true;
          node.material.opacity = 1;
          node.material.alphaTest = 0.02;
          node.material.depthWrite = false;
          node.material.polygonOffset = true;
          node.material.polygonOffsetFactor = effKind === 'shirt' ? -3 : -2;
          node.material.needsUpdate = true;
        } else {
          node.visible = false;
        }
      });
    }
  }
}

/**
 * Обновляет цвет всех надетых частей с colorSlot === 5 под цвет соответствующей конечности.
 */
export function refreshMorphSkinColors(avatar) {
  if (!avatar?.limbMats) return;
  for (const slot of avatar.slots.values()) {
    for (const section of slotSections(slot)) {
      const secName = (section.name ?? '').replace(/^section:/, '');
      const limbKey = limbKeyForSection(secName);
      const limbMat = avatar.limbMats[limbKey];
      const limbColor = limbMat?.userData?.skinColor ?? limbMat?.color;
      if (!limbColor) continue;
      section.traverse((node) => {
        if (node.isMesh && node.material?.color && node.userData?.colorSlot === 5) {
          node.material.userData.skinColor = limbColor.clone();
          const saTex = node.material.userData?._saOverlayTexId;
          if (saTex) {
            applyCompositeClothingToMaterial(node.material, limbColor, [saTex], {
              flipY: false,
              tintColor: avatar.palette?.[1] || null,
            });
          } else if (!node.userData?.uvCompositeKind || !node.material.map) {
            node.material.color.copy(limbColor);
          }
        }
      });
    }
  }
}

/**
 * Применяет захваченный базовый скин (цвета тела + аксессуары).
 */
export async function applyBaseSkin(avatar, skin) {
  if (!avatar) return;
  for (const child of [...(avatar.skinAccessories ?? [])]) {
    child.parent?.remove(child);
    disposeTree(child);
  }
  avatar.skinAccessories = [];
  for (const child of [...avatar.skinAccGroup.children]) {
    avatar.skinAccGroup.remove(child);
    disposeTree(child);
  }

  const defaults = {
    Head: [185, 168, 144],
    Torso: [185, 168, 144],
    LeftArm: [185, 168, 144],
    RightArm: [185, 168, 144],
    LeftLeg: [185, 168, 144],
    RightLeg: [185, 168, 144],
  };
  const bc = skin?.bodyColors ?? defaults;
  avatar.hasRobloxBodyColors = Boolean(skin?.bodyColors && Object.keys(skin.bodyColors).length > 0);
  for (const [key, mat] of Object.entries(avatar.limbMats)) {
    const [r, g, b] = bc[key] ?? defaults[key];
    mat.color.setRGB(r / 255, g / 255, b / 255, THREE.SRGBColorSpace);
    if (mat.userData) mat.userData.skinColor = mat.color.clone();
  }
  refreshMorphSkinColors(avatar);

  const attachNodes = {
    Head: avatar.nodes.head,
    Torso: avatar.nodes.torso,
    'Left Arm': avatar.limbs.armL,
    'Right Arm': avatar.limbs.armR,
    'Left Leg': avatar.limbs.legL,
    'Right Leg': avatar.limbs.legR,
  };

  for (const acc of skin?.accessories ?? []) {
    if (!acc.meshId) continue;
    try {
      const { object } = await loadMesh(acc.meshId);
      const clone = object.clone(true);
      if (acc.scale) clone.scale.set(acc.scale[0], acc.scale[1], acc.scale[2]);
      const [r, g, b] = acc.color ?? [255, 255, 255];
      const mat = new THREE.MeshStandardMaterial({
        color: new THREE.Color().setRGB(r / 255, g / 255, b / 255, THREE.SRGBColorSpace),
        roughness: 0.75,
        metalness: 0.05,
        transparent: (acc.transparency ?? 0) > 0.01,
        opacity: 1 - (acc.transparency ?? 0),
        side: THREE.DoubleSide,
      });
      clone.traverse((n) => {
        if (n.isMesh) {
          n.material = mat;
          n.castShadow = true;
          n.receiveShadow = true;
        }
      });

      const targetNode = attachNodes[acc.attachTo] ?? avatar.nodes.head;
      const wrap = new THREE.Group();
      wrap.userData.accId = acc.id || String(acc.meshId);
      wrap.userData.accName = acc.name || acc.attachTo || 'Accessory';
      wrap.userData.acc = { ...acc };
      wrap.matrixAutoUpdate = false;
      const [px, py, pz, r00, r01, r02, r10, r11, r12, r20, r21, r22] = acc.cframe;
      wrap.matrix.set(r00, r01, r02, px, r10, r11, r12, py, r20, r21, r22, pz, 0, 0, 0, 1);
      wrap.add(clone);
      targetNode.add(wrap);
      avatar.skinAccessories.push(wrap);
    } catch {
      // меш аксессуара недоступен — пропускаем
    }
  }
}

/**
 * Перекрашивает кожу аватара (слот 5) и все надетые морфы по палитре { 1: '#...', 2: '#...', 5: '#...' }.
 */
export function applyAvatarPalette(avatar, palette, { applySkinSlot = false } = {}) {
  if (!avatar || !palette) return;
  if (palette[5] && avatar.limbMats && (!avatar.hasRobloxBodyColors || applySkinSlot)) {
    for (const mat of Object.values(avatar.limbMats)) {
      mat.color.set(palette[5]);
      if (mat.userData?.skinColor) mat.userData.skinColor.set(palette[5]);
    }
  }
  for (const slot of avatar.slots.values()) {
    for (const section of slotSections(slot)) {
      const secName = (section.name ?? '').replace(/^section:/, '');
      const limbMat = avatar.limbMats?.[limbKeyForSection(secName)];
      const limbColor = limbMat?.userData?.skinColor ?? limbMat?.color;
      section.traverse((node) => {
        if (!node.isMesh || !node.material?.color) return;
        const slotId = node.userData?.colorSlot;
        const saTex = node.material.userData?._saOverlayTexId;
        if (saTex) {
          const base = slotId === 5 && limbColor
            ? limbColor
            : (slotId && palette[slotId] ? new THREE.Color(palette[slotId]) : node.material.userData.skinColor || node.material.color);
          const tint = slotId === 5 ? (palette[1] || null) : null;
          applyCompositeClothingToMaterial(node.material, base, [saTex], { flipY: false, tintColor: tint });
        } else if (slotId === 5 && limbColor) {
          node.material.color.copy(limbColor);
        } else if (slotId && palette[slotId]) {
          node.material.color.set(palette[slotId]);
        }
        const dSlots = node.material.userData?.decalColorSlots;
        if (Array.isArray(dSlots)) {
          for (const ds of dSlots) {
            if (ds.slot === 5 && limbColor) ds.uniform.value.copy(limbColor);
            else if (ds.slot && palette[ds.slot]) ds.uniform.value.set(palette[ds.slot]);
          }
        }
      });
    }
  }
}

/**
 * Скрытие стандартного тела под Body-секциями морфа.
 * Копия MainServer 2573–2576: если морф несёт секцию BodyLeftArm/BodyTorso/…,
 * соответствующая конечность персонажа становится невидимой (Transparency=1).
 * Вызывается при каждом монтировании/очистке слотов.
 */
export function refreshBodyVisibility(avatar) {
  // какие Body-секции сейчас надеты (собираем по всем слотам)
  const covered = new Set();
  for (const slot of avatar.slots.values()) {
    for (const section of slotSections(slot)) {
      const m = /^section:(Body\w+)$/.exec(section.name ?? '');
      if (m) covered.add(m[1]);
    }
  }
  const map = {
    BodyLeftArm: 'armL', BodyRightArm: 'armR',
    BodyLeftLeg: 'legL', BodyRightLeg: 'legR',
  };
  for (const [sec, limbName] of Object.entries(map)) {
    const bodyGrp = avatar.limbBodyMeshes?.[limbName] ?? avatar.limbs?.[limbName];
    if (bodyGrp) bodyGrp.visible = !covered.has(sec);
  }
  if (avatar.chest) avatar.chest.visible = !covered.has('BodyTorso');
}

const LIMB_WORLD_POS = {
  Head: [0, 4.5, 0],
  Torso: [0, 3, 0],
  LeftArm: [-1.5, 3, 0],
  RightArm: [1.5, 3, 0],
  LeftLeg: [-0.5, 1, 0],
  RightLeg: [0.5, 1, 0],
};

/**
 * Монтирует собранный морф (секции уже спозиционированы) в слот и привязывает к анимированным конечностям.
 */
export function mountMorph(slots, slotName, objects, avatar = null, morph = null) {
  const slot = slots.get(slotName);
  if (!slot) return null;

  const merge = slotName !== 'chest';
  if (!merge) {
    clearSlot(slots, slotName);
    slot.sections = [];
  } else {
    const incomingNames = new Set(objects.map((o) => o.name || ''));
    slot.sections = (slot.sections ?? []).filter((sec) => {
      if (incomingNames.has(sec.name || '')) {
        sec.parent?.remove(sec);
        disposeTree(sec);
        return false;
      }
      return true;
    });
    for (const child of [...slot.container.children]) {
      if (incomingNames.has(child.name || '')) {
        slot.container.remove(child);
        disposeTree(child);
      }
    }
  }

  const targetByLimb = avatar ? {
    Head: avatar.nodes.head,
    Torso: avatar.nodes.torso,
    LeftArm: avatar.limbs.armL,
    RightArm: avatar.limbs.armR,
    LeftLeg: avatar.limbs.legL,
    RightLeg: avatar.limbs.legR,
  } : null;

  for (const obj of objects) {
    if (morph) {
      obj.userData.sourceMorphId = morph.id;
      obj.userData.sourceMorphName = morph.name;
    }
    obj.traverse((node) => {
      if (node.isMesh) {
        node.castShadow = true;
        node.receiveShadow = true;
      }
    });
    if (targetByLimb) {
      const secName = (obj.name ?? '').replace(/^section:/, '');
      const limbKey = limbKeyForSection(secName);
      const host = targetByLimb[limbKey] ?? avatar.nodes.torso;
      const rest = LIMB_WORLD_POS[limbKey] ?? LIMB_WORLD_POS.Torso;
      obj.position.x -= rest[0];
      obj.position.y -= rest[1];
      obj.position.z -= rest[2];
      host.add(obj);
      slot.sections.push(obj);
    } else {
      slot.container.add(obj);
    }
  }

  return slot.container;
}

export function getMountedMorphNames(slot) {
  if (!slot) return [];
  const names = new Map();
  for (const section of [...(slot.sections || []), ...(slot.container?.children || [])]) {
    const { sourceMorphId, sourceMorphName } = section.userData || {};
    if (sourceMorphName) names.set(sourceMorphId || sourceMorphName, sourceMorphName);
  }
  return [...names.values()];
}

function ensureDickClipShaderOnMesh(mesh) {
  if (!mesh?.isMesh || !mesh.material || mesh.userData._dickClipHooked) return;
  mesh.userData._dickClipHooked = true;
  const mat = mesh.material.clone();
  mesh.material = mat;
  const uClipTorsoViewInv = { value: new THREE.Matrix4() };
  const uClipMin = { value: new THREE.Vector3(0, 0, 0) };
  const uClipMax = { value: new THREE.Vector4(0, 0, 0, 0) }; // w = active (1/0)
  mesh.userData._dickClipUniforms = { uClipTorsoViewInv, uClipMin, uClipMax };

  const prevCompile = mat.onBeforeCompile;
  const prevKey = mat.customProgramCacheKey;
  mat.customProgramCacheKey = function () {
    return `${prevKey ? prevKey.call(this) : 'std'}-dclip1`;
  };
  mat.onBeforeCompile = function (shader, renderer) {
    if (prevCompile) prevCompile.call(this, shader, renderer);
    shader.uniforms.uClipTorsoViewInv = uClipTorsoViewInv;
    shader.uniforms.uClipMin = uClipMin;
    shader.uniforms.uClipMax = uClipMax;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vDickViewPos;`,
      )
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
        vDickViewPos = mvPosition.xyz;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform mat4 uClipTorsoViewInv;
        uniform vec3 uClipMin;
        uniform vec4 uClipMax;
        varying vec3 vDickViewPos;`,
      )
      .replace(
        '#include <clipping_planes_fragment>',
        `#include <clipping_planes_fragment>
        if (uClipMax.w > 0.5) {
          vec3 _tl = (uClipTorsoViewInv * vec4(vDickViewPos, 1.0)).xyz;
          if (_tl.x >= uClipMin.x && _tl.x <= uClipMax.x &&
              _tl.y >= uClipMin.y && _tl.y <= uClipMax.y &&
              _tl.z >= uClipMin.z && _tl.z <= uClipMax.z) {
            discard;
          }
        }`,
      );
  };
  mat.needsUpdate = true;
}

const _clipInvTorso = new THREE.Matrix4();

/**
 * Обрезает часть дика, вошедшую в торс другого аватара (чтобы не торчал насквозь).
 */
export function setAvatarDickClip(avatar, targetTorso, camera, minBox, maxBox) {
  const dickSlot = avatar?.slots?.get('dick');
  if (!dickSlot?.sections?.length) return;
  const active = Boolean(targetTorso && camera && minBox && maxBox);
  if (!active && !avatar._dickClipWasActive) return;
  avatar._dickClipWasActive = active;

  if (active) {
    _clipInvTorso.copy(targetTorso.matrixWorld).invert().multiply(camera.matrixWorld);
  }

  for (const sec of dickSlot.sections) {
    sec.traverse((node) => {
      if (!node.isMesh || !node.visible) return;
      if (active && !node.userData._dickClipHooked) {
        ensureDickClipShaderOnMesh(node);
      }
      const uni = node.userData._dickClipUniforms;
      if (!uni) return;
      if (!active) {
        uni.uClipMax.value.w = 0;
        return;
      }
      uni.uClipTorsoViewInv.value.copy(_clipInvTorso);
      uni.uClipMin.value.copy(minBox);
      uni.uClipMax.value.set(maxBox.x, maxBox.y, maxBox.z, 1);
    });
  }
}

function ensureBellyInflationShader(mesh) {
  if (!mesh?.isMesh || !mesh.material || mesh.userData._bellyInflateHooked) return;
  mesh.userData._bellyInflateHooked = true;
  const mat = mesh.material.clone();
  mesh.material = mat;
  const uBellyInflate = { value: new THREE.Vector4(0, 0, 0, 0) };
  const uBellyInflateDir = { value: new THREE.Vector3(0, -0.15, -1).normalize() };
  const uBellyInflateUp = { value: new THREE.Vector3(0, 1, 0) };
  const uBellyScale = { value: 1.0 };
  mesh.userData._bellyInflateUniforms = { uBellyInflate, uBellyInflateDir, uBellyInflateUp, uBellyScale };

  const hasNormals = Boolean(mat.isMeshStandardMaterial || mat.isMeshLambertMaterial || mat.isMeshPhongMaterial || mat.isMeshToonMaterial);
  const prevCompile = mat.onBeforeCompile;
  const prevKey = mat.customProgramCacheKey;
  mat.customProgramCacheKey = function () {
    return `${prevKey ? prevKey.call(this) : 'std'}-binflate3`;
  };
  mat.onBeforeCompile = function (shader, renderer) {
    if (prevCompile) prevCompile.call(this, shader, renderer);
    shader.uniforms.uBellyInflate = uBellyInflate;
    shader.uniforms.uBellyInflateDir = uBellyInflateDir;
    shader.uniforms.uBellyInflateUp = uBellyInflateUp;
    shader.uniforms.uBellyScale = uBellyScale;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform vec4 uBellyInflate;
        uniform vec3 uBellyInflateDir;
        uniform vec3 uBellyInflateUp;
        uniform float uBellyScale;`,
      )
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
        if (uBellyInflate.w > 0.001) {
          float _bs = max(0.25, uBellyScale);
          float _fill = uBellyInflate.w;
          vec3 _biCenter = (viewMatrix * vec4(uBellyInflate.xyz, 1.0)).xyz;
          vec3 _biFwd = normalize((viewMatrix * vec4(uBellyInflateDir, 0.0)).xyz);
          vec3 _bd = (mvPosition.xyz - _biCenter) / _bs;
          float _dist = length(_bd);
          float _dFwd = dot(_bd, _biFwd);

          // Spherize belly vertices outward toward a smooth round sphere as fill -> 1
          float _zoneR = 1.10 + _fill * 0.15;
          if (_dist < _zoneR) {
            float _frontMask = smoothstep(-0.15, 0.28, _dFwd);
            float _zoneMask = smoothstep(_zoneR, _zoneR * 0.35, _dist);
            float _w = clamp(_zoneMask * _frontMask * _fill, 0.0, 1.0);
            float _sphR = max(_dist, 0.48 + _fill * 0.36);
            vec3 _sphDir = _dist > 0.001 ? (_bd / _dist) : _biFwd;
            vec3 _sphPos = _biCenter + _sphDir * (_sphR * _bs);
            mvPosition.xyz = mix(mvPosition.xyz, _sphPos, _w);
            gl_Position = projectionMatrix * mvPosition;
            ${hasNormals ? `
            #ifndef FLAT_SHADED
              vNormal = normalize(mix(vNormal, _sphDir, _w));
            #endif
            ` : ''}
          }
        }`,
      );
  };
  mat.needsUpdate = true;
}

const _biWorldPos = new THREE.Vector3();
const _biWorldDir = new THREE.Vector3();
const _biWorldUp = new THREE.Vector3();
const _biWorldScale = new THREE.Vector3();

/**
 * Надувает живот от объёма кончи (fill = 0..1).
 */
export function setAvatarBellyInflation(avatar, fill) {
  if (!avatar?.nodes?.torso) return;
  const torso = avatar.nodes.torso;
  const f = Math.max(0, Math.min(1, fill || 0));
  if (f <= 0.001 && !avatar._bellyInflateWasActive) return;
  avatar._bellyInflateWasActive = f > 0.001;

  let torsoScale = 1.0;
  if (f > 0.001) {
    _biWorldPos.set(0, -0.30, 0.05).applyMatrix4(torso.matrixWorld);
    _biWorldDir.set(0, -0.10, -1).transformDirection(torso.matrixWorld).normalize();
    _biWorldUp.set(0, 1, 0).transformDirection(torso.matrixWorld).normalize();
    torso.getWorldScale(_biWorldScale);
    torsoScale = _biWorldScale.y || 1.0;
  }

  const chestSlot = avatar.slots?.get('chest');
  if (chestSlot?.sections) {
    for (const sec of chestSlot.sections) {
      if (sec.userData?.smartBone) continue;
      if (!sec.userData._origChestPos) {
        sec.userData._origChestPos = sec.position.clone();
        sec.userData._origChestRotX = sec.rotation.x;
      }
      if (f <= 0.001) {
        sec.position.copy(sec.userData._origChestPos);
        sec.rotation.x = sec.userData._origChestRotX;
      } else {
        sec.position.y = sec.userData._origChestPos.y + f * 0.10;
        sec.position.z = sec.userData._origChestPos.z - f * 0.08;
        sec.rotation.x = sec.userData._origChestRotX + f * 0.09;
      }
    }
  }

  const targets = [avatar.nodes.chest];
  // Belly morphs may carry the torso mesh and its own UV texture. Inflate those
  // meshes through their existing material shader so their maps remain intact.
  for (const slotName of ['body', 'belly', 'stomach', 'clothing']) {
    const slot = avatar.slots?.get(slotName);
    if (!slot?.sections) continue;
    for (const sec of slot.sections) {
      const sn = (sec.name || '').replace(/^section:/, '');
      if (limbKeyForSection(sn) === 'Torso' || slotName === 'belly') targets.push(sec);
    }
  }

  for (const rootObj of targets) {
    if (!rootObj) continue;
    rootObj.traverse((node) => {
      if (!node.isMesh || !node.visible) return;
      if (f > 0.001 && !node.userData._bellyInflateHooked) {
        ensureBellyInflationShader(node);
      }
      const uni = node.userData._bellyInflateUniforms;
      if (!uni) return;
      if (f <= 0.001) {
        uni.uBellyInflate.value.w = 0;
        return;
      }
      uni.uBellyInflate.value.set(_biWorldPos.x, _biWorldPos.y, _biWorldPos.z, f);
      uni.uBellyInflateDir.value.copy(_biWorldDir);
      uni.uBellyInflateUp.value.copy(_biWorldUp);
      uni.uBellyScale.value = torsoScale;
    });
  }
}

export function setAvatarBellyBulge() { }

export function clearSlot(slots, slotName) {
  const slot = slots.get(slotName);
  if (!slot) return;
  for (const sec of [...(slot.sections ?? [])]) {
    sec.parent?.remove(sec);
    disposeTree(sec);
  }
  slot.sections = [];
  for (const child of [...slot.container.children]) {
    slot.container.remove(child);
    disposeTree(child);
  }
}

function disposeTree(object) {
  object.traverse?.((node) => {
    if (node.geometry) node.geometry.dispose?.();
    if (node.material) {
      const mats = Array.isArray(node.material) ? node.material : [node.material];
      for (const m of mats) {
        for (const key of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap']) {
          m[key]?.dispose?.();
        }
        m.dispose?.();
      }
    }
  });
}

export { disposeTree, MAT };
