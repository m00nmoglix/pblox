/**
 * cummodule.js — порт Workspace.CumModule из Roblox Studio.
 * 9-точечная физическая струя с гравитацией (60 st/s²), растяжением по задержке t0,
 * рейкастом, прилипанием к движущимся частям карты/аватаров и плавным затуханием (5.5с + 4с).
 */
import * as THREE from 'three';

const CUM_GRAVITY = 60;
const POINT_COUNT = 9;
const RADIAL_SEGS = 8;
const MAX_ACTIVE_CUMSHOTS = 16;

const _v0 = new THREE.Vector3();
const _v1 = new THREE.Vector3();
const _tan = new THREE.Vector3();
const _nrm = new THREE.Vector3();
const _bin = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _altUp = new THREE.Vector3(1, 0, 0);
const _invMat = new THREE.Matrix4();

const activeCumshots = [];
let sharedIndexAttr = null;

function getSharedIndexAttr() {
  if (sharedIndexAttr) return sharedIndexAttr;
  const ringVerts = RADIAL_SEGS + 1;
  const vertCount = 2 + POINT_COUNT * ringVerts;
  const indices = [];
  const r0Start = 1;
  for (let s = 0; s < RADIAL_SEGS; s += 1) {
    indices.push(0, r0Start + s + 1, r0Start + s);
  }
  for (let i = 0; i < POINT_COUNT - 1; i += 1) {
    const a = 1 + i * ringVerts;
    const b = 1 + (i + 1) * ringVerts;
    for (let s = 0; s < RADIAL_SEGS; s += 1) {
      indices.push(a + s, a + s + 1, b + s);
      indices.push(a + s + 1, b + s + 1, b + s);
    }
  }
  const rLast = 1 + (POINT_COUNT - 1) * ringVerts;
  const endCap = vertCount - 1;
  for (let s = 0; s < RADIAL_SEGS; s += 1) {
    indices.push(rLast + s, rLast + s + 1, endCap);
  }
  sharedIndexAttr = new THREE.Uint16BufferAttribute(indices, 1);
  return sharedIndexAttr;
}

function createStrandGeometry() {
  const ringVerts = RADIAL_SEGS + 1;
  const vertCount = 2 + POINT_COUNT * ringVerts;
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(vertCount * 3), 3));
  geom.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(vertCount * 3), 3));
  geom.setIndex(getSharedIndexAttr());
  return geom;
}

function updateStrandGeometry(shot) {
  const geom = shot.mesh.geometry;
  const posAttr = geom.getAttribute('position');
  const pts = shot.points;
  const ringVerts = RADIAL_SEGS + 1;

  // Передний полюс
  const p0 = pts[0].pos;
  posAttr.setXYZ(0, p0.x, p0.y, p0.z);

  for (let i = 0; i < POINT_COUNT; i += 1) {
    const curr = pts[i].pos;
    if (i === 0) {
      _tan.subVectors(pts[1].pos, curr);
    } else if (i === POINT_COUNT - 1) {
      _tan.subVectors(curr, pts[i - 1].pos);
    } else {
      _tan.subVectors(pts[i + 1].pos, pts[i - 1].pos);
    }
    if (_tan.lengthSq() < 1e-8) _tan.set(0, 1, 0);
    else _tan.normalize();

    const ref = Math.abs(_tan.y) < 0.92 ? _up : _altUp;
    _nrm.crossVectors(_tan, ref).normalize();
    _bin.crossVectors(_tan, _nrm).normalize();

    // Плавный профиль капли: толще у головы, тоньше к хвосту
    const u = i / (POINT_COUNT - 1);
    const radius = 0.048 * Math.sin(Math.PI * (0.12 + 0.78 * (1 - u * 0.45))) * (1 - u * 0.35);

    const base = 1 + i * ringVerts;
    for (let s = 0; s <= RADIAL_SEGS; s += 1) {
      const ang = (s / RADIAL_SEGS) * Math.PI * 2;
      const ca = Math.cos(ang) * radius;
      const sa = Math.sin(ang) * radius;
      posAttr.setXYZ(
        base + s,
        curr.x + _nrm.x * ca + _bin.x * sa,
        curr.y + _nrm.y * ca + _bin.y * sa,
        curr.z + _nrm.z * ca + _bin.z * sa,
      );
    }
  }

  const pEnd = pts[POINT_COUNT - 1].pos;
  posAttr.setXYZ(1 + POINT_COUNT * ringVerts, pEnd.x, pEnd.y, pEnd.z);

  posAttr.needsUpdate = true;
  geom.computeVertexNormals();
  geom.computeBoundingSphere();
}

