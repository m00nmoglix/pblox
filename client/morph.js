/**
 * morph.js — сборка морфа из секций (формат v2).
 *
 * Вход (сервер, normalizeMorph):
 *   { id, slot, kind, sections: [{ name, parts: [...] }] }
 *   part: { meshId?, shape?, cframe:[12], size:[3], scale?:[3], meshScale?:[3],
 *           color:[3], transparency }
 *
 * cframe — Roblox-порядок [px,py,pz, R00..R22], ОТНОСИТЕЛЬНО Middle секции.
 * Секция ставится в точку тела SECTION_MOUNT[name] (копия M6D_NODES игры).
 *
 * Масштаб меша: glb хранит исходный размер меша (1 студ = 1 unit);
 * part.scale — множитель по осям (MeshPart Size/InitialSize, SpecialMesh WP_Scale).
 * Примитивы (shape): размер = part.size * meshScale (SpecialMesh Scale —
 * множитель к Part.Size для Brick/Sphere; для Cylinder особая логика движка).
 */
import * as THREE from 'three';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import { loadMesh } from './meshes.js';
import { SECTION_MOUNT, limbKeyForSection, classifyUvClothingPart, classifyCompositeUvPart, applyCompositeClothingToMaterial } from './avatar.js';
import { loadRobloxTexture, attachEffect } from './effects.js';
import { getRobloxMaterialSpec, scaleBoxUVs } from './materials.js';

/** Roblox-матрица → THREE.Matrix4 (оси совпадают: Y вверх, -Z вперёд). */
export function robloxMatrixToThree(cframe) {
  const [px, py, pz, r00, r01, r02, r10, r11, r12, r20, r21, r22] = cframe;
  const m = new THREE.Matrix4();
  m.set(
    r00, r01, r02, px,
    r10, r11, r12, py,
    r20, r21, r22, pz,
    0, 0, 0, 1,
  );
  return m;
}

function partMaterial(part, overrides = {}, palette = null) {
  const [r, g, b] = part.color;
  const override = part.colorSlot && palette?.[part.colorSlot];
  const color = override
    ? (override.isColor ? override.clone() : new THREE.Color(override))
    : new THREE.Color().setRGB(r / 255, g / 255, b / 255, THREE.SRGBColorSpace);
  const spec = getRobloxMaterialSpec(part.material || 'SmoothPlastic');
  const isNeon = part.material === 'Neon';
  const isForceField = part.material === 'ForceField';
  const isGlass = part.material === 'Glass';
  const isSkinPlastic = (!part.material || part.material === 'Plastic' || part.material === 'SmoothPlastic')
    && (part.colorSlot === 1 || part.colorSlot === 2 || part.colorSlot === 5);
  const hasCustomTex = Boolean(part.textureId || part.sa?.cm);
  const transparent = part.transparency > 0.01 || isForceField;
  const matOpts = {
    color,
    roughness: isGlass ? (transparent ? 0.12 : 0.45) : spec.roughness,
    metalness: isGlass ? 0.0 : spec.metalness,
    envMapIntensity: isGlass ? (transparent ? 0.45 : 0.08) : (spec.metalness > 0.2 ? 1.2 : 0.0),
    emissive: (isNeon || isForceField) ? color.clone() : new THREE.Color(0x000000),
    emissiveIntensity: isNeon ? 1.4 : (isForceField ? 0.65 : 0),
    transparent,
    opacity: isForceField
      ? Math.min(0.45, 1 - part.transparency)
      : (isGlass && transparent ? Math.max(0.25, 1 - part.transparency * 0.65) : (1 - part.transparency)),
    depthWrite: !(isGlass && transparent) && !isForceField,
    side: THREE.DoubleSide, // меши морфов часто односторонние плоскости
  };
  if (!hasCustomTex && !isSkinPlastic) {
    if (spec.map) matOpts.map = spec.map;
    if (spec.bumpMap) {
      matOpts.bumpMap = spec.bumpMap;
      matOpts.bumpScale = spec.bumpScale;
    }
  }
  if (isGlass && transparent) {
    return new THREE.MeshPhysicalMaterial({
      ...matOpts,
      ior: 1.45,
      reflectivity: 0.5,
      transmission: Math.min(0.85, part.transparency),
      thickness: 0.4,
      ...overrides,
    });
  }
  return new THREE.MeshStandardMaterial({
    ...matOpts,
    ...overrides,
  });
}

