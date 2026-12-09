/**
 * app.js — склейка: сцена, ввод, сеть, панель слотов.
 */
import * as THREE from 'three';
import { createAvatar, mountMorph, clearSlot, refreshBodyVisibility, applyAvatarPalette, applyBaseSkin, refreshMorphSkinColors, refreshMorphClothing, setAvatarAutoUv, setAvatarMorphTextures, setAvatarMorphTextureMode, listAvatarSkinParts, setBaseTorsoStyle, applySkinR6BodyMeshes, clearSkinAccessories, removeSkinAccessory, addSkinAccessory, updateAvatarFace, setAvatarDickClip, setAvatarBellyInflation } from './avatar.js';
import { buildMorph } from './morph.js';
import { getMountedMorphNames } from './avatar.js';
import { presetComponentNames } from './preset-components.js';
import { createNet } from './net.js';
import { loadR6Anims, loadWowieAnims, stepAvatarAnim } from './anim.js';
import { stepSmartBones } from './smartbone.js';
import { stepEffects, loadRobloxTexture } from './effects.js';
import { spawnCumshot, stepCumshots, getAvatarCumOriginAndDir, getAvatarSquirtOriginAndDir } from './cummodule.js';
import { loadAlleyMap, loadPrivateRoom, unloadPrivateRoom, resolveMapCollision, clipCameraRay } from './map.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { PLACES, getPlaceMeta } from './places/registry.js';
import { createSwordPlaceRuntime } from './places/sword.js';
import { SWORD_RULES } from './sword.js';
import { createGoatPlaceRuntime } from './places/goat.js';
import { createToolSystem } from './tools.js';
import { createAccountAppearance } from './account-appearance.js';

const accountAppearance = createAccountAppearance({
  storage: localStorage,
  onError: (error) => console.warn('[account appearance]', error.message),
});
await accountAppearance.hydrate();


const $ = (id) => document.getElementById(id);

// ── Сцена ───────────────────────────────────────────────────────────────

const isMobilePerf = matchMedia('(pointer: coarse)').matches || /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
const canvas = $('stage');
const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: !isMobilePerf,
  powerPreference: 'high-performance',
  precision: isMobilePerf ? 'mediump' : 'highp',
});
renderer.setPixelRatio(isMobilePerf ? 1 : Math.min(devicePixelRatio, 1.35));
renderer.shadowMap.enabled = !isMobilePerf;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.12;

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x141926);
scene.fog = new THREE.FogExp2(0x2b3141, 0.0052);
{
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.08;
  pmrem.dispose();
}

const camera = new THREE.PerspectiveCamera(70, 1, 0.1, isMobilePerf ? 260 : 600);
camera.position.set(5.5, 4.2, 7.5);

let composer = null;
let bloomPass = null;

// Звёзды (как Sky.StarCount в Studio)
{
  const starGeo = new THREE.BufferGeometry();
  const starPos = new Float32Array(1500 * 3);
  for (let i = 0; i < 1500; i++) {
    const th = Math.random() * Math.PI * 2;
    const ph = Math.acos(Math.random());
    const r = 420;
    starPos[i * 3] = r * Math.sin(ph) * Math.cos(th);
    starPos[i * 3 + 1] = r * Math.cos(ph);
    starPos[i * 3 + 2] = r * Math.sin(ph) * Math.sin(th);
  }
  starGeo.setAttribute('position', new THREE.BufferAttribute(starPos, 3));
  scene.add(new THREE.Points(starGeo, new THREE.PointsMaterial({ color: 0xcbd8f0, size: 1.4, sizeAttenuation: false, fog: false })));
}

scene.add(new THREE.HemisphereLight(0x9aaec8, 0x3b3f47, 1.35));

const key = new THREE.DirectionalLight(0xaab8ce, 1.65);
key.position.set(14, 26, 12);
key.castShadow = !isMobilePerf;
key.shadow.mapSize.set(1024, 1024);
key.shadow.camera.near = 0.5;
key.shadow.camera.far = 65;
key.shadow.camera.left = -24;
key.shadow.camera.right = 24;
key.shadow.camera.top = 24;
key.shadow.camera.bottom = -24;
key.shadow.bias = -0.0012;
scene.add(key);
scene.add(key.target);

const rim = new THREE.DirectionalLight(0x7fe7ff, 1.3);
rim.position.set(-4, 3.4, -5);
if (!isMobilePerf) scene.add(rim);

const floor = new THREE.Mesh(
  new THREE.CircleGeometry(16, isMobilePerf ? 32 : 64),
  new THREE.MeshStandardMaterial({ color: 0x111830, roughness: 0.92, metalness: 0.02 }),
);
floor.rotation.x = -Math.PI / 2;
floor.receiveShadow = !isMobilePerf;
floor.visible = false;
scene.add(floor);

const grid = new THREE.GridHelper(16, 32, 0x2b3a66, 0x18213c);
grid.position.y = 0.001;
grid.visible = false;
scene.add(grid);

// ── Аватары ─────────────────────────────────────────────────────────────

const PLAYER_SCALE = 1.0;
const local = createAvatar();
local.root.scale.setScalar(PLAYER_SCALE);
scene.add(local.root);
const peers = new Map();

function makeLabel(text) {
  const el = document.createElement('canvas');
  el.width = 512;
  el.height = 96;
  const ctx = el.getContext('2d');
  ctx.fillStyle = 'rgba(7,10,20,0.72)';
  ctx.fillRect(0, 0, 512, 96);
  ctx.font = '600 44px ui-sans-serif, system-ui, sans-serif';
  ctx.fillStyle = '#eef3ff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(text).slice(0, 24), 256, 50);
  const tex = new THREE.CanvasTexture(el);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
  sprite.scale.set(1.6, 0.3, 1);
  return sprite;
}

let skinsCache = [];

function applyPeerMorph(avatar, slot, morphId) {
  if (!avatar) return;
  if (!avatar.pendingMorphs) avatar.pendingMorphs = {};
  if (!morphId) {
    delete avatar.pendingMorphs[slot];
    clearSlot(avatar.slots, slot);
    refreshBodyVisibility(avatar);
    return;
  }
  const morph = morphsById.get(morphId);
  if (!morph) {
    avatar.pendingMorphs[slot] = morphId;
    return;
  }
  delete avatar.pendingMorphs[slot];
  buildMorph(morph, { palette: avatar.palette, limbMats: avatar.limbMats, clothing: avatar.clothing })
    .then((built) => {
      mountMorph(avatar.slots, slot, built.objects, avatar);
      applyAvatarPalette(avatar, avatar.palette);
      refreshBodyVisibility(avatar);
      setAvatarAutoUv(avatar, avatar.autoUvAll);
      refreshMorphClothing(avatar);
    })
    .catch(() => { });
}

let activePlaceSlug = 'goat';
const placeRuntimes = {
  goat: createGoatPlaceRuntime($),
  sword: createSwordPlaceRuntime($),
};
let activePlaceRuntime = placeRuntimes.goat;

const toolSystem = createToolSystem({
  $,
  getLocalAvatar: () => local,
  onEquipChange: (tool) => net?.send?.({ t: 'toolEquip', toolId: tool?.id || null }),
});

function getPlaceCtx() {
  return {
    local,
    peers,
    pos,
    scene,
    playerScale: PLAYER_SCALE,
    createAvatar,
    makeLabel,
    loadAlleyMap,
    note,
    toolSystem,
    getNet: () => net,
    getMyId: () => myId,
    teleport: (position) => {
      pos.set(...position);
      velX = 0;
      velY = 0;
      velZ = 0;
      local.root.position.copy(pos);
    },
  };
}

function spawnPeer(player) {
  if (peers.has(player.id)) return peers.get(player.id);
  const avatar = createAvatar();
  avatar.playerName = player.name;
  avatar.palette = { ...(player.palette ?? {}) };
  if (player.skinId) {
    const skin = skinsCache.find((s) => s.id === player.skinId) || null;
    if (skin) applyBaseSkin(avatar, skin);
  }
  if (player.robloxSkin) {
    applyRobloxSkinData(avatar, player.robloxSkin);
  }
  if (player.emote) {
    avatar.emote = player.emote;
  }
  if (Object.keys(avatar.palette).length > 0) {
    applyAvatarPalette(avatar, avatar.palette);
  }
  const label = makeLabel(player.name);
  label.position.set(0, 5.4, 0);
  avatar.root.add(label);
  avatar.label = label;
  avatar.root.position.set(...player.position);
  avatar.root.rotation.y = player.yaw;
  avatar.root.scale.setScalar(PLAYER_SCALE);
  activePlaceRuntime.onSpawnPeer?.(avatar, player);
  scene.add(avatar.root);
  peers.set(player.id, avatar);

  // Подгружаем уже надетые на игрока морфы (из snapshot/join).
  for (const [slot, morphId] of Object.entries(player.morphs ?? {})) {
    if (!morphId) continue;
    applyPeerMorph(avatar, slot, morphId);
  }
  return avatar;
}

function removePeer(id) {
  const avatar = peers.get(id);
  if (!avatar) return;
  scene.remove(avatar.root);
  avatar.root.traverse((n) => {
    if (n.isMesh) {
      n.geometry?.dispose?.();
      n.material?.map?.dispose?.();
      n.material?.dispose?.();
    }
  });
  peers.delete(id);
}

function peerCountLabel() {
  $('peers').textContent = `${peers.size + 1} players`;
}

// ── Управление ──────────────────────────────────────────────────────────

const pressed = new Set();
const input = { forward: 0, right: 0, run: false };
const MOVE_CODES = new Set(['KeyW', 'ArrowUp', 'KeyS', 'ArrowDown', 'KeyA', 'ArrowLeft', 'KeyD', 'ArrowRight', 'ShiftLeft', 'ShiftRight', 'Space']);
function syncInput() {
  const f = (pressed.has('KeyW') || pressed.has('ArrowUp') ? 1 : 0)
    - (pressed.has('KeyS') || pressed.has('ArrowDown') ? 1 : 0);
  const r = (pressed.has('KeyD') || pressed.has('ArrowRight') ? 1 : 0)
    - (pressed.has('KeyA') || pressed.has('ArrowLeft') ? 1 : 0);
  input.forward = f;
  input.right = r;
  input.run = pressed.has('ShiftLeft') || pressed.has('ShiftRight');
  input.jump = pressed.has('Space');
}
const isTyping = (e) => /^(INPUT|TEXTAREA)$/.test(e.target?.tagName ?? '');

let morphRaised = false;
let morphWet = false;
let morphParticles = false;

function toggleMorphControl(code) {
  if (!local?.morphGroups) return;
  if (code === 'KeyQ') {
    morphRaised = !morphRaised;
    for (const grp of Object.values(local.morphGroups)) {
      grp.traverse((n) => {
        if (n.name === 'Rod') n.rotation.x = morphRaised ? 0.5 : 0;
      });
    }
  } else if (code === 'KeyR') {
    morphWet = !morphWet;
    for (const grp of Object.values(local.morphGroups)) {
      grp.traverse((n) => {
        if (n.isMesh && n.material) {
          n.material.roughness = morphWet ? 0.15 : 0.7;
          n.material.needsUpdate = true;
        }
      });
    }
  } else if (code === 'KeyC' || code === 'KeyN') {
    morphParticles = !morphParticles;
    for (const grp of Object.values(local.morphGroups)) {
      grp.traverse((n) => {
        const em = n.userData?.particleEmitter;
        if (em && !em.defaultEnabled) em.enabled = morphParticles;
      });
    }
  }
}

let shiftLock = false;
let shiftDownAt = 0;
let shiftUsedForRun = false;

function updateShiftLockUI() {
  $('btnShiftLock')?.classList.toggle('is-active', shiftLock);
  $('shiftLockReticle')?.classList.toggle('is-hidden', !(shiftLock || wheelFirstPerson));
}

function safeRequestPointerLock() {
  try {
    const p = canvas.requestPointerLock?.();
    if (p && typeof p.catch === 'function') p.catch(() => { });
  } catch { /* ignore */ }
}

function toggleShiftLock(next = !shiftLock) {
  shiftLock = Boolean(next);
  updateShiftLockUI();
  if (shiftLock) {
    safeRequestPointerLock();
  } else if (!wheelFirstPerson && orbit.pointers.size === 0 && document.pointerLockElement === canvas) {
    try { document.exitPointerLock?.(); } catch { /* ignore */ }
  }
}

$('btnShiftLock')?.addEventListener('click', () => toggleShiftLock());

addEventListener('keydown', (e) => {
  if (!isTyping(e) && (e.code === 'KeyQ' || e.code === 'KeyR' || e.code === 'KeyC' || e.code === 'KeyN')) {
    toggleMorphControl(e.code);
  }
  if ((e.code === 'Enter' || e.code === 'Slash') && !isTyping(e)) {
    setChatOpen(true);
    const ci = $('chatInput');
    if (ci) { e.preventDefault(); ci.focus(); return; }
  }
  if (e.code === 'Escape' && document.activeElement === $('chatInput')) {
    $('chatInput').blur();
    return;
  }
  if (!isTyping(e) && !e.repeat && /^Digit[1-9]$/.test(e.code)) {
    toolSystem.equipIndex(Number(e.code.slice(5)) - 1);
  }
  if (!isTyping(e) && !e.repeat && e.shiftKey && e.code === 'KeyP') {
    e.preventDefault();
    toggleSmartCamPanel();
    return;
  }
  if (!isTyping(e) && !e.repeat && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey) {
    if (triggerCamPresetByKey(e.code, e.key)) {
      e.preventDefault();
      return;
    }
  }
  if (!isTyping(e) && !e.repeat && activePlaceRuntime.onKeyDown?.(e, getPlaceCtx())) {
    e.preventDefault();
    return;
  }
  if (isTyping(e) || !MOVE_CODES.has(e.code)) return;
  e.preventDefault();
  if ((e.code === 'ShiftLeft' || e.code === 'ShiftRight') && !e.repeat) {
    shiftDownAt = performance.now();
    shiftUsedForRun = false;
  }
  pressed.add(e.code);
  syncInput();
});
addEventListener('keyup', (e) => {
  if (!MOVE_CODES.has(e.code)) return;
  if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') {
    if (!shiftUsedForRun && performance.now() - shiftDownAt < 260) {
      toggleShiftLock();
    }
  }
  pressed.delete(e.code);
  syncInput();
});
addEventListener('blur', () => {
  pressed.clear();
  syncInput();
  orbit.pointers.clear();
  orbit.pinchDist = 0;
  if (document.pointerLockElement === canvas) document.exitPointerLock?.();
  resetJoy();
});

const joy = { active: false, pointerId: null, x: 0, y: 0 };
const joyEl = $('joy');
const joyKnob = $('joyKnob');

function resetJoy() {
  joy.active = false;
  joy.pointerId = null;
  joy.x = 0;
  joy.y = 0;
  if (joyKnob) joyKnob.style.transform = '';
}

function updateJoy(e) {
  if (!joyEl) return;
  const rect = joyEl.getBoundingClientRect();
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  const maxR = rect.width * 0.36;
  let dx = e.clientX - cx;
  let dy = e.clientY - cy;
  const len = Math.hypot(dx, dy);
  if (len > maxR) {
    dx = (dx / len) * maxR;
    dy = (dy / len) * maxR;
  }
  joy.x = dx / maxR;
  joy.y = -dy / maxR; // вверх по экрану = вперёд (+1)
  if (joyKnob) joyKnob.style.transform = `translate(${dx}px, ${dy}px)`;
}

joyEl?.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  e.stopPropagation();
  joy.active = true;
  joy.pointerId = e.pointerId;
  try { joyEl.setPointerCapture(e.pointerId); } catch {}
  updateJoy(e);
});
window.addEventListener('pointermove', (e) => {
  if (!joy.active || e.pointerId !== joy.pointerId) return;
  updateJoy(e);
});
const endJoy = (e) => {
  if (!joy.active || e.pointerId !== joy.pointerId) return;
  try {
    if (joyEl?.hasPointerCapture?.(e.pointerId)) joyEl.releasePointerCapture(e.pointerId);
  } catch {}
  resetJoy();
};
window.addEventListener('pointerup', endJoy);
window.addEventListener('pointercancel', endJoy);

const orbit = { yaw: 0.55, pitch: 0.32, dist: 10.0, targetDist: 10.0, pointers: new Map(), pinchDist: 0 };
const clickTrack = { down: false, id: null, x: 0, y: 0 };
const pickRaycaster = new THREE.Raycaster();
const pickNdc = new THREE.Vector2();

canvas.addEventListener('contextmenu', (e) => e.preventDefault());
canvas.addEventListener('pointerdown', (e) => {
  if (joy.active && e.pointerId === joy.pointerId) return;
  if (activePlaceSlug === 'sword' && e.pointerType === 'mouse' && e.button === 0) {
    toolSystem.activateEquipped(getPlaceCtx());
  }
  if (e.pointerType !== 'mouse' || (e.button === 0 && activePlaceSlug !== 'sword')) {
    clickTrack.down = true;
    clickTrack.id = e.pointerId;
    clickTrack.x = e.clientX;
    clickTrack.y = e.clientY;
  }
  if (e.pointerType === 'mouse' && e.button !== 2) {
    if ((wheelFirstPerson || shiftLock) && document.pointerLockElement !== canvas) {
      safeRequestPointerLock();
    }
    return;
  }
  orbit.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  try {
    if (e.pointerType !== 'mouse' || document.pointerLockElement !== canvas) {
      try { canvas.setPointerCapture(e.pointerId); } catch {}
    }
  } catch { /* ignore */ }
  if (e.pointerType === 'mouse' && e.button === 2) {
    safeRequestPointerLock();
  }
  if (orbit.pointers.size === 2) {
    const [a, b] = [...orbit.pointers.values()];
    orbit.pinchDist = Math.hypot(a.x - b.x, a.y - b.y);
  }
});
const endDrag = (e) => {
  if (clickTrack.down && e.pointerId === clickTrack.id) {
    const moved = Math.hypot(e.clientX - clickTrack.x, e.clientY - clickTrack.y);
    clickTrack.down = false;
    clickTrack.id = null;
    if (moved < 6 && (e.pointerType !== 'mouse' || e.button === 0)) {
      handleCanvasPick(e.clientX, e.clientY);
    }
  }
  if (orbit.pointers.has(e.pointerId)) {
    orbit.pointers.delete(e.pointerId);
    orbit.pinchDist = 0;
  }
  try {
    if (canvas.hasPointerCapture?.(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
  } catch { /* ignore */ }
  if (e.pointerType === 'mouse' && !shiftLock && !wheelFirstPerson && document.pointerLockElement === canvas) {
    try { document.exitPointerLock?.(); } catch { /* ignore */ }
  }
};
window.addEventListener('pointerup', endDrag);
window.addEventListener('pointercancel', endDrag);
window.addEventListener('pointermove', (e) => {
  if (window.innerWidth > 0 && window.innerHeight > 0) {
    mouseLookNorm.x = THREE.MathUtils.clamp((e.clientX / window.innerWidth - 0.5) * 2, -1, 1);
    mouseLookNorm.y = THREE.MathUtils.clamp((e.clientY / window.innerHeight - 0.5) * 2, -1, 1);
  }
});
canvas.addEventListener('pointermove', (e) => {
  if (document.pointerLockElement === canvas) {
    orbit.yaw -= (e.movementX || 0) * 0.006;
    orbit.pitch = THREE.MathUtils.clamp(orbit.pitch + (e.movementY || 0) * 0.005, -1.39, 1.39);
    return;
  }
  const prev = orbit.pointers.get(e.pointerId);
  if (!prev) return;
  if (orbit.pointers.size === 1) {
    orbit.yaw -= (e.clientX - prev.x) * 0.006;
    orbit.pitch = THREE.MathUtils.clamp(orbit.pitch + (e.clientY - prev.y) * 0.005, -1.39, 1.39);
    prev.x = e.clientX;
    prev.y = e.clientY;
  } else if (orbit.pointers.size === 2) {
    prev.x = e.clientX;
    prev.y = e.clientY;
    const [a, b] = [...orbit.pointers.values()];
    const d = Math.hypot(a.x - b.x, a.y - b.y);
    if (orbit.pinchDist > 0) {
      orbit.targetDist = THREE.MathUtils.clamp(orbit.targetDist - (d - orbit.pinchDist) * 0.03, 0.45, 28);
      setWheelFirstPerson(orbit.targetDist <= 0.65);
    }
    orbit.pinchDist = d;
  }
});
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  orbit.targetDist = THREE.MathUtils.clamp(orbit.targetDist + Math.sign(e.deltaY) * 1.1, 0.45, 28);
  setWheelFirstPerson(orbit.targetDist <= 0.65);
}, { passive: false });

// ── Движение ────────────────────────────────────────────────────────────

let moveSpeed = 9.5;
const RUN_MULT = 1.4;
const JUMP_SPEED = 24;
const GRAVITY = 75;
const pos = new THREE.Vector3(0, 0, 0);
let velY = 0;
let localGrounded = true;
let jumpHeldTouch = false;
let yaw = 0;
let lastSent = 0;
let firstPerson = false;
let wheelFirstPerson = false; // default Roblox-style FP (zoom <= 0.65)
let camMode = 0; // 0: default, 1: head tracking, 2: custom unlocked FP
let camForwardYaw = 0;
const _headWorldPos = new THREE.Vector3();
const _headWorldQuat = new THREE.Quaternion();
const _headEuler = new THREE.Euler(0, 0, 0, 'YXZ');
const _mouseOffsetQuat = new THREE.Quaternion();
const _camQuat = new THREE.Quaternion();
const _camLookDir = new THREE.Vector3();
const _camUpDir = new THREE.Vector3();
const _defaultCamUp = new THREE.Vector3(0, 1, 0);
const mouseLookNorm = { x: 0, y: 0 };
const customFpSmooth = { yaw: 0, pitch: 0 };

function setWheelFirstPerson(on) {
  wheelFirstPerson = !!on;
  firstPerson = wheelFirstPerson || camMode === 2;
  if (!wheelFirstPerson && !shiftLock && document.pointerLockElement === canvas) {
    try { document.exitPointerLock?.(); } catch { /* ignore */ }
  }
}

function setCamMode(mode, fromButton = false) {
  camMode = ((mode % 3) + 3) % 3;
  if (camMode !== 0) wheelFirstPerson = false;
  firstPerson = wheelFirstPerson || camMode === 2;
  const btn = $('btnFP');
  if (btn) {
    btn.classList.toggle('is-on', camMode !== 0);
    btn.classList.toggle('is-headtrack', camMode === 1);
    btn.dataset.tip =
      camMode === 1 ? 'CAMERA: HEAD TRACKING' :
      camMode === 2 ? 'CAMERA: CUSTOM FP' :
      'CAMERA: DEFAULT';
  }
  if (camMode === 0) {
    if (fromButton) orbit.targetDist = 10.0;
    if (!wheelFirstPerson && !shiftLock && document.pointerLockElement === canvas) {
      try { document.exitPointerLock?.(); } catch { /* ignore */ }
    }
    if (fromButton) note('Camera: Default');
  } else if (camMode === 1) {
    if (orbit.targetDist <= 1.0) orbit.targetDist = 8.0;
    if (!shiftLock && document.pointerLockElement === canvas) {
      try { document.exitPointerLock?.(); } catch { /* ignore */ }
    }
    if (fromButton) note('Camera: Head Tracking');
  } else {
    // Custom First Person: does NOT lock mouse cursor
    camForwardYaw = yaw;
    if (document.pointerLockElement === canvas) {
      try { document.exitPointerLock?.(); } catch { /* ignore */ }
    }
    if (fromButton) note('Camera: Custom FP (unlocked)');
  }
}

const jumpBtn = $('btnJump');
let jumpPointerId = null;
jumpBtn?.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  e.stopPropagation();
  jumpHeldTouch = true;
  jumpPointerId = e.pointerId;
  jumpBtn.classList.add('is-pressed');
});
const endJump = (e) => {
  if (jumpPointerId !== null && e.pointerId !== jumpPointerId) return;
  jumpHeldTouch = false;
  jumpPointerId = null;
  jumpBtn?.classList.remove('is-pressed');
};
window.addEventListener('pointerup', endJump);
window.addEventListener('pointercancel', endJump);

