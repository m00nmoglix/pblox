/**
 * smartbone.js — полный 1-в-1 порт ReplicatedStorage.SmartBone v0.1.2 (Celnak)
 * для всех морфов проекта (2..N костей, несколько корней A_Roots, per-morph настройки).
 *
 * Повторяет оригинальный конвейер SmartBone:
 *   - Init(): строит ParticleTree для каждого корня из A_Roots и добавляет
 *     виртуальные хвостовые кости `_Tail` всем листовым костям.
 *   - ActorScript / RunLoop: шаг по собственному UpdateRate (по умолчанию 60 Гц)
 *     с SkipUpdateParticles на пропущенных кадрах.
 *   - PreUpdate -> UpdateParticles (Gravity + RestGravity + Force + Wind + Inertia + Damping)
 *     -> CorrectParticles (Elasticity + Stiffness + длина сегмента)
 *     -> CalculateTransforms (GetRotationBetween + alpha = 1 - 0.00001^dt)
 *     -> TransformBones на все SkinnedMesh секции.
 */
import * as THREE from 'three';

const _v0 = new THREE.Vector3();
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _move = new THREE.Vector3();
const _vel = new THREE.Vector3();
const _diff = new THREE.Vector3();
const _restPos = new THREE.Vector3();
const _force = new THREE.Vector3();
const _forceDir = new THREE.Vector3();
const _restGrav = new THREE.Vector3();
const _windMove = new THREE.Vector3();
const _qRot = new THREE.Quaternion();
const _qParent = new THREE.Quaternion();
const _qParentInv = new THREE.Quaternion();
const _sParent = new THREE.Vector3();
const _targetWorldPos = new THREE.Vector3();
const _targetWorldQuat = new THREE.Quaternion();
const _localPos = new THREE.Vector3();
const _mat4 = new THREE.Matrix4();
const _unitScale = new THREE.Vector3(1, 1, 1);

function normBoneKey(name) {
  return String(name || '').replace(/[^a-zA-Z0-9_]/g, '').toLowerCase();
}

function collectSkinnedMeshes(sec) {
  if (sec.userData._sbMeshes) return sec.userData._sbMeshes;
  const list = [];
  sec.traverse((n) => {
    if (n.isSkinnedMesh && n.skeleton?.bones?.length >= 2) {
      const restBones = n.skeleton.bones.map((b) => ({
        name: b.name,
        pos: b.position.clone(),
        quat: b.quaternion.clone(),
        parentIdx: n.skeleton.bones.indexOf(b.parent),
      }));
      const byName = new Map();
      n.skeleton.bones.forEach((b, idx) => {
        byName.set(b.name, idx);
        const nk = normBoneKey(b.name);
        if (nk && !byName.has(nk)) byName.set(nk, idx);
      });
      list.push({ mesh: n, restBones, byName });
    }
  });
  sec.userData._sbMeshes = list;
  return list;
}

/** Вычисляет мировые матрицы покоя всех костей скелета по restBones (не затрагивает анимированные). */
function computeRestPoseAll(entry, cache) {
  const { mesh, restBones } = entry;
  const bones = mesh.skeleton.bones;
  if (!cache.mats) {
    cache.mats = bones.map(() => new THREE.Matrix4());
    cache.pos = bones.map(() => new THREE.Vector3());
    cache.quat = bones.map(() => new THREE.Quaternion());
    cache.done = new Uint8Array(bones.length);
  } else {
    cache.done.fill(0);
  }
  const rootParent = (bones[0].parent && !bones[0].parent.isBone) ? bones[0].parent : mesh;
  rootParent.updateMatrixWorld(false);

  const mTmp = new THREE.Matrix4();
  function solve(i) {
    if (cache.done[i]) return;
    cache.done[i] = 1;
    const b = bones[i];
    const r = restBones[i];
    let pMat;
    if (b.parent && b.parent.isBone && r.parentIdx >= 0) {
      solve(r.parentIdx);
      pMat = cache.mats[r.parentIdx];
    } else if (b.parent) {
      b.parent.updateMatrixWorld(false);
      pMat = b.parent.matrixWorld;
    } else {
      pMat = mesh.matrixWorld;
    }
    mTmp.compose(r.pos, r.quat, _unitScale);
    cache.mats[i].multiplyMatrices(pMat, mTmp);
    cache.mats[i].decompose(cache.pos[i], cache.quat[i], _v2);
  }

  for (let i = 0; i < bones.length; i += 1) solve(i);
}

