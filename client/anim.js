/**
 * anim.js — 1-в-1 проигрыватель официальных R6-анимаций Roblox (KeyframeSequence + Motor6D).
 *
 * Загружает /api/r6-anims (idle1, idle2, walk, jump, fall + точные C0/C1 Motor6D).
 * Для каждого сустава вычисляет Part1_rel_Part0 = C0 * Transform * C1^-1.
 */
import * as THREE from 'three';

let animDataPromise = null;
let wowieDataPromise = null;

export function loadR6Anims() {
  if (!animDataPromise) {
    animDataPromise = fetch('/api/r6-anims')
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
  }
  return animDataPromise;
}

export function loadWowieAnims() {
  if (!wowieDataPromise) {
    wowieDataPromise = fetch('/api/wowie-anims')
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
  }
  return wowieDataPromise;
}

function cfToMatrix4(arr) {
  const [px, py, pz, r00, r01, r02, r10, r11, r12, r20, r21, r22] = arr;
  const m = new THREE.Matrix4();
  m.set(r00, r01, r02, px, r10, r11, r12, py, r20, r21, r22, pz, 0, 0, 0, 1);
  return m;
}

function cfToPosQuat(arr) {
  const m = cfToMatrix4(arr);
  const pos = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  m.decompose(pos, quat, scale);
  return { pos, quat };
}

function applyEasing(alpha, style, dir) {
  if (style === 'Constant') return 0;
  if (style === 'Linear' || !style) return alpha;
  const easeIn = (t) => (style === 'Cubic' || style === 'CubicV2' ? t * t * t : t * t);
  if (dir === 'In') return easeIn(alpha);
  if (dir === 'Out') return 1 - easeIn(1 - alpha);
  return alpha < 0.5 ? easeIn(alpha * 2) / 2 : 1 - easeIn((1 - alpha) * 2) / 2;
}

const JOINT_NAMES = ['Torso', 'Head', 'Left Arm', 'Right Arm', 'Left Leg', 'Right Leg'];
const M6D_JOINTS = ['M6DRod', 'M6DOrbs', 'M6DUpperL', 'M6DUpperR', 'M6DLowerL', 'M6DLowerR'];
const SECTION_TO_M6D = {
  Rod: 'M6DRod',
  AccRod: 'M6DRod',
  Orbs: 'M6DOrbs',
  UpperL: 'M6DUpperL',
  UpperR: 'M6DUpperR',
  LowerL: 'M6DLowerL',
  LowerR: 'M6DLowerR',
};
const _qId = new THREE.Quaternion();
const _vM6d = new THREE.Vector3();

const preparedCache = new WeakMap();
const wowieCache = new WeakMap();

function prepareWowieData(raw) {
  if (!raw || wowieCache.has(raw)) return wowieCache.get(raw) ?? null;
  const anims = {};
  for (const [id, anim] of Object.entries(raw.anims ?? {})) {
    const tracks = {};
    for (const jName of [...JOINT_NAMES, ...M6D_JOINTS]) tracks[jName] = [];
    for (const kf of anim.frames ?? []) {
      for (const jName of [...JOINT_NAMES, ...M6D_JOINTS]) {
        const cf = kf.poses?.[jName];
        if (!cf) continue;
        const { pos, quat } = cfToPosQuat(cf);
        tracks[jName].push({ t: kf.t, pos, quat, es: 'Linear', ed: 'InOut' });
      }
    }
    anims[id] = { loop: Boolean(anim.loop), length: anim.length || 1, tracks };
  }
  const out = { anims, lists: raw.lists || {} };
  wowieCache.set(raw, out);
  return out;
}

function prepareData(raw) {
  if (!raw || preparedCache.has(raw)) return preparedCache.get(raw) ?? null;

  const joints = {};
  for (const name of JOINT_NAMES) {
    const j = raw.joints?.[name];
    if (!j) continue;
    const c0 = cfToMatrix4(j.c0);
    const c1Inv = cfToMatrix4(j.c1).invert();
    joints[name] = { c0, c1Inv };
  }

  const anims = {};
  for (const [animName, anim] of Object.entries(raw.anims ?? {})) {
    const tracks = {};
    for (const jName of JOINT_NAMES) tracks[jName] = [];
    for (const kf of anim.frames ?? []) {
      for (const jName of JOINT_NAMES) {
        const pose = kf.poses?.[jName];
        if (!pose) continue;
        const { pos, quat } = cfToPosQuat(pose.cf);
        tracks[jName].push({
          t: kf.t,
          pos,
          quat,
          es: pose.es,
          ed: pose.ed,
        });
      }
    }
    anims[animName] = { loop: anim.loop, length: anim.length || 1, tracks };
  }

  const out = { joints, anims };
  preparedCache.set(raw, out);
  return out;
}