function buildLimbBoxes(targetAvatars) {
  const boxes = [];
  for (const av of targetAvatars) {
    if (!av?.root?.visible) continue;
    const entries = [
      [av.nodes?.head, 0.65, 0.65, 0.65],
      [av.nodes?.torso, 1.05, 1.05, 0.55],
      [av.limbs?.armL, 0.55, 1.05, 0.55],
      [av.limbs?.armR, 0.55, 1.05, 0.55],
      [av.limbs?.legL, 0.55, 1.05, 0.55],
      [av.limbs?.legR, 0.55, 1.05, 0.55],
    ];
    for (const [obj, hx, hy, hz] of entries) {
      if (!obj) continue;
      boxes.push({
        obj,
        hx, hy, hz,
        inv: new THREE.Matrix4().copy(obj.matrixWorld).invert(),
      });
    }
  }
  return boxes;
}

/**
 * Спавнит одну струю CumModule в мировых координатах.
 */
export function spawnCumshot(scene, origin, velocity, { targetAvatars = [], squirt = false } = {}) {
  if (!scene || !origin || !velocity) return null;

  while (activeCumshots.length >= MAX_ACTIVE_CUMSHOTS) {
    const old = activeCumshots.shift();
    old.mesh.parent?.remove(old.mesh);
    old.mesh.geometry.dispose();
    old.mat.dispose();
  }

  const points = [];
  let t0 = 0;
  const curVel = velocity.clone();
  for (let i = 0; i < POINT_COUNT; i += 1) {
    points.push({
      elapsed: 0,
      delay: t0,
      pos: origin.clone(),
      vel: curVel.clone(),
      stuckObj: null,
      stuckLocal: new THREE.Vector3(),
    });
    if (i < POINT_COUNT - 2) {
      if ((i + 1) % 2 === 0) t0 += 1 / 60;
      curVel.multiplyScalar(0.95);
    }
  }

  const baseOpacity = squirt ? 0.42 : 0.96;
  const geom = createStrandGeometry();
  const mat = new THREE.MeshStandardMaterial({
    color: squirt ? 0xf2fbff : 0xffffff,
    roughness: squirt ? 0.05 : 0.14,
    metalness: 0.04,
    transparent: true,
    opacity: baseOpacity,
    depthWrite: !squirt,
  });
  const mesh = new THREE.Mesh(geom, mat);
  mesh.name = 'cumshot';
  mesh.frustumCulled = false;
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  scene.add(mesh);

  const shot = {
    mesh,
    mat,
    baseOpacity,
    points,
    life: 5.5,
    fadeElapsed: 0,
    fading: false,
    targetAvatars: targetAvatars.filter(Boolean),
    floorY: Number.isFinite(origin.floorY) ? origin.floorY : 0.02,
  };
  updateStrandGeometry(shot);
  activeCumshots.push(shot);
  return shot;
}

/**
 * Шаг физики всех активных струй CumModule.
 */
export function stepCumshots(dt) {
  if (dt <= 0 || activeCumshots.length === 0) return;
  const h = Math.min(dt, 0.05);

  const cachedBoxesByAvatarSet = new Map();

  for (let idx = activeCumshots.length - 1; idx >= 0; idx -= 1) {
    const shot = activeCumshots[idx];
    shot.life -= h;
    if (shot.life <= 0) {
      shot.fading = true;
      shot.fadeElapsed += h;
      const alpha = Math.max(0, 1 - shot.fadeElapsed / 4);
      shot.mat.opacity = shot.baseOpacity * alpha;
      if (shot.fadeElapsed >= 4) {
        shot.mesh.parent?.remove(shot.mesh);
        shot.mesh.geometry.dispose();
        shot.mat.dispose();
        activeCumshots.splice(idx, 1);
        continue;
      }
    }

    let boxes = cachedBoxesByAvatarSet.get(shot.targetAvatars);
    if (!boxes) {
      boxes = buildLimbBoxes(shot.targetAvatars);
      cachedBoxesByAvatarSet.set(shot.targetAvatars, boxes);
    }

    for (let i = 0; i < shot.points.length; i += 1) {
      const pt = shot.points[i];
      if (pt.stuckObj) {
        if (!pt.stuckObj.parent) {
          pt.stuckObj = null;
        } else {
          pt.pos.copy(pt.stuckLocal).applyMatrix4(pt.stuckObj.matrixWorld);
          continue;
        }
      }

      if (pt.elapsed < pt.delay) {
        pt.elapsed += h;
        continue;
      }

      const newVelY = pt.vel.y - CUM_GRAVITY * h;
      const stepX = pt.vel.x * h;
      const stepY = ((newVelY + pt.vel.y) * 0.5) * h;
      const stepZ = pt.vel.z * h;
      pt.vel.y = newVelY;

      pt.pos.x += stepX;
      pt.pos.y += stepY;
      pt.pos.z += stepZ;

      let hitBox = null;
      for (let b = 0; b < boxes.length; b += 1) {
        const box = boxes[b];
        _v1.copy(pt.pos).applyMatrix4(box.inv);
        if (Math.abs(_v1.x) <= box.hx && Math.abs(_v1.y) <= box.hy && Math.abs(_v1.z) <= box.hz) {
          hitBox = box;
          break;
        }
      }

      if (hitBox) {
        pt.stuckObj = hitBox.obj;
        pt.stuckLocal.copy(_v1);
      } else if (pt.pos.y <= shot.floorY) {
        pt.pos.y = shot.floorY;
        pt.vel.set(0, 0, 0);
        pt.stuckLocal.copy(pt.pos);
        pt.stuckObj = { parent: true, matrixWorld: new THREE.Matrix4() };
      }
    }

    updateStrandGeometry(shot);
  }
}