function findRootBoneIndices(primary, rootsSetting) {
  const bones = primary.mesh.skeleton.bones;
  const found = [];
  if (Array.isArray(rootsSetting) && rootsSetting.length > 0) {
    for (const rName of rootsSetting) {
      const idx = primary.byName.get(rName) ?? primary.byName.get(normBoneKey(rName));
      if (idx !== undefined && !found.includes(idx)) found.push(idx);
    }
  }
  if (found.length === 0) {
    for (let i = 0; i < bones.length; i += 1) {
      if (!bones[i].parent || !bones[i].parent.isBone) found.push(i);
    }
  }
  return found;
}

function buildParticleTree(primary, rootIdx, cache, sb) {
  const bones = primary.mesh.skeleton.bones;
  const childrenOf = bones.map(() => []);
  for (let i = 0; i < bones.length; i += 1) {
    const pIdx = primary.restBones[i].parentIdx;
    if (pIdx >= 0) childrenOf[pIdx].push(i);
  }

  const anchorDepth = sb.anchorDepth ?? 0;
  const particles = [];

  function append(boneIdx, parentParticleIdx, depth, parentLen) {
    const pos = cache.pos[boneIdx].clone();
    const quat = cache.quat[boneIdx].clone();
    const boneLen = parentParticleIdx >= 0
      ? Math.max(0.02, particles[parentParticleIdx].tPos.distanceTo(pos))
      : parentLen;

    const p = {
      boneIdx,
      boneName: bones[boneIdx].name,
      isTail: false,
      parentIdx: parentParticleIdx,
      depth,
      boneLen,
      weight: boneLen * 0.7,
      anchored: depth <= anchorDepth,
      pos: pos.clone(),
      lastPos: pos.clone(),
      tPos: pos.clone(),
      tQuat: quat.clone(),
      calcQuat: quat.clone(),
      localOff: new THREE.Vector3(),
      childIdx: -1,
    };
    if (parentParticleIdx >= 0) {
      const par = particles[parentParticleIdx];
      p.localOff.copy(pos).sub(par.tPos).applyQuaternion(par.tQuat.clone().invert());
      if (par.childIdx < 0) par.childIdx = particles.length;
    }
    const myIdx = particles.length;
    particles.push(p);

    const ch = childrenOf[boneIdx];
    if (ch.length > 0) {
      for (const cIdx of ch) append(cIdx, myIdx, depth + 1, boneLen);
    } else if (parentParticleIdx >= 0) {
      // SmartBone:Init() — виртуальная хвостовая кость _Tail вдоль UpVector
      const up = new THREE.Vector3(0, 1, 0).applyQuaternion(quat).normalize();
      const tailPos = pos.clone().addScaledVector(up, boneLen);
      const tail = {
        boneIdx: -1,
        boneName: `${bones[boneIdx].name}_Tail`,
        isTail: true,
        parentIdx: myIdx,
        depth: depth + 1,
        boneLen,
        weight: boneLen * 0.7,
        anchored: false,
        pos: tailPos.clone(),
        lastPos: tailPos.clone(),
        tPos: tailPos.clone(),
        tQuat: quat.clone(),
        calcQuat: quat.clone(),
        localOff: tailPos.clone().sub(pos).applyQuaternion(quat.clone().invert()),
        childIdx: -1,
      };
      p.childIdx = particles.length;
      particles.push(tail);
    }
  }

  append(rootIdx, -1, 0, 0);

  return {
    rootIdx,
    prevRootPos: cache.pos[rootIdx].clone(),
    windOffset: Math.random() * 1000,
    particles,
  };
}