function lerpAngle(a, b, t) {
  const diff = ((b - a + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
  return a + diff * t;
}

let localHorizSpeed = 0;
let velX = 0;
let velZ = 0;

function rotateTowardsAngle(cur, target, maxStep, alpha) {
  const diff = ((target - cur + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
  const step = Math.abs(diff) * alpha;
  const clamped = Math.min(Math.abs(diff), Math.min(maxStep, step));
  return cur + Math.sign(diff) * clamped;
}

function stepMovement(dt) {
  if (syncState.status === 'active' && syncState.role === 'f' || local._downed || local._dead) {
    localHorizSpeed = 0;
    velX = 0;
    velZ = 0;
    return;
  }
  const fwd = joy.active ? joy.y : input.forward;
  const rgt = joy.active ? joy.x : input.right;
  if (smartCam?.enabled && smartCam.target === 'freecam') {
    const camDir = new THREE.Vector3(0, 0, -1).applyEuler(new THREE.Euler(orbit.pitch, orbit.yaw, 0, 'YXZ')).normalize();
    const camRight = new THREE.Vector3(1, 0, 0).applyEuler(new THREE.Euler(0, orbit.yaw, 0, 'YXZ')).normalize();
    const spd = (input.run ? 24 : 10) * dt;
    smartCam.freePos.addScaledVector(camDir, fwd * spd);
    smartCam.freePos.addScaledVector(camRight, rgt * spd);
    if (pressed.has('Space')) smartCam.freePos.y += spd;
    if (pressed.has('KeyC')) smartCam.freePos.y -= spd;
    velX = 0; velZ = 0;
    return;
  }
  const mag = Math.hypot(fwd, rgt);
  let dx = 0, dz = 0, targetSpeed = 0;
  const lockYaw = wheelFirstPerson || shiftLock;
  let targetYaw = yaw;
  const moveYaw = camMode === 2 ? camForwardYaw : orbit.yaw;
  if (mag > 0.05) {
    const nf = fwd / mag;
    const nr = rgt / mag;
    const cy = Math.cos(moveYaw);
    const sy = Math.sin(moveYaw);
    dx = nf * -sy + nr * cy;
    dz = nf * -cy - nr * sy;
    const running = input.run || (joy.active && mag > 0.85);
    if (input.run) shiftUsedForRun = true;
    targetSpeed = moveSpeed * (running ? RUN_MULT : 1) * (joy.active ? Math.min(1, mag) : 1);
    targetYaw = lockYaw ? orbit.yaw : Math.atan2(-dx, -dz);
  } else if (lockYaw) {
    targetYaw = orbit.yaw;
  }

  const accel = localGrounded ? 18 : 7.5;
  const vBlend = Math.min(1, dt * accel);
  velX += (dx * targetSpeed - velX) * vBlend;
  velZ += (dz * targetSpeed - velZ) * vBlend;
  if (mag <= 0.05 && Math.hypot(velX, velZ) < 0.05) {
    velX = 0;
    velZ = 0;
  }
  localHorizSpeed = Math.hypot(velX, velZ);

  if ((input.jump || jumpHeldTouch) && localGrounded) {
    velY = JUMP_SPEED;
    localGrounded = false;
  }

  // Sub-stepping (<= 1/60s), чтобы при лагах не проскакивать сквозь стены и пол
  const steps = Math.min(6, Math.max(1, Math.ceil(dt / (1 / 60))));
  const subDt = dt / steps;
  for (let s = 0; s < steps; s++) {
    if (localHorizSpeed > 0.001) {
      if (currentPrivateRoom?.pos) {
        const [rx, , rz] = currentPrivateRoom.pos;
        pos.x = THREE.MathUtils.clamp(pos.x + velX * subDt, rx - 220, rx + 220);
        pos.z = THREE.MathUtils.clamp(pos.z + velZ * subDt, rz - 220, rz + 220);
      } else if (activePlaceSlug === 'sword') {
        pos.x += velX * subDt;
        pos.z += velZ * subDt;
      } else {
        pos.x = THREE.MathUtils.clamp(pos.x + velX * subDt, -120, 210);
        pos.z = THREE.MathUtils.clamp(pos.z + velZ * subDt, -120, 120);
      }
    }
    const lungeAge = local.swordAction ? (Date.now() - local.swordAction.startedAt) / 1000 : Infinity;
    if (activePlaceSlug === 'sword' && local._hasToolEquipped
      && local.swordAction?.mode === 'lunge' && lungeAge >= 0 && lungeAge < SWORD_RULES.lungeLiftSeconds) {
      velY = SWORD_RULES.lungeLiftSpeed;
      localGrounded = false;
    } else {
      velY -= GRAVITY * subDt;
    }
    pos.y += velY * subDt;
    const colRes = resolveMapCollision(pos, velY, 0.85 * PLAYER_SCALE, localHorizSpeed > 0.05);
    velY = colRes.velY;
    localGrounded = colRes.grounded;
  }
  local.root.position.copy(pos);
  if (lockYaw) {
    yaw = orbit.yaw;
    local.root.rotation.y = yaw;
  } else {
    const nextRot = rotateTowardsAngle(local.root.rotation.y, targetYaw, 14.0 * dt, Math.min(1, dt * 13));
    local.root.rotation.y = nextRot;
    yaw = nextRot;
  }
}

// ── Уведомления ─────────────────────────────────────────────────────────

let noticeTimer = null;
function note(text) {
  let el = document.querySelector('.notice');
  if (!el) {
    el = document.createElement('div');
    el.className = 'notice';
    document.body.appendChild(el);
  }
  el.textContent = text;
  el.hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { el.hidden = true; }, 6500);
}

let clientMeshState = null; // { name, done, total } | null
let serverMeshState = null; // { done, total } | null

function renderMeshLoad() {
  const el = $('meshLoad');
  if (!el) return;
  if (clientMeshState) {
    const { name, done, total } = clientMeshState;
    el.textContent = `loading meshes (${name}): ${done}/${total}`;
    el.hidden = false;
  } else if (serverMeshState) {
    const { done, total } = serverMeshState;
    const pct = total > 0 ? Math.round((done / total) * 100) : 0;
    el.textContent = `downloading meshes: ${done}/${total} (${pct}%)`;
    el.hidden = false;
  } else {
    el.hidden = true;
  }
}

let wasServerRefetching = false;
async function pollRefetchStatus() {
  try {
    const res = await fetch('/api/refetch-status');
    if (!res.ok) return;
    const data = await res.json();
    if (data.running && data.total > 0) {
      wasServerRefetching = true;
      serverMeshState = { done: data.done ?? 0, total: data.total };
    } else {
      if (wasServerRefetching) {
        wasServerRefetching = false;
        note(`mesh download complete: ${data.ok ?? data.done ?? 0}/${data.total ?? 0}`);
      }
      serverMeshState = null;
    }
    renderMeshLoad();
  } catch { }
}
pollRefetchStatus();
setInterval(pollRefetchStatus, 2000);

// ── Морфы ───────────────────────────────────────────────────────────────

const palette = {
  5: localStorage.getItem('morph-test:col5') || '#b9a890',
  1: localStorage.getItem('morph-test:col1') || '#ff9494',
  2: localStorage.getItem('morph-test:col2') || '#5a7b94',
};
for (const slot of [5, 1, 2]) {
  const el = $(`col${slot}`);
  if (!el) continue;
  el.value = palette[slot];
  el.addEventListener('input', () => {
    palette[slot] = el.value;
    localStorage.setItem(`morph-test:col${slot}`, el.value);
    applyAvatarPalette(local, palette);
    net?.setPalette(palette);
  });
}
applyAvatarPalette(local, palette);

let catalogue = [];
let morphsById = new Map();
const activeBySlot = new Map();
const slotVersions = new Map();
// Equipped morphs belong to the current place session, not account appearance.
localStorage.removeItem('morph-test:equippedMorphs');


const BOT_KEYS = ['bot1', 'bot2', 'bot3'];
const bots = { bot1: null, bot2: null, bot3: null };
let activeBotKey = 'bot1';
let editTarget = 'player'; // 'player' | 'bot1' | 'bot2' | 'bot3'
let botCameraKey = null; // null | 'bot1' | 'bot2' | 'bot3'
const botSyncSet = new Set();

function botLabel(key) {
  if (key === 'bot2') return 'Bot 2';
  if (key === 'bot3') return 'Bot 3';
  return 'Bot 1';
}

function isBotKey(key) {
  return key === 'bot1' || key === 'bot2' || key === 'bot3';
}

function isBotSynced(key) {
  return botSyncSet.has(key) && Boolean(bots[key]);
}

function getSyncedBots() {
  return BOT_KEYS.filter((k) => botSyncSet.has(k) && bots[k]).map((k) => bots[k]);
}

function hasSyncedBots() {
  return getSyncedBots().length > 0;
}

function makeDefaultPalette() {
  return {
    1: '#ff9494', 2: '#be6862', 3: '#ffebeb', 4: '#ffffff',
    5: '#b9a890', 6: '#000000', 7: '#000000', 8: '#000000',
  };
}

function createBotState(key) {
  const avatar = createAvatar();
  const labelText = botLabel(key);
  avatar.root.scale.setScalar(PLAYER_SCALE);
  const label = makeLabel(labelText);
  label.position.set(0, 6.2, 0);
  avatar.root.add(label);
  avatar.label = label;
  scene.add(avatar.root);
  const bot = {
    isBot: true,
    key,
    label: labelText,
    avatar,
    pos: new THREE.Vector3(pos.x - Math.sin(yaw) * 2.4, pos.y + 0.4, pos.z - Math.cos(yaw) * 2.4),
    velY: 0,
    yaw: yaw + Math.PI,
    grounded: false,
    scale: PLAYER_SCALE,
    palette: makeDefaultPalette(),
    activeBySlot: new Map(),
    slotVersions: new Map(),
    accState: { upper: false, piercing: false, lower: false },
  };
  avatar.autoUvAll = true;
  avatar.morphTextureMode = 'underlay';
  avatar.morphTexturesEnabled = true;
  avatar.root.position.copy(bot.pos);
  avatar.root.rotation.y = bot.yaw;
  applyAvatarPalette(avatar, bot.palette, { applySkinSlot: true });
  bots[key] = bot;
  updateBotUI();
  return bot;
}

function ensureBot(key = activeBotKey) {
  return bots[key] || createBotState(key);
}

function spawnOrTpBot(key = activeBotKey) {
  const existed = Boolean(bots[key]);
  const bot = ensureBot(key);
  bot.pos.set(pos.x - Math.sin(yaw) * 2.4, pos.y + 0.5, pos.z - Math.cos(yaw) * 2.4);
  bot.velY = 0;
  bot.yaw = yaw + Math.PI;
  bot.avatar.root.position.copy(bot.pos);
  bot.avatar.root.rotation.y = bot.yaw;
  if (bot.avatar.emote) {
    // Keep emote if already set, or stand idle
  }
  updateBotUI();
  note(existed ? `${bot.label} teleported to you` : `${bot.label} spawned`);
  return bot;
}

function removeBot(key = activeBotKey) {
  const bot = bots[key];
  if (!bot) return note(`${botLabel(key)} not spawned`);
  botSyncSet.delete(key);
  if (botCameraKey === key) setBotCamera(null);
  if (bot.avatar.label) {
    bot.avatar.label.material?.map?.dispose?.();
    bot.avatar.label.material?.dispose?.();
  }
  scene.remove(bot.avatar.root);
  bots[key] = null;
  if (editTarget === key) setEditTarget('player');
  updateBotUI();
  note(`${bot.label} removed`);
}

function setBotCamera(key) {
  botCameraKey = key && bots[key] ? key : null;
  if (key && !bots[key]) {
    note(`Spawn ${botLabel(key)} first`);
  }
  updateBotUI();
}

function getEditCtx() {
  if (isBotKey(editTarget)) {
    return ensureBot(editTarget);
  }
  return {
    isBot: false,
    key: 'player',
    avatar: local,
    palette,
    activeBySlot,
    slotVersions,
    accState,
  };
}

function getEditAvatar() {
  return getEditCtx().avatar;
}

function getEditPalette() {
  return getEditCtx().palette;
}

function setEditTarget(next) {
  editTarget = isBotKey(next) ? next : 'player';
  const pill = $('botEditPill');
  const lbl = $('botEditLabel');
  if (pill) pill.classList.toggle('is-hidden', editTarget === 'player');
  if (lbl) lbl.textContent = `Editing: ${botLabel(editTarget).toUpperCase()}`;
  updateBotUI();
}

function updateBotUI() {
  for (const [idx, key] of BOT_KEYS.entries()) {
    const btn = $(`btnSelectBot${idx + 1}`);
    if (btn) {
      btn.classList.toggle('is-on', activeBotKey === key);
      const syncMark = botSyncSet.has(key) ? ' 🔗' : '';
      btn.textContent = `Bot ${idx + 1} ${activeBotKey === key ? '✅' : '❌'}${bots[key] ? ' •' : ''}${syncMark}`;
    }
    $(`btnCamBot${idx + 1}`)?.classList.toggle('is-on', botCameraKey === key);
  }
  const title = $('botCharSettingsTitle');
  if (title) title.textContent = `${botLabel(activeBotKey).toUpperCase()} SETTINGS`;
  const activeOn = botSyncSet.has(activeBotKey);
  const syncedCount = getSyncedBots().length;
  const syncBtn = $('btnBotSync');
  if (syncBtn) {
    syncBtn.textContent = `${botLabel(activeBotKey)} Sync: ${activeOn ? 'ON' : 'OFF'}`;
    syncBtn.classList.toggle('is-on', activeOn);
  }
  const mainSyncBtn = $('btnBotMainSync');
  if (mainSyncBtn) {
    mainSyncBtn.textContent = `${botLabel(activeBotKey)} Sync: ${activeOn ? 'ON' : 'OFF'}`;
    mainSyncBtn.classList.toggle('is-on', activeOn);
  }
  const allSyncBtn = $('btnBotSyncAll');
  if (allSyncBtn) {
    const spawnedKeys = BOT_KEYS.filter((k) => Boolean(bots[k]));
    const allOn = spawnedKeys.length > 0 && spawnedKeys.every((k) => botSyncSet.has(k));
    allSyncBtn.textContent = `Sync All Bots: ${allOn ? `ON (${syncedCount})` : (syncedCount > 0 ? `${syncedCount} ON` : 'OFF')}`;
    allSyncBtn.classList.toggle('is-on', allOn);
  }
  updateSyncUI();
}

function applyBotSyncEmotes(animId, speed = local.emote?.speed || 1) {
  const synced = getSyncedBots();
  if (!synced.length) return;
  if (!animId) {
    for (const b of synced) {
      b.avatar.emote = null;
      b.avatar.emoteState = null;
      b.avatar.sync = null;
    }
    return;
  }
  const plan = buildSyncedRoles(animId, synced.length + 1);
  synced.forEach((b, i) => {
    const roleInfo = plan.roles[i + 1] || plan.roles[plan.roles.length - 1];
    b.avatar.emote = { id: roleInfo.animId, speed };
    b.avatar.emoteState = null;
    b.avatar.sync = { role: roleInfo.role, isMulti: plan.isMulti };
  });
}

function toggleBotSync(next = !botSyncSet.has(activeBotKey), key = activeBotKey) {
  if (isBotKey(key)) activeBotKey = key;
  if (next) {
    const bot = ensureBot(activeBotKey);
    botSyncSet.add(activeBotKey);
    if (local.emote?.id) {
      applyBotSyncEmotes(local.emote.id, local.emote.speed || 1);
      local.emoteState = null;
    }
    note(`Sync with ${bot.label} enabled (${getSyncedBots().length} bot${getSyncedBots().length > 1 ? 's' : ''})`);
  } else {
    botSyncSet.delete(activeBotKey);
    if (bots[activeBotKey]) bots[activeBotKey].avatar.sync = null;
    if (local.emote?.id && hasSyncedBots()) {
      applyBotSyncEmotes(local.emote.id, local.emote.speed || 1);
    }
    note(`${botLabel(activeBotKey)} Sync disabled`);
  }
  updateBotUI();
}

function toggleSyncAllBots() {
  const spawnedKeys = BOT_KEYS.filter((k) => Boolean(bots[k]));
  const targets = spawnedKeys.length > 0 ? spawnedKeys : BOT_KEYS;
  const allOn = spawnedKeys.length > 0 && spawnedKeys.every((k) => botSyncSet.has(k));
  if (allOn) {
    for (const k of BOT_KEYS) {
      botSyncSet.delete(k);
      if (bots[k]) bots[k].avatar.sync = null;
    }
    note('All Bots Sync disabled');
  } else {
    for (const k of targets) {
      ensureBot(k);
      botSyncSet.add(k);
    }
    if (local.emote?.id) {
      applyBotSyncEmotes(local.emote.id, local.emote.speed || 1);
      local.emoteState = null;
    }
    note(`Synced ${targets.length} bots — choose a 3+ or M/W animation`);
  }
  updateBotUI();
}

async function applyLocal(slot, morphId) {
  const ctx = getEditCtx();
  const targetAv = ctx.avatar;
  const targetPal = ctx.palette;
  const targetSlots = ctx.activeBySlot;
  const targetVers = ctx.slotVersions;
  const version = (targetVers.get(slot) ?? 0) + 1;
  targetVers.set(slot, version);

  if (morphId === null) {
    clearSlot(targetAv.slots, slot);
    targetSlots.delete(slot);
    refreshBodyVisibility(targetAv);
    renderPanel();
    return;
  }

  const morph = morphsById.get(morphId);
  if (!morph) return;

  if (morph.kind === 'tombstone') {
    clearSlot(targetAv.slots, slot);
    targetSlots.set(slot, morphId);
    refreshBodyVisibility(targetAv);
    renderPanel();
    return;
  }

  renderPanel(morphId, true);
  clientMeshState = { name: morph.name, done: 0, total: (morph.sections ?? []).reduce((n, s) => n + s.parts.length, 0) };
  renderMeshLoad();
  const built = await buildMorph(morph, {
    palette: targetPal,
    limbMats: targetAv.limbMats,
    clothing: targetAv.clothing,
    onProgress: (done, total) => {
      if (targetVers.get(slot) !== version) return;
      clientMeshState = { name: morph.name, done, total };
      renderMeshLoad();
    },
  }).catch((err) => {
    note(`morph failed to build: ${err.message}`);
    return { objects: [], missing: [], placeholders: 0, failed: true };
  });

  // гонки: пришёл запрос новее — этот выбрасываем
  if (targetVers.get(slot) !== version) {
    return;
  }
  clientMeshState = null;
  renderMeshLoad();
  if (built.failed) {
    renderPanel();
    return;
  }
  if (built.missing.length > 0) {
    // Считаем только реально недоступные меши (примитивы — норма).
    const allParts = (morph.sections ?? []).flatMap((s) => s.parts);
    const unavailable = allParts.filter((p) => p.meshId && built.missingIds.includes(p.meshId)).length;
    const real = allParts.filter((p) => p.meshId).length;

    if (unavailable > 0) {
      // Показываем ПРИЧИНУ по каждому meshId — без неё диагностика слепая.
      const detail = built.missingIds
        .map((id) => `${id}: ${built.reasons?.[id] ?? 'unknown'}`)
        .join('\n');
      note(
        `«${morph.name}»: ${unavailable} of ${real} meshes unavailable — using boxes.\n${detail}`,
      );
      console.warn(`[morph] ${morph.name}`, built.missingIds, built.reasons);
    }
  } else if (built.objects.length > 0) {
    const total = (morph.sections ?? []).reduce((n, s) => n + s.parts.length, 0);
    note(`«${morph.name}»: ${total} parts, ${morph.sections.length} sections`);
  }
  mountMorph(targetAv.slots, slot, built.objects, targetAv, morph);
  targetSlots.set(slot, morphId);
  refreshBodyVisibility(targetAv);
  if (!ctx.isBot) setAvatarAutoUv(targetAv, targetAv.autoUvAll);
  refreshMorphClothing(targetAv);
  if (!ctx.isBot) renderUvParts();
  renderPanel();
}

// ── Панель (Goat MORPH SETUP + SELECTION) ───────────────────────────────

const SLOT_META = {
  chest: { label: 'Orb', color: '#ff00f3' },
  butt: { label: 'Bottom', color: '#55ff21' },
  pussy: { label: 'Happy Hole', color: '#8c00ff' },
  dick: { label: 'Happy key', color: '#009dff' },
  belly: { label: 'Stomach', color: '#ff7e15' },
  body: { label: 'Body Type', color: '#ffff00' },
  acc1: { label: 'Clothes', color: '#ff0000' },
  acc2: { label: 'Face Stuff', color: '#ff0c75' },
  acc3: { label: 'Accessories 3', color: '#7fe7ff' },
  flag: { label: 'Flags', color: '#a8b0be' },
};
const SLOT_ORDER = ['chest', 'butt', 'pussy', 'dick', 'belly', 'body', 'acc1', 'acc2', 'acc3', 'flag'];

let openSlot = null;

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
  if (!m) return [0, 0, 0];
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

const FAV_MORPHS_KEY = 'morph-test:favMorphs';
const FAV_ANIMS_KEY = 'morph-test:favAnims';
const BOT_PRESETS_KEY = 'morph-test:botPresets';

function loadSetStorage(k) {
  try {
    const arr = JSON.parse(localStorage.getItem(k) || '[]');
    return new Set(Array.isArray(arr) ? arr.map(String) : []);
  } catch { return new Set(); }
}
function saveSetStorage(k, set) {
  try { localStorage.setItem(k, JSON.stringify([...set])); } catch {}
}

const favMorphs = loadSetStorage(FAV_MORPHS_KEY);
const favAnims = loadSetStorage(FAV_ANIMS_KEY);
let selFavOnly = false;

function renderSelection(busyMorphId = null, busy = false) {
  const selPanel = $('selectionPanel');
  const selList = $('selList');
  if (!selPanel || !selList) return;
  if (!openSlot) {
    selPanel.classList.add('is-hidden');
    if (isCompact() && !$('btnMenu')?.classList.contains('is-active')) {
      $('panel')?.classList.add('is-hidden');
    }
    return;
  }
  selPanel.classList.remove('is-hidden');
  const meta = SLOT_META[openSlot] ?? { label: openSlot, color: '#000000' };
  const [cr, cg, cb] = hexToRgb(meta.color);
  selPanel.style.background = `rgba(${cr}, ${cg}, ${cb}, 0.65)`;
  const selHead = $('selHead');
  if (selHead) selHead.style.background = `rgba(${cr}, ${cg}, ${cb}, 0.75)`;
  const titleEl = $('selTitle');
  if (titleEl) {
    titleEl.textContent = 'SELECTION';
    titleEl.style.color = '#fff';
  }
  const favBtn = $('btnSelFavOnly');
  if (favBtn) {
    favBtn.textContent = selFavOnly ? '★' : '☆';
    favBtn.classList.toggle('is-on', selFavOnly);
  }

  const q = ($('searchInput')?.value ?? '').trim().toLowerCase();
  const list = catalogue
    .filter((m) => m.slot === openSlot && (!q || m.name.toLowerCase().includes(q)) && (!selFavOnly || favMorphs.has(m.id)))
    .sort((a, b) => {
      const af = favMorphs.has(a.id) ? 0 : 1;
      const bf = favMorphs.has(b.id) ? 0 : 1;
      if (af !== bf) return af - bf;
      return a.name.localeCompare(b.name, 'ru', { sensitivity: 'base' });
    });

  const active = getEditCtx().activeBySlot.get(openSlot) ?? null;
  const noneCls = active === null ? 'sel-item is-on' : 'sel-item';
  const itemsHtml = [
    `<button class="${noneCls}" type="button" data-slot="${escapeHtml(openSlot)}" data-morph=""><span>None</span></button>`,
    ...list.map((m) => {
      const cls = ['sel-item'];
      if (m.id === active) cls.push('is-on');
      if (busy && m.id === busyMorphId) cls.push('is-busy');
      const tag = m.kind === 'tombstone' ? ' ⌫' : '';
      const isFav = favMorphs.has(m.id);
      return `<button class="${cls.join(' ')}" type="button" data-slot="${escapeHtml(openSlot)}" data-morph="${escapeHtml(m.id)}"><span>${escapeHtml(m.name)}${tag}</span><span class="fav-star${isFav ? ' is-fav' : ''}" data-fav-morph="${escapeHtml(m.id)}">${isFav ? '★' : '☆'}</span></button>`;
    }),
  ];
  selList.innerHTML = itemsHtml.join('');
}

$('btnSelFavOnly')?.addEventListener('click', () => {
  selFavOnly = !selFavOnly;
  renderSelection();
});

function renderPanel(busyMorphId = null, busy = false) {
  const html = [];
  for (const slot of SLOT_ORDER) {
    const hasAny = catalogue.some((m) => m.slot === slot);
    if (!hasAny) continue;
    const meta = SLOT_META[slot] ?? { label: slot, color: '#fff' };
    const activeId = getEditCtx().activeBySlot.get(slot);
    const activeMorph = activeId ? morphsById.get(activeId) : null;
    const mountedNames = getMountedMorphNames(getEditCtx().avatar.slots.get(slot));
    const btnText = mountedNames.length ? mountedNames.join(' + ') : (activeMorph ? activeMorph.name : 'None');
    const cls = ['goat-cat__btn'];
    if (activeMorph) cls.push('is-active');
    if (openSlot === slot) cls.push('is-open');
    html.push(
      `<div class="goat-cat">` +
      `<span class="goat-cat__label" style="color:${meta.color}">${escapeHtml(meta.label)}</span>` +
      `<button class="${cls.join(' ')}" type="button" data-open-slot="${escapeHtml(slot)}" title="${escapeHtml(btnText)}">${escapeHtml(btnText)}</button>` +
      `</div>`,
    );
  }
  $('slots').innerHTML = html.join('') || '<p style="color:var(--tx3)">catalogue is empty</p>';
  renderSelection(busyMorphId, busy);
}

$('searchInput')?.addEventListener('input', () => renderSelection());

$('slots').addEventListener('click', (event) => {
  const btn = event.target.closest('[data-open-slot]');
  if (!btn) return;
  const slot = btn.dataset.openSlot;
  openSlot = (openSlot === slot && !isCompact()) ? null : slot;
  if ($('searchInput')) $('searchInput').value = '';
  if (isCompact() && openSlot) $('panel')?.classList.add('is-hidden');
  renderPanel();
  if (!isCompact() && openSlot) $('searchInput')?.focus();
});

$('selList')?.addEventListener('click', (event) => {
  const star = event.target.closest('[data-fav-morph]');
  if (star) {
    event.stopPropagation();
    const fid = star.dataset.favMorph;
    if (favMorphs.has(fid)) favMorphs.delete(fid);
    else favMorphs.add(fid);
    saveSetStorage(FAV_MORPHS_KEY, favMorphs);
    renderSelection();
    return;
  }
  const button = event.target.closest('.sel-item');
  if (!button) return;
  const slot = button.dataset.slot;
  const morphId = button.dataset.morph || null;
  const ctx = getEditCtx();
  const next = morphId === null ? null : (ctx.activeBySlot.get(slot) === morphId ? null : morphId);
  if (!ctx.isBot) net?.setMorph(slot, next);
  applyLocal(slot, next);
});

$('selBack')?.addEventListener('click', () => {
  openSlot = null;
  $('selectionPanel')?.classList.add('is-hidden');
  $('panel')?.classList.remove('is-hidden');
  renderPanel();
});

$('selClose')?.addEventListener('click', () => {
  openSlot = null;
  $('selectionPanel')?.classList.add('is-hidden');
  if (isCompact()) $('btnMenu')?.classList.remove('is-active');
  renderPanel();
});

const ALL_RIGHT_WINS = ['winMorph', 'winAccessories', 'winWalkSpeed', 'winPlayer', 'winColoring', 'winAnim', 'winBot', 'winBotCharSettings', 'winBotCamera', 'panel', 'presetFrame', 'winCatalogAcc'];

function closeAllRightWins() {
  for (const id of ALL_RIGHT_WINS) $(id)?.classList.add('is-hidden');
  openSlot = null;
  $('selectionPanel')?.classList.add('is-hidden');
  $('btnMenu')?.classList.remove('is-active');
}

function openRightWin(winId) {
  closeAllRightWins();
  $(winId)?.classList.remove('is-hidden');
  if (winId === 'panel') $('btnMenu')?.classList.add('is-active');
  if (isCompact()) { setChatOpen(false); setCoreOpen(false); }
}

$('radialToggle')?.addEventListener('click', () => {
  const r = $('radialMenu');
  if (!r) return;
  const collapsed = r.classList.toggle('is-collapsed');
  $('radialToggle').textContent = collapsed ? '›' : '‹';
});

$('radialMenu')?.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-panel]');
  if (!btn) return;
  const map = {
    morph: 'winMorph',
    anim: 'winAnim',
    walkspeed: 'winWalkSpeed',
    player: 'winPlayer',
    bot: 'winBot',
  };
  const target = map[btn.dataset.panel];
  if (!target) return;
  const wasOpen = !$(target)?.classList.contains('is-hidden');
  if (wasOpen) closeAllRightWins();
  else {
    if (btn.dataset.panel !== 'bot') setEditTarget('player');
    openRightWin(target);
    if (btn.dataset.panel === 'bot') updateBotUI();
  }
  if (isCompact()) {
    $('radialMenu')?.classList.add('is-collapsed');
    if ($('radialToggle')) $('radialToggle').textContent = '›';
  }
});

$('btnFP')?.addEventListener('click', () => {
  setCamMode((camMode + 1) % 3, true);
});

$('btnRespawn')?.addEventListener('click', () => {
  if (currentPrivateRoom?.pos) {
    const [rx, ry, rz] = currentPrivateRoom.pos;
    pos.set(rx, ry + 2.0, rz);
  } else {
    unloadPrivateRoom(scene);
    pos.set(0, 0.5, 0);
  }
  velX = 0;
  velY = 0;
  velZ = 0;
  $('clearAll')?.click();
});

$('btnCloseSetup')?.addEventListener('click', closeAllRightWins);
$('btnGoSetup')?.addEventListener('click', () => openRightWin('panel'));
$('btnGoAcc')?.addEventListener('click', () => openRightWin('winAccessories'));
$('btnGoColors')?.addEventListener('click', () => {
  openRightWin('winColoring');
  renderColoring();
});
$('btnResetMorph2')?.addEventListener('click', () => $('clearAll')?.click());

$('sizeInput')?.addEventListener('change', () => {
  const v = parseFloat($('sizeInput').value);
  if (!Number.isFinite(v)) return;
  const s = THREE.MathUtils.clamp(v, 0.3, 3.0);
  const ctx = getEditCtx();
  ctx.avatar.root.scale.setScalar(s);
  if (ctx.isBot) ctx.scale = s;
});

$('walkSpeedList')?.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-speed]');
  if (!btn) return;
  moveSpeed = parseFloat(btn.dataset.speed) || 5.5;
  for (const b of $('walkSpeedList').querySelectorAll('[data-speed]')) {
    b.classList.toggle('is-on', b === btn);
  }
});

const accState = { upper: true, piercing: true, lower: true };
function toggleMorphPart(matchName, visible) {
  for (const group of getEditAvatar().slots.values()) {
    group.traverse((n) => {
      if (n.isMesh && n.name && n.name.toLowerCase().includes(matchName)) {
        n.visible = visible;
      }
    });
  }
}
$('accUpperRings')?.addEventListener('click', () => {
  const st = getEditCtx().accState;
  st.upper = !st.upper;
  toggleMorphPart('ring', st.upper);
  $('accUpperRings').classList.toggle('is-on', !st.upper);
});
$('accPiercings')?.addEventListener('click', () => {
  const st = getEditCtx().accState;
  st.piercing = !st.piercing;
  toggleMorphPart('piercing', st.piercing);
  $('accPiercings').classList.toggle('is-on', !st.piercing);
});
$('accLowerRing')?.addEventListener('click', () => {
  const st = getEditCtx().accState;
  st.lower = !st.lower;
  toggleMorphPart('ring', st.lower);
  $('accLowerRing').classList.toggle('is-on', !st.lower);
});

const savedBaseBody = localStorage.getItem('morph-test:baseBody');
if (savedBaseBody === 'female') setBaseTorsoStyle(local, 'female');

$('btnPresetMale')?.addEventListener('click', async () => {
  const ctx = getEditCtx();
  if (!ctx.isBot) localStorage.setItem('morph-test:baseBody', 'male');
  await applySkinR6BodyMeshes(ctx.avatar, null);
  await setBaseTorsoStyle(ctx.avatar, 'male');
  refreshMorphClothing(ctx.avatar);
  if (!ctx.isBot) net?.setMorph('body', null);
  applyLocal('body', null);
  if (!ctx.isBot) syncLocalRobloxSkin();
});
function applyLimbSkinTexture(mat, texId, rgb) {
  const skinCol = new THREE.Color().setRGB(rgb[0] / 255, rgb[1] / 255, rgb[2] / 255, THREE.SRGBColorSpace);
  mat.userData.skinColor = skinCol;
  if (!texId) {
    mat.color.copy(skinCol);
    mat.map = null;
    mat.needsUpdate = true;
    return;
  }
  mat.map = loadRobloxTexture(texId, { flipY: false });
  mat.color.setRGB(1, 1, 1);
  mat.needsUpdate = true;
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => {
    const w = img.naturalWidth || 512;
    const h = img.naturalHeight || 512;
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d');
    ctx.fillStyle = `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`;
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.flipY = false;
    mat.map = tex;
    mat.color.setRGB(1, 1, 1);
    mat.needsUpdate = true;
  };
  img.src = `/api/texture/${encodeURIComponent(texId)}`;
}

function rgbToHex([r, g, b]) {
  const h = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `#${h(r)}${h(g)}${h(b)}`;
}

function computeFlesh1Hex([r, g, b]) {
  if (r >= 235 && g >= 235 && b >= 235) return '#000000';
  if (r <= 50 && g <= 50 && b <= 50) return '#ffffff';
  if (r > g && g >= b && r >= 175 && (r - b) >= 20 && (r - b) <= 130 && g >= 115) {
    return '#ff9494';
  }
  return rgbToHex([r * 0.7, g * 0.7, b * 0.7]);
}

async function applyRobloxSkinData(avatar, skin) {
  if (!avatar || !skin) return;
  const bc = skin.bodyColors || {};
  const limbMap = {
    Head: bc.Head || bc.head,
    Torso: bc.Torso || bc.torso,
    LeftArm: bc.LeftArm || bc.leftArm,
    RightArm: bc.RightArm || bc.rightArm,
    LeftLeg: bc.LeftLeg || bc.leftLeg,
    RightLeg: bc.RightLeg || bc.rightLeg,
  };
  if (avatar.limbMats) {
    for (const [k, rgb] of Object.entries(limbMap)) {
      const mat = avatar.limbMats[k];
      if (!mat || !rgb) continue;
      if ((k === 'Torso' || k === 'LeftArm' || k === 'RightArm') && skin.shirtId) {
        applyLimbSkinTexture(mat, skin.shirtId, rgb);
      } else if ((k === 'LeftLeg' || k === 'RightLeg') && skin.pantsId) {
        applyLimbSkinTexture(mat, skin.pantsId, rgb);
      } else {
        applyLimbSkinTexture(mat, null, rgb);
      }
    }
  }
  updateAvatarFace(avatar, skin.faceId);
  avatar.clothing = {
    shirtId: skin.shirtId || null,
    pantsId: skin.pantsId || null,
    tshirtId: skin.tshirtId || null,
  };
  clearSkinAccessories(avatar);
  await Promise.all((skin.accessories || []).map((acc) => addSkinAccessory(avatar, acc)));
  if (skin.r6BodyMeshes && Object.keys(skin.r6BodyMeshes).length > 0) {
    await applySkinR6BodyMeshes(avatar, skin.r6BodyMeshes);
  } else {
    await applySkinR6BodyMeshes(avatar, null);
    if (skin.baseTorsoStyle) await setBaseTorsoStyle(avatar, skin.baseTorsoStyle);
  }
  refreshMorphSkinColors(avatar);
  if (skin.uvPartPrefs && typeof skin.uvPartPrefs === 'object') {
    if (avatar === local) {
      if (Object.keys(skin.uvPartPrefs).length > 0) {
        Object.assign(uvPartPrefs, skin.uvPartPrefs);
      }
      avatar.uvPartPrefs = uvPartPrefs;
    } else {
      avatar.uvPartPrefs = { ...skin.uvPartPrefs };
    }
  }
  setAvatarMorphTextureMode(avatar, skin.morphTextureMode || (skin.morphTexturesEnabled === false ? 'off' : (avatar.morphTextureMode || 'underlay')));
  setAvatarAutoUv(avatar, skin.autoUvAll ?? avatar.autoUvAll ?? true);
  if (avatar === local) {
    autoUvAll = Boolean(avatar.autoUvAll);
    syncAutoUvBtn();
  }
  refreshMorphClothing(avatar);
}

function collectLocalRobloxSkin() {
  const bodyColors = {};
  const rgbOut = { r: 0, g: 0, b: 0 };
  if (local?.limbMats) {
    for (const k of ['Head', 'Torso', 'LeftArm', 'RightArm', 'LeftLeg', 'RightLeg']) {
      const mat = local.limbMats[k];
      const col = mat?.userData?.skinColor ?? mat?.color;
      if (!col) continue;
      col.getRGB(rgbOut, THREE.SRGBColorSpace);
      bodyColors[k] = [
        Math.round(rgbOut.r * 255),
        Math.round(rgbOut.g * 255),
        Math.round(rgbOut.b * 255),
      ];
    }
  }
  return {
    bodyColors,
    r6BodyMeshes: local.r6BodyMeshes || {},
    shirtId: local.clothing?.shirtId || null,
    pantsId: local.clothing?.pantsId || null,
    tshirtId: local.clothing?.tshirtId || null,
    faceId: local.faceId || null,
    baseTorsoStyle: local.baseTorsoStyle || 'male',
    autoUvAll: Boolean(local.autoUvAll),
    morphTextureMode: local.morphTextureMode || (local.morphTexturesEnabled === false ? 'off' : 'overlay'),
    morphTexturesEnabled: local.morphTexturesEnabled !== false,
    uvPartPrefs: { ...(local.uvPartPrefs || {}) },
    accessories: (local.skinAccessories || []).map((w) => w.userData?.acc).filter(Boolean),
  };
}

