import * as THREE from 'three';

const textureStates = new WeakMap();
const layerStates = new WeakMap();
const mapKeys = ['map', 'alphaMap', 'normalMap', 'bumpMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'aoMap', 'lightMap', 'displacementMap'];

// Keep the original geometry and material intact underneath the clothing layer.
export function createMorphUvCopy(node) {
  const copy = new THREE.Mesh(node.geometry, node.material);
  layerStates.set(copy, {
    transparent: node.material.transparent, depthWrite: node.material.depthWrite,
    depthTest: node.material.depthTest, depthFunc: node.material.depthFunc,
    blending: node.material.blending, opacity: node.material.opacity,
    color: node.material.color?.clone(),
    polygonOffset: node.material.polygonOffset,
    polygonOffsetFactor: node.material.polygonOffsetFactor, polygonOffsetUnits: node.material.polygonOffsetUnits,
  });
  copy.name = '_autoUvOverlay';
  copy.castShadow = node.castShadow;
  copy.receiveShadow = node.receiveShadow;
  copy.userData._isAutoUvOverlay = true;
  copy.userData.colorSlot = node.userData.colorSlot;
  node.add(copy);
  return copy;
}

export function setMorphCopyTextures(copy, enabled) {
  const material = copy.material;
  let state = textureStates.get(material);
  if (!state) {
    state = {
      maps: Object.fromEntries(mapKeys.map((key) => [key, material[key]])),
      compile: material.onBeforeCompile,
      cacheKey: material.customProgramCacheKey,
      enabled: true,
    };
    textureStates.set(material, state);
  }
  if (state.enabled === enabled) return;
  for (const key of mapKeys) {
    if (key in material) material[key] = enabled ? state.maps[key] : null;
  }
  // Imported decals are shader textures rather than material.map.
  if (material.userData.decalColorSlots) {
    material.onBeforeCompile = enabled ? state.compile : THREE.Material.prototype.onBeforeCompile;
    material.customProgramCacheKey = enabled ? state.cacheKey : THREE.Material.prototype.customProgramCacheKey;
    material.userData._uvOverlayUnlitHooked = false;
  }
  state.enabled = enabled;
  material.needsUpdate = true;
}

export function setMorphCopyMode(copy, mode) {
  const normalized = mode === 'overlay' || mode === 'off' ? mode : 'underlay';
  setMorphCopyTextures(copy, normalized !== 'off');
  const original = layerStates.get(copy);
  if (original) {
    copy.material.transparent = original.transparent;
    copy.material.depthWrite = original.depthWrite;
    copy.material.depthTest = original.depthTest;
    copy.material.depthFunc = original.depthFunc ?? THREE.LessEqualDepth;
    copy.material.blending = original.blending ?? THREE.NormalBlending;
    copy.material.opacity = original.opacity ?? 1;
    if (original.color && copy.material.color) copy.material.color.copy(original.color);
    copy.material.polygonOffset = original.polygonOffset;
    copy.material.polygonOffsetFactor = original.polygonOffsetFactor;
    copy.material.polygonOffsetUnits = original.polygonOffsetUnits;
  }

  // Ensure unlit shader wrapper is installed once so MultiplyBlending doesn't double-darken
  const uUvUnlit = copy.material.userData._uvUnlitUniform || (copy.material.userData._uvUnlitUniform = { value: 0 });
  uUvUnlit.value = normalized === 'overlay' ? 1 : 0;
  if (!copy.material.userData._uvOverlayUnlitHooked) {
    copy.material.userData._uvOverlayUnlitHooked = true;
    const prevCompile = copy.material.onBeforeCompile;
    const prevKey = copy.material.customProgramCacheKey;
    copy.material.customProgramCacheKey = function () {
      return `${prevKey ? prevKey.call(this) : 'std'}-uvunlit`;
    };
    copy.material.onBeforeCompile = function (shader, renderer) {
      if (prevCompile) prevCompile.call(this, shader, renderer);
      shader.uniforms.uUvUnlit = uUvUnlit;
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform float uUvUnlit;')
        .replace(
          '#include <colorspace_fragment>',
          '#include <colorspace_fragment>\nif (uUvUnlit > 0.5) { vec3 _c = pow(clamp(diffuseColor.rgb, 0.0, 1.0), vec3(0.45)); gl_FragColor = vec4( _c, diffuseColor.a ); }',
        );
    };
  }

  if (normalized === 'off') {
    copy.visible = false;
    if (copy.parent) {
      copy.parent.renderOrder = 0;
      if (copy.parent.material) {
        copy.parent.material.depthFunc = THREE.LessEqualDepth;
        copy.parent.material.polygonOffset = false;
        copy.parent.material.needsUpdate = true;
      }
    }
    copy.userData.morphTextureMode = normalized;
    return;
  }

  copy.visible = true;
  if (normalized === 'overlay') {
    // Base (node) draws opaque skin+clothing first (renderOrder 0, depthWrite true).
    // Overlay (copy) multiplies unlit morph decals/shading on top with white base color (zero graying!).
    if (copy.parent) {
      copy.parent.renderOrder = 0;
      if (copy.parent.material) {
        copy.parent.material.depthFunc = THREE.LessEqualDepth;
        copy.parent.material.polygonOffset = false;
        copy.parent.material.needsUpdate = true;
      }
    }
    copy.renderOrder = 1;
    copy.material.transparent = true;
    copy.material.blending = THREE.MultiplyBlending;
    copy.material.opacity = 1;
    if (copy.material.color) copy.material.color.setRGB(1, 1, 1);
    copy.material.depthWrite = false;
    copy.material.depthFunc = THREE.LessEqualDepth;
    copy.material.polygonOffset = true;
    copy.material.polygonOffsetFactor = -4;
    copy.material.polygonOffsetUnits = -4;
  } else {
    // 'underlay': copy is OPAQUE base (renderOrder 0, depthWrite true),
    // clothing (node) draws on top with LessEqualDepth + polygonOffset -4 (renderOrder 1).
    if (copy.parent) {
      copy.parent.renderOrder = 1;
      if (copy.parent.material) {
        copy.parent.material.depthFunc = THREE.LessEqualDepth;
        copy.parent.material.polygonOffset = true;
        copy.parent.material.polygonOffsetFactor = -4;
        copy.parent.material.polygonOffsetUnits = -4;
        copy.parent.material.needsUpdate = true;
      }
    }
    copy.renderOrder = 0;
    copy.material.transparent = false;
    copy.material.opacity = 1;
    copy.material.depthWrite = true;
    copy.material.depthFunc = THREE.LessEqualDepth;
    copy.material.polygonOffset = false;
    copy.material.polygonOffsetFactor = 0;
    copy.material.polygonOffsetUnits = 0;
  }
  copy.material.needsUpdate = true;
  copy.userData.morphTextureMode = normalized;
}

export function restoreMorphCopy(copy) {
  setMorphCopyTextures(copy, true);
  Object.assign(copy.material, layerStates.get(copy));
  copy.material.needsUpdate = true;
}