function normalizeSmartBoneSettings(sb) {
  const rawRoots = sb.Roots ?? sb.roots;
  const roots = Array.isArray(rawRoots)
    ? rawRoots.map((s) => String(s).trim()).filter(Boolean)
    : typeof rawRoots === 'string'
      ? rawRoots.split(',').map((s) => s.trim()).filter(Boolean)
      : [];
  const num = (v, def) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : def;
  };
  const clamp01 = (v) => Math.max(0, Math.min(1, v));
  const grav = sb.Gravity ?? sb.gravity;
  const frc = sb.Force ?? sb.force;
  const wdir = sb.WindDirection ?? sb.windDirection;
  return {
    roots,
    stiffness: clamp01(num(sb.Stiffness ?? sb.stiffness, 0.2)),
    elasticity: clamp01(num(sb.Elasticity ?? sb.elasticity ?? sb.Elasticty, 0.5)),
    inertia: clamp01(num(sb.Inertia ?? sb.inertia, 0)),
    damping: Math.max(0, Math.min(0.99, num(sb.Damping ?? sb.damping ?? sb.Dampen, 0.1))),
    objectScale: num(sb.ObjectScale ?? sb.objectScale, 0.00028),
    gravity: Array.isArray(grav) ? grav : [0, -1.01, 0],
    force: Array.isArray(frc) ? frc : [0, 0.2, 0],
    windInfluence: Math.max(0, num(sb.WindInfluence ?? sb.windInfluence, 0)),
    windSpeed: num(sb.WindSpeed ?? sb.windSpeed, 3),
    windStrength: Math.max(0, num(sb.WindStrength ?? sb.windStrength, 0)),
    windDirection: Array.isArray(wdir) ? wdir : [-1, 0, 0],
    updateRate: Math.max(15, num(sb.UpdateRate ?? sb.updateRate, 60)),
    anchorDepth: Math.max(0, Math.floor(num(sb.AnchorDepth ?? sb.anchorDepth, 0))),
    anchorsRotate: Boolean(sb.AnchorsRotate ?? sb.anchorsRotate),
  };
}

function initState(sec, skinned, sb) {
  const cfg = normalizeSmartBoneSettings(sb);
  const primary = skinned[0];
  const restCaches = skinned.map(() => ({}));
  computeRestPoseAll(primary, restCaches[0]);

  const rootIndices = findRootBoneIndices(primary, cfg.roots);
  const trees = rootIndices.map((rIdx) => buildParticleTree(primary, rIdx, restCaches[0], cfg));

  return {
    cfg,
    trees,
    restCaches,
    accumTime: 0,
    clock: 0,
  };
}