function syncLocalRobloxSkin() {
  const skin = collectLocalRobloxSkin();
  try {
    localStorage.setItem('morph-test:robloxSkin', JSON.stringify(skin));
  } catch { /* ignore quota */ }
  net?.setRobloxSkin?.(skin);
}

async function loadRobloxSkinByNick(nick) {
  const clean = String(nick || '').trim();
  if (!clean) return;
  note(`Loading skin: ${clean}...`);
  try {
    const res = await fetch(`/api/roblox-skin/${encodeURIComponent(clean)}`);
    const data = await res.json();
    if (!res.ok || !data.ok) {
      note(`Skin not found: ${data.error || res.status}`);
      return;
    }
    await applyRobloxSkinData(local, data);
    renderCatalogAcc();
    const bc = data.bodyColors;
    if (bc.torso) {
      palette[5] = rgbToHex(bc.torso);
      palette[1] = computeFlesh1Hex(bc.torso);
      localStorage.setItem('morph-test:col5', palette[5]);
      localStorage.setItem('morph-test:col1', palette[1]);
      for (const slot of local.slots.values()) {
        for (const section of slot.sections ?? []) {
          section.traverse((node) => {
            if (node.isMesh && node.material?.color && node.userData?.colorSlot === 1) {
              node.material.color.set(palette[1]);
            }
          });
        }
      }
      net?.setPalette(palette);
      renderColoring();
    }
    syncLocalRobloxSkin();
    try { localStorage.setItem('morph-test:rblxNick', data.name); } catch { }
    if ($('nameInput')) {
      $('nameInput').value = data.name;
      $('nameInput').dispatchEvent(new Event('change'));
    }
    note(`Loaded R6 skin: ${data.name}`);
  } catch (err) {
    note(`Failed to load skin: ${err.message}`);
  }
}

let autoUvAll = localStorage.getItem('morph-test:autoUvAll') !== '0';
let uvPartPrefs = {};
try {
  uvPartPrefs = JSON.parse(localStorage.getItem('morph-test:uvPartPrefs') || '{}') || {};
} catch { uvPartPrefs = {}; }
local.morphTextureMode = localStorage.getItem('morph-test:morphTextureMode') || (localStorage.getItem('morph-test:morphTextures') === '0' ? 'off' : 'underlay');
local.morphTexturesEnabled = local.morphTextureMode !== 'off';
local.autoUvAll = autoUvAll;
local.uvPartPrefs = uvPartPrefs;

function syncAutoUvBtn() {
  const b = $('btnAutoUvAll');
  if (!b) return;
  b.textContent = `AUTO UV (ALL MORPHS): ${autoUvAll ? 'ON' : 'OFF'}`;
  b.classList.toggle('is-active', autoUvAll);
  syncMorphTexturesBtn();
}

function syncMorphTexturesBtn() {
  const button = $('btnMorphTextures');
  if (!button) return;
  const mode = local.morphTextureMode || 'underlay';
  button.textContent = `UV MORPH TEXTURES: ${mode.toUpperCase()}`;
  button.classList.toggle('is-active', mode !== 'off');
  button.classList.toggle('is-hidden', !local.autoUvAll);
  button.setAttribute('aria-pressed', String(mode !== 'off'));
}

syncMorphTexturesBtn();
$('btnMorphTextures')?.addEventListener('click', () => {
  const modes = ['underlay', 'overlay', 'off'];
  const current = local.morphTextureMode || 'underlay';
  const mode = modes[(modes.indexOf(current) + 1) % modes.length];
  local.morphTextureMode = mode;
  local.morphTexturesEnabled = mode !== 'off';
  setAvatarMorphTextureMode(local, mode);
  localStorage.setItem('morph-test:morphTextureMode', mode);
  syncMorphTexturesBtn();
  syncLocalRobloxSkin();
});

const UV_MODES = ['auto', 'shirt', 'pants', 'both', 'off'];
const UV_MODE_LABELS = { auto: 'AUTO', shirt: 'SHIRT', pants: 'PANTS', both: 'BOTH', off: 'OFF' };

function renderUvParts() {
  const box = $('uvPartsPanel');
  if (!box || box.classList.contains('is-hidden')) return;
  const parts = listAvatarSkinParts(local);
  if (parts.length === 0) {
    box.innerHTML = '<div style="font-size:11px;opacity:.7;padding:4px;">No equipped parts</div>';
    return;
  }
  box.innerHTML = parts.map((p) => {
    const mode = uvPartPrefs[p.key] || (p.defaultOn ? 'auto' : 'off');
    return `<div style="display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:11px;">` +
      `<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escapeHtml(p.key)}">${escapeHtml(p.secName)} · ${escapeHtml(p.partName)}</span>` +
      `<button class="goat-btn" type="button" data-uv-part="${escapeHtml(p.key)}" style="width:auto;padding:2px 8px;font-size:10px;min-height:22px;">${UV_MODE_LABELS[mode] || 'OFF'}</button>` +
      `</div>`;
  }).join('');
}

$('btnUvParts')?.addEventListener('click', () => {
  const box = $('uvPartsPanel');
  if (!box) return;
  const hide = !box.classList.contains('is-hidden');
  box.classList.toggle('is-hidden', hide);
  box.style.display = hide ? 'none' : 'flex';
  renderUvParts();
});

$('uvPartsPanel')?.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-uv-part]');
  if (!btn) return;
  const key = btn.dataset.uvPart;
  const parts = listAvatarSkinParts(local);
  const info = parts.find((p) => p.key === key);
  const cur = uvPartPrefs[key] || (info?.defaultOn ? 'auto' : 'off');
  const next = cur === 'off' ? 'auto' : UV_MODES[(UV_MODES.indexOf(cur) + 1) % UV_MODES.length];
  if (next === 'off' && !info?.defaultOn) delete uvPartPrefs[key];
  else uvPartPrefs[key] = next;
  local.uvPartPrefs = uvPartPrefs;
  localStorage.setItem('morph-test:uvPartPrefs', JSON.stringify(uvPartPrefs));
  setAvatarAutoUv(local, autoUvAll);
  refreshMorphClothing(local);
  renderUvParts();
  syncLocalRobloxSkin();
});

syncAutoUvBtn();
syncMorphTexturesBtn();
$('btnAutoUvAll')?.addEventListener('click', () => {
  autoUvAll = !autoUvAll;
  localStorage.setItem('morph-test:autoUvAll', autoUvAll ? '1' : '0');
  setAvatarAutoUv(local, autoUvAll);
  syncAutoUvBtn();
  renderUvParts();
  syncLocalRobloxSkin();
});

$('btnLoadRblxSkin')?.addEventListener('click', () => loadRobloxSkinByNick($('rblxSkinInput')?.value));
$('rblxSkinInput')?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') loadRobloxSkinByNick($('rblxSkinInput')?.value);
});

$('btnPresetFemale')?.addEventListener('click', async () => {
  const ctx = getEditCtx();
  if (!ctx.isBot) localStorage.setItem('morph-test:baseBody', 'female');
  await applySkinR6BodyMeshes(ctx.avatar, null);
  await setBaseTorsoStyle(ctx.avatar, 'female');
  refreshMorphClothing(ctx.avatar);
  if (!ctx.isBot) net?.setMorph('body', null);
  applyLocal('body', null);
  if (!ctx.isBot) syncLocalRobloxSkin();
});
const BUILTIN_PRESET_LABELS = {
  'female-giggle': 'Female Giggle',
  'uv-female': 'UV Female',
  'giggle-test': 'Giggle (Orb Test)',
};

const CUSTOM_PRESETS = {
  'female-giggle': {
    chest: "Dill's Boobs >:p",
    butt: 'Jiggle Booty (Small)',
    pussy: 'Pussy2 Close',
    body: 'Body CE V1',
  },
  'uv-female': {
    chest: 'Tz phys uv',
    butt: 'Tz phys uv',
    pussy: '(Goat)Closed uv',
    body: 'Body CE V1',
  },
  'giggle-test': {
    chest: 'Boobs Jiggle (Medium)',
    butt: 'Jiggle Booty',
    body: 'Body B+',
  },
};

function loadLocalPresets() {
  try {
    const arr = JSON.parse(localStorage.getItem('morph-test:localPresets') || '[]');
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}
function saveLocalPresets(list) {
  localStorage.setItem('morph-test:localPresets', JSON.stringify(list));
}

let publicPresets = [];
async function fetchPublicPresets() {
  try {
    const res = await fetch('/api/presets');
    if (res.ok) {
      const data = await res.json();
      publicPresets = Array.isArray(data.presets) ? data.presets : [];
      renderPresetList();
    }
  } catch { /* ignore */ }
}

function getCurrentEquippedSlotNames() {
  const ctx = getEditCtx();
  const out = {};
  for (const [slot, morphId] of (ctx.activeBySlot || new Map()).entries()) {
    const m = morphsById.get(morphId);
    const names = getMountedMorphNames(ctx.avatar.slots.get(slot));
    if (names.length) out[slot] = names.length === 1 ? names[0] : names;
    else if (m?.name) out[slot] = m.name;
  }
  return out;
}

function ensurePresetSaveUi() {
  const pf = $('presetFrame');
  const listEl = $('presetList');
  if (!pf || !listEl || $('presetNameInput')) return;
  const bar = document.createElement('div');
  bar.className = 'goat-stack';
  bar.innerHTML = `<input class="goat-input" id="presetNameInput" type="text" maxlength="40" placeholder="Preset name..." spellcheck="false" />
    <div style="display:flex;gap:6px">
      <button class="goat-btn" id="btnPresetSaveLocal" type="button" style="flex:1">Save Local</button>
      <button class="goat-btn" id="btnPresetPublish" type="button" style="flex:1">Publish</button>
    </div>`;
  pf.insertBefore(bar, listEl);
}

function renderPresetList() {
  ensurePresetSaveUi();
  const listEl = $('presetList');
  if (!listEl) return;
  const parts = [];
  parts.push('<div class="preset-sec-lbl">Built-in</div>');
  for (const [key, label] of Object.entries(BUILTIN_PRESET_LABELS)) {
    parts.push(`<button class="goat-btn goat-btn--preset" type="button" data-preset="${escapeHtml(key)}">${escapeHtml(label)}</button>`);
  }
  const locals = loadLocalPresets();
  if (locals.length) {
    parts.push('<div class="preset-sec-lbl">My Saved (Local)</div>');
    for (const p of locals) {
      parts.push(`<div class="preset-row"><button class="goat-btn goat-btn--preset" type="button" data-local-preset="${escapeHtml(p.id)}">${escapeHtml(p.name)}</button><button class="preset-del" type="button" data-del-local="${escapeHtml(p.id)}" title="Delete">×</button></div>`);
    }
  }
  if (publicPresets.length) {
    parts.push('<div class="preset-sec-lbl">Public (Players)</div>');
    for (const p of publicPresets) {
      parts.push(`<button class="goat-btn goat-btn--preset" type="button" data-pub-preset="${escapeHtml(p.id)}">${escapeHtml(p.name)} <span style="opacity:.55;font-size:10px">by ${escapeHtml(p.author || 'Player')}</span></button>`);
    }
  }
  listEl.innerHTML = parts.join('');
}

$('btnCustomPresets')?.addEventListener('click', () => {
  const pf = $('presetFrame');
  if (!pf) return;
  const open = pf.classList.toggle('is-hidden');
  if (!open) {
    openSlot = null;
    $('selectionPanel')?.classList.add('is-hidden');
    renderPresetList();
    fetchPublicPresets();
  } else {
    hideHoverPreview();
  }
});

document.addEventListener('click', (e) => {
  if (e.target.closest('#btnPresetSaveLocal')) {
    const name = String($('presetNameInput')?.value || '').trim();
    if (!name) return note('Enter preset name');
    const slots = getCurrentEquippedSlotNames();
    if (Object.keys(slots).length === 0) return note('Equip at least one morph first');
    const list = loadLocalPresets();
    list.unshift({ id: `loc-${Date.now()}`, name, slots });
    saveLocalPresets(list);
    if ($('presetNameInput')) $('presetNameInput').value = '';
    renderPresetList();
    note(`Preset "${name}" saved locally`);
  } else if (e.target.closest('#btnPresetPublish')) {
    const name = String($('presetNameInput')?.value || '').trim();
    if (!name) return note('Enter preset name');
    const slots = getCurrentEquippedSlotNames();
    if (Object.keys(slots).length === 0) return note('Equip at least one morph first');
    fetch('/api/presets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, author: local.playerName || 'Player', slots }),
    })
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || res.status);
        publicPresets = Array.isArray(data.presets) ? data.presets : publicPresets;
        if ($('presetNameInput')) $('presetNameInput').value = '';
        renderPresetList();
        note(`Preset "${name}" published for everyone!`);
      })
      .catch((err) => note(`Publish error: ${err.message}`));
  }
});

function resolvePresetObjByEl(el) {
  if (!el) return null;
  if (el.dataset.preset) return { key: `b:${el.dataset.preset}`, label: el.textContent, slots: CUSTOM_PRESETS[el.dataset.preset], isUv: el.dataset.preset === 'uv-female' };
  if (el.dataset.localPreset) {
    const p = loadLocalPresets().find((x) => x.id === el.dataset.localPreset);
    return p ? { key: `l:${p.id}`, label: p.name, slots: p.slots } : null;
  }
  if (el.dataset.pubPreset) {
    const p = publicPresets.find((x) => x.id === el.dataset.pubPreset);
    return p ? { key: `p:${p.id}`, label: p.name, slots: p.slots } : null;
  }
  return null;
}

$('presetList')?.addEventListener('click', async (e) => {
  const delBtn = e.target.closest('[data-del-local]');
  if (delBtn) {
    const list = loadLocalPresets().filter((x) => x.id !== delBtn.dataset.delLocal);
    saveLocalPresets(list);
    renderPresetList();
    return;
  }
  const btn = e.target.closest('[data-preset],[data-local-preset],[data-pub-preset]');
  const resolved = resolvePresetObjByEl(btn);
  if (!resolved?.slots) return;
  $('clearAll')?.click();
  if (resolved.isUv && !autoUvAll) {
    autoUvAll = true;
    localStorage.setItem('morph-test:autoUvAll', '1');
    setAvatarAutoUv(local, true);
    syncAutoUvBtn();
  }
  for (const [slot, value] of Object.entries(resolved.slots)) {
    for (const morphName of presetComponentNames(value)) {
      const found = catalogue.find((m) => m.slot === slot && m.name === morphName);
      if (found) {
        if (!getEditCtx().isBot) net?.setMorph(slot, found.id);
        await applyLocal(slot, found.id);
      }
    }
  }
  hideHoverPreview();
  $('presetFrame')?.classList.add('is-hidden');
});

// ── 3D Hover Preview (Morphs & Presets) ──────────────────────────────────
let prevRenderer = null;
let prevScene = null;
let prevCamera = null;
let prevRoot = null;
let prevTimer = null;
let prevToken = 0;

function ensurePreviewRenderer() {
  if (prevRenderer) return true;
  let pop = $('morphPreviewPopup');
  if (!pop) {
    pop = document.createElement('div');
    pop.id = 'morphPreviewPopup';
    pop.className = 'morph-preview is-hidden';
    pop.style.cssText = 'position:fixed;z-index:40;pointer-events:none;width:184px;padding:4px;border-radius:10px;background:rgba(18,12,28,0.92);border:1px solid rgba(255,160,235,0.45);box-shadow:0 10px 28px rgba(0,0,0,0.65);display:flex;flex-direction:column;align-items:center;';
    pop.innerHTML = '<canvas id="morphPreviewCanvas" width="176" height="176" style="width:176px;height:176px;border-radius:6px;background:radial-gradient(circle at center,rgba(255,255,255,0.08),rgba(0,0,0,0.35))"></canvas><div class="morph-preview__title" id="morphPreviewTitle" style="margin-top:4px;font-size:11px;font-weight:700;color:#fff;text-align:center;max-width:174px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;"></div>';
    document.body.appendChild(pop);
  }
  const cvs = $('morphPreviewCanvas');
  if (!cvs) return false;
  prevRenderer = new THREE.WebGLRenderer({ canvas: cvs, alpha: true, antialias: true });
  prevRenderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  prevRenderer.setSize(176, 176, false);
  prevScene = new THREE.Scene();
  prevCamera = new THREE.PerspectiveCamera(40, 1, 0.1, 100);
  prevScene.add(new THREE.HemisphereLight(0xdbe8ff, 0x3a3248, 1.5));
  const dl = new THREE.DirectionalLight(0xffffff, 1.4);
  dl.position.set(3, 5, 4);
  prevScene.add(dl);
  prevRoot = new THREE.Group();
  prevScene.add(prevRoot);
  return true;
}

function clearPreviewRoot() {
  if (!prevRoot) return;
  while (prevRoot.children.length) {
    const ch = prevRoot.children[0];
    prevRoot.remove(ch);
  }
}

function framePreviewCamera() {
  if (!prevRoot || !prevCamera) return;
  prevRoot.rotation.y = 0;
  prevRoot.position.set(0, 0, 0);
  prevRoot.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(prevRoot);
  if (box.isEmpty()) return;
  const center = new THREE.Vector3();
  const size = new THREE.Vector3();
  box.getCenter(center);
  box.getSize(size);
  prevRoot.position.sub(center);
  const maxDim = Math.max(size.x, size.y, size.z, 0.5);
  const dist = (maxDim * 0.5) / Math.tan((prevCamera.fov * Math.PI) / 360) * 1.45;
  prevCamera.position.set(0, maxDim * 0.15, -dist);
  prevCamera.lookAt(0, 0, 0);
}

function positionPreviewPopup(anchorEl) {
  const pop = $('morphPreviewPopup');
  if (!pop || !anchorEl) return;
  const r = anchorEl.getBoundingClientRect();
  const left = Math.max(10, r.left - 196);
  const top = Math.max(10, Math.min(window.innerHeight - 215, r.top - 20));
  pop.style.left = `${left}px`;
  pop.style.top = `${top}px`;
}

function hideHoverPreview() {
  clearTimeout(prevTimer);
  prevToken++;
  $('morphPreviewPopup')?.classList.add('is-hidden');
  clearPreviewRoot();
}

function scheduleMorphPreview(anchorEl, morph) {
  clearTimeout(prevTimer);
  const myToken = ++prevToken;
  prevTimer = setTimeout(async () => {
    if (myToken !== prevToken || !ensurePreviewRenderer()) return;
    const pop = $('morphPreviewPopup');
    if ($('morphPreviewTitle')) $('morphPreviewTitle').textContent = morph.name;
    positionPreviewPopup(anchorEl);
    pop?.classList.remove('is-hidden');
    clearPreviewRoot();
    try {
      const built = await buildMorph(morph, { palette: local.palette, limbMats: local.limbMats, clothing: local.clothing });
      if (myToken !== prevToken) return;
      for (const obj of built.objects) prevRoot.add(obj);
      framePreviewCamera();
    } catch { /* ignore */ }
  }, 110);
}

function schedulePresetPreview(anchorEl, resolved) {
  clearTimeout(prevTimer);
  const myToken = ++prevToken;
  prevTimer = setTimeout(async () => {
    if (myToken !== prevToken || !ensurePreviewRenderer() || !resolved?.slots) return;
    const pop = $('morphPreviewPopup');
    if ($('morphPreviewTitle')) $('morphPreviewTitle').textContent = resolved.label;
    positionPreviewPopup(anchorEl);
    pop?.classList.remove('is-hidden');
    clearPreviewRoot();
    try {
      const av = createAvatar();
      prevRoot.add(av.root);
      const tasks = [];
      for (const [slot, value] of Object.entries(resolved.slots)) {
        tasks.push((async () => {
          for (const morphName of presetComponentNames(value)) {
            if (myToken !== prevToken) return;
            const found = catalogue.find((m) => m.slot === slot && m.name === morphName);
            if (!found) continue;
            const built = await buildMorph(found, { palette: local.palette, limbMats: av.limbMats, clothing: local.clothing });
            if (myToken !== prevToken) return;
            mountMorph(av.slots, slot, built.objects, av, found);
          }
        })().catch(() => {}));
      }
      await Promise.all(tasks);
      if (myToken !== prevToken) return;
      refreshBodyVisibility(av);
      framePreviewCamera();
    } catch { /* ignore */ }
  }, 130);
}

$('selList')?.addEventListener('mouseover', (e) => {
  const item = e.target.closest('.sel-item[data-morph]');
  if (!item || !item.dataset.morph) { hideHoverPreview(); return; }
  const morph = morphsById.get(item.dataset.morph);
  if (morph) scheduleMorphPreview(item, morph);
});
$('selList')?.addEventListener('mouseleave', hideHoverPreview);

$('presetList')?.addEventListener('mouseover', (e) => {
  const btn = e.target.closest('[data-preset],[data-local-preset],[data-pub-preset]');
  if (!btn) return;
  const resolved = resolvePresetObjByEl(btn);
  if (resolved) schedulePresetPreview(btn, resolved);
});
$('presetList')?.addEventListener('mouseleave', hideHoverPreview);

function stepHoverPreview(dt) {
  const pop = $('morphPreviewPopup');
  if (!pop || pop.classList.contains('is-hidden') || !prevRenderer || !prevRoot) return;
  prevRoot.rotation.y += dt * 1.15;
  prevRenderer.render(prevScene, prevCamera);
}

let overheadHidden = false;
$('btnToggleOverhead')?.addEventListener('click', () => {
  overheadHidden = !overheadHidden;
  for (const av of peers.values()) {
    for (const ch of av.root.children) {
      if (ch.isSprite) ch.visible = !overheadHidden;
    }
  }
  $('btnToggleOverhead').textContent = overheadHidden ? 'ENABLE OVERHEAD INFO' : 'DISABLE OVERHEAD INFO';
});
function setCatStatus(msg, isErr = false) {
  const el = $('catStatus');
  if (!el) return;
  el.textContent = msg || '';
  el.style.color = isErr ? '#ff8e9e' : '#a7f3d0';
}

function parseAssetIdInput(val) {
  const m = String(val || '').match(/\d+/);
  return m ? Number(m[0]) : null;
}

function renderCatalogAcc() {
  const ctx = getEditCtx();
  const av = ctx.avatar;
  if ($('catShirtInput')) $('catShirtInput').value = av.clothing?.shirtId || '';
  if ($('catPantsInput')) $('catPantsInput').value = av.clothing?.pantsId || '';
  if ($('catTshirtInput')) $('catTshirtInput').value = av.clothing?.tshirtId || '';
  if ($('catFaceInput')) $('catFaceInput').value = av.faceId || '';
  const list = $('accList');
  if (!list) return;
  list.innerHTML = '';
  const entries = [...(av.skinAccessories?.values() || [])];
  if (!entries.length) {
    list.innerHTML = '<div style="font-size:11px;opacity:.6">No accessories</div>';
    return;
  }
  for (const entry of entries) {
    const accId = entry.userData?.accId ?? entry.id;
    const accName = entry.userData?.accName || entry.data?.name || 'Accessory';
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;align-items:center;gap:6px;background:rgba(255,255,255,0.06);padding:4px 8px;border-radius:6px;font-size:12px;';
    const label = document.createElement('span');
    label.style.cssText = 'flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
    label.textContent = `${accName} (${accId})`;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'goat-btn';
    btn.textContent = '×';
    btn.style.padding = '2px 8px';
    btn.addEventListener('click', () => {
      removeSkinAccessory(av, accId);
      renderCatalogAcc();
      if (!ctx.isBot) syncLocalRobloxSkin();
    });
    row.append(label, btn);
    list.append(row);
  }
}

$('btnCatalogAcc')?.addEventListener('click', () => {
  openRightWin('winCatalogAcc');
  renderCatalogAcc();
});

$('btnAddAcc')?.addEventListener('click', async () => {
  const id = parseAssetIdInput($('accIdInput')?.value);
  if (!id) return setCatStatus('Enter numeric accessory ID', true);
  setCatStatus(`Loading accessory ${id}...`);
  try {
    const r = await fetch(`/api/roblox-accessory/${id}`);
    const raw = await r.json();
    const acc = raw?.accessory || raw;
    if (!r.ok || !acc?.meshId) throw new Error(raw?.error || 'Accessory mesh not found');
    const ctx = getEditCtx();
    await addSkinAccessory(ctx.avatar, acc);
    if ($('accIdInput')) $('accIdInput').value = '';
    renderCatalogAcc();
    if (!ctx.isBot) syncLocalRobloxSkin();
    setCatStatus(`Added: ${acc.name || id}`);
  } catch (e) {
    setCatStatus(`Error: ${e.message}`, true);
  }
});

$('btnClearAccs')?.addEventListener('click', () => {
  const ctx = getEditCtx();
  clearSkinAccessories(ctx.avatar);
  renderCatalogAcc();
  if (!ctx.isBot) syncLocalRobloxSkin();
  setCatStatus('All accessories removed');
});

function setClothingField(key, id) {
  const ctx = getEditCtx();
  ctx.avatar.clothing = { ...(ctx.avatar.clothing || {}), [key]: id || null };
  refreshMorphClothing(ctx.avatar);
  renderCatalogAcc();
  if (!ctx.isBot) syncLocalRobloxSkin();
  setCatStatus(id ? `${key} set: ${id}` : `${key} removed`);
}

$('btnApplyShirt')?.addEventListener('click', () => {
  const id = parseAssetIdInput($('catShirtInput')?.value);
  if (!id) return setCatStatus('Enter Shirt ID', true);
  setClothingField('shirtId', id);
});
$('btnClearShirt')?.addEventListener('click', () => setClothingField('shirtId', null));

$('btnApplyPants')?.addEventListener('click', () => {
  const id = parseAssetIdInput($('catPantsInput')?.value);
  if (!id) return setCatStatus('Enter Pants ID', true);
  setClothingField('pantsId', id);
});
$('btnClearPants')?.addEventListener('click', () => setClothingField('pantsId', null));

$('btnApplyTshirt')?.addEventListener('click', () => {
  const id = parseAssetIdInput($('catTshirtInput')?.value);
  if (!id) return setCatStatus('Enter T-Shirt ID', true);
  setClothingField('tshirtId', id);
});
$('btnClearTshirt')?.addEventListener('click', () => setClothingField('tshirtId', null));

$('btnApplyFace')?.addEventListener('click', () => {
  const id = parseAssetIdInput($('catFaceInput')?.value);
  if (!id) return setCatStatus('Enter Face ID', true);
  const ctx = getEditCtx();
  updateAvatarFace(ctx.avatar, id);
  renderCatalogAcc();
  if (!ctx.isBot) syncLocalRobloxSkin();
  setCatStatus(`Face set: ${id}`);
});
$('btnClearFace')?.addEventListener('click', () => {
  const ctx = getEditCtx();
  updateAvatarFace(ctx.avatar, null);
  renderCatalogAcc();
  if (!ctx.isBot) syncLocalRobloxSkin();
  setCatStatus('Face reset to default');
});

$('btnApplyBodyPart')?.addEventListener('click', async () => {
  const part = $('catBodyPartSelect')?.value;
  const id = parseAssetIdInput($('catBodyAssetInput')?.value);
  if (!part || !id) return setCatStatus('Select body part and ID', true);
  setCatStatus(`Loading ${part} (${id})...`);
  try {
    const r = await fetch(`/api/roblox-body/${id}`);
    const raw = await r.json();
    const data = raw?.data || raw;
    if (!r.ok || !data?.meshId) throw new Error(raw?.error || 'CharacterMesh not found');
    const next = { ...(local.r6BodyMeshes || {}), [part]: data };
    await applySkinR6BodyMeshes(local, next);
    refreshMorphClothing(local);
    syncLocalRobloxSkin();
    setCatStatus(`${part} applied (${id})`);
  } catch (e) {
    setCatStatus(`Error: ${e.message}`, true);
  }
});

$('btnResetBodyPart')?.addEventListener('click', async () => {
  const part = $('catBodyPartSelect')?.value;
  if (!part) return;
  const next = { ...(local.r6BodyMeshes || {}) };
  delete next[part];
  await applySkinR6BodyMeshes(local, next);
  refreshMorphClothing(local);
  syncLocalRobloxSkin();
  setCatStatus(`${part} reset to blocky`);
});

$('btnCatMale')?.addEventListener('click', async () => {
  await applySkinR6BodyMeshes(local, null);
  setBaseTorsoStyle(local, 'male');
  refreshMorphClothing(local);
  syncLocalRobloxSkin();
  setCatStatus('Applied 1.0 Male body');
});

$('btnCatFemale')?.addEventListener('click', async () => {
  await applySkinR6BodyMeshes(local, null);
  setBaseTorsoStyle(local, 'female');
  refreshMorphClothing(local);
  syncLocalRobloxSkin();
  setCatStatus('Applied 1.0 Female body');
});
$('btnChatColors')?.addEventListener('click', () => {
  openRightWin('winColoring');
  renderColoring();
});

// ── COLORING (8 слотов + 8 страниц по 16 цветов из Goat) ────────────────
const COLOR_SLOTS = [
  { id: 1, name: 'Flesh1', def: '#ff9494' },
  { id: 2, name: 'Flesh2', def: '#be6862' },
  { id: 3, name: 'Hut', def: '#ffebeb' },
  { id: 4, name: 'Milk', def: '#ffffff' },
  { id: 5, name: 'Skin', def: '#b9a890' },
  { id: 6, name: 'Upper', def: '#000000' },
  { id: 7, name: 'Lower', def: '#000000' },
  { id: 8, name: 'Bulge / Misc', def: '#000000' },
];
const COLOR_PAGES = [
  ['#5a4c42', '#7c5c46', '#af9483', '#cc8e69', '#eab892', '#564236', '#694028', '#bc9b5d', '#c7ac78', '#957977', '#a34b4b', '#ffc9c9', '#ffffff', '#565656', '#000000', '#cdcdcd'],
  ['#348e40', '#5b9a4c', '#00ffff', '#74869d', '#6e99ca', '#0d69ac', '#0000ff', '#592259', '#1f801d', '#4b974b', '#7f8e64', '#00ff00', '#9ff3e9', '#9fa1ac', '#0989cf', '#8c5b9f'],
  ['#6225d1', '#7b007b', '#789082', '#7c9c6b', '#8aab85', '#b9c4b1', '#afddff', '#9fadc0', '#04afec', '#b480ff', '#6b629b', '#7b2f7b', '#6b327c', '#c1be42', '#a4bd47', '#94be81'],
  ['#a8bd99', '#dfdfde', '#cacbd1', '#80bbdb', '#b1a7ff', '#ff66cc', '#ff00bf', '#aa00aa', '#970000', '#ffb000', '#ffff00', '#a1c48c', '#b1e5a6', '#ccffcc', '#e5e4df', '#b4d2e4'],
  ['#98c2db', '#ff98dc', '#ff5959', '#ff0000', '#c4281c', '#750000', '#dcbc81', '#f5cd30', '#f8d96d', '#fdea8d', '#e7e7ec', '#c7d4e4', '#e0b2d0', '#d490bd', '#be6862', '#a34b4b'],
  ['#562424', '#d5733d', '#da8541', '#f1e7c7', '#fef3bb', '#f8f8f8', '#f2f3f3', '#e8bac8', '#ffc9c9', '#ff9494', '#965555', '#8f4c2a', '#aa5500', '#e29b40', '#d3be96', '#e2dcbc'],
  ['#edeaea', '#e9dada', '#ffcc99', '#eab892', '#da867a', '#883e3e', '#694028', '#bc9b5d', '#c7ac78', '#cabfa3', '#bbb3b2', '#cdcdcd', '#d7c59a', '#cc8e69', '#7c5c46', '#6c584b'],
  ['#a0844f', '#957977', '#958988', '#aba89e', '#af9483', '#966766', '#a05f35', '#564236', '#7e683f', '#635f62', '#a3a2a5', '#5a4c42', '#5a4c42', '#6a3909', '#111111', '#27462d'],
];
let selectedColorSlot = 5;
let colorPage = 0;