export function clearCumshots() {
  for (const shot of activeCumshots) {
    shot.mesh.parent?.remove(shot.mesh);
    shot.mesh.geometry.dispose();
    shot.mat.dispose();
  }
  activeCumshots.length = 0;
}

/**
 * Возвращает мировую точку старта (кончик/головка дика) и направление выстрела.
 */
export function getAvatarCumOriginAndDir(avatar) {
  const origin = new THREE.Vector3();
  const dir = new THREE.Vector3(0, 0.22, -1).normalize();
  if (!avatar?.nodes?.torso) return { origin, dir };

  avatar.root?.updateMatrixWorld(true);
  const torso = avatar.nodes.torso;
  const qTorso = new THREE.Quaternion();
  torso.getWorldQuaternion(qTorso);
  dir.applyQuaternion(qTorso).normalize();

  const invTorso = new THREE.Matrix4().copy(torso.matrixWorld).invert();
  const dickSlot = avatar.slots?.get('dick');
  if (dickSlot && dickSlot.sections?.length > 0) {
    let bestDistSq = -1;
    const baseLocal = new THREE.Vector3(0, -0.85, -0.2);
    const tipLocal = new THREE.Vector3();
    const vTmp = new THREE.Vector3();
    const matToTorso = new THREE.Matrix4();
    for (const sec of dickSlot.sections) {
      if (/ball|orb/i.test(sec.name || '')) continue;
      sec.traverse((node) => {
        if (!node.isMesh || !node.geometry) return;
        if (/ball|orb/i.test(node.name || node.userData?.partName || '')) return;
        const posAttr = node.geometry.getAttribute('position');
        if (!posAttr) return;
        matToTorso.multiplyMatrices(invTorso, node.matrixWorld);
        const step = Math.max(1, Math.floor(posAttr.count / 160));
        for (let i = 0; i < posAttr.count; i += step) {
          vTmp.fromBufferAttribute(posAttr, i).applyMatrix4(matToTorso);
          if (vTmp.z > 0.05 && vTmp.y < -0.6) continue;
          const dy = Math.max(-0.3, vTmp.y - baseLocal.y);
          const dz = vTmp.z - baseLocal.z;
          const dSq = vTmp.x * vTmp.x * 0.25 + dy * dy + dz * dz;
          if (dSq > bestDistSq) {
            bestDistSq = dSq;
            tipLocal.copy(vTmp);
          }
        }
      });
    }
    if (bestDistSq > 0) {
      origin.copy(tipLocal).applyMatrix4(torso.matrixWorld);
      const localDir = tipLocal.clone().sub(baseLocal);
      if (localDir.lengthSq() > 1e-4) {
        localDir.y += 0.15;
        dir.copy(localDir).normalize().applyQuaternion(qTorso).normalize();
      }
      origin.floorY = (avatar.root?.position?.y ?? 0) + 0.02;
      return { origin, dir };
    }
  }

  origin.set(0, -0.82, -0.55).applyMatrix4(torso.matrixWorld);
  origin.floorY = (avatar.root?.position?.y ?? 0) + 0.02;
  return { origin, dir };
}

export function getAvatarSquirtOriginAndDir(avatar) {
  const origin = new THREE.Vector3();
  const dir = new THREE.Vector3(0, -0.35, -0.94).normalize();
  if (!avatar?.nodes?.torso) return { origin, dir };

  avatar.root?.updateMatrixWorld(true);
  const torso = avatar.nodes.torso;
  const qTorso = new THREE.Quaternion();
  torso.getWorldQuaternion(qTorso);
  dir.applyQuaternion(qTorso).normalize();

  const pussySlot = avatar.slots?.get('pussy');
  if (pussySlot && pussySlot.sections?.length > 0) {
    const box = new THREE.Box3();
    for (const sec of pussySlot.sections) box.expandByObject(sec);
    if (!box.isEmpty()) {
      box.getCenter(origin);
      origin.addScaledVector(dir, 0.1);
      origin.floorY = (avatar.root?.position?.y ?? 0) + 0.02;
      return { origin, dir };
    }
  }

  origin.set(0, -1.02, -0.15).applyMatrix4(torso.matrixWorld);
  origin.floorY = (avatar.root?.position?.y ?? 0) + 0.02;
  return { origin, dir };
}