function stepSection(sec, dt, extraForce = null) {
  const sb = sec.userData?.smartBone;
  if (!sb) return;

  const skinned = collectSkinnedMeshes(sec);
  if (skinned.length === 0) return;

  if (!sec.userData._sbState) {
    sec.userData._sbState = initState(sec, skinned, sb);
    return;
  }

  const st = sec.userData._sbState;
  const cfg = st.cfg;
  const h = Math.min(dt, 0.05);
  st.clock += h;

  const updateRate = cfg.updateRate;
  const frameTime = 1 / updateRate;
  //рандомный текст лолололол
  st.accumTime += h;
  const ready = updateRate >= 60 || st.accumTime >= frameTime;
  const stepDt = ready ? st.accumTime : h;
  if (ready) st.accumTime = 0;
  const timeVar = stepDt * 10; // SmartBone.RunLoop: timeVar = Delta * 10

  // Пересчитываем позы покоя для primary и всех дочерних мешей
  for (let m = 0; m < skinned.length; m += 1) {
    computeRestPoseAll(skinned[m], st.restCaches[m]);
  }
  const primaryCache = st.restCaches[0];

  const {
    stiffness, elasticity, inertia, damping, objectScale,
    gravity, force: forceCfg, windInfluence: windInf,
    windSpeed: windSpd, windStrength: windStr, windDirection: windDir,
    anchorsRotate,
  } = cfg;

  for (const tree of st.trees) {
    const ps = tree.particles;
    if (ps.length < 2) continue;

    // PreUpdate: обновляем TransformOffset частиц и ObjectMove
    for (const p of ps) {
      if (!p.isTail) {
        p.tPos.copy(primaryCache.pos[p.boneIdx]);
        p.tQuat.copy(primaryCache.quat[p.boneIdx]);
      } else {
        const par = ps[p.parentIdx];
        p.tPos.copy(p.localOff).applyQuaternion(par.tQuat).add(par.tPos);
        p.tQuat.copy(par.tQuat);
      }
    }

    const rootP = ps[0];
    const objectMove = _v0.subVectors(rootP.tPos, tree.prevRootPos);
    tree.prevRootPos.copy(rootP.tPos);

    // Защита от телепорта (респавн)
    if (objectMove.lengthSq() > 16) {
      for (const p of ps) {
        p.pos.copy(p.tPos);
        p.lastPos.copy(p.tPos);
      }
      continue;
    }

    if (ready) {
      // UpdateParticles
      _force.set(gravity[0], gravity[1], gravity[2]);
      const gLen = _force.length();
      if (gLen > 1e-5) {
        _forceDir.copy(_force).divideScalar(gLen);
        _restGrav.copy(_force).applyQuaternion(rootP.tQuat);
        const proj = Math.max(_restGrav.dot(_forceDir), 0);
        _force.addScaledVector(_forceDir, -proj);
      }
      _force.x = (_force.x + forceCfg[0]) * objectScale * timeVar;
      _force.y = (_force.y + forceCfg[1]) * objectScale * timeVar;
      _force.z = (_force.z + forceCfg[2]) * objectScale * timeVar;
      if (extraForce) {
        _force.x += extraForce.x * objectScale * timeVar;
        _force.y += extraForce.y * objectScale * timeVar;
        _force.z += extraForce.z * objectScale * timeVar;
      }

      for (const p of ps) {
        if (p.parentIdx >= 0 && !p.anchored) {
          _windMove.set(0, 0, 0);
          if (windInf > 0 && windStr > 0) {
            const tm = tree.windOffset + (st.clock - p.depth / 5) + ((p.tPos.distanceTo(rootP.tPos) / 5) * windInf);
            const s = Math.sin(tm * windSpd);
            _windMove.set(
              windDir[0] + windDir[0] * s,
              windDir[1] + 0.05 * s,
              windDir[2] + windDir[0] * s,
            );
            const denom = Math.max(0.05, p.boneLen);
            const k = (windInf * (windStr / 100) * (Math.min(10, Math.max(1, p.depth)) / 10) * p.weight) / denom;
            _windMove.multiplyScalar(k);
          }

          _vel.subVectors(p.pos, p.lastPos).multiplyScalar(1 - damping);
          _move.copy(objectMove).multiplyScalar(inertia);
          p.lastPos.copy(p.pos).add(_move);
          p.pos.add(_vel).add(_force).add(_move).add(_windMove);
        } else {
          p.lastPos.copy(p.tPos);
          p.pos.copy(p.tPos);
        }
      }

      // CorrectParticles
      for (const p of ps) {
        if (p.parentIdx < 0 || p.anchored) continue;
        const par = ps[p.parentIdx];
        const restLength = par.tPos.distanceTo(p.tPos);

        if (stiffness > 0 || elasticity > 0) {
          _restPos.copy(p.localOff).applyQuaternion(par.tQuat).add(par.pos);
          _diff.subVectors(_restPos, p.pos);
          p.pos.addScaledVector(_diff, Math.min(1, elasticity * timeVar));

          if (stiffness > 0) {
            _diff.subVectors(_restPos, p.pos);
            const len = _diff.length();
            const maxLen = restLength * (1 - stiffness) * 2;
            if (len > maxLen && len > 1e-5) {
              p.pos.addScaledVector(_diff, (len - maxLen) / len);
            }
          }
        }

        _diff.subVectors(par.pos, p.pos);
        const len = _diff.length();
        if (len > 1e-5) {
          p.pos.addScaledVector(_diff, (len - restLength) / len);
        }
      }
    } else {
      // SkipUpdateParticles
      for (const p of ps) {
        if (p.parentIdx >= 0 && !p.anchored) {
          p.lastPos.add(objectMove);
          p.pos.add(objectMove);
          const par = ps[p.parentIdx];
          const restLength = par.tPos.distanceTo(p.tPos);
          _diff.subVectors(par.pos, p.pos);
          const len = _diff.length();
          if (len > restLength && len > 1e-5) {
            p.pos.addScaledVector(_diff, (len - restLength) / len);
          }
        } else {
          p.lastPos.copy(p.tPos);
          p.pos.copy(p.tPos);
        }
      }
    }

    // CalculateTransforms
    const alpha = 1 - Math.pow(0.00001, h);
    for (const p of ps) {
      if (p.parentIdx < 0 || p.anchored || p.childIdx < 0) continue;
      const child = ps[p.childIdx];
      _v0.set(0, 1, 0).applyQuaternion(p.tQuat).normalize();
      _v1.subVectors(child.pos, p.pos);
      if (_v1.lengthSq() > 1e-6) _v1.normalize();
      else _v1.copy(_v0);

      _qRot.setFromUnitVectors(_v0, _v1);
      _targetWorldQuat.copy(_qRot).multiply(p.tQuat);
      p.calcQuat.slerp(_targetWorldQuat, alpha);
    }

    // TransformBones: применяем ко всем SkinnedMesh секции
    for (const p of ps) {
      if (p.isTail || p.parentIdx < 0) continue;
      if (p.anchored && !anchorsRotate) continue;
      const qDelta = _qRot.copy(p.calcQuat).multiply(_qParentInv.copy(p.tQuat).invert());

      for (let m = 0; m < skinned.length; m += 1) {
        const entry = skinned[m];
        const mc = st.restCaches[m];
        const bIdx = entry.byName.get(p.boneName) ?? entry.byName.get(normBoneKey(p.boneName)) ?? (p.boneIdx < entry.mesh.skeleton.bones.length ? p.boneIdx : -1);
        if (bIdx < 0) continue;

        const bone = entry.mesh.skeleton.bones[bIdx];
        const parent = bone.parent || entry.mesh;
        parent.updateMatrixWorld(false);
        parent.getWorldQuaternion(_qParent);
        parent.getWorldScale(_sParent);
        _qParentInv.copy(_qParent).invert();

        const pRest = mc.pos[bIdx];
        const qRest = mc.quat[bIdx];
        // Для дочерних мешей сохраняем рычаг смещения относительно primary-кости
        _v2.subVectors(pRest, p.tPos).applyQuaternion(qDelta);
        _targetWorldPos.copy(p.pos).add(_v2);

        parent.getWorldPosition(_v1);
        _localPos.subVectors(_targetWorldPos, _v1).applyQuaternion(_qParentInv);
        const sx = _sParent.x > 1e-4 ? _sParent.x : 1;
        const sy = _sParent.y > 1e-4 ? _sParent.y : 1;
        const sz = _sParent.z > 1e-4 ? _sParent.z : 1;
        bone.position.set(_localPos.x / sx, _localPos.y / sy, _localPos.z / sz);

        bone.quaternion.copy(_qParentInv).multiply(qDelta).multiply(qRest);
        bone.updateMatrixWorld(true);
      }
    }
  }
}