for (const s of COLOR_SLOTS) {
  if (!palette[s.id]) {
    palette[s.id] = localStorage.getItem(`morph-test:col${s.id}`) || s.def;
  }
}

function setPaletteSlot(slotId, hex) {
  const ctx = getEditCtx();
  const pal = ctx.palette;
  pal[slotId] = hex;
  if (!ctx.isBot) localStorage.setItem(`morph-test:col${slotId}`, hex);
  const isSkin = Number(slotId) === 5;
  applyAvatarPalette(ctx.avatar, pal, { applySkinSlot: isSkin });
  if (isSkin) refreshMorphClothing(ctx.avatar);
  if (!ctx.isBot) net?.setPalette(pal);
  renderColoring();
}

function renderColoring() {
  const slotsEl = $('colorSlots');
  const swatchesEl = $('colorSwatches');
  if (!slotsEl || !swatchesEl) return;
  const pal = getEditPalette();

  slotsEl.innerHTML = COLOR_SLOTS.map((s) => {
    const bg = pal[s.id] || s.def;
    const [r, g, b] = hexToRgb(bg);
    const tc = (r < 128 && g < 128 && b < 128) ? '#fff' : '#000';
    const sel = s.id === selectedColorSlot ? 'cslot is-selected' : 'cslot';
    return `<button class="${sel}" type="button" data-cslot="${s.id}" style="background:${bg};color:${tc}">${s.name}</button>`;
  }).join('');

  const pageColors = COLOR_PAGES[colorPage] || COLOR_PAGES[0];
  swatchesEl.innerHTML = pageColors.map((hex) =>
    `<button class="cswatch" type="button" data-chex="${hex}" style="background:${hex}" aria-label="${hex}"></button>`,
  ).join('');

  const [r, g, b] = hexToRgb(pal[selectedColorSlot] || '#ffffff');
  if ($('rgbR')) $('rgbR').value = r;
  if ($('rgbG')) $('rgbG').value = g;
  if ($('rgbB')) $('rgbB').value = b;
}

$('colorSlots')?.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-cslot]');
  if (!btn) return;
  selectedColorSlot = Number(btn.dataset.cslot);
  renderColoring();
});
$('colorSwatches')?.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-chex]');
  if (!btn) return;
  setPaletteSlot(selectedColorSlot, btn.dataset.chex);
});
$('colorPrev')?.addEventListener('click', () => {
  colorPage = (colorPage + COLOR_PAGES.length - 1) % COLOR_PAGES.length;
  renderColoring();
});
$('colorNext')?.addEventListener('click', () => {
  colorPage = (colorPage + 1) % COLOR_PAGES.length;
  renderColoring();
});
$('btnSetCustomRgb')?.addEventListener('click', () => {
  const clamp = (v) => Math.max(0, Math.min(255, Math.round(Number(v) || 0)));
  const r = clamp($('rgbR')?.value);
  const g = clamp($('rgbG')?.value);
  const b = clamp($('rgbB')?.value);
  const hex = `#${[r, g, b].map((n) => n.toString(16).padStart(2, '0')).join('')}`;
  setPaletteSlot(selectedColorSlot, hex);
});
renderColoring();

$('clearAll').addEventListener('click', () => {
  const ctx = getEditCtx();
  for (const slot of ctx.avatar.slots.keys()) {
    if (!ctx.isBot) net?.setMorph(slot, null);
    applyLocal(slot, null);
  }
});

// ── Сеть ────────────────────────────────────────────────────────────────

const CHAT_COLORS = ['#e08b9d', '#7cc7ff', '#8be0a4', '#f2c17d', '#c59bff', '#ff9b7d'];
function nameColor(name) {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) | 0;
  return CHAT_COLORS[Math.abs(h) % CHAT_COLORS.length];
}

function makeBubbleSprite(text) {
  const canvasEl = document.createElement('canvas');
  const ctx = canvasEl.getContext('2d');
  const font = '500 28px ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif';
  ctx.font = font;
  const maxW = 420;
  const words = String(text).split(/\s+/);
  const lines = [];
  let line = '';
  for (const w of words) {
    const test = line ? `${line} ${w}` : w;
    if (ctx.measureText(test).width > maxW && line) {
      lines.push(line);
      line = w;
    } else {
      line = test;
    }
  }
  if (line) lines.push(line);

  const padX = 28;
  const padY = 18;
  const lineH = 36;
  const textW = Math.max(80, ...lines.map((l) => ctx.measureText(l).width));
  const boxW = Math.ceil(textW + padX * 2);
  const boxH = Math.ceil(lines.length * lineH + padY * 2);
  const tailH = 14;
  canvasEl.width = boxW;
  canvasEl.height = boxH + tailH;

  ctx.font = font;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#eceef2';
  const r = 22;
  ctx.beginPath();
  ctx.roundRect(0, 0, boxW, boxH, r);
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(boxW / 2 - 11, boxH - 1);
  ctx.lineTo(boxW / 2 + 11, boxH - 1);
  ctx.lineTo(boxW / 2, boxH + tailH);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = '#222428';
  for (let i = 0; i < lines.length; i++) {
    ctx.fillText(lines[i], boxW / 2, padY + lineH * (i + 0.5));
  }

  const tex = new THREE.CanvasTexture(canvasEl);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false }));
  const scale = 0.0062;
  sprite.scale.set(canvasEl.width * scale, canvasEl.height * scale, 1);
  sprite.position.set(0, 6.2, 0);
  return sprite;
}

function showBubble(avatar, text) {
  if (!avatar) return;
  if (avatar.bubble) {
    clearTimeout(avatar.bubbleTimer);
    avatar.root.remove(avatar.bubble);
    avatar.bubble.material?.map?.dispose?.();
    avatar.bubble.material?.dispose?.();
    avatar.bubble = null;
  }
  const sprite = makeBubbleSprite(text);
  avatar.root.add(sprite);
  avatar.bubble = sprite;
  avatar.bubbleTimer = setTimeout(() => {
    if (avatar.bubble !== sprite) return;
    avatar.root.remove(sprite);
    sprite.material?.map?.dispose?.();
    sprite.material?.dispose?.();
    avatar.bubble = null;
  }, 7000);
}

function appendChat(name, text, sys = false) {
  const log = $('chatLog');
  if (!log) return;
  const row = document.createElement('div');
  row.className = sys ? 'chat__msg chat__msg--sys' : 'chat__msg';
  row.innerHTML = sys
    ? escapeHtml(text)
    : `<strong style="color:${nameColor(name)}">${escapeHtml(name)}:</strong>${escapeHtml(text)}`;
  log.appendChild(row);
  while (log.children.length > 40) log.firstChild.remove();
  log.scrollTop = log.scrollHeight;
  if ($('chat')?.classList.contains('is-hidden')) {
    $('btnChat')?.classList.add('has-unread');
  }
}

const isCompact = () => innerWidth <= 900 || matchMedia('(pointer: coarse)').matches;

let coreTab = 'players';

function renderCoreBody() {
  const body = $('coreBody');
  if (!body) return;
  for (const btn of document.querySelectorAll('.coregui__item')) {
    btn.classList.toggle('is-on', btn.dataset.tab === coreTab);
  }
  if (coreTab === 'players') {
    const rows = [`<div class="coregui__row"><span>${escapeHtml(nameInput?.value || 'guest')} (you)</span><span>●</span></div>`];
    for (const [id, av] of peers.entries()) {
      const inSync = syncState.status === 'active' && syncState.partnerId === id;
      const btnLabel = inSync ? 'Stop' : 'Sync';
      rows.push(`<div class="coregui__row"><span>${escapeHtml(av.playerName || id)}</span><button class="coregui__sync-btn" type="button" data-sync-peer="${escapeHtml(id)}">${btnLabel}</button></div>`);
    }
    body.innerHTML = `<div class="coregui__list">${rows.join('')}</div>`;
    for (const btn of body.querySelectorAll('[data-sync-peer]')) {
      btn.addEventListener('click', () => {
        const pid = btn.dataset.syncPeer;
        if (!pid) return;
        if (syncState.status === 'active' && syncState.partnerId === pid) {
          net?.syncStop?.();
        } else {
          net?.syncInvite?.(pid);
        }
      });
    }
  } else if (coreTab === 'settings') {
    body.innerHTML =
      `<div class="coregui__list">` +
      `<label class="coregui__row"><span>Shadows</span><input id="optShadows" type="checkbox" ${renderer.shadowMap.enabled ? 'checked' : ''} /></label>` +
      `<div class="coregui__row"><span>Morphs</span><span>${catalogue.length}</span></div>` +
      `</div>`;
    $('optShadows')?.addEventListener('change', (e) => {
      renderer.shadowMap.enabled = e.target.checked;
      key.castShadow = e.target.checked;
    });
  } else {
    body.innerHTML =
      `<div class="coregui__list">` +
      `<div class="coregui__row"><span>Movement</span><span>WASD / Joystick</span></div>` +
      `<div class="coregui__row"><span>Sprint</span><span>Shift / Stick Edge</span></div>` +
      `<div class="coregui__row"><span>Camera</span><span>LMB / Touch</span></div>` +
      `<div class="coregui__row"><span>Zoom</span><span>Wheel / Pinch</span></div>` +
      `<div class="coregui__row"><span>Chat</span><span>Enter</span></div>` +
      `</div>`;
  }
}

function setCoreOpen(open) {
  $('coreGui')?.classList.toggle('is-hidden', !open);
  $('btnCore')?.classList.toggle('is-active', open);
  if (open) {
    renderCoreBody();
    if (isCompact()) { setMenuOpen(false); setChatOpen(false); }
  }
}

function setMenuOpen(open) {
  if (open) openRightWin('panel');
  else closeAllRightWins();
}

function setChatOpen(open) {
  $('chat')?.classList.toggle('is-hidden', !open);
  $('btnChat')?.classList.toggle('is-active', open);
  if (open) {
    $('btnChat')?.classList.remove('has-unread');
    if (isCompact()) { setMenuOpen(false); setCoreOpen(false); }
  }
}

$('btnCore')?.addEventListener('click', () => {
  setCoreOpen($('coreGui')?.classList.contains('is-hidden'));
});
$('btnMenu')?.addEventListener('click', () => {
  setMenuOpen($('panel')?.classList.contains('is-hidden'));
});
$('btnChat')?.addEventListener('click', () => {
  setChatOpen($('chat')?.classList.contains('is-hidden'));
});
$('coreNav')?.addEventListener('click', (e) => {
  const btn = e.target.closest('.coregui__item');
  if (!btn) return;
  coreTab = btn.dataset.tab;
  renderCoreBody();
});
$('coreReset')?.addEventListener('click', () => {
  $('clearAll')?.click();
  setCoreOpen(false);
});

if (isCompact()) {
  setMenuOpen(false);
  setChatOpen(false);
  $('radialMenu')?.classList.add('is-collapsed');
  if ($('radialToggle')) $('radialToggle').textContent = '›';
}

$('chatForm')?.addEventListener('submit', (e) => {
  e.preventDefault();
  const ci = $('chatInput');
  if (!ci) return;
  const text = ci.value.trim();
  if (text) net?.sendChat(text);
  ci.value = '';
  ci.blur();
});

let net;
let myId = null;
const nameInput = $('nameInput');
nameInput.value = localStorage.getItem('morph-test:name') || 'guest';
nameInput.addEventListener('change', () => {
  const v = nameInput.value.trim() || 'guest';
  localStorage.setItem('morph-test:name', v);
  note('Username will apply after reload');
});

function setStatus(live, text) {
  document.querySelector('.hud__dot').classList.toggle('is-live', live);
  $('status').textContent = text;
}

function disconnectFromPlaceNet() {
  if (net) {
    net.close();
    net = null;
  }
  myId = null;
  for (const id of [...peers.keys()]) removePeer(id);
  peerCountLabel();
  setStatus(false, 'disconnected');
}

function connectToPlaceNet(playerName, place = 'goat') {
  const cleanName = String(playerName || nameInput?.value || 'guest').trim() || 'guest';
  if (nameInput) nameInput.value = cleanName;
  local.playerName = cleanName;
  disconnectFromPlaceNet();
  setStatus(false, 'connecting…');
  net = createNet({
    name: cleanName,
    place,
    onEvent: (msg) => {
    switch (msg.t) {
      case 'open':
        setStatus(true, 'online');
        if (currentPrivateRoom) {
          currentPrivateRoom = null;
          unloadPrivateRoom(scene);
          renderRoomMembers();
          pos.set(0, 0.5, 0);
          velX = 0; velY = 0; velZ = 0;
        }
        net?.setPalette(palette);
        if ($('skinSelect')?.value) net.setSkin($('skinSelect').value);
        syncLocalRobloxSkin();
        if (local.emote) net.setEmote(local.emote);
        for (const [slot, morphId] of activeBySlot.entries()) {
          net.setMorph(slot, morphId);
        }
        break;
      case 'close':
        setStatus(false, 'reconnecting…');
        break;
      case 'welcome':
        myId = msg.you?.id ?? null;
        peerCountLabel();
        break;
      case 'snapshot':
        for (const p of msg.players) spawnPeer(p);
        peerCountLabel();
        if (!$('coreGui')?.classList.contains('is-hidden')) renderCoreBody();
        break;
      case 'join':
        spawnPeer(msg.you);
        peerCountLabel();
        if (!$('coreGui')?.classList.contains('is-hidden')) renderCoreBody();
        break;
      case 'leave':
        removePeer(msg.id);
        peerCountLabel();
        if (!$('coreGui')?.classList.contains('is-hidden')) renderCoreBody();
        break;
      case 'tick':
        for (const p of msg.players) {
          const avatar = peers.get(p.id);
          if (!avatar) continue;
          avatar.target = avatar.target || new THREE.Vector3(...p.position);
          avatar.target.set(...p.position);
          avatar.targetYaw = p.yaw;
        }
        break;
      case 'morph': {
        const avatar = peers.get(msg.id);
        if (!avatar) break;
        applyPeerMorph(avatar, msg.slot, msg.morphId);
        break;
      }
      case 'palette': {
        const avatar = peers.get(msg.id);
        if (!avatar) break;
        const prevSkin = avatar.palette?.[5];
        avatar.palette = { ...(msg.palette ?? {}) };
        const skinChanged = Boolean(avatar.palette[5] && avatar.palette[5] !== prevSkin);
        applyAvatarPalette(avatar, avatar.palette, { applySkinSlot: skinChanged });
        if (skinChanged) refreshMorphClothing(avatar);
        break;
      }
      case 'skin': {
        const avatar = peers.get(msg.id);
        if (!avatar) break;
        const chosen = skinsCache.find((s) => s.id === msg.skinId) || null;
        applyBaseSkin(avatar, chosen);
        if (Object.keys(avatar.palette ?? {}).length > 0) {
          applyAvatarPalette(avatar, avatar.palette);
        }
        break;
      }
      case 'robloxSkin': {
        const avatar = peers.get(msg.id);
        if (!avatar || !msg.skin) break;
        applyRobloxSkinData(avatar, msg.skin);
        break;
      }
      case 'emote': {
        const avatar = peers.get(msg.id);
        if (!avatar) break;
        avatar.emote = msg.emote || null;
        avatar.emoteState = null;
        break;
      }
      case 'syncInviteSent': {
        syncState = { status: 'inviting', partnerId: msg.targetId, partnerName: msg.targetName || 'Player', role: null };
        updateSyncUI();
        break;
      }
      case 'syncInvite': {
        showSyncInvite(msg.fromId, msg.fromName || 'Player');
        break;
      }
      case 'syncCanceled': {
        if (pendingInviteFrom?.fromId === msg.fromId) {
          hideSyncInvite();
          note('Sync invite cancelled');
        }
        break;
      }
      case 'syncDeclined': {
        if (syncState.status === 'inviting' && syncState.partnerId === msg.byId) {
          syncState = { status: 'idle', partnerId: null, partnerName: '', role: null };
          updateSyncUI();
        }
        note(`${msg.byName || 'Player'} declined Sync`);
        break;
      }
      case 'syncAccepted': {
        hideSyncInvite();
        syncState = {
          status: 'active',
          partnerId: msg.partnerId,
          partnerName: msg.partnerName || 'Player',
          role: null,
          anchorId: msg.partnerId,
          members: [
            { id: msg.partnerId, name: msg.partnerName || 'Player', role: null },
            { id: myId, name: 'You', role: null },
          ],
        };
        updateSyncUI();
        if (!activeAnimGenre) activeAnimGenre = 'Men_List';
        openRightWin('winAnim');
        renderAnimList();
        note(`Sync with ${syncState.partnerName}! Choose an M, W or 3+ animation`);
        break;
      }
      case 'syncGroupState': {
        hideSyncInvite();
        const members = Array.isArray(msg.members) ? msg.members : [];
        const others = members.filter((m) => m.id !== myId);
        const me = members.find((m) => m.id === myId);
        syncState = {
          status: 'active',
          partnerId: others[0]?.id || null,
          partnerName: others.map((m) => m.name).join(', ') || 'Player',
          role: me?.role || null,
          anchorId: msg.anchorId || members[0]?.id || null,
          members,
        };
        updateSyncUI();
        if (!activeAnimGenre) activeAnimGenre = members.length >= 3 ? 'Plus_List' : 'Men_List';
        openRightWin('winAnim');
        renderAnimList();
        note(`Sync (${members.length}p): ${syncState.partnerName}`);
        break;
      }
      case 'syncStart': {
        const { mId, fId, mAnimId, fAnimId, speed } = msg;
        const mAv = mId === myId ? local : peers.get(mId);
        const fAv = fId === myId ? local : peers.get(fId);
        if (mAv) {
          mAv.emote = { id: mAnimId, speed };
          mAv.emoteState = null;
          mAv.sync = { role: 'm', partnerId: fId, anchorId: mId, isMulti: false };
        }
        if (fAv) {
          fAv.emote = { id: fAnimId, speed };
          fAv.emoteState = null;
          fAv.sync = { role: 'f', partnerId: mId, anchorId: mId, isMulti: false };
        }
        if (myId === mId || myId === fId) {
          syncState.role = myId === mId ? 'm' : 'f';
          syncState.anchorId = mId;
          updateSyncUI();
          renderAnimList();
        }
        break;
      }
      case 'syncGroupStart': {
        const { anchorId, members = [], speed } = msg;
        let touchedMe = false;
        for (const m of members) {
          const av = m.id === myId ? local : peers.get(m.id);
          if (!av) continue;
          av.emote = { id: m.animId, speed };
          av.emoteState = null;
          av.sync = { role: m.role || 'f', partnerId: anchorId, anchorId, isMulti: Boolean(m.isMulti) };
          if (m.id === myId) {
            syncState.role = m.role || 'f';
            syncState.anchorId = anchorId;
            touchedMe = true;
          }
        }
        if (touchedMe) {
          updateSyncUI();
          renderAnimList();
        }
        break;
      }
      case 'syncEmoteClear': {
        for (const id of msg.ids || []) {
          const av = id === myId ? local : peers.get(id);
          if (!av) continue;
          av.emote = null;
          av.emoteState = null;
          av.sync = null;
        }
        if ((msg.ids || []).includes(myId)) {
          syncState.role = null;
          updateSyncUI();
          renderAnimList();
        }
        break;
      }
      case 'syncStop': {
        for (const id of msg.ids || []) {
          const av = id === myId ? local : peers.get(id);
          if (!av) continue;
          av.sync = null;
          av.emote = null;
          av.emoteState = null;
        }
        if ((msg.ids || []).includes(myId)) {
          syncState = { status: 'idle', partnerId: null, partnerName: '', role: null, anchorId: null, members: [] };
          updateSyncUI();
          renderAnimList();
          note('Sync ended');
        }
        break;
      }

      case 'roomState':
        handleRoomState(msg.room, Boolean(msg.teleportSpawn));
        break;

      case 'roomTeleport':
        handleRoomTeleport(msg);
        break;

      case 'roomInvite':
        showRoomInviteModal(msg);
        break;

      case 'roomNotice':
        showRoomNotice(msg.text);
        break;
      case 'syncError': {
        if (syncState.status === 'inviting') {
          syncState = { status: 'idle', partnerId: null, partnerName: '', role: null };
          updateSyncUI();
        }
        note(msg.code === 'player-offline' ? 'Player is offline' : `Sync: ${msg.code}`);
        break;
      }
      case 'chat':
        appendChat(msg.name || 'guest', msg.text || '');
        showBubble(msg.id === myId ? local : peers.get(msg.id), msg.text || '');
        break;
      case 'error':
        note(`server: ${msg.code}${msg.morphId ? ` (${msg.morphId})` : ''}`);
        break;
      default:
        activePlaceRuntime.onNetMessage?.(msg, getPlaceCtx());
        break;
    }
  },
  });
}

// ── Каталог ─────────────────────────────────────────────────────────────

async function loadSkins() {
  try {
    const res = await fetch('/api/skins');
    if (!res.ok) return;
    const { skins = [] } = await res.json();
    skinsCache = skins;
    const sel = $('skinSelect');
    if (!sel) return;
    sel.innerHTML = '<option value="">Default</option>' +
      skins.map((s) => `<option value="${escapeHtml(s.id)}">${escapeHtml(s.name)}</option>`).join('');
    const saved = localStorage.getItem('morph-test:skin') || '';
    if (saved && skins.some((s) => s.id === saved)) sel.value = saved;
    const pick = skins.find((s) => s.id === sel.value) || null;
    if (pick) {
      applyBaseSkin(local, pick);
      net?.setSkin(pick.id);
    }
    sel.onchange = () => {
      localStorage.setItem('morph-test:skin', sel.value);
      const chosen = skins.find((s) => s.id === sel.value) || null;
      applyBaseSkin(local, chosen);
      net?.setSkin(sel.value);
    };
  } catch { }
}

async function loadCatalogue() {
  const res = await fetch('/api/morphs');
  if (!res.ok) throw new Error(`catalogue: HTTP ${res.status}`);
  const data = await res.json();
  catalogue = data.morphs ?? [];
  morphsById = new Map(catalogue.map((m) => [m.id, m]));

  for (const av of peers.values()) {
    if (!av.pendingMorphs) continue;
    for (const [slot, morphId] of Object.entries(av.pendingMorphs)) {
      if (morphId) applyPeerMorph(av, slot, morphId);
    }
  }
  renderPanel();
  if (data.builtFrom !== 'assets/morphs.json') {
    note('morphs.json missing — using config/morph-picks.json.\nRun studio-plugin to load meshes.');
  }
}

// ── Цикл ────────────────────────────────────────────────────────────────

function resize() {
  const w = innerWidth;
  const h = innerHeight;
  renderer.setSize(w, h, false);
  composer?.setSize(w, h);
  bloomPass?.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
addEventListener('resize', resize);
resize();

const clock = new THREE.Clock();
const camTarget = new THREE.Vector3();
const camWanted = new THREE.Vector3();
let fpsAcc = 0;
let fpsFrames = 0;

let r6AnimData = null;
let wowieAnimData = null;
let activeAnimGenre = null;

// ── Sync (парные анимации M / W) ─────────────────────────────────────────
let syncState = { status: 'idle', partnerId: null, partnerName: '', role: null, anchorId: null, members: [] };
let syncDistAdjust = 0;
let pendingInviteFrom = null;
let selectedPeerId = null;

function getSyncForwardOffset() {
  return Math.max(0, 1 + syncDistAdjust);
}

function positionSameRoleAsAnchor(avatar, anchor) {
  avatar.root.position.copy(anchor.root.position);
  avatar.root.rotation.y = anchor.root.rotation.y;
}

function positionSyncedToAnchor(avatar, myRole, anchor, anchorRole) {
  if (myRole === 'f' && anchorRole === 'm') {
    positionFInFrontOfM(avatar, anchor);
  } else if (myRole === 'm' && anchorRole === 'f') {
    positionMBehindF(avatar, anchor);
  } else {
    positionSameRoleAsAnchor(avatar, anchor);
  }
}

function positionFInFrontOfM(fAvatar, mAvatar) {
  const mYaw = mAvatar.root.rotation.y;
  const dist = getSyncForwardOffset();
  fAvatar.root.position.set(
    mAvatar.root.position.x - Math.sin(mYaw) * dist,
    mAvatar.root.position.y,
    mAvatar.root.position.z - Math.cos(mYaw) * dist,
  );
  fAvatar.root.rotation.y = mYaw;
}

function positionMBehindF(mAvatar, fAvatar) {
  const fYaw = fAvatar.root.rotation.y;
  const dist = getSyncForwardOffset();
  mAvatar.root.position.set(
    fAvatar.root.position.x + Math.sin(fYaw) * dist,
    fAvatar.root.position.y,
    fAvatar.root.position.z + Math.cos(fYaw) * dist,
  );
  mAvatar.root.rotation.y = fYaw;
}

function updateSyncUI() {
  const bar = $('syncBar');
  const barText = $('syncBarText');
  if (bar && barText) {
    if (syncState.status !== 'idle') {
      if (syncState.status === 'inviting') {
        bar.classList.remove('is-hidden');
        barText.textContent = `Waiting for response from ${syncState.partnerName}…`;
      } else {
        bar.classList.remove('is-hidden');
        const count = syncState.members?.length || 2;
        const roleTag = syncState.role ? ` (${syncState.role.toUpperCase()})` : ' — choose M, W or 3+ animation';
        barText.textContent = `Sync (${count}p): ${syncState.partnerName}${roleTag}`;
      }
    } else if (hasSyncedBots()) {
      const synced = getSyncedBots();
      bar.classList.remove('is-hidden');
      const pair = local.emote?.id ? findPairedWowieAnim(local.emote.id) : null;
      const isMulti = Boolean(local.emote?.id && findMultiGroup(local.emote.id));
      const roleTag = isMulti ? ' (3+)' : (pair?.myRole === 'm' ? ' (M • back)' : pair?.myRole === 'f' ? ' (F • front)' : ' — choose M, W or 3+');
      barText.textContent = `Sync: ${synced.map((b) => b.label).join(' + ')}${roleTag}`;
    } else {
      bar.classList.add('is-hidden');
    }
  }
  if (!$('coreGui')?.classList.contains('is-hidden')) renderCoreBody();
}

function getPickAvatarById(id) {
  if (!id) return null;
  if (isBotKey(id)) return bots[id]?.avatar || null;
  return peers.get(id) || null;
}

function closePlayerMenu() {
  selectedPeerId = null;
  const menu = $('playerMenu');
  if (menu) {
    menu.classList.add('is-hidden');
    menu.style.display = 'none';
  }
}

function openPlayerMenu(peerId, clientX, clientY) {
  const av = getPickAvatarById(peerId);
  if (!av) return;
  const isBotPick = isBotKey(peerId);
  selectedPeerId = peerId;
  const menu = $('playerMenu');
  if (!menu) return;
  const dispName = isBotPick ? botLabel(peerId) : (av.playerName || 'Player');
  $('playerMenuName').textContent = `${dispName} Interact:`;
  const inSync = isBotPick
    ? isBotSynced(peerId)
    : (syncState.status === 'active' && (syncState.partnerId === peerId || syncState.members?.some((m) => m.id === peerId)));
  const syncBtn = $('btnPlayerSync');
  if (syncBtn) {
    syncBtn.textContent = inSync ? 'Un-Sync' : (isBotPick ? 'Sync with Bot' : 'Request Sync');
    syncBtn.style.color = inSync ? '#ffa2a2' : '#a2ffa2';
  }
  const tagBtn = $('btnPlayerNametag');
  if (tagBtn && av.label) {
    tagBtn.textContent = av.label.visible ? 'Hide Nametag' : 'Show Nametag';
  }
  menu.classList.remove('is-hidden');
  menu.style.left = `${clientX}px`;
  menu.style.top = `${clientY}px`;
}

function handleCanvasPick(clientX, clientY) {
  if (activePlaceSlug === 'sword') {
    toolSystem.activateEquipped(getPlaceCtx());
    return;
  }
  const hasBots = BOT_KEYS.some((k) => Boolean(bots[k]));
  if (peers.size === 0 && !hasBots) {
    closePlayerMenu();
    return;
  }
  pickNdc.x = (clientX / innerWidth) * 2 - 1;
  pickNdc.y = -(clientY / innerHeight) * 2 + 1;
  pickRaycaster.setFromCamera(pickNdc, camera);
  let bestId = null;
  let bestDist = Infinity;
  for (const [id, av] of peers.entries()) {
    const hits = pickRaycaster.intersectObject(av.root, true);
    if (hits.length > 0 && hits[0].distance < bestDist) {
      bestDist = hits[0].distance;
      bestId = id;
    }
  }
  for (const key of BOT_KEYS) {
    const b = bots[key];
    if (!b) continue;
    const hits = pickRaycaster.intersectObject(b.avatar.root, true);
    if (hits.length > 0 && hits[0].distance < bestDist) {
      bestDist = hits[0].distance;
      bestId = key;
    }
  }
  if (bestId && bestId !== selectedPeerId) openPlayerMenu(bestId, clientX, clientY);
  else closePlayerMenu();
}

function showSyncInvite(fromId, fromName) {
  pendingInviteFrom = { fromId, fromName };
  const modal = $('syncInviteModal');
  if (!modal) return;
  $('syncInviteText').textContent = `${fromName} invites you to Sync`;
  modal.classList.remove('is-hidden');
}

function hideSyncInvite() {
  pendingInviteFrom = null;
  $('syncInviteModal')?.classList.add('is-hidden');
}

$('btnPlayerNametag')?.addEventListener('click', () => {
  const av = getPickAvatarById(selectedPeerId);
  if (av?.label) {
    av.label.visible = !av.label.visible;
    $('btnPlayerNametag').textContent = av.label.visible ? 'Hide Nametag' : 'Show Nametag';
  }
});
$('btnPlayerSync')?.addEventListener('click', () => {
  const pid = selectedPeerId;
  closePlayerMenu();
  if (!pid) return;
  if (isBotKey(pid)) {
    toggleBotSync(!isBotSynced(pid), pid);
    return;
  }
  if (syncState.status === 'active' && (syncState.partnerId === pid || syncState.members?.some((m) => m.id === pid))) {
    net?.syncStop?.();
  } else {
    net?.syncInvite?.(pid);
  }
});

$('btnSyncAccept')?.addEventListener('click', () => {
  if (!pendingInviteFrom) return;
  const { fromId } = pendingInviteFrom;
  hideSyncInvite();
  net?.syncRespond?.(fromId, true);
});

$('btnSyncDecline')?.addEventListener('click', () => {
  if (!pendingInviteFrom) return;
  const { fromId } = pendingInviteFrom;
  hideSyncInvite();
  net?.syncRespond?.(fromId, false);
});

$('btnSyncCloser')?.addEventListener('click', () => {
  syncDistAdjust = Math.max(-1.2, Math.round((syncDistAdjust - 0.2) * 10) / 10);
});
$('btnSyncFarther')?.addEventListener('click', () => {
  syncDistAdjust = Math.min(2.0, Math.round((syncDistAdjust + 0.2) * 10) / 10);
});

$('btnSyncStop')?.addEventListener('click', () => {
  if (hasSyncedBots()) {
    for (const k of BOT_KEYS) {
      botSyncSet.delete(k);
      if (bots[k]) bots[k].avatar.sync = null;
    }
    updateBotUI();
    note('All Bots Sync disabled');
    return;
  }
  if (syncState.status === 'inviting' && syncState.partnerId) {
    net?.syncCancel?.(syncState.partnerId);
    syncState = { status: 'idle', partnerId: null, partnerName: '', role: null, anchorId: null, members: [] };
    updateSyncUI();
  } else if (syncState.status === 'active') {
    net?.syncStop?.();
  }
});

const MULTI_ANIM_GROUPS = [
  [{ id: '3SlamM', role: 'm' }, { id: '3SlamF(1)', role: 'f' }, { id: '3SlamF(2)', role: 'f' }],
  [{ id: 'Blowing%StrokingM', role: 'm' }, { id: 'Blowing%StrokingF(1)', role: 'f' }, { id: 'Blowing%StrokingF(2)', role: 'f' }],
  [{ id: 'BlowingM', role: 'm' }, { id: 'BlowingF(1)', role: 'f' }, { id: 'BlowingF(2)', role: 'f' }],
  [{ id: 'Blowingv2M', role: 'm' }, { id: 'Blowingv2F(1)', role: 'f' }, { id: 'Blowingv2F(2)', role: 'f' }],
  [{ id: 'CarriedF', role: 'f' }, { id: 'CarriedM(1)', role: 'm' }, { id: 'CarriedM(2)', role: 'm' }],
  [{ id: 'DoggyF', role: 'f' }, { id: 'DoggyM(1)', role: 'm' }, { id: 'DoggyM(2)', role: 'm' }],
  [{ id: 'LayingPoundingF', role: 'f' }, { id: 'LayingPoundingM(1)', role: 'm' }, { id: 'LayingPoundingM(2)', role: 'm' }],
  [{ id: 'PressingM', role: 'm' }, { id: 'PressingF(1)', role: 'f' }, { id: 'PressingF(2)', role: 'f' }],
  [{ id: 'DeepGluckM', role: 'm' }, { id: 'DeepGluckF1', role: 'f' }, { id: 'DeepGluckF2', role: 'f' }],
  [{ id: 'RidingM', role: 'm' }, { id: 'RidingF(1)', role: 'f' }, { id: 'RidingF(2)', role: 'f' }],
  [{ id: '3 doggy synchro female', role: 'f' }, { id: '3 doggy synchro male1', role: 'm' }, { id: '3 doggy synchro male2', role: 'm' }],
  [{ id: 'SSN1-1', role: 'm' }, { id: 'SSN1-2', role: 'f' }, { id: 'SSN1-3', role: 'f' }, { id: 'SSN1-4', role: 'm' }],
  [{ id: 'SSN2-1', role: 'm' }, { id: 'SSN2-2', role: 'f' }, { id: 'SSN2-3', role: 'f' }],
  [{ id: 'SSN3-1', role: 'm' }, { id: 'SSN3-2', role: 'f' }, { id: 'SSN3-3', role: 'f' }],
  [{ id: 'SSN4-1', role: 'm' }, { id: 'SSN4-2', role: 'f' }, { id: 'SSN4-3', role: 'f' }],
  [{ id: 'NNS1-1', role: 'f' }, { id: 'NNS1-2', role: 'm' }, { id: 'NNS1-3', role: 'm' }],
  [{ id: 'DBlow-1', role: 'm' }, { id: 'DBlow-2', role: 'f' }, { id: 'DBlow-3', role: 'f' }],
  [{ id: '3PersonStandingBlow1', role: 'm' }, { id: '3PersonStandingBlow2', role: 'f' }, { id: '3PersonStandingBlow3', role: 'f' }],
  [{ id: 'trioF', role: 'f' }, { id: 'trio1', role: 'm' }, { id: 'trio2', role: 'm' }],
  [{ id: 'trioencuatroF', role: 'f' }, { id: 'trioencuatro1', role: 'm' }, { id: 'trioencuatro2', role: 'm' }],
  ['suck it F', 'suck it 1', 'suck it 2'].map((id, i) => ({ id, role: i === 0 ? 'f' : 'm' })),
  [{ id: 'Train 1', role: 'm' }, { id: 'Train 2', role: 'f' }, { id: 'Train 3', role: 'm' }],
  [{ id: 'TrainV2 1', role: 'm' }, { id: 'TrainV2 2', role: 'f' }, { id: 'TrainV2 3', role: 'm' }],
  [{ id: '4some F', role: 'f' }, { id: '4some 1', role: 'm' }, { id: '4some 2', role: 'm' }, { id: '4some 3', role: 'm' }],
];

function findMultiGroup(animId) {
  const sid = String(animId);
  return MULTI_ANIM_GROUPS.find((g) => g.some((x) => x.id === sid)) || null;
}

function buildSyncedRoles(clickedAnimId, participantCount) {
  const sid = String(clickedAnimId);
  const multi = findMultiGroup(sid);
  if (multi) {
    const clicked = multi.find((x) => x.id === sid);
    const rest = multi.filter((x) => x.id !== sid);
    const ordered = [clicked, ...rest];
    const roles = [];
    for (let i = 0; i < participantCount; i++) {
      const item = ordered[i % ordered.length];
      roles.push({ animId: item.id, role: item.role });
    }
    return { isMulti: true, roles };
  }
  const pair = findPairedWowieAnim(sid);
  const myRole = pair?.myRole || 'm';
  const partnerRole = myRole === 'm' ? 'f' : 'm';
  const partnerAnimId = pair?.partnerAnimId || sid;
  const roles = [{ animId: sid, role: myRole }];
  for (let i = 1; i < participantCount; i++) {
    roles.push({ animId: partnerAnimId, role: partnerRole });
  }
  return { isMulti: false, roles };
}

function normPairLabel(s) {
  return String(s || '').toLowerCase()
    .replace(/\s*\([^)]*\)\s*$/i, '')
    .replace(/[\s_-]*(?:male|female|mal|fem|[mf]|\d+)$/i, '')
    .replace(/[^a-z0-9]/g, '');
}

