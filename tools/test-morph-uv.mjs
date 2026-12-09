import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { setAvatarAutoUv, setAvatarMorphTextures, setAvatarMorphTextureMode, refreshMorphClothing, listAvatarSkinParts } from '../client/avatar.js';
import { sanitizeRobloxSkin } from '../server/state.js';

function fixture(textured = true) {
  const root = new THREE.Group();
  const torso = new THREE.Group();
  const section = new THREE.Group();
  section.name = 'section:BodyTorso';
  root.add(torso);
  torso.add(section);
  const material = new THREE.MeshStandardMaterial({
    color: '#ac8563',
    map: textured ? new THREE.Texture() : null,
    normalMap: textured ? new THREE.Texture() : null,
    side: THREE.DoubleSide,
    transparent: true,
    opacity: 0.8,
  });
  const node = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 1), material);
  node.userData.colorSlot = 5;
  node.userData.partName = 'Body';
  section.add(node);
  const avatar = {
    root, nodes: { torso }, slots: new Map([['body', { sections: [section] }]]),
    clothing: {}, limbMats: {}, uvPartPrefs: {},
  };
  return { avatar, node, geometry: node.geometry, material };
}

test('UV creates an original copy with intact UVs, maps, material and local alignment', () => {
  const { avatar, node, geometry, material } = fixture();
  const uv = Array.from(geometry.attributes.uv.array);
  setAvatarAutoUv(avatar, true);
  const copy = node.userData._autoUvOverlay;
  assert.ok(copy?.isMesh);
  assert.equal(copy.geometry, geometry);
  assert.equal(copy.material, material);
  assert.deepEqual(Array.from(copy.geometry.attributes.uv.array), uv);
  assert.deepEqual(copy.position.toArray(), [0, 0, 0]);
  assert.notEqual(node.geometry, geometry);
  assert.notEqual(node.material, material);
  assert.equal(node.material.transparent, true);
  assert.equal(node.material.depthWrite, false);
  assert.equal(node.material.opacity, 0); // No clothing: original remains visible underneath.
  assert.equal(material.opacity, 0.8);
});

test('texture toggle preserves geometry and restores all original maps', () => {
  const { avatar, node, material } = fixture();
  const map = material.map, normal = material.normalMap;
  setAvatarAutoUv(avatar, true);
  const projected = node.geometry;
  setAvatarMorphTextures(avatar, false);
  assert.equal(material.map, null);
  assert.equal(material.normalMap, null);
  assert.equal(node.geometry, projected);
  refreshMorphClothing(avatar);
  assert.equal(material.map, null);
  setAvatarMorphTextures(avatar, true);
  assert.equal(material.map, map);
  assert.equal(material.normalMap, normal);
});

test('repeated application does not duplicate copies; UV off restores original', () => {
  const { avatar, node, geometry, material } = fixture();
  setAvatarAutoUv(avatar, true);
  setAvatarAutoUv(avatar, true);
  assert.equal(node.children.length, 1);
  assert.equal(listAvatarSkinParts(avatar).filter(p => p.slotName === 'body').length, 1);
  setAvatarMorphTextures(avatar, false);
  setAvatarAutoUv(avatar, false);
  assert.equal(node.children.length, 0);
  assert.equal(node.geometry, geometry);
  assert.equal(node.material, material);
  assert.ok(material.map);
  setAvatarAutoUv(avatar, true);
  assert.equal(node.userData._autoUvOverlay.material.map, null);
});

test('untextured morph still gets a copy and inherits disabled preference', () => {
  const { avatar, node, geometry } = fixture(false);
  setAvatarMorphTextures(avatar, false);
  setAvatarAutoUv(avatar, true);
  assert.equal(node.userData._autoUvOverlay.geometry, geometry);
  assert.equal(node.userData._autoUvOverlay.material.map, null);
});

test('decal shader survives texture disable and enable', () => {
  const { avatar, node, material } = fixture();
  const compile = () => {};
  material.onBeforeCompile = compile;
  material.customProgramCacheKey = () => 'original-decals';
  material.userData.decalColorSlots = [];
  setAvatarAutoUv(avatar, true);
  setAvatarMorphTextures(avatar, false);
  assert.notEqual(material.onBeforeCompile, compile);
  setAvatarMorphTextures(avatar, true);
  assert.equal(material.onBeforeCompile, compile);
  assert.equal(material.customProgramCacheKey(), 'original-decals');
  assert.equal(node.children.length, 1);
});

test('server preserves texture setting and automatic per-part mode', () => {
  assert.equal(sanitizeRobloxSkin({}).morphTexturesEnabled, true);
  const skin = sanitizeRobloxSkin({ morphTexturesEnabled: false, uvPartPrefs: { 'body:BodyTorso:Body': 'auto' } });
  assert.equal(skin.morphTexturesEnabled, false);
  assert.equal(skin.uvPartPrefs['body:BodyTorso:Body'], 'auto');
});

test('UV texture modes change layer order, persist through clothing refresh and restore UV-off material', () => {
  const { avatar, node, material } = fixture();
  const originalDepthWrite = material.depthWrite;
  setAvatarAutoUv(avatar, true);
  const copy = node.userData._autoUvOverlay;
  setAvatarMorphTextureMode(avatar, 'overlay');
  assert.ok(copy.renderOrder > node.renderOrder);
  assert.equal(copy.material.depthWrite, originalDepthWrite);
  assert.equal(copy.material.depthTest, true);
  assert.equal(copy.material.polygonOffsetFactor, -2);
  setAvatarMorphTextureMode(avatar, 'underlay');
  assert.ok(copy.renderOrder < node.renderOrder);
  assert.ok(copy.material.map);
  refreshMorphClothing(avatar);
  assert.equal(avatar.morphTextureMode, 'underlay');
  setAvatarMorphTextureMode(avatar, 'off');
  assert.equal(copy.material.map, null);
  setAvatarAutoUv(avatar, false);
  assert.equal(node.material.depthWrite, originalDepthWrite);
  assert.ok(node.material.map);
  assert.equal(sanitizeRobloxSkin({ morphTextureMode: 'underlay' }).morphTextureMode, 'underlay');
  assert.equal(sanitizeRobloxSkin({ morphTextureMode: 'off' }).morphTexturesEnabled, false);
});