const _bellyPushWorld = new THREE.Vector3();
const _bellyUp = new THREE.Vector3();
const _bellyFwd = new THREE.Vector3();

export function stepSmartBones(avatar, dt) {
  if (!avatar?.slots || dt <= 0) return;
  avatar.root?.updateMatrixWorld(true);
  const fill = Math.max(0, Math.min(1, avatar._cumFillVis || 0));
  let hasBellyPush = false;
  if (fill > 0.001 && avatar.nodes?.torso) {
    _bellyUp.set(0, 1, 0).transformDirection(avatar.nodes.torso.matrixWorld).normalize();
    _bellyFwd.set(0, 0, -1).transformDirection(avatar.nodes.torso.matrixWorld).normalize();
    _bellyPushWorld.copy(_bellyUp).multiplyScalar(0.38 * fill).addScaledVector(_bellyFwd, 0.24 * fill);
    hasBellyPush = true;
  }
  for (const [slotName, slot] of avatar.slots.entries()) {
    const extraForce = hasBellyPush && slotName === 'chest' ? _bellyPushWorld : null;
    const list = slot.sections && slot.sections.length > 0 ? slot.sections : slot.container.children;
    for (const sec of list) {
      if (sec.userData?.smartBone) {
        stepSection(sec, dt, extraForce);
      }
    }
  }
}
