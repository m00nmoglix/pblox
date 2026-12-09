/**
 * tools.js — General PHBLOX Roblox-style Backpack & Tool System.
 * Any place can register tools in the player's hotbar (1-9), equip/unequip
 * onto avatar.limbs.armR, and handle activation (LMB / KeyF).
 */
import * as THREE from 'three';
import { loadMesh } from './meshes.js';
import { loadRobloxTexture } from './effects.js';
import { setSwordGrip } from './sword.js';

let swordGeoPromise = null;
let swordTexturePromise = null;
function loadStudioSwordGeo() {
  if (!swordGeoPromise) {
    swordGeoPromise = fetch('/assets/sword-mesh.json')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!d?.pos || !d?.idx) return null;
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute(d.pos, 3));
        if (d.uv) geo.setAttribute('uv', new THREE.Float32BufferAttribute(d.uv, 2));
        geo.setIndex(d.idx);
        if (d.normal) geo.setAttribute('normal', new THREE.Float32BufferAttribute(d.normal, 3));
        else geo.computeVertexNormals();
        return geo;
      })
      .catch(() => null);
  }
  return swordGeoPromise;
}

export function buildRobloxSwordMesh(weapon) {
  const h = weapon?.handle || {};
  const colArr = h.col || weapon?.color || [99, 95, 98];
  const col = new THREE.Color(colArr[0] / 255, colArr[1] / 255, colArr[2] / 255);
  const matName = h.mat || weapon?.mat || 'Plastic';
  const isNeon = matName === 'Neon';
  const isIce = matName === 'Ice';

  const g = new THREE.Group();
  g.name = 'equippedTool';
  setSwordGrip(g);

  const rawMesh = String(h.meshId || '');
  const mMatch = rawMesh.match(/(\d{5,})/);
  if (mMatch) {
    const meshId = mMatch[1];
    const texMatch = String(h.texId || '').match(/(\d{5,})/);
    const texId = texMatch ? texMatch[1] : null;
    Promise.all([
      loadMesh(meshId).catch(() => null),
      texId ? loadRobloxTexture(texId).catch(() => null) : Promise.resolve(null),
    ]).then(([asset, tex]) => {
      if (!asset || !g.parent) return;
      const mat = new THREE.MeshStandardMaterial({
        color: tex ? 0xffffff : col,
        map: tex || null,
        emissive: isNeon ? col : new THREE.Color(0x000000),
        emissiveIntensity: isNeon ? 0.5 : 0,
        metalness: 0.45,
        roughness: 0.35,
      });
      const mesh = asset.object.clone(true);
      mesh.traverse(node => {
        if (!node.isMesh) return;
        node.material = mat;
        node.castShadow = true;
      });
      const sc = h.scale || [1, 1, 1];
      mesh.scale.set(sc[0], sc[1], sc[2]);
      g.add(mesh);
    });
    return g;
  }

  // Exact Studio rbxasset://fonts/sword.mesh (238 verts, 198 tris)
  if (!swordTexturePromise) {
    swordTexturePromise = new THREE.TextureLoader().loadAsync('/assets/sword-texture.png')
      .then(texture => {
        texture.colorSpace = THREE.SRGBColorSpace;
        texture.flipY = false;
        return texture;
      }).catch(() => null);
  }
  Promise.all([loadStudioSwordGeo(), swordTexturePromise]).then(([geo, texture]) => {
    if (!geo || !g.parent) return;
    const mat = new THREE.MeshStandardMaterial({
      color: texture ? 0xffffff : col,
      map: texture,
      emissive: isNeon ? col : new THREE.Color(0x000000),
      emissiveIntensity: isNeon ? 0.65 : 0,
      metalness: isNeon ? 0.2 : 0.6,
      roughness: isNeon ? 0.2 : 0.3,
      transparent: isIce,
      opacity: isIce ? 0.85 : 1,
    });
    const mesh = new THREE.Mesh(geo, mat);
    const sc = h.scale || [1, 1, 1];
    mesh.scale.set(sc[0], sc[1], sc[2]);
    mesh.castShadow = true;
    g.add(mesh);
  });

  return g;
}

export function attachToolToAvatar(avatar, tool) {
  const arm = avatar?.limbs?.armR || avatar?.nodes?.armR;
  if (!arm) return;
  const old = arm.getObjectByName('equippedTool');
  if (old) {
    arm.remove(old);
    const materials = new Set();
    old.traverse(node => {
      if (node.material) materials.add(node.material);
    });
    for (const material of materials) material.dispose();
  }
  avatar.swordAction = null;
  avatar.toolEquippedAt = performance.now();
  if (tool && typeof tool.buildMesh === 'function') {
    arm.add(tool.buildMesh());
    avatar._hasToolEquipped = true;
  } else {
    avatar._hasToolEquipped = false;
  }
}

export function createToolSystem({ $, getLocalAvatar, onEquipChange }) {
  let tools = [];
  let equippedIdx = -1;

  function renderHotbar() {
    const bar = $('rbxBackpack');
    if (!bar) return;
    if (tools.length === 0) {
      bar.classList.add('is-hidden');
      bar.innerHTML = '';
      return;
    }
    bar.classList.remove('is-hidden');
    bar.innerHTML = tools.map((t, i) => {
      const active = i === equippedIdx;
      return `<button type="button" data-tool-idx="${i}" style="min-width:58px;height:54px;padding:4px 8px;border-radius:8px;border:2px solid ${active ? '#335fff' : 'rgba(255,255,255,.2)'};background:${active ? 'rgba(51,95,255,.35)' : 'rgba(15,17,22,.82)'};color:#fff;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;cursor:pointer;position:relative;backdrop-filter:blur(6px);">
        <span style="position:absolute;top:2px;left:5px;font-size:10px;color:#aaa;font-weight:800;">${i + 1}</span>
        <span style="font-size:16px;line-height:1;">${t.icon || '⚔️'}</span>
        <span style="font-size:10px;font-weight:700;max-width:74px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${t.name}</span>
      </button>`;
    }).join('');
    bar.querySelectorAll('[data-tool-idx]').forEach((btn) => {
      btn.addEventListener('click', () => equipIndex(Number(btn.dataset.toolIdx)));
    });
  }

  function equipIndex(idx) {
    if (idx < 0 || idx >= tools.length) return;
    equippedIdx = equippedIdx === idx ? -1 : idx;
    const tool = equippedIdx >= 0 ? tools[equippedIdx] : null;
    const av = getLocalAvatar?.();
    if (av) attachToolToAvatar(av, tool);
    renderHotbar();
    onEquipChange?.(tool);
  }

  function setTools(list, autoEquipFirst = true) {
    tools = Array.isArray(list) ? list : [];
    equippedIdx = autoEquipFirst && tools.length > 0 ? 0 : -1;
    const tool = equippedIdx >= 0 ? tools[equippedIdx] : null;
    const av = getLocalAvatar?.();
    if (av) attachToolToAvatar(av, tool);
    renderHotbar();
    onEquipChange?.(tool);
  }

  function clearTools() {
    tools = [];
    equippedIdx = -1;
    const av = getLocalAvatar?.();
    if (av) attachToolToAvatar(av, null);
    renderHotbar();
    onEquipChange?.(null);
  }

  function getEquipped() {
    return equippedIdx >= 0 ? tools[equippedIdx] : null;
  }

  function activateEquipped(ctx) {
    const tool = getEquipped();
    if (!tool) return false;
    tool.onActivate?.(ctx);
    return true;
  }

  return {
    setTools,
    clearTools,
    equipIndex,
    getEquipped,
    activateEquipped,
    renderHotbar,
  };
}