function normPairId(s) {
  return String(s || '').toLowerCase()
    .replace(/(?:_ga|_ra)$/i, '')
    .replace(/^(?:mal|fem|male|female)/i, '')
    .replace(/(?:male|female|mal|fem|ma|fe|[mf]|\d+)$/i, '')
    .replace(/[^a-z0-9]/g, '');
}

function findPairedWowieAnim(animId) {
  const lists = wowieAnimData?.lists;
  if (!lists) return null;
  const sid = String(animId);
  const men = lists.Men_List || [];
  const women = lists.Women_List || [];

  const swapId = (id, toFemale) => {
    if (toFemale) {
      return id
        .replace(/_Ga$/i, '_Ra')
        .replace(/^Mal(?=[A-Z])/g, 'Fem')
        .replace(/Male$/i, 'Female')
        .replace(/Mal$/i, 'Fem')
        .replace(/ma$/i, 'fe')
        .replace(/M$/, 'F')
        .replace(/1$/, '2');
    }
    return id
      .replace(/_Ra$/i, '_Ga')
      .replace(/^Fem(?=[A-Z])/g, 'Mal')
      .replace(/Female$/i, 'Male')
      .replace(/Fem$/i, 'Mal')
      .replace(/fe$/i, 'ma')
      .replace(/F$/, 'M')
      .replace(/2$/, '1');
  };

  const inMen = men.find((x) => String(x.id) === sid);
  if (inMen) {
    const swapped = swapId(sid, true);
    let partner = swapped !== sid ? women.find((x) => String(x.id) === swapped) : null;
    if (!partner) partner = women.find((x) => String(x.id) === `${sid}F` || String(x.id) === `${sid}2`);
    if (!partner) {
      const kl = normPairLabel(inMen.label);
      const ki = normPairId(inMen.id);
      const candidates = women.filter((x) => (kl && normPairLabel(x.label) === kl) || (ki && normPairId(x.id) === ki));
      candidates.sort((a, c) => Math.abs(Number(a.id) - Number(sid)) - Math.abs(Number(c.id) - Number(sid)));
      partner = candidates[0] || null;
    }
    return { myRole: 'm', partnerAnimId: partner ? String(partner.id) : sid };
  }

  const inWomen = women.find((x) => String(x.id) === sid);
  if (inWomen) {
    const swapped = swapId(sid, false);
    let partner = swapped !== sid ? men.find((x) => String(x.id) === swapped) : null;
    if (!partner && sid.endsWith('F')) partner = men.find((x) => String(x.id) === sid.slice(0, -1));
    if (!partner) {
      const kl = normPairLabel(inWomen.label);
      const ki = normPairId(inWomen.id);
      const candidates = men.filter((x) => (kl && normPairLabel(x.label) === kl) || (ki && normPairId(x.id) === ki));
      candidates.sort((a, c) => Math.abs(Number(a.id) - Number(sid)) - Math.abs(Number(c.id) - Number(sid)));
      partner = candidates[0] || null;
    }
    return { myRole: 'f', partnerAnimId: partner ? String(partner.id) : sid };
  }

  return { myRole: 'm', partnerAnimId: sid };
}

const ANIM_QUEUE_KEY = 'morph-test:animQueue';
function loadAnimQueue() {
  try {
    const arr = JSON.parse(localStorage.getItem(ANIM_QUEUE_KEY) || '[]');
    return Array.isArray(arr) ? arr.filter((x) => x && x.id) : [];
  } catch { return []; }
}

const playlistState = {
  enabled: false,
  autoCum: false,
  timer: 0,
  cumFiredForCycle: false,
  idx: 0,
  queue: loadAnimQueue(), // [{ id, label, color, sec, cum }]
};

function saveAnimQueue() {
  try { localStorage.setItem(ANIM_QUEUE_KEY, JSON.stringify(playlistState.queue)); } catch {}
}

function isPairedOrMultiAnim(animId) {
  const sid = String(animId);
  if (findMultiGroup(sid)) return true;
  const pair = findPairedWowieAnim(sid);
  return Boolean(pair && pair.partnerAnimId && pair.partnerAnimId !== sid);
}

function getPlaylistPool() {
  if (playlistState.queue.length > 0) return playlistState.queue;
  if (!wowieAnimData?.lists) return [];
  const all = wowieAnimData.lists.All_List || [];
  let raw = [];
  if (activeAnimGenre === 'Fav_List' || (!activeAnimGenre && favAnims.size > 0)) {
    raw = all.filter((it) => favAnims.has(String(it.id)));
  } else {
    raw = wowieAnimData.lists[activeAnimGenre] || all;
  }
  const seenPairs = new Set();
  const out = [];
  for (const it of raw) {
    const sid = String(it.id);
    if (!isPairedOrMultiAnim(sid)) continue;
    const pair = findPairedWowieAnim(sid);
    const pairKey = pair?.partnerAnimId ? [sid, pair.partnerAnimId].sort().join('|') : sid;
    if (seenPairs.has(pairKey)) continue;
    seenPairs.add(pairKey);
    out.push(it);
  }
  return out;
}

function playWowieAnimById(id, { toggleIfSame = true } = {}) {
  const spd = Math.max(0.1, Math.min(5, Number($('animSpeed')?.value) || 1));
  const ctx = getEditCtx();

  if (!ctx.isBot && syncState.status === 'active') {
    if (toggleIfSame && local.emote?.id === id) {
      net?.syncEmote?.({ animId: null, partnerAnimId: null });
    } else {
      const members = syncState.members?.length ? syncState.members : [{ id: myId }, { id: syncState.partnerId }];
      const orderedIds = [myId, ...members.map((m) => m.id).filter((mid) => mid && mid !== myId)];
      const plan = buildSyncedRoles(id, orderedIds.length);
      const assignments = orderedIds.map((mid, i) => ({
        id: mid,
        animId: plan.roles[i].animId,
        role: plan.roles[i].role,
        isMulti: plan.isMulti,
      }));
      net?.syncEmote?.({
        animId: id,
        isMulti: plan.isMulti,
        assignments,
        myRole: plan.roles[0].role,
        partnerAnimId: plan.roles[1]?.animId || id,
        speed: spd,
      });
    }
    return;
  }

  const av = ctx.avatar;
  if (toggleIfSame && av.emote?.id === id) {
    av.emote = null;
    av.emoteState = null;
    if (hasSyncedBots()) {
      if (ctx.isBot) {
        local.emote = null;
        local.emoteState = null;
      }
      applyBotSyncEmotes(null);
    }
  } else {
    av.emote = { id, speed: spd };
    av.emoteState = null;
    if (hasSyncedBots()) {
      if (ctx.isBot) {
        const plan = buildSyncedRoles(id, getSyncedBots().length + 1);
        local.emote = { id: plan.roles[1]?.animId || id, speed: spd };
        local.emoteState = null;
        applyBotSyncEmotes(local.emote.id, spd);
      } else {
        applyBotSyncEmotes(id, spd);
      }
    }
  }
  if (!ctx.isBot) net?.setEmote?.(local.emote);
  if (hasSyncedBots()) updateSyncUI();
  renderAnimList();
}

function renderAnimQueue() {
  const box = $('animQueueBox');
  const list = $('animQueueList');
  const title = $('animQueueTitle');
  if (!box || !list) return;
  if (!playlistState.queue.length) {
    box.classList.add('is-hidden');
    return;
  }
  box.classList.remove('is-hidden');
  if (title) title.textContent = `QUEUE (${playlistState.queue.length})`;
  list.innerHTML = playlistState.queue.map((q, i) => {
    const isCur = playlistState.enabled && playlistState.idx === i;
    return `<div class="anim-qrow${isCur ? ' is-active' : ''}" data-q-idx="${i}">` +
      `<span class="anim-qrow__name" style="color:${escapeHtml(q.color || '#fff')}">${i + 1}. ${escapeHtml(q.label || q.id)}</span>` +
      `<input class="anim-qrow__sec" type="number" min="3" max="180" value="${Number(q.sec) || 15}" data-q-sec="${i}" title="Seconds" />` +
      `<button class="anim-qrow__btn${q.cum ? ' is-on' : ''}" type="button" data-q-cum="${i}" title="Cum before next">💦</button>` +
      `<button class="anim-qrow__btn" type="button" data-q-up="${i}" title="Up">↑</button>` +
      `<button class="anim-qrow__btn" type="button" data-q-del="${i}" title="Remove">✕</button>` +
      `</div>`;
  }).join('');
}

function stepAnimPlaylist(dt) {
  if (!playlistState.enabled) return;
  const pool = getPlaylistPool();
  if (!pool.length) return;
  const curItem = pool[playlistState.idx % pool.length];
  const interval = Math.max(3, Math.min(180, Number(curItem?.sec) || Number($('animPlaylistSec')?.value) || 15));
  const wantCum = Boolean(curItem?.cum ?? playlistState.autoCum);
  playlistState.timer += dt;
  if (wantCum && !playlistState.cumFiredForCycle && playlistState.timer >= Math.max(1.5, interval - 3.5)) {
    playlistState.cumFiredForCycle = true;
    triggerCumWithSlowdown(local);
  }
  if (playlistState.timer >= interval) {
    playlistState.timer = 0;
    playlistState.cumFiredForCycle = false;
    playlistState.idx = (playlistState.idx + 1) % pool.length;
    playWowieAnimById(String(pool[playlistState.idx].id), { toggleIfSame: false });
    if (playlistState.queue.length) renderAnimQueue();
  }
}

function renderAnimList() {
  const listEl = $('animList');
  const nothingEl = $('animNothing');
  if (!listEl || !nothingEl) return;
  for (const btn of $('animGenres')?.querySelectorAll('.anim-gbtn') || []) {
    btn.classList.toggle('is-active', btn.dataset.genre === activeAnimGenre);
  }
  if (!activeAnimGenre || !wowieAnimData?.lists) {
    nothingEl.classList.remove('is-hidden');
    listEl.classList.add('is-hidden');
    return;
  }
  nothingEl.classList.add('is-hidden');
  listEl.classList.remove('is-hidden');
  const q = String($('animSearch')?.value || '').trim().toLowerCase();
  const srcList = activeAnimGenre === 'Fav_List'
    ? (wowieAnimData.lists.All_List || []).filter((it) => favAnims.has(String(it.id)))
    : (wowieAnimData.lists[activeAnimGenre] || []);
  const seenIds = new Set();
  const items = [];
  for (const it of srcList) {
    const sid = String(it.id);
    if (activeAnimGenre === 'Fav_List') {
      if (seenIds.has(sid)) continue;
      seenIds.add(sid);
    }
    if (!q || it.label.toLowerCase().includes(q) || sid.toLowerCase().includes(q)) {
      items.push(it);
    }
  }
  items.sort((a, b) => {
    const af = favAnims.has(String(a.id)) ? 0 : 1;
    const bf = favAnims.has(String(b.id)) ? 0 : 1;
    if (af !== bf) return af - bf;
    return (a.order - b.order) || a.label.localeCompare(b.label);
  });
  if (!items.length) {
    listEl.innerHTML = `<div style="font-size:11px;opacity:.6;padding:8px;text-align:center">${activeAnimGenre === 'Fav_List' ? 'No favorite animations yet (click ☆)' : 'No animations'}</div>`;
    return;
  }
  const av = getEditAvatar();
  listEl.innerHTML = items.map((it) => {
    const sid = String(it.id);
    const playing = av.emote?.id === sid;
    const isFav = favAnims.has(sid);
    return `<button class="anim-item${playing ? ' is-playing' : ''}" type="button" data-anim-id="${escapeHtml(sid)}" style="color:${escapeHtml(it.color || '#fff')}"><span>${escapeHtml(it.label)}</span><span style="display:flex;gap:4px;align-items:center;"><span class="fav-star" data-queue-add="${escapeHtml(sid)}" data-queue-label="${escapeHtml(it.label)}" data-queue-color="${escapeHtml(it.color || '#fff')}" title="Add to Queue">＋</span><span class="fav-star${isFav ? ' is-fav' : ''}" data-fav-anim="${escapeHtml(sid)}">${isFav ? '★' : '☆'}</span></span></button>`;
  }).join('');
}

$('animGenres')?.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-genre]');
  if (!btn) return;
  activeAnimGenre = btn.dataset.genre;
  renderAnimList();
});

$('animSearch')?.addEventListener('input', renderAnimList);

$('btnAnimPlaylist')?.addEventListener('click', () => {
  playlistState.enabled = !playlistState.enabled;
  playlistState.timer = 0;
  playlistState.cumFiredForCycle = false;
  const btn = $('btnAnimPlaylist');
  if (btn) {
    btn.textContent = `Auto: ${playlistState.enabled ? 'ON' : 'OFF'}`;
    btn.classList.toggle('is-on', playlistState.enabled);
  }
  if (playlistState.enabled) {
    const pool = getPlaylistPool();
    if (pool.length) {
      playlistState.idx = 0;
      playWowieAnimById(String(pool[0].id), { toggleIfSame: false });
    } else {
      note('No animations in current list/favorites for Auto-Play');
    }
  }
});

$('btnAnimAutoCum')?.addEventListener('click', () => {
  playlistState.autoCum = !playlistState.autoCum;
  $('btnAnimAutoCum')?.classList.toggle('is-on', playlistState.autoCum);
});

$('btnAnimLiveCam')?.addEventListener('click', () => {
  setLiveCam(!smartCam.live);
});

$('btnAnimQueueClear')?.addEventListener('click', () => {
  playlistState.queue = [];
  playlistState.idx = 0;
  saveAnimQueue();
  renderAnimQueue();
});

$('animQueueList')?.addEventListener('click', (e) => {
  const cumBtn = e.target.closest('[data-q-cum]');
  if (cumBtn) {
    const i = Number(cumBtn.dataset.qCum);
    if (playlistState.queue[i]) {
      playlistState.queue[i].cum = !playlistState.queue[i].cum;
      saveAnimQueue();
      renderAnimQueue();
    }
    return;
  }
  const upBtn = e.target.closest('[data-q-up]');
  if (upBtn) {
    const i = Number(upBtn.dataset.qUp);
    if (i > 0 && playlistState.queue[i]) {
      [playlistState.queue[i - 1], playlistState.queue[i]] = [playlistState.queue[i], playlistState.queue[i - 1]];
      saveAnimQueue();
      renderAnimQueue();
    }
    return;
  }
  const delBtn = e.target.closest('[data-q-del]');
  if (delBtn) {
    const i = Number(delBtn.dataset.qDel);
    playlistState.queue.splice(i, 1);
    if (playlistState.idx >= playlistState.queue.length) playlistState.idx = 0;
    saveAnimQueue();
    renderAnimQueue();
  }
});

$('animQueueList')?.addEventListener('change', (e) => {
  const secIn = e.target.closest('[data-q-sec]');
  if (!secIn) return;
  const i = Number(secIn.dataset.qSec);
  if (playlistState.queue[i]) {
    playlistState.queue[i].sec = Math.max(3, Math.min(180, Number(secIn.value) || 15));
    saveAnimQueue();
  }
});

renderAnimQueue();

$('animList')?.addEventListener('click', (e) => {
  const qAdd = e.target.closest('[data-queue-add]');
  if (qAdd) {
    e.stopPropagation();
    const defSec = Math.max(3, Math.min(180, Number($('animPlaylistSec')?.value) || 15));
    playlistState.queue.push({
      id: qAdd.dataset.queueAdd,
      label: qAdd.dataset.queueLabel || qAdd.dataset.queueAdd,
      color: qAdd.dataset.queueColor || '#fff',
      sec: defSec,
      cum: false,
    });
    saveAnimQueue();
    renderAnimQueue();
    note(`Added "${qAdd.dataset.queueLabel}" to Queue`);
    return;
  }
  const star = e.target.closest('[data-fav-anim]');
  if (star) {
    e.stopPropagation();
    const fid = star.dataset.favAnim;
    if (favAnims.has(fid)) favAnims.delete(fid);
    else favAnims.add(fid);
    saveSetStorage(FAV_ANIMS_KEY, favAnims);
    renderAnimList();
    return;
  }
  const btn = e.target.closest('[data-anim-id]');
  if (!btn) return;
  playWowieAnimById(btn.dataset.animId, { toggleIfSame: true });
});

function fireAvatarCum(avatar, count = 1) {
  if (!avatar) return;
  const targetAvatars = [];
  if (local !== avatar) targetAvatars.push(local);
  for (const p of peers.values()) {
    if (p !== avatar) targetAvatars.push(p);
  }
  for (const k of BOT_KEYS) {
    if (bots[k]?.avatar && bots[k].avatar !== avatar) targetAvatars.push(bots[k].avatar);
  }

  const hasDick = Boolean(avatar.slots?.get('dick')?.sections?.length);
  const hasPussy = Boolean(avatar.slots?.get('pussy')?.sections?.length);
  // If the dick tip is inside a partner's torso, inflate their belly directly
  // instead of spawning an external strand from the shader-clipped tip.
  if (hasDick && avatar._penetratingTarget) {
    const tgt = avatar._penetratingTarget;
    tgt._cumFill = Math.min(1, (tgt._cumFill || 0) + 0.06);
  }

  const modes = [];
  if (hasDick && !avatar._penetratingTarget) modes.push({ squirt: false, fn: getAvatarCumOriginAndDir });
  if (hasPussy || !hasDick) modes.push({ squirt: true, fn: getAvatarSquirtOriginAndDir });

  for (const mode of modes) {
    const { origin, dir } = mode.fn(avatar);
    for (let i = 0; i < count; i += 1) {
      const spread = new THREE.Vector3(
        (Math.random() - 0.5) * 0.16,
        (Math.random() - 0.3) * 0.14,
        (Math.random() - 0.5) * 0.16,
      );
      const speed = (mode.squirt ? 7.5 : 9) + Math.random() * 4;
      const vel = dir.clone().add(spread).normalize().multiplyScalar(speed);
      spawnCumshot(scene, origin, vel, {
        targetAvatars,
        squirt: mode.squirt,
      });
    }
  }
}

function startCumOnAvatar(av) {
  if (!av) return;
  if (!av._cumState) {
    const hasEmote = Boolean(av.emote?.id);
    const origSpeed = hasEmote ? (av.emote.speed || 1) : null;
    av._cumState = { shotsLeft: 5, shotTimer: 0, origSpeed, restoreTimer: 4.0 };
    if (hasEmote) {
      av.emote = { ...av.emote, speed: origSpeed * 0.5 };
    }
  } else {
    av._cumState.shotsLeft = 5;
    av._cumState.restoreTimer = 4.0;
  }
}

function triggerCumWithSlowdown(av) {
  if (!av) return;
  startCumOnAvatar(av);
  if (hasSyncedBots()) {
    if (av === local) {
      for (const b of getSyncedBots()) startCumOnAvatar(b.avatar);
    } else {
      startCumOnAvatar(local);
    }
  }
}

let cumAuraBuildup = 0;
let cumAuraCur = 0;
let lastAuraSent = -1;

function updateCumVisuals(dt) {
  const activeCum = Boolean(local._cumState);
  const playingAnim = Boolean(local.emote?.id);
  if (playingAnim) {
    cumAuraBuildup = Math.min(0.58, cumAuraBuildup + dt * 0.045);
  } else {
    cumAuraBuildup = Math.max(0, cumAuraBuildup - dt * 0.6);
  }
  const targetAura = activeCum ? 1.0 : (playingAnim ? cumAuraBuildup : 0);
  const auraRate = activeCum ? 5.5 : 2.5;
  cumAuraCur += (targetAura - cumAuraCur) * Math.min(1, dt * auraRate);
  if (Math.abs(cumAuraCur - lastAuraSent) > 0.004) {
    lastAuraSent = cumAuraCur;
    const auraEl = $('cumAura');
    if (auraEl) auraEl.style.opacity = cumAuraCur.toFixed(3);
  }

  const targetFov = activeCum ? 50 : 70;
  if (Math.abs(camera.fov - targetFov) > 0.05) {
    camera.fov += (targetFov - camera.fov) * Math.min(1, dt * 4);
    camera.updateProjectionMatrix();
  }
}

$('btnCumBurst')?.addEventListener('click', () => {
  const ctx = getEditCtx();
  triggerCumWithSlowdown(ctx.avatar);
});

$('btnAnimStop')?.addEventListener('click', () => {
  const ctx = getEditCtx();
  if (!ctx.isBot && syncState.status === 'active') {
    net?.syncEmote?.({ animId: null, partnerAnimId: null });
    return;
  }
  ctx.avatar.emote = null;
  ctx.avatar.emoteState = null;
  if (hasSyncedBots()) {
    if (ctx.isBot) {
      local.emote = null;
      local.emoteState = null;
    }
    applyBotSyncEmotes(null);
  }
  if (!ctx.isBot) net?.setEmote?.(null);
  renderAnimList();
});

$('animSpeed')?.addEventListener('change', () => {
  const spd = Math.max(0.1, Math.min(5, Number($('animSpeed')?.value) || 1));
  const ctx = getEditCtx();
  if (!ctx.isBot && syncState.status === 'active' && local.emote?.id) {
    const members = syncState.members?.length ? syncState.members : [{ id: myId }, { id: syncState.partnerId }];
    const orderedIds = [myId, ...members.map((m) => m.id).filter((mid) => mid && mid !== myId)];
    const plan = buildSyncedRoles(local.emote.id, orderedIds.length);
    const assignments = orderedIds.map((mid, i) => ({
      id: mid,
      animId: plan.roles[i].animId,
      role: plan.roles[i].role,
      isMulti: plan.isMulti,
    }));
    net?.syncEmote?.({
      animId: local.emote.id,
      isMulti: plan.isMulti,
      assignments,
      myRole: plan.roles[0].role,
      partnerAnimId: plan.roles[1]?.animId || local.emote.id,
      speed: spd,
    });
    return;
  }
  if (ctx.avatar.emote) {
    ctx.avatar.emote = { ...ctx.avatar.emote, speed: spd };
    if (hasSyncedBots()) {
      const others = ctx.isBot ? [local] : getSyncedBots().map((b) => b.avatar);
      for (const other of others) {
        if (other.emote) other.emote = { ...other.emote, speed: spd };
      }
    }
    if (!ctx.isBot) net?.setEmote?.(local.emote);
  }
});