/** Примитив по shape: размер = Size парта × meshScale (множитель SpecialMesh). */
function primitiveMesh(part, palette) {
  const ms = part.meshScale ?? [1, 1, 1];
  const sx = part.size[0] * ms[0];
  const sy = part.size[1] * ms[1];
  const sz = part.size[2] * ms[2];
  let geometry;
  switch (part.shape) {
    case 'sphere':
      // SpecialMesh Sphere: единичная сфера масштабируется по осям
      geometry = new THREE.SphereGeometry(0.5, 24, 18);
      geometry.scale(sx, sy, sz);
      break;
    case 'cylinder': {
      // CylinderMesh: высота по X (ось парта), радиус по min(Y,Z)/2 — логика движка
      const r = Math.min(sy, sz) / 2;
      geometry = new THREE.CylinderGeometry(r, r, sx, 20);
      geometry.rotateZ(Math.PI / 2); // ось цилиндра Y → X
      break;
    }
    case 'cylinderY': {
      geometry = new THREE.CylinderGeometry(0.5, 0.5, 1, 24);
      geometry.scale(sx, sy, sz);
      break;
    }
    case 'wedge': {
      const hw = sx / 2, hh = sy / 2, hd = sz / 2;
      const pos = new Float32Array([
        -hw, -hh, -hd, hw, -hh, -hd, hw, -hh, hd,
        -hw, -hh, -hd, hw, -hh, hd, -hw, -hh, hd,
        -hw, -hh, hd, hw, -hh, hd, hw, hh, hd,
        -hw, -hh, hd, hw, hh, hd, -hw, hh, hd,
        -hw, -hh, -hd, -hw, hh, hd, hw, hh, hd,
        -hw, -hh, -hd, hw, hh, hd, hw, -hh, -hd,
        -hw, -hh, -hd, -hw, -hh, hd, -hw, hh, hd,
        hw, -hh, -hd, hw, hh, hd, hw, -hh, hd,
      ]);
      geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      geometry.computeVertexNormals();
      break;
    }
    default:
      geometry = new THREE.BoxGeometry(sx, sy, sz);
      scaleBoxUVs(geometry, [sx, sy, sz], getRobloxMaterialSpec(part.material || 'SmoothPlastic').tileSize);
  }
  geometry.computeBoundingBox();
  const mat = partMaterial(part, {}, palette);
  if (geometry.boundingBox) {
    applyShaderDecals(mat, part, palette, geometry.boundingBox.min, geometry.boundingBox.max);
  }
  const mesh = new THREE.Mesh(geometry, mat);
  mesh.name = part.name;
  if (part.colorSlot) mesh.userData.colorSlot = part.colorSlot;
  return mesh;
}

/** Обёртка части: матрица CFrame применяется к контейнеру. */
function wrapPart(part, inner) {
  const group = new THREE.Group();
  group.name = part.name;
  group.matrixAutoUpdate = false;
  group.matrix.copy(robloxMatrixToThree(part.cframe));
  group.add(inner);
  return group;
}

const FACE_INDEX = { Front: 0, Back: 1, Right: 2, Left: 3, Top: 4, Bottom: 5 };

/**
 * Шейдерное «впивание» декалей прямо в основной материал меша (без отдельных мешей поверх).
 * Работает на примитивах, юнионах и SkinnedMesh/SmartBone без Z-fighting.
 */