const _mTrans = new THREE.Matrix4();
const _mRes = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3(1, 1, 1);
const _toolScale = new THREE.Vector3();

function sampleTrack(track, time, loop, length) {
  if (!track || track.length === 0) return null;
  if (track.length === 1) return { pos: track[0].pos, quat: track[0].quat };

  let t = time;
  if (loop && length > 0) {
    t = ((t % length) + length) % length;
  } else {
    t = Math.max(0, Math.min(length, t));
  }

  let i1 = 0;
  while (i1 < track.length - 1 && track[i1 + 1].t <= t) i1++;
  const a = track[i1];
  const b = i1 < track.length - 1 ? track[i1 + 1] : (loop ? track[0] : track[i1]);
  if (a === b) return { pos: a.pos, quat: a.quat };

  const span = b.t >= a.t ? b.t - a.t : (length - a.t + b.t);
  const rawAlpha = span > 1e-5 ? (t - a.t) / span : 0;
  const alpha = applyEasing(Math.max(0, Math.min(1, rawAlpha)), a.es, a.ed);

  _p.lerpVectors(a.pos, b.pos, alpha);
  _q.slerpQuaternions(a.quat, b.quat, alpha);
  return { pos: _p, quat: _q };
}

// Use the same Motor6D equation for tool animation and server-side sword geometry.
export function sampleR6Joint(animData, animName, jointName, time, target = new THREE.Matrix4()) {
  const data = prepareData(animData);
  const anim = data?.anims[animName];
  const joint = data?.joints[jointName];
  const track = anim?.tracks[jointName];
  if (!joint || !track?.length) return null;
  const pose = sampleTrack(track, time, anim.loop, anim.length);
  _mTrans.compose(pose.pos, pose.quat, _s);
  return target.multiplyMatrices(joint.c0, _mTrans).multiply(joint.c1Inv);
}

export function applyToolAnimation(avatar, animData, animName, time, blend = 1) {
  const nodes = {
    Torso: avatar.nodes.torso,
    Head: avatar.nodes.head,
    'Left Arm': avatar.limbs.armL,
    'Right Arm': avatar.limbs.armR,
    'Left Leg': avatar.limbs.legL,
    'Right Leg': avatar.limbs.legR,
  };
  // Idle and slash only own the weapon arm. Lunge is a full-body action.
  const names = animName === 'toollunge' ? JOINT_NAMES : ['Right Arm'];
  for (const name of names) {
    const matrix = sampleR6Joint(animData, animName, name, time, _mRes);
    const node = nodes[name];
    if (!matrix || !node) continue;
    matrix.decompose(_p, _q, _toolScale);
    if (name === 'Torso') _p.y += 3;
    node.position.lerp(_p, blend);
    node.quaternion.slerp(_q, blend);
  }
}

/**
 * Обновляет позу R6-аватара по официальным KeyframeSequence.
 * state: { mode: 'idle'|'walk'|'jump'|'fall', time, idleVariant, idleTimer, speed }
 */