function frame() {
  const dt = Math.min(clock.getDelta(), 0.1);

  stepAnimPlaylist(dt);
  stepMovement(dt);
  if (r6AnimData && !local._ragdoll) {
    stepAvatarAnim(local, r6AnimData, dt, localHorizSpeed, pos.y, velY, wowieAnimData, localGrounded);
  }
  stepSmartBones(local, dt);
  stepEffects(local, dt);
  for (const av of [local, ...BOT_KEYS.map((k) => bots[k]?.avatar)]) {
    const cs = av?._cumState;
    if (!cs) continue;
    if (cs.shotsLeft > 0) {
      cs.shotTimer -= dt;
      if (cs.shotTimer <= 0) {
        cs.shotTimer = 0.8;
        cs.shotsLeft -= 1;
        fireAvatarCum(av, 1);
      }
    }
    cs.restoreTimer -= dt;
    if (cs.restoreTimer <= 0) {
      if (av.emote?.id && cs.origSpeed != null) av.emote = { ...av.emote, speed: cs.origSpeed };
      if (hasSyncedBots()) {
        const others = av === local ? getSyncedBots().map((b) => b.avatar) : [local];
        for (const other of others) {
          if (other?.emote?.id && other._cumSavedSpeed != null) {
            other.emote = { ...other.emote, speed: other._cumSavedSpeed };
            delete other._cumSavedSpeed;
          }
        }
      }
      av._cumState = null;
    }
  }
const _clipInvTorso = new THREE.Matrix4();
const _clipOwnerLocal = new THREE.Vector3();
const _clipOwnerWorld = new THREE.Vector3();
const _clipTipCheck = new THREE.Vector3();
const _clipMin = new THREE.Vector3();
const _clipMax = new THREE.Vector3();

function updateAllDickClips(dt) {
  const allAvs = [local];
  for (const p of peers.values()) allAvs.push(p);
  for (const k of BOT_KEYS) {
    if (bots[k]?.avatar) allAvs.push(bots[k].avatar);
  }

  for (const a of allAvs) {
    if (a) a._isPlugged = false;
  }

  for (const av of allAvs) {
    if (!av?.root?.visible || !av.slots?.get('dick')?.sections?.length) {
      if (av) av._penetratingTarget = null;
      continue;
    }
    av.nodes.torso.getWorldPosition(_clipOwnerWorld);

    let bestTarget = null;
    let bestDistSq = 12; // ~3.5 studs
    for (const target of allAvs) {
      if (target === av || !target?.root?.visible || !target.nodes?.torso) continue;
      const tPos = new THREE.Vector3();
      target.nodes.torso.getWorldPosition(tPos);
      const dSq = _clipOwnerWorld.distanceToSquared(tPos);
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestTarget = target;
      }
    }

    if (!bestTarget) {
      av._penetratingTarget = null;
      setAvatarDickClip(av, null, null, null, null);
      continue;
    }

    bestTarget.nodes.torso.updateMatrixWorld(false);
    _clipInvTorso.copy(bestTarget.nodes.torso.matrixWorld).invert();
    _clipOwnerLocal.copy(_clipOwnerWorld).applyMatrix4(_clipInvTorso);

    // Проверяем, вошёл ли кончик дика внутрь торса/таза партнёра
    const { origin: tipOrigin } = getAvatarCumOriginAndDir(av);
    _clipTipCheck.copy(tipOrigin).applyMatrix4(_clipInvTorso);
    const isInside = (
      Math.abs(_clipTipCheck.x) < 1.1 &&
      _clipTipCheck.y > -1.35 &&
      _clipTipCheck.y < 0.85 &&
      _clipTipCheck.z > -0.75 &&
      _clipTipCheck.z < 0.85
    );
    if (isInside) {
      av._penetratingTarget = bestTarget;
      bestTarget._isPlugged = true;
    } else {
      av._penetratingTarget = null;
    }

    // Обрезаем всё внутри торса и с противоположной от входа стороны, чтобы кончик не торчал насквозь
    _clipMin.set(-1.1, _clipOwnerLocal.y < -0.5 ? -1.02 : -3.0, _clipOwnerLocal.z >= 0 ? -3.0 : -0.52);
    _clipMax.set(1.1, _clipOwnerLocal.y < -0.5 ? 3.0 : 1.05, _clipOwnerLocal.z >= 0 ? 0.52 : 3.0);
    // Hide the intersecting part of the rod through its mesh shader only while
    // an emote is playing and the tip is actually inside the target torso.
    if (av.emote?.id && isInside) {
      setAvatarDickClip(av, bestTarget.nodes.torso, camera, _clipMin, _clipMax);
    } else {
      setAvatarDickClip(av, null, null, null, null);
    }
  }

  // Надувание живота от кончи и постепенное вытекание, когда дик вытащен
  for (const av of allAvs) {
    if (!av?.nodes?.torso) continue;
    const fill = av._cumFill || 0;
    if (fill > 0.005 && !av._isPlugged) {
      av._cumFill = Math.max(0, fill - dt * 0.14);
      av._cumLeakTimer = (av._cumLeakTimer ?? 0.2) - dt;
      if (av._cumLeakTimer <= 0) {
        av._cumLeakTimer = 0.42 + Math.random() * 0.25;
        const { origin, dir } = getAvatarSquirtOriginAndDir(av);
        const leakVel = dir.clone().multiplyScalar(1.4 + Math.random() * 1.2);
        leakVel.y -= 1.2;
        spawnCumshot(scene, origin, leakVel, {
          targetAvatars: allAvs.filter((x) => x !== av),
          squirt: false,
        });
      }
    }
    av._cumFillVis = (av._cumFillVis ?? 0) + ((av._cumFill || 0) - (av._cumFillVis ?? 0)) * Math.min(1, dt * 12);
    setAvatarBellyInflation(av, av._cumFillVis);
  }
}

  stepCumshots(dt);
  updateCumVisuals(dt);
  updateAllDickClips(dt);
  stepHoverPreview(dt);

  for (const [peerId, avatar] of peers.entries()) {
    if (avatar._ragdoll) continue;
    let peerHoriz = 0;
    let peerVelY = 0;
    const anchorId = avatar.sync?.anchorId || avatar.sync?.partnerId;
    if (avatar.sync && anchorId && peerId !== anchorId && (avatar.sync.isMulti || avatar.sync.role === 'f')) {
      const anchor = anchorId === myId ? local : peers.get(anchorId);
      if (anchor) {
        const anchorRole = anchor.sync?.role || (avatar.sync.role === 'f' ? 'm' : 'f');
        positionSyncedToAnchor(avatar, avatar.sync.role, anchor, anchorRole);
      }
    } else {
      if (avatar.target) {
        const dx = avatar.target.x - avatar.root.position.x;
        const dz = avatar.target.z - avatar.root.position.z;
        const dy = avatar.target.y - avatar.root.position.y;
        const invDt = dt > 1e-4 ? 1 / dt : 0;
        peerHoriz = Math.hypot(dx, dz) * Math.min(invDt, 12);
        peerVelY = dy * Math.min(invDt, 12);
        avatar.root.position.lerp(avatar.target, Math.min(1, dt * 12));
      }
      if (typeof avatar.targetYaw === 'number') {
        avatar.root.rotation.y = lerpAngle(avatar.root.rotation.y, avatar.targetYaw, Math.min(1, dt * 12));
      }
    }
    if (r6AnimData) {
      stepAvatarAnim(avatar, r6AnimData, dt, peerHoriz, avatar.root.position.y, peerVelY, wowieAnimData);
    }
    stepSmartBones(avatar, dt);
    stepEffects(avatar, dt);
  }

  activePlaceRuntime.update?.(dt, getPlaceCtx());

  for (const bot of BOT_KEYS.map((k) => bots[k])) {
    if (!bot) continue;
    if (isBotSynced(bot.key) && local.emote?.id) {
      const localPlan = buildSyncedRoles(local.emote.id, 1);
      const localRole = localPlan.roles[0]?.role || 'm';
      const botRole = bot.avatar.sync?.role || (localRole === 'f' ? 'm' : 'f');
      positionSyncedToAnchor(bot.avatar, botRole, local, localRole);
      bot.pos.copy(bot.avatar.root.position);
      bot.yaw = bot.avatar.root.rotation.y;
      bot.velY = 0;
      bot.grounded = localGrounded;
    } else {
      bot.velY -= GRAVITY * dt;
      bot.pos.y += bot.velY * dt;
      const col = resolveMapCollision(bot.pos, bot.velY, 0.72 * bot.scale, false);
      bot.velY = col.velY;
      bot.grounded = col.grounded;
    }
    bot.avatar.root.position.copy(bot.pos);
    bot.avatar.root.rotation.y = bot.yaw;
    if (r6AnimData) {
      stepAvatarAnim(bot.avatar, r6AnimData, dt, 0, bot.pos.y, bot.velY, wowieAnimData, bot.grounded);
    }
    stepSmartBones(bot.avatar, dt);
    stepEffects(bot.avatar, dt);
  }

  const localAnchorId = local.sync?.anchorId || local.sync?.partnerId;
  if (local.sync && localAnchorId && localAnchorId !== myId && (local.sync.isMulti || local.sync.role === 'f')) {
    const anchor = peers.get(localAnchorId);
    if (anchor) {
      const anchorRole = anchor.sync?.role || (local.sync.role === 'f' ? 'm' : 'f');
      positionSyncedToAnchor(local, local.sync.role, anchor, anchorRole);
      pos.copy(local.root.position);
      yaw = local.root.rotation.y;
      velY = 0;
    }
  }

  orbit.dist = THREE.MathUtils.lerp(orbit.dist, orbit.targetDist, Math.min(1, dt * 14));
  if (local?.root) local.root.updateMatrixWorld(true);
  const localHeadObj = local?.parts?.Head || local?.nodes?.head;
  const headBlend = THREE.MathUtils.clamp((8.0 - orbit.dist) / 7.5, 0, 1);

  if (camMode === 2 && localHeadObj) {
    // Custom First Person: attached to front edge of the head/face, follows head rotation + unlocked mouse tilt
    localHeadObj.getWorldPosition(_headWorldPos);
    localHeadObj.getWorldQuaternion(_headWorldQuat);
    const headFwd = _camLookDir.set(0, 0, -1).applyQuaternion(_headWorldQuat).normalize();
    const headUp = _camUpDir.set(0, 1, 0).applyQuaternion(_headWorldQuat).normalize();

    camWanted.set(
      _headWorldPos.x + headFwd.x * (0.55 * PLAYER_SCALE) + headUp.x * (0.12 * PLAYER_SCALE),
      _headWorldPos.y + headFwd.y * (0.55 * PLAYER_SCALE) + headUp.y * (0.12 * PLAYER_SCALE),
      _headWorldPos.z + headFwd.z * (0.55 * PLAYER_SCALE) + headUp.z * (0.12 * PLAYER_SCALE),
    );

    customFpSmooth.yaw = THREE.MathUtils.lerp(customFpSmooth.yaw, -mouseLookNorm.x * 0.65, Math.min(1, dt * 10));
    customFpSmooth.pitch = THREE.MathUtils.lerp(customFpSmooth.pitch, -mouseLookNorm.y * 0.45, Math.min(1, dt * 10));
    _headEuler.set(customFpSmooth.pitch, customFpSmooth.yaw, 0, 'YXZ');
    _mouseOffsetQuat.setFromEuler(_headEuler);
    _camQuat.copy(_headWorldQuat).multiply(_mouseOffsetQuat);

    _camLookDir.set(0, 0, -1).applyQuaternion(_camQuat).normalize();
    _camUpDir.set(0, 1, 0).applyQuaternion(_camQuat).normalize();
    const horizLen = Math.hypot(_camLookDir.x, _camLookDir.z);
    if (horizLen > 1e-4) {
      camForwardYaw = Math.atan2(-_camLookDir.x, -_camLookDir.z);
    }
    camTarget.set(
      camWanted.x + _camLookDir.x * 4.0,
      camWanted.y + _camLookDir.y * 4.0,
      camWanted.z + _camLookDir.z * 4.0,
    );
    updateShiftLockUI();
  } else {
    if (camMode === 1 && localHeadObj) {
      localHeadObj.getWorldPosition(_headWorldPos);
      camTarget.copy(_headWorldPos);
    } else {
      const targetH = THREE.MathUtils.lerp(3.2, 4.45, headBlend) * PLAYER_SCALE;
      camTarget.set(pos.x, pos.y + targetH, pos.z);
    }
    if (shiftLock && !wheelFirstPerson) {
      const sh = 1.65 * PLAYER_SCALE * (1 - headBlend * 0.6);
      camTarget.x += Math.cos(orbit.yaw) * sh;
      camTarget.z -= Math.sin(orbit.yaw) * sh;
    }
    updateShiftLockUI();
    camWanted.set(
      camTarget.x + Math.sin(orbit.yaw) * Math.cos(orbit.pitch) * orbit.dist,
      camTarget.y + Math.sin(orbit.pitch) * orbit.dist,
      camTarget.z + Math.cos(orbit.yaw) * Math.cos(orbit.pitch) * orbit.dist,
    );
    if (!wheelFirstPerson) {
      clipCameraRay(camTarget, camWanted);
      if (camWanted.y < pos.y + 0.35) camWanted.y = pos.y + 0.35;
    }
  }

  const actualDist = camMode === 2 ? 0.5 : camTarget.distanceTo(camWanted);
  const camAlphaMode = camMode === 2 || actualDist <= 0.65 ? 'fp' : actualDist < 2.2 ? 'half' : 'normal';
  if (local.nodes?.head) {
    local.nodes.head.visible = camMode !== 2;
  }
  if (camAlphaMode !== local._camAlphaMode) {
    local._camAlphaMode = camAlphaMode;
    local.root.traverse((n) => {
      if (!n.isMesh || !n.material) return;
      const mats = Array.isArray(n.material) ? n.material : [n.material];
      for (const m of mats) {
        if (m.userData._camOrigTr === undefined) {
          m.userData._camOrigTr = m.transparent;
          m.userData._camOrigOp = m.opacity;
        }
        if (camAlphaMode === 'fp' && camMode !== 2) {
          m.transparent = true;
          m.opacity = 0;
          m.needsUpdate = true;
        } else if (camAlphaMode === 'half') {
          m.transparent = true;
          m.opacity = Math.min(m.userData._camOrigOp, 0.5);
          m.needsUpdate = true;
        } else {
          m.transparent = m.userData._camOrigTr;
          m.opacity = m.userData._camOrigOp;
          m.needsUpdate = true;
        }
      }
    });
  }
  const activeBotCam = botCameraKey ? bots[botCameraKey] : null;
  if (smartCam.live || smartCam.enabled) {
    stepSmartCamera(dt);
  } else if (activeBotCam) {
    const headObj = activeBotCam.avatar.parts?.Head;
    if (headObj) {
      headObj.getWorldPosition(camTarget);
    } else {
      camTarget.set(activeBotCam.pos.x, activeBotCam.pos.y + 4.45 * activeBotCam.scale, activeBotCam.pos.z);
    }
    const lookDist = 4.0;
    const lookAt = new THREE.Vector3(
      camTarget.x - Math.sin(orbit.yaw) * Math.cos(orbit.pitch) * lookDist,
      camTarget.y - Math.sin(orbit.pitch) * lookDist,
      camTarget.z - Math.cos(orbit.yaw) * Math.cos(orbit.pitch) * lookDist,
    );
    camera.position.copy(camTarget);
    camera.lookAt(lookAt);
    key.target.position.copy(activeBotCam.pos);
    key.position.set(activeBotCam.pos.x + 14, activeBotCam.pos.y + 26, activeBotCam.pos.z + 12);
  } else {
    camera.up.copy(camMode === 2 ? _camUpDir : _defaultCamUp);
    camera.position.copy(camWanted);
    camera.lookAt(camTarget);
    key.target.position.copy(pos);
    key.position.set(pos.x + 14, pos.y + 26, pos.z + 12);
  }

  // ── Обработчики меню ботов (привязаны ниже) ──

  const now = performance.now();
  if (net && now - lastSent >= 50) {
    lastSent = now;
    net.move([pos.x, pos.y, pos.z], yaw);
  }

  if (composer) composer.render();
  else renderer.render(scene, camera);

  if (selectedPeerId) {
    const menu = $('playerMenu');
    const av = getPickAvatarById(selectedPeerId);
    if (!av || !menu || menu.classList.contains('is-hidden')) {
      if (!av) closePlayerMenu();
    } else {
      const p3 = av.root.position.clone().add(new THREE.Vector3(0, 3.0, 0));
      p3.project(camera);
      if (p3.z > 1) {
        menu.style.display = 'none';
      } else {
        menu.style.display = 'flex';
        menu.style.left = `${(p3.x * 0.5 + 0.5) * innerWidth}px`;
        menu.style.top = `${(-p3.y * 0.5 + 0.5) * innerHeight}px`;
      }
    }
  }

  fpsAcc += dt;
  fpsFrames++;
  if (fpsAcc >= 0.5) {
    $('fps').textContent = `${Math.round(fpsFrames / fpsAcc)} fps`;
    fpsAcc = 0;
    fpsFrames = 0;
  }

  if (placeRunning) placeRafId = requestAnimationFrame(frame);
}

let restoredSkinPromise = Promise.resolve();
try {
  const savedNick = localStorage.getItem('morph-test:rblxNick');
  if (savedNick && $('rblxSkinInput')) $('rblxSkinInput').value = savedNick;
  const rawSkin = localStorage.getItem('morph-test:robloxSkin');
  if (rawSkin) {
    const savedSkin = JSON.parse(rawSkin);
    if (savedSkin && typeof savedSkin === 'object') {
      restoredSkinPromise = applyRobloxSkinData(local, savedSkin).then(() => {
        renderCatalogAcc();
        syncLocalRobloxSkin();
      }).catch((error) => console.warn('[account appearance] skin restore failed', error.message));
    }
  }
} catch { /* ignore */ }

// ── Обработчики GUI ботов (BOTMain, BOTCharSettings, BOTCamera) ──────────

$('botSwitch')?.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-bot]');
  if (!btn) return;
  activeBotKey = isBotKey(btn.dataset.bot) ? btn.dataset.bot : 'bot1';
  updateBotUI();
});

$('btnBotMorph')?.addEventListener('click', () => {
  setEditTarget(activeBotKey);
  openRightWin('winMorph');
  renderPanel();
});

$('btnBotAnim')?.addEventListener('click', () => {
  setEditTarget(activeBotKey);
  openRightWin('winAnim');
  renderAnimList();
});

$('btnBotCharSettings')?.addEventListener('click', () => {
  setEditTarget(activeBotKey);
  openRightWin('winBotCharSettings');
  updateBotUI();
});

$('btnBotCameraMenu')?.addEventListener('click', () => {
  openRightWin('winBotCamera');
  updateBotUI();
});

$('btnBotQuickSpawn')?.addEventListener('click', () => spawnOrTpBot(activeBotKey));
$('btnBotSpawn')?.addEventListener('click', () => spawnOrTpBot(activeBotKey));
$('btnBotRemove')?.addEventListener('click', () => removeBot(activeBotKey));

$('btnBotBackFromSettings')?.addEventListener('click', () => openRightWin('winBot'));
$('btnBotBackFromCam')?.addEventListener('click', () => openRightWin('winBot'));
$('btnBotEditBack')?.addEventListener('click', () => {
  setEditTarget('player');
  openRightWin('winBot');
});

$('btnBotSync')?.addEventListener('click', () => toggleBotSync());
$('btnBotMainSync')?.addEventListener('click', () => toggleBotSync());
$('btnBotSyncAll')?.addEventListener('click', () => toggleSyncAllBots());

$('btnBotCatalogAcc')?.addEventListener('click', () => {
  setEditTarget(activeBotKey);
  openRightWin('winCatalogAcc');
  renderCatalogAcc();
});

$('botRblxNick')?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); $('btnBotLoadSkin')?.click(); }
});
$('btnBotLoadSkin')?.addEventListener('click', async () => {
  const nick = String($('botRblxNick')?.value || '').trim();
  if (!nick) return note('Enter Roblox Nickname for bot');
  const bot = ensureBot(activeBotKey);
  note(`Loading skin for ${bot.label}: ${nick}…`);
  try {
    const res = await fetch(`/api/roblox-skin/${encodeURIComponent(nick)}`);
    const data = await res.json();
    if (!res.ok || !data.ok) return note(`Skin not found: ${data.error || res.status}`);
    await applyRobloxSkinData(bot.avatar, data);
    const bc = data.bodyColors;
    if (bc?.torso) {
      bot.palette[5] = rgbToHex(bc.torso);
      bot.palette[1] = computeFlesh1Hex(bc.torso);
      applyAvatarPalette(bot.avatar, bot.palette, { applySkinSlot: true });
    }
    note(`${bot.label}: loaded skin ${data.name}`);
  } catch (err) {
    note(`Bot skin error: ${err.message}`);
  }
});

$('btnBotApplyCloth')?.addEventListener('click', () => {
  const bot = ensureBot(activeBotKey);
  const shirtId = parseAssetIdInput($('botShirtBox')?.value);
  const pantsId = parseAssetIdInput($('botPantsBox')?.value);
  const tshirtId = parseAssetIdInput($('botTShirtBox')?.value);
  const faceId = parseAssetIdInput($('botFaceBox')?.value);
  bot.avatar.clothing = {
    ...(bot.avatar.clothing || {}),
    ...(shirtId !== null ? { shirtId } : {}),
    ...(pantsId !== null ? { pantsId } : {}),
    ...(tshirtId !== null ? { tshirtId } : {}),
  };
  refreshMorphClothing(bot.avatar);
  if (faceId !== null) updateAvatarFace(bot.avatar, faceId);
  note(`${bot.label}: outfit/face applied`);
});

$('btnCamBot1')?.addEventListener('click', () => setBotCamera(botCameraKey === 'bot1' ? null : 'bot1'));
$('btnCamBot2')?.addEventListener('click', () => setBotCamera(botCameraKey === 'bot2' ? null : 'bot2'));
$('btnCamBot3')?.addEventListener('click', () => setBotCamera(botCameraKey === 'bot3' ? null : 'bot3'));
$('btnCamBotReset')?.addEventListener('click', () => setBotCamera(null));

// ── Bot Presets ────────────────────────────────────────────────────────────
function loadBotPresets() {
  try {
    const obj = JSON.parse(localStorage.getItem(BOT_PRESETS_KEY) || '{}');
    return obj && typeof obj === 'object' ? obj : {};
  } catch { return {}; }
}

function renderBotPresetsSelect() {
  const sel = $('botPresetSelect');
  if (!sel) return;
  const presets = loadBotPresets();
  const names = Object.keys(presets).sort((a, b) => a.localeCompare(b));
  sel.innerHTML = names.length
    ? names.map((n) => `<option value="${escapeHtml(n)}">${escapeHtml(n)}</option>`).join('')
    : '<option value="">No bot presets</option>';
}

$('btnBotPresetSave')?.addEventListener('click', () => {
  const bot = ensureBot(activeBotKey);
  const rawName = String($('botPresetName')?.value || '').trim();
  const name = rawName || `${bot.label} (${Object.keys(loadBotPresets()).length + 1})`;
  const presets = loadBotPresets();
  const morphs = {};
  for (const [slot, mid] of bot.activeBySlot.entries()) {
    if (mid) morphs[slot] = mid;
  }
  presets[name] = {
    palette: { ...bot.palette },
    morphs,
    clothing: { ...(bot.avatar.clothing || {}) },
    faceId: bot.avatar.faceId || null,
  };
  try { localStorage.setItem(BOT_PRESETS_KEY, JSON.stringify(presets)); } catch {}
  if ($('botPresetName')) $('botPresetName').value = '';
  renderBotPresetsSelect();
  if ($('botPresetSelect')) $('botPresetSelect').value = name;
  note(`Saved bot preset "${name}"`);
});

$('btnBotPresetLoad')?.addEventListener('click', async () => {
  const name = String($('botPresetSelect')?.value || '');
  if (!name) return note('Select a bot preset first');
  const preset = loadBotPresets()[name];
  if (!preset) return;
  const bot = ensureBot(activeBotKey);
  if (preset.palette) {
    Object.assign(bot.palette, preset.palette);
    applyAvatarPalette(bot.avatar, bot.palette, { applySkinSlot: true });
  }
  if (preset.clothing) {
    bot.avatar.clothing = { ...preset.clothing };
    refreshMorphClothing(bot.avatar);
  }
  if (preset.faceId) updateAvatarFace(bot.avatar, preset.faceId);
  const prevEdit = editTarget;
  setEditTarget(activeBotKey);
  for (const slot of SLOT_ORDER) {
    const wanted = preset.morphs?.[slot] || null;
    if ((bot.activeBySlot.get(slot) || null) !== wanted) {
      await applyLocal(slot, wanted);
    }
  }
  setEditTarget(prevEdit);
  note(`Loaded "${name}" onto ${bot.label}`);
});

$('btnBotPresetDel')?.addEventListener('click', () => {
  const name = String($('botPresetSelect')?.value || '');
  if (!name) return;
  const presets = loadBotPresets();
  delete presets[name];
  try { localStorage.setItem(BOT_PRESETS_KEY, JSON.stringify(presets)); } catch {}
  renderBotPresetsSelect();
  note(`Deleted preset "${name}"`);
});
renderBotPresetsSelect();

// ── Smart Camera (Shift + P) & Live Camera ─────────────────────────────────
const smartCam = {
  enabled: false,
  live: false,
  target: 'player', // 'player' | 'bot1' | 'bot2' | 'bot3' | 'freecam' | 'peer:<id>'
  part: 'body',     // 'body' | 'head' | 'slot:<slot>' | 'section:<slot>:<secName>'
  angle: 'follow',  // 'follow' | 'front' | 'back' | 'low'
  dist: 3.2,
  fov: 70,
  autoOrbit: false,
  freePos: new THREE.Vector3(0, 4, 6),
  liveTimer: 0,
  liveShot: 0,
  curPos: new THREE.Vector3(),
  curTarget: new THREE.Vector3(),
  hasInit: false,
};

function getSmartCamAvatar(targetKey) {
  if (targetKey === 'player') return { av: local, posVec: pos, avYaw: yaw };
  if (isBotKey(targetKey)) {
    const b = bots[targetKey];
    return b ? { av: b.avatar, posVec: b.pos, avYaw: b.yaw } : null;
  }
  if (targetKey.startsWith('peer:')) {
    const p = peers.get(targetKey.slice(5));
    return p ? { av: p, posVec: p.root.position, avYaw: p.root.rotation.y } : null;
  }
  return null;
}

function getSectionWorldCenter(av, slotName, secName, out) {
  const slotObj = av?.slots?.get(slotName);
  if (!slotObj?.sections?.length) return false;
  const box = new THREE.Box3();
  let found = false;
  const want = secName ? secName.replace(/^section:/, '') : null;
  for (const sec of slotObj.sections) {
    const cur = (sec.userData?.sectionName || sec.name || '').replace(/^section:/, '');
    if (want && cur !== want) continue;
    sec.updateMatrixWorld(true);
    sec.traverse((n) => {
      if (n.isMesh && n.visible) {
        box.expandByObject(n);
        found = true;
      }
    });
  }
  if (found && !box.isEmpty()) {
    box.getCenter(out);
    return true;
  }
  return false;
}

function getSlotWorldCenter(av, slotNames, out) {
  for (const sname of slotNames) {
    if (getSectionWorldCenter(av, sname, null, out)) return true;
  }
  return false;
}

function resolveSmartCamTarget(targetKey, partKey, outPos) {
  if (targetKey === 'freecam') {
    const dir = new THREE.Vector3(0, 0, -1).applyEuler(new THREE.Euler(orbit.pitch, orbit.yaw, 0, 'YXZ')).normalize();
    outPos.copy(smartCam.freePos).addScaledVector(dir, 4.0);
    return { lookAt: outPos, baseYaw: orbit.yaw, isFreecam: true };
  }
  const info = getSmartCamAvatar(targetKey) || { av: local, posVec: pos, avYaw: yaw };
  const { av, posVec, avYaw } = info;
  if (partKey === 'head') {
    const h = av?.parts?.Head || av?.nodes?.head;
    if (h) { h.getWorldPosition(outPos); return { lookAt: outPos, baseYaw: avYaw }; }
  } else if (partKey.startsWith('section:')) {
    const [, sname, secName] = partKey.split(':');
    if (getSectionWorldCenter(av, sname, secName, outPos)) return { lookAt: outPos, baseYaw: avYaw };
  } else if (partKey.startsWith('slot:')) {
    const sname = partKey.slice(5);
    if (getSlotWorldCenter(av, [sname], outPos)) return { lookAt: outPos, baseYaw: avYaw };
  } else if (partKey === 'chest') {
    if (getSlotWorldCenter(av, ['chest'], outPos)) return { lookAt: outPos, baseYaw: avYaw };
    const t = av?.nodes?.torso;
    if (t) { t.getWorldPosition(outPos); outPos.y += 0.35; return { lookAt: outPos, baseYaw: avYaw }; }
  } else if (partKey === 'pelvis') {
    if (getSlotWorldCenter(av, ['dick', 'pussy', 'butt'], outPos)) return { lookAt: outPos, baseYaw: avYaw };
    const t = av?.nodes?.torso;
    if (t) { t.getWorldPosition(outPos); outPos.y -= 0.75; return { lookAt: outPos, baseYaw: avYaw }; }
  } else if (partKey === 'belly') {
    if (getSlotWorldCenter(av, ['belly'], outPos)) return { lookAt: outPos, baseYaw: avYaw };
    const t = av?.nodes?.torso;
    if (t) { t.getWorldPosition(outPos); outPos.y -= 0.25; return { lookAt: outPos, baseYaw: avYaw }; }
  }
  outPos.set(posVec.x, posVec.y + 3.0 * (av?.root?.scale?.y || PLAYER_SCALE), posVec.z);
  return { lookAt: outPos, baseYaw: avYaw };
}

function stepSmartCamera(dt) {
  const tPos = new THREE.Vector3();
  let desiredPos = new THREE.Vector3();
  let desiredFov = smartCam.fov;

  if (smartCam.live) {
    smartCam.liveTimer += dt;
    if (smartCam.liveTimer >= 4.5) {
      smartCam.liveTimer = 0;
      smartCam.liveShot = (smartCam.liveShot + 1) % 5;
    }
    const shot = smartCam.liveShot;
    const synced = getSyncedBots();
    const targetKey = (shot === 2 && synced.length) ? synced[0].key : (smartCam.enabled ? smartCam.target : 'player');
    const partKey = shot === 0 ? 'pelvis' : (shot === 1 ? 'chest' : (shot === 2 ? 'head' : 'body'));
    const { baseYaw } = resolveSmartCamTarget(targetKey === 'freecam' ? 'player' : targetKey, partKey, tPos);
    const tPhase = performance.now() * 0.00045;
    let relYaw = baseYaw;
    let pitch = 0.15;
    let dist = 2.6;
    if (shot === 0) { relYaw = baseYaw + 0.45 + Math.sin(tPhase) * 0.25; pitch = -0.18; dist = 1.9; desiredFov = 58; }
    else if (shot === 1) { relYaw = baseYaw + Math.PI * 0.5 + Math.sin(tPhase) * 0.3; pitch = 0.08; dist = 2.4; desiredFov = 62; }
    else if (shot === 2) { relYaw = baseYaw + Math.PI + Math.sin(tPhase) * 0.2; pitch = 0.1; dist = 2.0; desiredFov = 64; }
    else if (shot === 3) { relYaw = baseYaw + tPhase; pitch = 0.28; dist = 4.2; desiredFov = 70; }
    else { relYaw = baseYaw - 0.5 + Math.cos(tPhase) * 0.25; pitch = 0.05; dist = 2.8; desiredFov = 65; }
    desiredPos.set(
      tPos.x + Math.sin(relYaw) * Math.cos(pitch) * dist,
      tPos.y + Math.sin(pitch) * dist,
      tPos.z + Math.cos(relYaw) * Math.cos(pitch) * dist,
    );
  } else {
    const res = resolveSmartCamTarget(smartCam.target, smartCam.part, tPos);
    if (res.isFreecam) {
      desiredPos.copy(smartCam.freePos);
    } else {
      if (smartCam.autoOrbit) orbit.yaw += dt * 0.45;
      let useYaw = orbit.yaw;
      let usePitch = orbit.pitch;
      if (smartCam.angle === 'front') { useYaw = res.baseYaw + Math.PI; usePitch = 0.12; }
      else if (smartCam.angle === 'back') { useYaw = res.baseYaw; usePitch = 0.15; }
      else if (smartCam.angle === 'low') { useYaw = res.baseYaw + 0.35; usePitch = -0.25; }
      desiredPos.set(
        tPos.x + Math.sin(useYaw) * Math.cos(usePitch) * smartCam.dist,
        tPos.y + Math.sin(usePitch) * smartCam.dist,
        tPos.z + Math.cos(useYaw) * Math.cos(usePitch) * smartCam.dist,
      );
    }
  }

  if (!smartCam.hasInit) {
    smartCam.curPos.copy(camera.position);
    smartCam.curTarget.copy(tPos);
    smartCam.hasInit = true;
  } else {
    const smoothSpeed = smartCam.live ? 3.2 : (smartCam.angle === 'follow' ? 4.5 : 6.0);
    const lerpAmt = Math.min(1, dt * smoothSpeed);
    smartCam.curPos.lerp(desiredPos, lerpAmt);
    smartCam.curTarget.lerp(tPos, lerpAmt);
  }
  if (!local._cumState && Math.abs(camera.fov - desiredFov) > 0.1) {
    camera.fov = THREE.MathUtils.lerp(camera.fov, desiredFov, Math.min(1, dt * 4));
    camera.updateProjectionMatrix();
  }
  camera.up.copy(_defaultCamUp);
  camera.position.copy(smartCam.curPos);
  camera.lookAt(smartCam.curTarget);
  key.target.position.copy(smartCam.curTarget);
  key.position.set(smartCam.curTarget.x + 14, smartCam.curTarget.y + 26, smartCam.curTarget.z + 12);
}