function applyShaderDecals(material, part, palette, boxMin, boxMax, hasUv = true) {
  const rawDecals = Array.isArray(part.decals) ? part.decals : [];
  if (!rawDecals.length) return;
  const useMeshUv = Boolean(part.specialMesh && part.meshId && hasUv);
  const seen = new Set();
  const layers = [];
  for (const d of rawDecals) {
    const dk = `${useMeshUv ? 'UV' : (d.face || 'Front')}:${d.texId}:${d.isTex ? 1 : 0}`;
    if (seen.has(dk)) continue;
    seen.add(dk);
    const slotCol = d.colorSlot && palette?.[d.colorSlot];
    let col;
    if (slotCol) {
      col = slotCol.isColor ? slotCol.clone() : new THREE.Color(slotCol);
    } else {
      const [r, g, b] = d.col || [255, 255, 255];
      col = new THREE.Color().setRGB(r / 255, g / 255, b / 255, THREE.SRGBColorSpace);
    }
    layers.push({
      tex: loadRobloxTexture(d.texId, { flipY: !useMeshUv }),
      col,
      colorSlot: d.colorSlot || null,
      faceIdx: useMeshUv ? -1 : (FACE_INDEX[d.face] ?? 0),
      opacity: Math.max(0, 1 - (Number(d.tr) || 0)),
      tileU: d.isTex ? Math.max(0.05, Number(d.tileU) || 2) : 0,
      tileV: d.isTex ? Math.max(0.05, Number(d.tileV) || 2) : 0,
    });
    if (layers.length >= 4) break;
  }
  if (!layers.length) return;

  const bMin = boxMin.clone();
  const bMax = boxMax.clone();
  const uniforms = {
    uDecBoxMin: { value: bMin },
    uDecBoxMax: { value: bMax },
  };
  material.userData.decalColorSlots = [];
  layers.forEach((l, i) => {
    uniforms[`uDecMap${i}`] = { value: l.tex };
    uniforms[`uDecCol${i}`] = { value: l.col };
    uniforms[`uDecMeta${i}`] = { value: new THREE.Vector4(l.faceIdx, l.opacity, l.tileU, l.tileV) };
    if (l.colorSlot) {
      material.userData.decalColorSlots.push({ uniform: uniforms[`uDecCol${i}`], slot: l.colorSlot });
    }
  });

  material.customProgramCacheKey = () => `decal-proj-v4-${layers.length}-${hasUv ? 1 : 0}`;
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vDecLocalPos;
        varying vec3 vDecLocalNrm;
        varying vec2 vDecMeshUv;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vDecLocalPos = position;
        vDecLocalNrm = normal;
        vDecMeshUv = ${hasUv ? 'uv' : 'vec2(0.0)'};`,
      );

    let fragDecl = `#include <common>
      uniform vec3 uDecBoxMin;
      uniform vec3 uDecBoxMax;
      varying vec3 vDecLocalPos;
      varying vec3 vDecLocalNrm;
      varying vec2 vDecMeshUv;
      void applyDecalLayer(inout vec4 diff, sampler2D tex, vec3 col, vec4 meta, vec3 normPos, vec3 nrm, vec3 boxSize, vec2 meshUv) {
        if (meta.x < -0.5) {
          vec4 texel = texture2D(tex, meshUv);
          float a = clamp(texel.a * meta.y, 0.0, 1.0);
          diff.rgb = mix(diff.rgb, texel.rgb * col, a);
          return;
        }
        float u = 0.0;
        float v = 0.0;
        float facing = 0.0;
        float tileW = 1.0;
        float tileH = 1.0;
        int f = int(meta.x + 0.5);
        if (f == 0) { u = 1.0 - normPos.x; v = normPos.y; facing = -nrm.z; tileW = boxSize.x; tileH = boxSize.y; }
        else if (f == 1) { u = normPos.x; v = normPos.y; facing = nrm.z; tileW = boxSize.x; tileH = boxSize.y; }
        else if (f == 2) { u = 1.0 - normPos.z; v = normPos.y; facing = nrm.x; tileW = boxSize.z; tileH = boxSize.y; }
        else if (f == 3) { u = normPos.z; v = normPos.y; facing = -nrm.x; tileW = boxSize.z; tileH = boxSize.y; }
        else if (f == 4) { u = 1.0 - normPos.x; v = normPos.z; facing = nrm.y; tileW = boxSize.x; tileH = boxSize.z; }
        else { u = 1.0 - normPos.x; v = 1.0 - normPos.z; facing = -nrm.y; tileW = boxSize.x; tileH = boxSize.z; }
        if (facing <= 0.02) return;
        if (meta.z > 0.0) {
          u = fract((u * tileW) / meta.z);
          v = 1.0 - fract(((1.0 - v) * tileH) / meta.w);
        } else if (u < 0.0 || u > 1.0 || v < 0.0 || v > 1.0) {
          return;
        }
        vec4 texel = texture2D(tex, vec2(u, v));
        float a = clamp(texel.a * meta.y * smoothstep(0.02, 0.18, facing), 0.0, 1.0);
        diff.rgb = mix(diff.rgb, texel.rgb * col, a);
      }`;

    let fragCalls = '#include <map_fragment>\n{\nvec3 _decSize = max(uDecBoxMax - uDecBoxMin, vec3(0.0001));\nvec3 _decNormPos = (vDecLocalPos - uDecBoxMin) / _decSize;\nvec3 _decNrm = normalize(vDecLocalNrm);\n';
    for (let i = 0; i < layers.length; i++) {
      fragDecl += `\nuniform sampler2D uDecMap${i};\nuniform vec3 uDecCol${i};\nuniform vec4 uDecMeta${i};`;
      fragCalls += `applyDecalLayer(diffuseColor, uDecMap${i}, uDecCol${i}, uDecMeta${i}, _decNormPos, _decNrm, _decSize, vDecMeshUv);\n`;
    }
    fragCalls += '}';

    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', fragDecl)
      .replace('#include <map_fragment>', fragCalls);
  };
  material.needsUpdate = true;
}

function attachPartExtras(group, part) {
  if (Array.isArray(part.effects)) {
    for (const eff of part.effects) attachEffect(group, eff);
  }
}

async function buildPart(part, palette, { morphName = '', sectionName = '', clothing = null, hasInnerSkin = true } = {}) {
  if (!part.meshId) {
    const prim = primitiveMesh(part, palette);
    if (part.transparency >= 1 || /^particle/i.test(part.name || '')) prim.visible = false;
    const wrapped = wrapPart(part, prim);
    attachPartExtras(wrapped, part);
    return { object: wrapped, placeholder: part.shape === 'box' };
  }
  try {
    const { object } = await loadMesh(part.meshId);
    const clone = SkeletonUtils.clone(object);
    // масштаб меша: part.scale — множитель к исходному размеру (glb в студах)
    if (part.scale) clone.scale.set(part.scale[0], part.scale[1], part.scale[2]);
    const rawClothKind = classifyUvClothingPart(morphName, sectionName, part.name);
    const clothKind = rawClothKind && hasInnerSkin ? rawClothKind : null;
    const compKind = !clothKind
      ? (rawClothKind || classifyCompositeUvPart(morphName, sectionName, part.name))
      : null;
    const isNewLimbSkin = /^New(?:Torso|LeftArm|RightArm|LeftLeg|RightLeg)$/i.test(part.name || '');
    const effectiveColorSlot = clothKind ? null : (part.colorSlot || (compKind || isNewLimbSkin ? 5 : null));
    const effectivePart = effectiveColorSlot && !part.colorSlot ? { ...part, colorSlot: effectiveColorSlot } : part;
    const material = partMaterial(effectivePart, {}, palette);
    if (clothKind) {
      clone.scale.multiplyScalar(1.02);
      material.transparent = true;
      material.opacity = 1;
      material.alphaTest = 0.02;
      material.depthWrite = false;
      material.polygonOffset = true;
      material.polygonOffsetFactor = clothKind === 'shirt' ? -3 : -2;
      const texId = clothKind === 'shirt' ? clothing?.shirtId : clothing?.pantsId;
      if (texId) {
        material.map = loadRobloxTexture(texId, { flipY: false });
        material.color.setRGB(1, 1, 1);
      }
      material.needsUpdate = true;
    } else if (compKind) {
      const skinCol = palette?.[5] || material.color;
      const ids = compKind === 'shirt'
        ? [clothing?.shirtId]
        : compKind === 'pants'
          ? [clothing?.pantsId]
          : [clothing?.pantsId, clothing?.shirtId];
      applyCompositeClothingToMaterial(material, skinCol, ids, { flipY: false });
    } else if (part.textureId) {
      material.map = loadRobloxTexture(part.textureId, { flipY: false });
      material.needsUpdate = true;
    } else if (part.sa) {
      if (part.sa.cm && part.sa.am === 'Transparency') {
        material.map = loadRobloxTexture(part.sa.cm, { flipY: false });
        material.transparent = true;
        material.alphaTest = 0.05;
      } else if (part.sa.cm) {
        material.userData._saOverlayTexId = part.sa.cm;
        const tint = effectiveColorSlot === 5 ? (palette?.[1] || null) : null;
        applyCompositeClothingToMaterial(material, material.color, [part.sa.cm], { flipY: false, tintColor: tint });
      }
      if (part.sa.nm) material.normalMap = loadRobloxTexture(part.sa.nm, { flipY: false });
      if (part.sa.rm) material.roughnessMap = loadRobloxTexture(part.sa.rm, { flipY: false });
      if (part.sa.mm) material.metalnessMap = loadRobloxTexture(part.sa.mm, { flipY: false });
      material.needsUpdate = true;
    }
    let firstGeomBox = null;
    let firstHasUv = false;
    clone.traverse((node) => {
      if (node.isMesh && !firstGeomBox && node.geometry) {
        node.geometry.computeBoundingBox();
        firstGeomBox = node.geometry.boundingBox;
        firstHasUv = Boolean(node.geometry.attributes?.uv);
      }
    });
    if (firstGeomBox) {
      applyShaderDecals(material, effectivePart, palette, firstGeomBox.min, firstGeomBox.max, firstHasUv);
    }
    clone.traverse((node) => {
      if (node.isMesh) {
        node.material = material;
        node.frustumCulled = false;
        if (clothKind) {
          node.userData.uvClothKind = clothKind;
          const texId = clothKind === 'shirt' ? clothing?.shirtId : clothing?.pantsId;
          node.visible = Boolean(texId);
        } else {
          if (compKind) node.userData.uvCompositeKind = compKind;
          if (part.transparency >= 1) node.visible = false;
        }
        if (effectiveColorSlot) node.userData.colorSlot = effectiveColorSlot;
        node.userData.partName = part.name;
      }
    });
    const wrapped = wrapPart(part, clone);
    attachPartExtras(wrapped, part);
    return { object: wrapped, placeholder: false };
  } catch (err) {
    // Незагрузившиеся меши делаем полностью прозрачными, чтобы не рисовать серые боксы
    const box = new THREE.Mesh(
      new THREE.BoxGeometry(...part.size),
      partMaterial(part, { transparent: true, opacity: 0, depthWrite: false }),
    );
    box.visible = false;
    box.name = `${part.name} (missing)`;
    return { object: wrapPart(part, box), placeholder: true, reason: err.message, meshId: part.meshId };
  }
}

/**
 * Собирает морф: секции → точки тела, части → CFrame относительно секции.
 * Возвращает { objects, missing, missingIds, reasons, placeholders, empty }.
 */
export async function buildMorph(morph, { onProgress, palette, limbMats, clothing } = {}) {
  const sections = morph?.sections ?? [];
  const totalParts = sections.reduce((n, s) => n + s.parts.length, 0);
  if (totalParts === 0) {
    return { objects: [], missing: [], missingIds: [], reasons: {}, placeholders: 0, empty: true };
  }

  const objects = [];
  const missing = [];
  const missingIds = [];
  const reasons = {};
  let placeholders = 0;
  let done = 0;

  for (const section of sections) {
    const mount = SECTION_MOUNT[section.name] ?? SECTION_MOUNT.Root;
    const sectionGroup = new THREE.Group();
    sectionGroup.name = `section:${section.name}`;
    sectionGroup.position.set(mount[0], mount[1], mount[2]);

    const limbMat = limbMats?.[limbKeyForSection(section.name)];
    const limbColor = limbMat?.userData?.skinColor ?? limbMat?.color;
    const secPalette = limbColor ? { ...palette, 5: limbColor } : palette;

    const hasInnerSkin = section.parts.some((p) => {
      if ((p.transparency ?? 0) >= 0.99) return false;
      if (classifyUvClothingPart(morph.name, section.name, p.name)) return false;
      return p.colorSlot === 5 || /^color5$/i.test(p.name || '') || /^New(?:Torso|LeftArm|RightArm|LeftLeg|RightLeg)/i.test(p.name || '');
    });
    const results = await Promise.all(
      section.parts.map(async (part) => {
        const r = await buildPart(part, secPalette, {
          morphName: morph.name,
          sectionName: section.name,
          clothing,
          hasInnerSkin,
        });
        done += 1;
        onProgress?.(done, totalParts);
        return r;
      }),
    );

    if (section.smartBone) {
      sectionGroup.userData.smartBone = { ...section.smartBone };
    }
    if (Array.isArray(section.effects)) {
      for (const eff of section.effects) attachEffect(sectionGroup, eff);
    }

    for (const r of results) {
      sectionGroup.add(r.object);
      if (r.placeholder) {
        placeholders += 1;
        if (r.reason) {
          missing.push(r.reason);
          if (r.meshId && !missingIds.includes(r.meshId)) {
            missingIds.push(r.meshId);
            reasons[r.meshId] = r.reason;
          }
        }
      }
    }
    objects.push(sectionGroup);
  }

  return { objects, missing, missingIds, reasons, placeholders, empty: objects.length === 0 };
}

/** Габариты набора. */
export function measure(objects) {
  if (objects.length === 0) return null;
  const box = new THREE.Box3();
  for (const obj of objects) box.expandByObject(obj);
  if (box.isEmpty()) return null;
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  box.getSize(size);
  box.getCenter(center);
  return { size: size.toArray(), center: center.toArray(), box };
}