export function stepAvatarAnim(avatar, animData, dt, horizSpeed, posY, velY, wowieData = null, grounded = true) {
  const data = prepareData(animData);
  if (!data || !avatar?.nodes) return;

  const wowie = prepareWowieData(wowieData);
  let anim = null;
  let sampleTime = 0;

  if (avatar.emote?.id && wowie?.anims?.[avatar.emote.id]) {
    const emoteAnim = wowie.anims[avatar.emote.id];
    if (!avatar.emoteState || avatar.emoteState.id !== avatar.emote.id) {
      avatar.emoteState = { id: avatar.emote.id, time: 0 };
    }
    const spd = Math.max(0.1, Math.min(5, Number(avatar.emote.speed) || 1));
    avatar.emoteState.time += dt * spd;
    if (!emoteAnim.loop && avatar.emoteState.time >= emoteAnim.length) {
      avatar.emote = null;
      avatar.emoteState = null;
    } else {
      anim = emoteAnim;
      sampleTime = avatar.emoteState.time;
    }
  } else {
    avatar.emoteState = null;
  }

  if (!anim) {
    if (!avatar.animState) {
      avatar.animState = { mode: 'idle', time: 0, idleVariant: 'idle1', idleTimer: 0 };
    }
    const st = avatar.animState;

    let nextMode = 'idle';
    if (velY > 0.6) nextMode = 'jump';
    else if (!grounded && posY > 0.08) nextMode = 'fall';
    else if (horizSpeed > 0.25) nextMode = 'walk';

    if (nextMode !== st.mode) {
      st.mode = nextMode;
      st.time = 0;
      if (nextMode === 'idle') st.idleVariant = 'idle1';
    }

    let animKey = st.mode;
    let rate = 1;
    if (st.mode === 'idle') {
      st.idleTimer += dt;
      if (st.idleTimer > 6) {
        st.idleTimer = 0;
        st.idleVariant = Math.random() < 0.2 ? 'idle2' : 'idle1';
        st.time = 0;
      }
      animKey = st.idleVariant;
    } else if (st.mode === 'walk') {
      rate = Math.max(0.4, horizSpeed / 11);
    }

    st.time += dt * rate;
    anim = data.anims[animKey] || data.anims.idle1;
    sampleTime = st.time;
  }
  if (!anim) return;

  const nodeMap = {
    Torso: avatar.nodes.torso,
    Head: avatar.nodes.head,
    'Left Arm': avatar.limbs.armL,
    'Right Arm': avatar.limbs.armR,
    'Left Leg': avatar.limbs.legL,
    'Right Leg': avatar.limbs.legR,
  };
  const restPos = {
    Torso: [0, 3, 0],
    Head: [0, 1.5, 0],
    'Left Arm': [-1.5, 0, 0],
    'Right Arm': [1.5, 0, 0],
    'Left Leg': [-0.5, -2, 0],
    'Right Leg': [0.5, -2, 0],
  };

  const blend = Math.min(1, dt * 16);
  for (const jName of JOINT_NAMES) {
    const node = nodeMap[jName];
    const joint = data.joints[jName];
    if (!node || !joint) continue;

    const sampled = sampleTrack(anim.tracks[jName], sampleTime, anim.loop, anim.length);
    if (sampled) {
      _mTrans.compose(sampled.pos, sampled.quat, _s);
    } else {
      _mTrans.identity();
    }
    _mRes.multiplyMatrices(joint.c0, _mTrans).multiply(joint.c1Inv);

    const targetPos = new THREE.Vector3();
    const targetQuat = new THREE.Quaternion();
    const targetScale = new THREE.Vector3();
    _mRes.decompose(targetPos, targetQuat, targetScale);

    if (jName === 'Torso') {
      targetPos.y += 3; // HumanoidRootPart центр на y=3
    }

    node.position.lerp(targetPos, blend);
    node.quaternion.slerp(targetQuat, blend);
  }

  if (avatar.slots) {
    const isEmote = Boolean(avatar.emote?.id);
    for (const slot of avatar.slots.values()) {
      const secs = slot.sections && slot.sections.length > 0 ? slot.sections : slot.container?.children || [];
      for (const sec of secs) {
        const secName = (sec.name ?? '').replace(/^section:/, '');
        const m6dName = SECTION_TO_M6D[secName];
        if (!m6dName) continue;
        if (!sec.userData._m6dRestPos) {
          sec.userData._m6dRestPos = sec.position.clone();
        }
        const restPos = sec.userData._m6dRestPos;
        const track = isEmote ? anim.tracks?.[m6dName] : null;
        const sampled = track && track.length > 0 ? sampleTrack(track, sampleTime, anim.loop, anim.length) : null;
        if (sampled) {
          _vM6d.copy(restPos).add(sampled.pos);
          sec.position.lerp(_vM6d, blend);
          sec.quaternion.slerp(sampled.quat, blend);
        } else {
          sec.position.lerp(restPos, blend);
          sec.quaternion.slerp(_qId, blend);
        }
      }
    }
  }
}