function refreshSmartCamParts() {
  const sel = $('smartCamPart');
  if (!sel) return;
  const prev = smartCam.part;
  const opts = [
    { v: 'body', label: 'Body (Center)' },
    { v: 'head', label: 'Head (POV / Face)' },
  ];
  const info = getSmartCamAvatar(smartCam.target);
  const av = info?.av;
  if (av?.slots) {
    const secLabel = (slot, secName) => {
      if (slot === 'chest' && secName === 'UpperL') return 'Chest: Left';
      if (slot === 'chest' && secName === 'UpperR') return 'Chest: Right';
      if (slot === 'dick' && secName === 'Rod') return 'Dick: Rod';
      if (slot === 'dick' && secName === 'Orbs') return 'Dick: Balls (Orbs)';
      const meta = SLOT_META[slot]?.label || slot;
      return `${meta}: ${secName}`;
    };
    for (const slot of SLOT_ORDER) {
      const slotObj = av.slots.get(slot);
      if (!slotObj?.sections?.length) continue;
      const meta = SLOT_META[slot]?.label || slot;
      const nonEmptySecs = [];
      for (const sec of slotObj.sections) {
        let hasMesh = false;
        sec.traverse((n) => { if (n.isMesh && n.visible) hasMesh = true; });
        const rawSec = (sec.userData?.sectionName || sec.name || '').replace(/^section:/, '');
        if (hasMesh && rawSec) nonEmptySecs.push(rawSec);
      }
      if (!nonEmptySecs.length) continue;
      opts.push({ v: `slot:${slot}`, label: `${meta} (All / Together)` });
      if (nonEmptySecs.length > 1) {
        for (const sn of nonEmptySecs) {
          opts.push({ v: `section:${slot}:${sn}`, label: `  ↳ ${secLabel(slot, sn)}` });
        }
      }
    }
  }
  sel.innerHTML = opts.map((o) => `<option value="${escapeHtml(o.v)}">${escapeHtml(o.label)}</option>`).join('');
  if (opts.some((o) => o.v === prev)) sel.value = prev;
  else { smartCam.part = 'body'; sel.value = 'body'; }
}

function refreshSmartCamTargets() {
  const sel = $('smartCamTarget');
  if (!sel) return;
  const prev = smartCam.target;
  const opts = [
    { v: 'player', label: '1. Player (You)' },
    { v: 'bot1', label: `2. Bot 1${bots.bot1 ? ' •' : ' (spawn)'}` },
    { v: 'bot2', label: `3. Bot 2${bots.bot2 ? ' •' : ' (spawn)'}` },
    { v: 'bot3', label: `4. Bot 3${bots.bot3 ? ' •' : ' (spawn)'}` },
    { v: 'freecam', label: '5. Freecam (WASD + Space/C)' },
  ];
  for (const [pid, av] of peers.entries()) {
    opts.push({ v: `peer:${pid}`, label: `Player: ${av.playerName || pid}` });
  }
  sel.innerHTML = opts.map((o) => `<option value="${escapeHtml(o.v)}">${escapeHtml(o.label)}</option>`).join('');
  if (opts.some((o) => o.v === prev)) sel.value = prev;
  else { smartCam.target = 'player'; sel.value = 'player'; }
  refreshSmartCamParts();
}

function updateSmartCamUI() {
  const btn = $('btnSmartCamToggle');
  if (btn) {
    btn.textContent = `Smart Cam: ${smartCam.enabled ? 'ON' : 'OFF'}`;
    btn.classList.toggle('is-on', smartCam.enabled);
  }
  $('btnSmartCamLive')?.classList.toggle('is-on', smartCam.live);
  $('btnAnimLiveCam')?.classList.toggle('is-on', smartCam.live);
  const btnL = $('btnAnimLiveCam');
  if (btnL) btnL.textContent = `Live Cam${smartCam.live ? ': ON' : ''}`;
  const ao = $('btnSmartCamAutoOrbit');
  if (ao) {
    ao.textContent = `Auto-Orbit: ${smartCam.autoOrbit ? 'ON' : 'OFF'}`;
    ao.classList.toggle('is-on', smartCam.autoOrbit);
  }
  for (const b of document.querySelectorAll('.smartcam-ang')) {
    b.classList.toggle('is-on', b.dataset.ang === smartCam.angle);
  }
}

function setLiveCam(next) {
  smartCam.live = Boolean(next);
  smartCam.liveTimer = 0;
  smartCam.hasInit = false;
  updateSmartCamUI();
  note(smartCam.live ? 'Live Camera ON' : 'Live Camera OFF');
}

function toggleSmartCamPanel(force) {
  const p = $('smartCamPanel');
  if (!p) return;
  const open = force !== undefined ? force : p.classList.contains('is-hidden');
  p.classList.toggle('is-hidden', !open);
  if (open) {
    refreshSmartCamTargets();
    updateSmartCamUI();
  }
}

$('btnAnimSmartCam')?.addEventListener('click', () => toggleSmartCamPanel());
$('btnSmartCamClose')?.addEventListener('click', () => toggleSmartCamPanel(false));
$('btnSmartCamToggle')?.addEventListener('click', () => {
  const wasOff = !smartCam.enabled && !smartCam.live;
  smartCam.enabled = !smartCam.enabled;
  if (wasOff && smartCam.enabled) smartCam.hasInit = false;
  if (smartCam.enabled && smartCam.target === 'freecam') {
    smartCam.freePos.copy(camera.position);
  }
  updateSmartCamUI();
});
$('btnSmartCamLive')?.addEventListener('click', () => setLiveCam(!smartCam.live));
$('smartCamTarget')?.addEventListener('change', (e) => {
  const wasOff = !smartCam.enabled && !smartCam.live;
  smartCam.target = e.target.value;
  if (isBotKey(smartCam.target) && !bots[smartCam.target]) ensureBot(smartCam.target);
  if (smartCam.target === 'freecam') smartCam.freePos.copy(camera.position);
  smartCam.enabled = true;
  if (wasOff) smartCam.hasInit = false;
  refreshSmartCamTargets();
  updateSmartCamUI();
});
$('smartCamPart')?.addEventListener('change', (e) => {
  const wasOff = !smartCam.enabled && !smartCam.live;
  smartCam.part = e.target.value;
  smartCam.enabled = true;
  if (wasOff) smartCam.hasInit = false;
  updateSmartCamUI();
});
for (const b of document.querySelectorAll('.smartcam-ang')) {
  b.addEventListener('click', () => {
    smartCam.angle = b.dataset.ang;
    smartCam.enabled = true;
    updateSmartCamUI();
  });
}
$('smartCamDist')?.addEventListener('input', (e) => {
  smartCam.dist = Number(e.target.value) || 3.2;
  if ($('smartCamDistVal')) $('smartCamDistVal').textContent = smartCam.dist.toFixed(1);
});
$('smartCamFov')?.addEventListener('input', (e) => {
  smartCam.fov = Number(e.target.value) || 70;
  if ($('smartCamFovVal')) $('smartCamFovVal').textContent = String(smartCam.fov);
});
$('btnSmartCamAutoOrbit')?.addEventListener('click', () => {
  smartCam.autoOrbit = !smartCam.autoOrbit;
  smartCam.enabled = true;
  updateSmartCamUI();
});
$('btnSmartCamReset')?.addEventListener('click', () => {
  smartCam.enabled = false;
  smartCam.live = false;
  smartCam.autoOrbit = false;
  smartCam.target = 'player';
  smartCam.part = 'body';
  smartCam.angle = 'follow';
  smartCam.dist = 3.2;
  smartCam.fov = 70;
  camera.fov = 70;
  camera.updateProjectionMatrix();
  refreshSmartCamTargets();
  updateSmartCamUI();
});

const CAM_PRESETS_KEY = 'morph-test:camPresets';
const RU_KEY_TO_CODE = {
  'Й': 'KeyQ', 'Ц': 'KeyW', 'У': 'KeyE', 'К': 'KeyR', 'Е': 'KeyT', 'Н': 'KeyY', 'Г': 'KeyU', 'Ш': 'KeyI', 'Щ': 'KeyO', 'З': 'KeyP',
  'Ф': 'KeyA', 'Ы': 'KeyS', 'В': 'KeyD', 'А': 'KeyF', 'П': 'KeyG', 'Р': 'KeyH', 'О': 'KeyJ', 'Л': 'KeyK', 'Д': 'KeyL',
  'Я': 'KeyZ', 'Ч': 'KeyX', 'С': 'KeyC', 'М': 'KeyV', 'И': 'KeyB', 'Т': 'KeyN', 'Ь': 'KeyM',
};

function keyToCode(rawKey) {
  const ch = String(rawKey || '').trim().toUpperCase();
  if (!ch) return '';
  if (RU_KEY_TO_CODE[ch]) return RU_KEY_TO_CODE[ch];
  if (/^[A-Z]$/.test(ch)) return `Key${ch}`;
  if (/^[0-9]$/.test(ch)) return `Digit${ch}`;
  return '';
}

function loadCamPresets() {
  try {
    const arr = JSON.parse(localStorage.getItem(CAM_PRESETS_KEY) || '[]');
    return Array.isArray(arr) ? arr : [];
  } catch { return []; }
}

function saveCamPresets(arr) {
  try { localStorage.setItem(CAM_PRESETS_KEY, JSON.stringify(arr)); } catch {}
}

function applyCamPreset(p) {
  if (!p) return;
  const wasOff = !smartCam.enabled && !smartCam.live;
  smartCam.live = false;
  smartCam.enabled = true;
  if (wasOff) smartCam.hasInit = false;
  smartCam.target = p.target || 'player';
  if (isBotKey(smartCam.target) && !bots[smartCam.target]) ensureBot(smartCam.target);
  smartCam.part = p.part || 'body';
  smartCam.angle = p.angle || 'follow';
  smartCam.dist = Number(p.dist) || 3.2;
  smartCam.fov = Number(p.fov) || 70;
  smartCam.autoOrbit = Boolean(p.autoOrbit);
  if (p.target === 'freecam' && Array.isArray(p.freePos)) {
    smartCam.freePos.set(p.freePos[0], p.freePos[1], p.freePos[2]);
  }
  const tPos = new THREE.Vector3();
  const res = resolveSmartCamTarget(smartCam.target, smartCam.part, tPos);
  if (typeof p.yawOffset === 'number') orbit.yaw = (res.baseYaw || 0) + p.yawOffset;
  if (typeof p.pitch === 'number') orbit.pitch = p.pitch;
  if ($('smartCamDist')) $('smartCamDist').value = String(smartCam.dist);
  if ($('smartCamDistVal')) $('smartCamDistVal').textContent = smartCam.dist.toFixed(1);
  if ($('smartCamFov')) $('smartCamFov').value = String(smartCam.fov);
  if ($('smartCamFovVal')) $('smartCamFovVal').textContent = String(smartCam.fov);
  refreshSmartCamTargets();
  if ($('smartCamPart')) $('smartCamPart').value = smartCam.part;
  updateSmartCamUI();
  note(`Camera Preset: ${p.name}`);
}

function triggerCamPresetByKey(code, keyChar) {
  const presets = loadCamPresets();
  const c2 = keyToCode(keyChar);
  const found = presets.find((p) => p.code && (p.code === code || (c2 && p.code === c2)));
  if (!found) return false;
  applyCamPreset(found);
  return true;
}

function renderCamPresetsList() {
  const el = $('camPresetList');
  if (!el) return;
  const presets = loadCamPresets();
  el.innerHTML = presets.map((p, i) =>
    `<div class="anim-qrow">` +
    `<span class="anim-qrow__btn is-on" style="font-weight:800;">${escapeHtml(p.key || '-')}</span>` +
    `<span class="anim-qrow__name" style="cursor:pointer;" data-cp-load="${i}">${escapeHtml(p.name)}</span>` +
    `<button class="anim-qrow__btn" type="button" data-cp-del="${i}">✕</button>` +
    `</div>`
  ).join('');
}

$('btnCamPresetSave')?.addEventListener('click', () => {
  const rawKey = String($('camPresetKey')?.value || '').trim().toUpperCase();
  const code = keyToCode(rawKey);
  const name = String($('camPresetName')?.value || '').trim() || `Cam ${loadCamPresets().length + 1}`;
  const tPos = new THREE.Vector3();
  const res = resolveSmartCamTarget(smartCam.target, smartCam.part, tPos);
  const presets = loadCamPresets().filter((p) => p.name !== name && (!code || p.code !== code));
  presets.push({
    name,
    key: rawKey || '-',
    code,
    target: smartCam.target,
    part: smartCam.part,
    angle: smartCam.angle,
    yawOffset: orbit.yaw - (res.baseYaw || 0),
    pitch: orbit.pitch,
    dist: smartCam.dist,
    fov: smartCam.fov,
    autoOrbit: smartCam.autoOrbit,
    freePos: smartCam.target === 'freecam' ? [smartCam.freePos.x, smartCam.freePos.y, smartCam.freePos.z] : null,
  });
  saveCamPresets(presets);
  if ($('camPresetName')) $('camPresetName').value = '';
  if ($('camPresetKey')) $('camPresetKey').value = '';
  renderCamPresetsList();
  note(`Saved Cam Preset "${name}"${rawKey ? ` [${rawKey}]` : ''}`);
});

$('camPresetList')?.addEventListener('click', (e) => {
  const loadEl = e.target.closest('[data-cp-load]');
  if (loadEl) {
    const p = loadCamPresets()[Number(loadEl.dataset.cpLoad)];
    if (p) applyCamPreset(p);
    return;
  }
  const delEl = e.target.closest('[data-cp-del]');
  if (delEl) {
    const arr = loadCamPresets();
    arr.splice(Number(delEl.dataset.cpDel), 1);
    saveCamPresets(arr);
    renderCamPresetsList();
  }
});
renderCamPresetsList();

// ── PrivateRoomSystem By Hellrey ────────────────────────────────────────

const ROOM_PRESETS = ['Comfy', 'Gang House', 'Blacked Room'];
let roomSelectIdx = 0;
let currentPrivateRoom = null;
let pendingRoomInvite = null;

function updateRoomSelectLabel() {
  if ($('roomSelectLabel')) $('roomSelectLabel').textContent = ROOM_PRESETS[roomSelectIdx];
}
updateRoomSelectLabel();

function renderRoomMembers() {
  const listEl = $('roomMembersList');
  const titleEl = $('roomMembersTitle');
  if (!listEl) return;
  const dl = $('roomOnlinePlayers');
  if (dl) {
    dl.innerHTML = [...peers.values()]
      .map((p) => `<option value="${escapeHtml(p.playerName || '')}"></option>`)
      .join('');
  }
  if (!currentPrivateRoom || !Array.isArray(currentPrivateRoom.members) || currentPrivateRoom.members.length === 0) {
    if (titleEl) titleEl.textContent = 'Room Members';
    listEl.innerHTML = '<div class="room-empty">No active room</div>';
    return;
  }
  const isOwner = currentPrivateRoom.ownerId === myId;
  if (titleEl) titleEl.textContent = `${currentPrivateRoom.preset} (${currentPrivateRoom.members.length})`;
  listEl.innerHTML = '';
  for (const m of currentPrivateRoom.members) {
    const row = document.createElement('div');
    row.className = 'room-member-row';
    const nameSpan = document.createElement('span');
    nameSpan.textContent = m.name;
    row.append(nameSpan);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'room-member-row__act';
    if (m.id === currentPrivateRoom.ownerId) {
      btn.textContent = 'Owner';
      btn.style.color = '#64ff64';
      btn.disabled = true;
      row.append(btn);
    } else if (isOwner) {
      btn.textContent = 'Kick';
      btn.style.color = '#ff6464';
      btn.addEventListener('click', () => net?.roomKick?.(m.id));
      row.append(btn);
    } else if (m.id === myId) {
      btn.textContent = 'Leave';
      btn.style.color = '#ffff00';
      btn.addEventListener('click', () => net?.roomLeave?.());
      row.append(btn);
    }
    listEl.append(row);
  }
}

function handleRoomState(room, teleportSpawn) {
  currentPrivateRoom = room || null;
  renderRoomMembers();
  if (teleportSpawn) {
    unloadPrivateRoom(scene);
    pos.set(0, 0.5, 0);
    velY = 0;
    for (const b of BOT_KEYS.map((k) => bots[k])) {
      if (!b) continue;
      b.pos.set(pos.x - Math.sin(yaw) * 2.4, pos.y, pos.z - Math.cos(yaw) * 2.4);
      b.velY = 0;
    }
    note('Returned to spawn');
  }
}

async function handleRoomTeleport(msg) {
  if (!msg?.slug || !Array.isArray(msg.pos)) return;
  $('roomDock')?.classList.add('is-hidden');
  $('roomSelectModal')?.classList.add('is-hidden');
  $('btnRooms')?.classList.remove('is-active');
  note(`Loading room ${msg.roomId || msg.slug}…`);
  let teleported = false;
  const doTp = () => {
    if (teleported) return;
    teleported = true;
    pos.set(msg.pos[0], msg.pos[1] + 2.0, msg.pos[2]);
    velX = 0;
    velY = 0;
    velZ = 0;
    for (const b of BOT_KEYS.map((k) => bots[k])) {
      if (!b) continue;
      b.pos.set(pos.x - Math.sin(yaw) * 2.4, pos.y, pos.z - Math.cos(yaw) * 2.4);
      b.velY = 0;
    }
    note(`Teleported to room ${msg.roomId || ''}`);
  };
  const ok = await loadPrivateRoom(scene, msg.slug, msg.pos, doTp);
  if (!ok) return note('Failed to load room');
  doTp();
}

function showRoomInviteModal(msg) {
  pendingRoomInvite = msg;
  const modal = $('roomInviteModal');
  if (!modal) return;
  if ($('roomInviteText')) {
    $('roomInviteText').textContent = `${msg.fromName} invites you to room (${msg.preset})`;
  }
  modal.classList.remove('is-hidden');
}

function showRoomNotice(text) {
  const inp = $('roomInviteInput');
  if (inp) {
    const orig = 'Player Name...';
    inp.placeholder = text;
    setTimeout(() => { inp.placeholder = orig; }, 4500);
  }
  note(text);
}

$('btnRadialRooms')?.addEventListener('click', () => {
  const dock = $('roomDock');
  if (!dock) return;
  const hidden = dock.classList.toggle('is-hidden');
  $('btnRadialRooms')?.classList.toggle('is-on', !hidden);
  $('roomSelectModal')?.classList.add('is-hidden');
  renderRoomMembers();
});
$('btnRoomMenuClose')?.addEventListener('click', () => {
  $('roomDock')?.classList.add('is-hidden');
  $('btnRadialRooms')?.classList.remove('is-on');
});
$('btnRoomCreateOpen')?.addEventListener('click', () => {
  $('roomDock')?.classList.add('is-hidden');
  $('roomSelectModal')?.classList.remove('is-hidden');
  updateRoomSelectLabel();
});
$('btnRoomSelectClose')?.addEventListener('click', () => {
  $('roomSelectModal')?.classList.add('is-hidden');
  $('roomDock')?.classList.remove('is-hidden');
});
$('btnRoomPrev')?.addEventListener('click', () => {
  roomSelectIdx = (roomSelectIdx + ROOM_PRESETS.length - 1) % ROOM_PRESETS.length;
  updateRoomSelectLabel();
});
$('btnRoomNext')?.addEventListener('click', () => {
  roomSelectIdx = (roomSelectIdx + 1) % ROOM_PRESETS.length;
  updateRoomSelectLabel();
});
$('btnRoomConfirm')?.addEventListener('click', () => {
  net?.roomCreate?.(ROOM_PRESETS[roomSelectIdx]);
  $('roomSelectModal')?.classList.add('is-hidden');
  $('roomDock')?.classList.remove('is-hidden');
});
$('btnRoomTeleport')?.addEventListener('click', () => {
  if (currentPrivateRoom) net?.roomTeleport?.();
  else note('You have no active room');
});
$('btnRoomInvite')?.addEventListener('click', () => {
  const name = String($('roomInviteInput')?.value || '').trim();
  if (!currentPrivateRoom) return note('Create a room first');
  if (!name) return;
  if ($('roomInviteInput')) $('roomInviteInput').value = '';
  net?.roomInvite?.(name);
});
$('btnRoomRemove')?.addEventListener('click', () => {
  if (currentPrivateRoom && currentPrivateRoom.ownerId === myId) {
    net?.roomRemove?.();
  }
});
$('btnRoomAccept')?.addEventListener('click', () => {
  if (!pendingRoomInvite) return;
  net?.roomRespond?.(pendingRoomInvite.roomId, true);
  pendingRoomInvite = null;
  $('roomInviteModal')?.classList.add('is-hidden');
});
$('btnRoomReject')?.addEventListener('click', () => {
  if (pendingRoomInvite) net?.roomRespond?.(pendingRoomInvite.roomId, false);
  pendingRoomInvite = null;
  $('roomInviteModal')?.classList.add('is-hidden');
});

let placeLoadDone = 0;
let placeLoadTotal = 5;
function reportPlaceStep(label) {
  placeLoadDone++;
  const pct = Math.min(100, Math.round((placeLoadDone / placeLoadTotal) * 100));
  if ($('rbxLoaderFill')) $('rbxLoaderFill').style.width = `${pct}%`;
  if ($('rbxLoaderText')) $('rbxLoaderText').textContent = `${label} (${pct}%)`;
}

let placeAssetsPromise = null;
let loadedMapPlace = null;
let loadedR6Anims = false;
let loadedGoatBundle = false;
let placeRunning = false;
let placeRafId = 0;

function ensurePlaceAssetsLoaded(place = 'goat') {
  const meta = getPlaceMeta(place);
  const targetPlace = meta.slug;
  const needMap = loadedMapPlace !== targetPlace;
  const needR6 = !loadedR6Anims;
  const needGoatBundle = Boolean(meta.loadMorphsAndAnims) && !loadedGoatBundle;
  if (!needMap && !needR6 && !needGoatBundle && placeAssetsPromise) return placeAssetsPromise;

  placeLoadDone = 0;
  placeLoadTotal = (needMap ? 1 : 0) + (needR6 ? 1 : 0) + (needGoatBundle ? 3 : 0) || 1;
  loadedMapPlace = targetPlace;

  const tasks = [];
  if (needMap) {
    tasks.push(
      loadAlleyMap(scene, targetPlace).then((mapData) => {
        if (!mapData) {
          floor.visible = true;
          grid.visible = true;
        } else {
          floor.visible = false;
          grid.visible = false;
          activePlaceRuntime.setMapData?.(mapData);
        }
        reportPlaceStep('Map loaded');
      }),
    );
  }
  if (needR6) {
    loadedR6Anims = true;
    tasks.push(
      loadR6Anims().then((d) => { r6AnimData = d; reportPlaceStep('R6 animations loaded'); }),
    );
  }
  if (needGoatBundle) {
    loadedGoatBundle = true;
    tasks.push(
      loadCatalogue().then(() => reportPlaceStep('Morphs loaded')),
      loadSkins().then(() => reportPlaceStep('Skins loaded')),
      loadWowieAnims().then((d) => { wowieAnimData = d; renderAnimList(); reportPlaceStep('Animations loaded'); }),
    );
  }
  placeAssetsPromise = Promise.all(tasks).catch((err) => note(err.message));
  return placeAssetsPromise;
}

function startPlaceLoop() {
  if (placeRunning) return;
  placeRunning = true;
  clock.getDelta();
  placeRafId = requestAnimationFrame(frame);
}

function stopPlaceLoop() {
  placeRunning = false;
  if (placeRafId) {
    cancelAnimationFrame(placeRafId);
    placeRafId = 0;
  }
}

// ── Roblox Auth & Home Portal ────────────────────────────────────────────
(function initRbxPortal() {
  const portal = $('rbxPortal');
  const authScreen = $('rbxAuthScreen');
  const homeScreen = $('rbxHomeScreen');
  const regView = $('rbxRegView');
  const loginView = $('rbxLoginView');
  if (!portal || !authScreen || !homeScreen) return;

  const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];
  const rm = $('regMonth'), rd = $('regDay'), ry = $('regYear');
  if (rm) MONTHS.forEach((m, i) => rm.add(new Option(m, String(i + 1))));
  if (rd) for (let d = 1; d <= 31; d++) rd.add(new Option(String(d), String(d)));
  const maxBirthYear = new Date().getFullYear() - 18;
  if (ry) for (let y = maxBirthYear; y >= 1950; y--) ry.add(new Option(String(y), String(y)));

  let regGender = null;
  let currentUser = null;
  let turnstileSiteKey = '';
  let recaptchaSiteKey = '';
  let regCfToken = '';
  let loginCfToken = '';
  let regGToken = '';
  let loginGToken = '';
  let cfWidgetsReady = false;
  let gWidgetsReady = false;
  let regCfWid = null, loginCfWid = null, regGWid = null, loginGWid = null;

  const isLocalhostLogin = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
  if (isLocalhostLogin) {
    loginView?.querySelector('.rbx-captcha-box')?.classList.add('is-hidden');
  }

  async function refreshCaptchas() {
    regCfToken = '';
    loginCfToken = '';
    regGToken = '';
    loginGToken = '';
    if (!turnstileSiteKey || !recaptchaSiteKey) {
      try {
        const res = await fetch('/api/auth/captcha');
        if (res.ok) {
          const data = await res.json();
          turnstileSiteKey = data.turnstileSiteKey || '';
          recaptchaSiteKey = data.recaptchaSiteKey || '';
        }
      } catch { /* ignore */ }
    }

    if (turnstileSiteKey && !cfWidgetsReady) {
      cfWidgetsReady = true;
      const s = document.createElement('script');
      s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      s.async = true;
      s.onload = () => {
        if (!window.turnstile) return;
        if ($('regCfBox') && regCfWid === null) {
          regCfWid = window.turnstile.render('#regCfBox', { sitekey: turnstileSiteKey, theme: 'dark', callback: (t) => { regCfToken = t; } });
        }
        if (!isLocalhostLogin && $('loginCfBox') && loginCfWid === null) {
          loginCfWid = window.turnstile.render('#loginCfBox', { sitekey: turnstileSiteKey, theme: 'dark', callback: (t) => { loginCfToken = t; } });
        }
      };
      document.head.appendChild(s);
    } else if (window.turnstile) {
      try {
        if (regCfWid !== null) window.turnstile.reset(regCfWid);
        if (loginCfWid !== null) window.turnstile.reset(loginCfWid);
      } catch {}
    }

    if (recaptchaSiteKey && !gWidgetsReady) {
      gWidgetsReady = true;
      window.__onRecapLoad = () => {
        if (!window.grecaptcha?.render) return;
        if ($('regRecapBox') && regGWid === null) {
          regGWid = window.grecaptcha.render('regRecapBox', { sitekey: recaptchaSiteKey, theme: 'dark', callback: (t) => { regGToken = t; } });
        }
        if (!isLocalhostLogin && $('loginRecapBox') && loginGWid === null) {
          loginGWid = window.grecaptcha.render('loginRecapBox', { sitekey: recaptchaSiteKey, theme: 'dark', callback: (t) => { loginGToken = t; } });
        }
      };
      const g = document.createElement('script');
      g.src = 'https://www.google.com/recaptcha/api.js?onload=__onRecapLoad&render=explicit';
      g.async = true;
      document.head.appendChild(g);
    } else if (window.grecaptcha?.reset) {
      try {
        if (regGWid !== null) window.grecaptcha.reset(regGWid);
        if (loginGWid !== null) window.grecaptcha.reset(loginGWid);
      } catch {}
    }
  }

  let routeNavigationPending = false;
  function setRoute(path, replace = false) {
    if (window.location.pathname !== path) {
      if (routeNavigationPending) return true;
      routeNavigationPending = true;
      accountAppearance.flush().finally(() => {
        if (replace) window.location.replace(path);
        else window.location.assign(path);
      });
      return true;
    }
    return false;
  }

  let regCapMode = 'turnstile';
  let loginCapMode = 'turnstile';

  function syncCapSwitchUi() {
    $('regCfBox')?.classList.toggle('is-hidden', regCapMode !== 'turnstile');
    $('regRecapBox')?.classList.toggle('is-hidden', regCapMode !== 'recaptcha');
    if ($('btnRegCapSwitch')) $('btnRegCapSwitch').textContent = regCapMode === 'turnstile' ? 'Switch to reCAPTCHA' : 'Switch to Cloudflare';

    $('loginCfBox')?.classList.toggle('is-hidden', loginCapMode !== 'turnstile');
    $('loginRecapBox')?.classList.toggle('is-hidden', loginCapMode !== 'recaptcha');
    if ($('btnLoginCapSwitch')) $('btnLoginCapSwitch').textContent = loginCapMode === 'turnstile' ? 'Switch to reCAPTCHA' : 'Switch to Cloudflare';
  }

  $('btnRegCapSwitch')?.addEventListener('click', () => {
    regCapMode = regCapMode === 'turnstile' ? 'recaptcha' : 'turnstile';
    syncCapSwitchUi();
  });
  $('btnLoginCapSwitch')?.addEventListener('click', () => {
    loginCapMode = loginCapMode === 'turnstile' ? 'recaptcha' : 'turnstile';
    syncCapSwitchUi();
  });

  function showAuth(mode = 'login', push = true) {
    if (push && setRoute(mode === 'register' ? '/register' : '/login')) return;
    document.documentElement.dataset.surface = 'portal';
    $('rbxPlaceLoader')?.classList.add('is-hidden');
    portal.classList.remove('is-hidden');
    authScreen.classList.remove('is-hidden');
    homeScreen.classList.add('is-hidden');
    if (mode === 'register') {
      regView?.classList.remove('is-hidden');
      loginView?.classList.add('is-hidden');
    } else {
      loginView?.classList.remove('is-hidden');
      regView?.classList.add('is-hidden');
    }
    refreshCaptchas();
  }

  function updateHomeAvatarIcon() {
    const img = $('homeAvatarImg');
    if (!img || !local?.nodes?.head) return;
    if (!thumbRenderer) renderObjectThumb(local.nodes.skull || local.nodes.head, null);
    while (thumbScene.children.length > 2) thumbScene.remove(thumbScene.children[2]);
    const headClone = local.nodes.head.clone(true);
    headClone.position.set(0, 0, 0);
    headClone.rotation.set(0, 0.2, 0);
    headClone.updateMatrixWorld(true);
    thumbScene.add(headClone);
    const skull = headClone.getObjectByName('skull') || headClone;
    const box = new THREE.Box3().setFromObject(skull);
    const ctr = new THREE.Vector3(0, 0, 0);
    if (!box.isEmpty()) box.getCenter(ctr);
    headClone.position.sub(ctr);
    thumbCam.position.set(0, 0.12, -2.35);
    thumbCam.lookAt(0, 0, 0);
    thumbRenderer.render(thumbScene, thumbCam);
    img.src = thumbRenderer.domElement.toDataURL();
  }

  let selectedGameSlug = 'goat';

  async function refreshGameStats() {
    try {
      const token = localStorage.getItem('morph-test:authToken');
      const headers = token ? { Authorization: `Bearer ${token}` } : {};
      const [resCur, resGoat, resSword] = await Promise.all([
        fetch(`/api/game/${selectedGameSlug}`, { headers }),
        selectedGameSlug === 'goat' ? Promise.resolve(null) : fetch('/api/game/goat', { headers }),
        selectedGameSlug === 'sword' ? Promise.resolve(null) : fetch('/api/game/sword', { headers }),
      ]);
      if (resCur?.ok) {
        const st = await resCur.json();
        if ($('gameStatActive')) $('gameStatActive').textContent = String(st.active ?? 0);
        if ($('gameStatFavs')) $('gameStatFavs').textContent = String(st.favoritesCount ?? 0);
        if ($('gameStatVisits')) $('gameStatVisits').textContent = String(st.visits ?? 0);
        if ($('gameStatCreated')) $('gameStatCreated').textContent = st.created || '11/26/2026';
        if ($('gameStatUpdated')) $('gameStatUpdated').textContent = st.updated || '12/03/2026';
        if ($('gameStatSize')) $('gameStatSize').textContent = String(st.serverSize ?? 22);
        if ($('gameServerLimit')) $('gameServerLimit').textContent = `Online • Max ${st.serverSize ?? 22} players`;
        if ($('gameLikeCount')) $('gameLikeCount').textContent = String(st.likesCount ?? 0);
        if ($('gameDislikeCount')) $('gameDislikeCount').textContent = String(st.dislikesCount ?? 0);
        if ($('gameVoteRatio')) $('gameVoteRatio').style.width = `${st.ratingPct ?? 100}%`;
        $('btnGameFav')?.classList.toggle('is-active', Boolean(st.userFav));
        $('btnGameLike')?.classList.toggle('is-active', st.userVote === 'like');
        $('btnGameDislike')?.classList.toggle('is-active', st.userVote === 'dislike');
        if (selectedGameSlug === 'goat' && $('homeGoatRating')) $('homeGoatRating').textContent = `👍 ${st.ratingPct ?? 100}% Rating`;
        if (selectedGameSlug === 'sword' && $('homeSwordRating')) $('homeSwordRating').textContent = `⚔️ ${st.ratingPct ?? 100}% Rating`;
      }
      if (resGoat?.ok) {
        const sg = await resGoat.json();
        if ($('homeGoatRating')) $('homeGoatRating').textContent = `👍 ${sg.ratingPct ?? 100}% Rating`;
      }
      if (resSword?.ok) {
        const ss = await resSword.json();
        if ($('homeSwordRating')) $('homeSwordRating').textContent = `⚔️ ${ss.ratingPct ?? 100}% Rating`;
      }
    } catch {}
  }

  function showHome(user, tab = 'home', push = true) {
    document.documentElement.dataset.surface = 'portal';
    currentUser = user;
    if (user?.username) {
      localStorage.setItem('morph-test:name', user.username);
      if (nameInput) nameInput.value = user.username;
      local.playerName = user.username;
      if ($('homeUsername')) $('homeUsername').textContent = user.username;
      if ($('homeSideUser')) $('homeSideUser').textContent = user.username;
    }
    const meta = PLACES[selectedGameSlug] || PLACES.goat;
    if (tab === 'game') {
      if ($('gameHeroBadge')) {
        $('gameHeroBadge').textContent = meta.badge;
        $('gameHeroBadge').style.color = meta.slug === 'sword' ? '#ff9000' : '';
      }
      if ($('gameHeroThumb')) $('gameHeroThumb').style.background = meta.thumbBg;
      if ($('gameDetailTitle')) $('gameDetailTitle').textContent = meta.title;
      if ($('gameDetailDesc')) $('gameDetailDesc').textContent = meta.desc;
      if ($('gameDetailGenre')) $('gameDetailGenre').textContent = meta.genre;
    }
    if (push && setRoute(tab === 'avatar' ? '/avatar' : tab === 'game' ? `/games/${meta.slug}` : '/home')) return;
    for (const b of homeScreen.querySelectorAll('[data-rbx-tab]')) {
      b.classList.toggle('is-active', b.dataset.rbxTab === tab);
    }
    $('rbxTabHome')?.classList.toggle('is-hidden', tab !== 'home');
    $('rbxTabAvatar')?.classList.toggle('is-hidden', tab !== 'avatar');
    $('rbxTabGame')?.classList.toggle('is-hidden', tab !== 'game');
    portal.classList.remove('is-hidden');
    authScreen.classList.add('is-hidden');
    homeScreen.classList.remove('is-hidden');
    refreshGameStats();
    setTimeout(updateHomeAvatarIcon, 50);
  }

  let enteredFromGamePage = false;

  async function enterPlace(push = true, slug = selectedGameSlug) {
    if (!currentUser) {
      showAuth('login', true);
      return;
    }
    const meta = getPlaceMeta(slug);
    selectedGameSlug = meta.slug;
    if (!enteredFromGamePage) {
      showHome(currentUser, 'game', true);
      return;
    }
    activePlaceSlug = meta.slug;
    activePlaceRuntime = placeRuntimes[meta.slug] || placeRuntimes.goat;
    if (push && setRoute(`/games/${activePlaceSlug}/play`)) return;
    const loader = $('rbxPlaceLoader');
    if ($('rbxLoaderBadge')) $('rbxLoaderBadge').textContent = meta.badge;
    if ($('rbxLoaderTitle')) $('rbxLoaderTitle').textContent = `Joining ${meta.title}...`;
    if ($('rbxLoaderFill')) $('rbxLoaderFill').style.width = '0%';
    if ($('rbxLoaderText')) $('rbxLoaderText').textContent = `Loading ${meta.title}...`;
    loader?.classList.remove('is-hidden');
    portal.classList.add('is-hidden');
    document.documentElement.dataset.surface = 'place-loading';
    const token = localStorage.getItem('morph-test:authToken');
    fetch(`/api/game/${activePlaceSlug}/visit`, { method: 'POST', headers: token ? { Authorization: `Bearer ${token}` } : {} }).catch(() => {});

    try {
      await restoredSkinPromise;
      await activePlaceRuntime.mount?.(getPlaceCtx());
      pos.set(...meta.spawn);
      velX = 0; velY = 0; velZ = 0;
      await ensurePlaceAssetsLoaded(activePlaceSlug);
    } catch (err) {
      console.error('[enterPlace]', err);
      note?.(`Load error: ${err?.message || err}`);
    }
    connectToPlaceNet(currentUser.username, activePlaceSlug);
    startPlaceLoop();
    document.documentElement.dataset.surface = 'game';
    if ($('rbxLoaderFill')) $('rbxLoaderFill').style.width = '100%';
    if ($('rbxLoaderText')) $('rbxLoaderText').textContent = `Joining ${meta.title}... (100%)`;
    setTimeout(() => loader?.classList.add('is-hidden'), 240);
  }

  $('btnLeavePlace')?.addEventListener('click', () => {
    enteredFromGamePage = false;
    for (const slot of local.slots.keys()) {
      slotVersions.set(slot, (slotVersions.get(slot) || 0) + 1);
      clearSlot(local.slots, slot);
    }
    activeBySlot.clear();
    refreshBodyVisibility(local);
    local.emote = null;
    local.emoteState = null;
    activePlaceRuntime?.unmount?.(getPlaceCtx());
    toolSystem.clearTools();
    net?.setEmote?.(null);
    stopPlaceLoop();
    disconnectFromPlaceNet();
    $('coreGui')?.classList.add('is-hidden');
    $('btnCore')?.classList.remove('is-active');
    if (document.pointerLockElement === canvas) {
      try { document.exitPointerLock?.(); } catch {}
    }
    showHome(currentUser, 'game', true);
  });

  function applyRouteFromUrl() {
    const p = window.location.pathname.replace(/\/+$/, '') || '/';
    if (!currentUser) {
      if (p === '/register') showAuth('register', false);
      else if (p !== '/login') setRoute('/login', true);
      else showAuth('login', false);
      return;
    }
    if (p === '/games/sword/play') {
      selectedGameSlug = 'sword';
      enteredFromGamePage = true;
      enterPlace(false, 'sword');
    } else if (p === '/games/sword') {
      selectedGameSlug = 'sword';
      showHome(currentUser, 'game', false);
    } else if (p === '/games/goat/play') {
      selectedGameSlug = 'goat';
      enteredFromGamePage = true;
      enterPlace(false, 'goat');
    } else if (p === '/games/goat') {
      selectedGameSlug = 'goat';
      showHome(currentUser, 'game', false);
    } else if (p === '/avatar') {
      showHome(currentUser, 'avatar', false);
    } else {
      if (p !== '/home') setRoute('/home', true);
      else showHome(currentUser, 'home', false);
    }
  }

  window.addEventListener('popstate', applyRouteFromUrl);

  $('lnkToSignIn')?.addEventListener('click', () => showAuth('login', true));
  $('lnkToCreateAcc')?.addEventListener('click', () => showAuth('register', true));
  $('btnTogglePass')?.addEventListener('click', () => {
    const inp = $('loginPassword');
    if (inp) inp.type = inp.type === 'password' ? 'text' : 'password';
  });

  $('regGender')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-gender]');
    if (!b) return;
    regGender = regGender === b.dataset.gender ? null : b.dataset.gender;
    for (const el of $('regGender').querySelectorAll('.rbx-gbtn')) {
      el.classList.toggle('is-selected', el.dataset.gender === regGender);
    }
  });

  $('btnRbxRegister')?.addEventListener('click', async () => {
    const errEl = $('regErr');
    if (errEl) errEl.textContent = '';
    const username = String($('regUsername')?.value || '').trim();
    const password = String($('regPassword')?.value || '');
    const birthday = rm?.value && rd?.value && ry?.value ? `${ry.value}-${rm.value}-${rd.value}` : null;
    if (!birthday) {
      if (errEl) errEl.textContent = 'Select your date of birth (18+ only)';
      return;
    }
    const bDate = new Date(Number(ry.value), Number(rm.value) - 1, Number(rd.value));
    const now = new Date();
    let age = now.getFullYear() - bDate.getFullYear();
    const mDiff = now.getMonth() - bDate.getMonth();
    if (mDiff < 0 || (mDiff === 0 && now.getDate() < bDate.getDate())) age--;
    if (age < 18) {
      if (errEl) errEl.textContent = 'You must be 18 or older to register';
      return;
    }
    try {
      const res = await fetch('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password, gender: regGender, birthday, captchaMode: regCapMode, cfToken: regCfToken, gToken: regGToken }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Registration failed');
      localStorage.setItem('morph-test:authToken', data.token);
      showHome(data.user, 'home', true);
    } catch (err) {
      if (errEl) errEl.textContent = err.message;
      refreshCaptchas();
    }
  });

  $('btnRbxLogin')?.addEventListener('click', async () => {
    const errEl = $('loginErr');
    if (errEl) errEl.textContent = '';
    const username = String($('loginUsername')?.value || '').trim();
    const password = String($('loginPassword')?.value || '');
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password, captchaMode: loginCapMode, cfToken: loginCfToken, gToken: loginGToken }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Login failed');
      localStorage.setItem('morph-test:authToken', data.token);
      showHome(data.user, 'home', true);
    } catch (err) {
      if (errEl) errEl.textContent = err.message;
      refreshCaptchas();
    }
  });

  $('btnRbxLogout')?.addEventListener('click', async () => {
    await accountAppearance.flush();
    const token = localStorage.getItem('morph-test:authToken');
    if (token) {
      fetch('/api/auth/logout', { method: 'POST', headers: { Authorization: `Bearer ${token}` } }).catch(() => {});
      localStorage.removeItem('morph-test:authToken');
    }
    currentUser = null;
    showAuth('login', true);
  });

  homeScreen.addEventListener('click', (e) => {
    const tabBtn = e.target.closest('[data-rbx-tab]');
    if (tabBtn) {
      showHome(currentUser, tabBtn.dataset.rbxTab, true);
      return;
    }
    const presetBtn = e.target.closest('[data-start-preset]');
    if (presetBtn) {
      const p = presetBtn.dataset.startPreset;
      enterPlace(true, 'goat');
      if (p === 'male') $('btnPresetMale')?.click();
      else {
        const b = document.querySelector(`#presetList [data-preset="${p}"]`);
        if (b) b.click();
        else $('btnPresetFemale')?.click();
      }
    }
  });

  $('cardPlayGoat')?.addEventListener('click', () => {
    selectedGameSlug = 'goat';
    showHome(currentUser, 'game', true);
  });
  $('cardPlaySword')?.addEventListener('click', () => {
    selectedGameSlug = 'sword';
    showHome(currentUser, 'game', true);
  });
  $('btnPlayGoatFromDetails')?.addEventListener('click', () => {
    enteredFromGamePage = true;
    enterPlace(true, selectedGameSlug);
  });
  $('btnJoinServerGoat')?.addEventListener('click', () => {
    enteredFromGamePage = true;
    enterPlace(true, selectedGameSlug);
  });
  placeRuntimes.sword.bindUi(getPlaceCtx);
  $('gameDetailTabs')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-gtab]');
    if (!b) return;
    const t = b.dataset.gtab;
    for (const el of $('gameDetailTabs').querySelectorAll('[data-gtab]')) el.classList.toggle('is-active', el === b);
    $('gameTabAbout')?.classList.toggle('is-hidden', t !== 'about');
    $('gameTabStore')?.classList.toggle('is-hidden', t !== 'store');
    $('gameTabServers')?.classList.toggle('is-hidden', t !== 'servers');
  });
  async function sendGameVote(action) {
    const token = localStorage.getItem('morph-test:authToken');
    if (!token) return;
    const res = await fetch(`/api/game/${selectedGameSlug}/vote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ action }),
    });
    if (res.ok) refreshGameStats();
  }

  $('btnGameFav')?.addEventListener('click', () => sendGameVote('fav'));
  $('btnGameLike')?.addEventListener('click', () => sendGameVote('like'));
  $('btnGameDislike')?.addEventListener('click', () => sendGameVote('dislike'));
  $('btnGameNotify')?.addEventListener('click', () => $('btnGameNotify')?.classList.toggle('is-active'));

  // ── Roblox Avatar Editor (/avatar) ────────────────────────────────────
  const AV_SUBTABS = {
    avatars: ['Creations'],
    body: ['Heads', 'Skin Tone', 'Hair', 'Torso', 'Left Arms', 'Right Arms', 'Left Legs', 'Right Legs'],
    clothing: ['Classic Shirts', 'Classic Pants', 'Classic T-Shirts'],
    accessories: ['Head', 'Face', 'Neck', 'Shoulders', 'Front', 'Back', 'Waist', 'Gear'],
  };
  let avTab = 'avatars';
  let avSub = 'Creations';
  let avEdRenderer = null, avEdScene = null, avEdCam = null;
  let avEdYaw = 0.25, avEdPitch = 0.12, avEdZoom = 1.0, avEdDragging = false, avEdLastX = 0, avEdLastY = 0;

  let thumbRenderer = null, thumbScene = null, thumbCam = null;
  const thumbCache = new Map();

  function renderObjectThumb(obj, cacheKey) {
    if (cacheKey && thumbCache.has(cacheKey)) return thumbCache.get(cacheKey);
    if (!obj) return '';
    if (!thumbRenderer) {
      const c = document.createElement('canvas');
      c.width = 96; c.height = 96;
      thumbRenderer = new THREE.WebGLRenderer({ canvas: c, alpha: true, antialias: true });
      thumbRenderer.setSize(96, 96, false);
      thumbScene = new THREE.Scene();
      thumbCam = new THREE.PerspectiveCamera(36, 1, 0.05, 100);
      thumbScene.add(new THREE.HemisphereLight(0xfff6ea, 0x4b423a, 1.7));
      const dl = new THREE.DirectionalLight(0xffffff, 1.4);
      dl.position.set(3, 5, -4);
      thumbScene.add(dl);
    }
    while (thumbScene.children.length > 2) thumbScene.remove(thumbScene.children[2]);
    const clone = obj.clone(true);
    clone.position.set(0, 0, 0);
    clone.rotation.set(0, 0.35, 0);
    clone.scale.set(1, 1, 1);
    clone.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(clone);
    if (box.isEmpty()) return '';
    const ctr = new THREE.Vector3(), sz = new THREE.Vector3();
    box.getCenter(ctr); box.getSize(sz);
    clone.position.sub(ctr);
    thumbScene.add(clone);
    const maxDim = Math.max(sz.x, sz.y, sz.z, 0.3);
    const dist = (maxDim * 0.5) / Math.tan((thumbCam.fov * Math.PI) / 360) * 1.45;
    thumbCam.position.set(0, maxDim * 0.12, -dist);
    thumbCam.lookAt(0, 0, 0);
    thumbRenderer.render(thumbScene, thumbCam);
    const url = thumbRenderer.domElement.toDataURL();
    if (cacheKey) thumbCache.set(cacheKey, url);
    return url;
  }

  function renderAvEdPreview() {
    if ($('rbxTabAvatar')?.classList.contains('is-hidden')) return;
    const cvs = $('avEdCanvas');
    if (!cvs) return;
    if (!avEdRenderer) {
      avEdRenderer = new THREE.WebGLRenderer({ canvas: cvs, alpha: true, antialias: true });
      avEdRenderer.setPixelRatio(Math.min(devicePixelRatio, 2));
      avEdRenderer.setSize(230, 270, false);
      avEdScene = new THREE.Scene();
      avEdCam = new THREE.PerspectiveCamera(34, 230 / 270, 0.1, 100);
      avEdScene.add(new THREE.HemisphereLight(0xfff6ea, 0x4b423a, 1.65));
      const dl = new THREE.DirectionalLight(0xffffff, 1.45);
      dl.position.set(3, 6, -5);
      avEdScene.add(dl);
    }
    const oldParent = local.root.parent;
    const oldPos = local.root.position.clone();
    const oldRot = local.root.rotation.y;
    avEdScene.add(local.root);
    local.root.position.set(0, 0, 0);
    local.root.rotation.y = avEdYaw;
    local.root.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(local.root);
    const ctr = new THREE.Vector3(0, 2.5, 0), sz = new THREE.Vector3(2, 5, 1.5);
    if (!box.isEmpty()) { box.getCenter(ctr); box.getSize(sz); }
    const dist = Math.max(sz.y * 0.58, sz.x * 0.72, 2.2) / Math.tan((avEdCam.fov * Math.PI) / 360) * 1.28 * avEdZoom;
    avEdCam.position.set(0, ctr.y + Math.sin(avEdPitch) * dist * 0.35, ctr.z - Math.cos(avEdPitch) * dist);
    avEdCam.lookAt(ctr);
    avEdRenderer.render(avEdScene, avEdCam);
    if (oldParent) oldParent.add(local.root);
    local.root.position.copy(oldPos);
    local.root.rotation.y = oldRot;
    requestAnimationFrame(renderAvEdPreview);
  }

  $('avEdCanvas')?.addEventListener('pointerdown', (e) => {
    avEdDragging = true;
    avEdLastX = e.clientX;
    avEdLastY = e.clientY;
    try { $('avEdCanvas').setPointerCapture(e.pointerId); } catch {}
  });
  window.addEventListener('pointermove', (e) => {
    if (!avEdDragging) return;
    avEdYaw += (e.clientX - avEdLastX) * 0.015;
    avEdPitch = Math.max(-0.6, Math.min(0.8, avEdPitch + (e.clientY - avEdLastY) * 0.01));
    avEdLastX = e.clientX;
    avEdLastY = e.clientY;
  });
  window.addEventListener('pointerup', () => { avEdDragging = false; });
  $('avEdCanvas')?.addEventListener('wheel', (e) => {
    e.preventDefault();
    avEdZoom = Math.max(0.55, Math.min(1.8, avEdZoom + Math.sign(e.deltaY) * 0.1));
  }, { passive: false });

  function getAccLabel(w, idx) {
    return w?.userData?.accName || w?.userData?.acc?.name || w?.name || `Accessory #${idx + 1}`;
  }
  function isHairAcc(w) {
    const att = String(w?.userData?.acc?.attachmentName || w?.userData?.acc?.attachTo || '');
    const nm = getAccLabel(w, 0);
    return /hair/i.test(att) || /hair|ponytail|twin|bun|bangs|wig|braid|curly|locks|волос/i.test(nm);
  }
  function removeAccWrap(w) {
    if (!w) return;
    if (w.userData?.accId) {
      removeSkinAccessory(local, w.userData.accId);
    } else {
      w.parent?.remove(w);
      const i = local.skinAccessories.indexOf(w);
      if (i >= 0) local.skinAccessories.splice(i, 1);
    }
  }
  function renderAccCards(list) {
    if (!list.length) return '<div style="font-size:12px;color:#60656f">Empty — add by Asset ID or load a skin by username.</div>';
    return `<div class="av-ed__acc-list">${list.map(({ w, idx }) => {
      const name = getAccLabel(w, idx);
      const thumbUrl = renderObjectThumb(w, `acc:${w.userData?.accId || w.id}`);
      const thumb = thumbUrl ? `<img src="${thumbUrl}" style="width:100%;height:86px;object-fit:contain;border-radius:6px;background:#dfe3ea" alt="" />` : '';
      return `<div class="av-ed__card">${thumb}<span title="${escapeHtml(name)}" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(name)}</span><button type="button" class="av-ed__btn" data-av-rem-idx="${idx}">Remove</button></div>`;
    }).join('')}</div>`;
  }

  function renderAvEdContent() {
    const subEl = $('avEdSubTabs');
    const bodyEl = $('avEdContent');
    if (!subEl || !bodyEl) return;
    const subs = AV_SUBTABS[avTab] || [];
    if (!subs.includes(avSub)) avSub = subs[0] || '';
    subEl.innerHTML = subs.map((s) => `<button type="button" class="av-ed__subtab${s === avSub ? ' is-active' : ''}" data-av-sub="${escapeHtml(s)}">${escapeHtml(s)}</button>`).join('');

    if (avTab === 'avatars') {
      bodyEl.innerHTML = `
        <div class="av-ed__row">
          <button type="button" class="av-ed__btn" id="avEdPresetMale">1.0 Male</button>
          <button type="button" class="av-ed__btn" id="avEdPresetFemale">1.0 Female</button>
        </div>`;
      $('avEdPresetMale')?.addEventListener('click', () => $('btnPresetMale')?.click());
      $('avEdPresetFemale')?.addEventListener('click', () => $('btnPresetFemale')?.click());
    } else if (avTab === 'body' && avSub === 'Skin Tone') {
      const colors = ['#f5cd9b', '#e5b887', '#d7a67b', '#a5724c', '#6b442a', '#fff0d6', '#eaeaea', '#ffb6c1', '#a9d4ff'];
      bodyEl.innerHTML = `<div class="av-ed__swatches">${colors.map((c) => `<button type="button" class="av-ed__swatch" data-skin-hex="${c}" style="background:${c}"></button>`).join('')}</div>`;
      bodyEl.querySelectorAll('[data-skin-hex]').forEach((b) => {
        b.addEventListener('click', () => {
          const hex = b.dataset.skinHex;
          const col = new THREE.Color(hex);
          const rgb = [Math.round(col.r * 255), Math.round(col.g * 255), Math.round(col.b * 255)];
          applyBaseSkin(local, { id: 'custom', name: 'Custom', colors: { Head: rgb, Torso: rgb, LeftArm: rgb, RightArm: rgb, LeftLeg: rgb, RightLeg: rgb } });
          refreshMorphSkinColors(local);
        });
      });
    } else if (avTab === 'body') {
      const partMap = { Torso: 'Torso', 'Left Arms': 'LeftArm', 'Right Arms': 'RightArm', 'Left Legs': 'LeftLeg', 'Right Legs': 'RightLeg', Heads: 'Head', Hair: 'Hair' };
      const pKey = partMap[avSub] || 'Torso';
      if (pKey === 'Hair') {
        const allAccs = (local.skinAccessories || []).map((w, idx) => ({ w, idx }));
        const hairAccs = allAccs.filter(({ w }) => isHairAcc(w));
        bodyEl.innerHTML = `
          <div class="av-ed__row"><input id="avEdPartId" class="av-ed__input" placeholder="Hair Asset ID" /><button type="button" class="av-ed__btn av-ed__btn--blue" id="btnAvEdAddPart">Add Hair</button></div>
          ${renderAccCards(hairAccs)}`;
        $('btnAvEdAddPart')?.addEventListener('click', () => {
          const id = parseAssetIdInput($('avEdPartId')?.value);
          if (id && $('catAccInput')) { $('catAccInput').value = id; $('btnAddCatalogAcc')?.click(); setTimeout(renderAvEdContent, 500); }
        });
        bodyEl.querySelectorAll('[data-av-rem-idx]').forEach((b) => {
          b.addEventListener('click', () => { removeAccWrap(local.skinAccessories[Number(b.dataset.avRemIdx)]); renderAvEdContent(); });
        });
      } else {
        const limbObjMap = {
          Torso: local.nodes?.chest,
          LeftArm: local.limbBodyMeshes?.armL,
          RightArm: local.limbBodyMeshes?.armR,
          LeftLeg: local.limbBodyMeshes?.legL,
          RightLeg: local.limbBodyMeshes?.legR,
          Head: local.nodes?.skull,
        };
        const partObj = limbObjMap[pKey];
        const partThumb = partObj ? renderObjectThumb(partObj, null) : '';
        const thumbHtml = partThumb ? `<div class="av-ed__card" style="width:120px"><img src="${partThumb}" style="width:100%;height:86px;object-fit:contain;border-radius:6px;background:#dfe3ea" alt="" /><span>${escapeHtml(avSub)}</span></div>` : '';
        bodyEl.innerHTML = `<div class="av-ed__row"><input id="avEdBodyId" class="av-ed__input" placeholder="${escapeHtml(avSub)} Asset ID" /><button type="button" class="av-ed__btn av-ed__btn--blue" id="btnAvEdSetBody">Set</button><button type="button" class="av-ed__btn" id="btnAvEdResetBody">Reset</button></div>${thumbHtml}`;
        $('btnAvEdSetBody')?.addEventListener('click', () => {
          const id = parseAssetIdInput($('avEdBodyId')?.value);
          if (id && $('catBodyPartSelect') && $('catBodyAssetInput')) {
            $('catBodyPartSelect').value = pKey;
            $('catBodyAssetInput').value = id;
            $('btnApplyBodyPart')?.click();
          }
        });
        $('btnAvEdResetBody')?.addEventListener('click', () => {
          if ($('catBodyPartSelect')) { $('catBodyPartSelect').value = pKey; $('btnResetBodyPart')?.click(); }
        });
      }
    } else if (avTab === 'clothing') {
      const field = avSub === 'Classic Shirts' ? 'shirtId' : avSub === 'Classic Pants' ? 'pantsId' : 'tshirtId';
      const curVal = local.clothing?.[field] || '';
      bodyEl.innerHTML = `<div class="av-ed__row"><input id="avEdClothId" class="av-ed__input" value="${escapeHtml(curVal)}" placeholder="${escapeHtml(avSub)} ID" /><button type="button" class="av-ed__btn av-ed__btn--blue" id="btnAvEdSetCloth">Set</button><button type="button" class="av-ed__btn" id="btnAvEdClrCloth">Clear</button></div>`;
      $('btnAvEdSetCloth')?.addEventListener('click', () => {
        const id = parseAssetIdInput($('avEdClothId')?.value);
        if (id) setClothingField(field, id);
      });
      $('btnAvEdClrCloth')?.addEventListener('click', () => {
        if ($('avEdClothId')) $('avEdClothId').value = '';
        setClothingField(field, null);
      });
    } else if (avTab === 'accessories') {
      const allAccs = (local.skinAccessories || []).map((w, idx) => ({ w, idx }));
      bodyEl.innerHTML = `
        <div class="av-ed__row">
          <input id="avEdAccId" class="av-ed__input" placeholder="${escapeHtml(avSub)} Accessory ID" />
          <button type="button" class="av-ed__btn av-ed__btn--blue" id="btnAvEdAddAcc">Add</button>
          <button type="button" class="av-ed__btn" id="btnAvEdClrAcc">Clear All</button>
        </div>
        ${renderAccCards(allAccs)}`;
      $('btnAvEdAddAcc')?.addEventListener('click', () => {
        const id = parseAssetIdInput($('avEdAccId')?.value);
        if (id && $('catAccInput')) {
          $('catAccInput').value = id;
          $('btnAddCatalogAcc')?.click();
          setTimeout(renderAvEdContent, 500);
        }
      });
      $('btnAvEdClrAcc')?.addEventListener('click', () => { $('btnClearCatalogAcc')?.click(); renderAvEdContent(); });
      bodyEl.querySelectorAll('[data-av-rem-idx]').forEach((b) => {
        b.addEventListener('click', () => { removeAccWrap(local.skinAccessories[Number(b.dataset.avRemIdx)]); renderAvEdContent(); });
      });
    }
  }

  $('avEdTabs')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-av-tab]');
    if (!b) return;
    avTab = b.dataset.avTab;
    avSub = (AV_SUBTABS[avTab] || [])[0] || '';
    for (const el of $('avEdTabs').querySelectorAll('[data-av-tab]')) el.classList.toggle('is-active', el === b);
    renderAvEdContent();
  });
  $('avEdSubTabs')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-av-sub]');
    if (!b) return;
    avSub = b.dataset.avSub;
    renderAvEdContent();
  });
  $('btnAvEdRedraw')?.addEventListener('click', renderAvEdPreview);
  $('btnAvEdLoadRbx')?.addEventListener('click', () => {
    const u = String($('avEdRbxUser')?.value || '').trim();
    if (!u || !$('rblxSkinInput')) return;
    $('rblxSkinInput').value = u;
    $('btnLoadRblxSkin')?.click();
    setTimeout(renderAvEdContent, 800);
  });

  const origShowHome = showHome;
  showHome = function (user, tab = 'home', push = true) {
    origShowHome(user, tab, push);
    if (tab === 'avatar') {
      renderAvEdContent();
      requestAnimationFrame(renderAvEdPreview);
    }
  };

  const savedToken = localStorage.getItem('morph-test:authToken');
  function restoreSession(retriesLeft = 2) {
    if (!savedToken) {
      applyRouteFromUrl();
      return;
    }
    fetch('/api/auth/me', { headers: { Authorization: `Bearer ${savedToken}` } })
      .then(async (r) => {
        if (r.ok) return r.json();
        const err = new Error('auth');
        err.status = r.status;
        throw err;
      })
      .then((data) => {
        currentUser = data.user;
        applyRouteFromUrl();
      })
      .catch((err) => {
        if (err?.status === 401) {
          localStorage.removeItem('morph-test:authToken');
          currentUser = null;
          applyRouteFromUrl();
        } else if (retriesLeft > 0) {
          setTimeout(() => restoreSession(retriesLeft - 1), 1200);
        } else {
          // Keep token on transient network/502 errors instead of wiping login
          currentUser = null;
          applyRouteFromUrl();
        }
      });
  }
  restoreSession();
})();

// Persist appearance independently of game networking, including avatar editor changes.
setInterval(() => { void accountAppearance.flush(); }, 1000);
window.addEventListener('pagehide', () => { void accountAppearance.flush({ keepalive: true }); });
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') void accountAppearance.flush({ keepalive: true });
});
