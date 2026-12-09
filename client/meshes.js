/**
 * meshes.js — какой формат файла рендерим.
 *
 * Приоритет: .glb → .obj (оба кладутся в assets/meshes/<meshId>.<ext>).
 * Сервер отдаёт что найдёт; клиент определяет формат по магии/заголовку.
 */
import * as THREE from 'three';

const IMPORTS = {
  gltf: 'three/addons/loaders/GLTFLoader.js',
  obj: 'three/addons/loaders/OBJLoader.js',
};

let gltfLoader = null;
let objLoader = null;

async function loadGltfLoader() {
  if (!gltfLoader) {
    const mod = await import(IMPORTS.gltf).catch((err) => {
      throw new Error(
        `GLTFLoader не загрузился (${err.message}). ` +
        'проверь importmap в index.html: нужен "three/addons/"',
      );
    });
    gltfLoader = new mod.GLTFLoader();
  }
  return gltfLoader;
}

async function loadObjLoader() {
  if (!objLoader) {
    const mod = await import(IMPORTS.obj).catch((err) => {
      throw new Error(
        `OBJLoader не загрузился (${err.message}). ` +
        'проверь importmap в index.html: нужен "three/addons/"',
      );
    });
    objLoader = new mod.OBJLoader();
  }
  return objLoader;
}

/**
 * OBJ из блендера/студии не несёт цветов — только `usemtl` с именами.
 * Красим каждую группу одинаково: цвет приходит из манифеста (part.color).
 */
function paintObj(root, color) {
  root.traverse((node) => {
    if (!node.isMesh) return;
    node.material = new THREE.MeshStandardMaterial({
      color,
      roughness: 0.82,
      metalness: 0.04,
    });
  });
  return root;
}

const cache = new Map(); // `${id}` -> Promise<{type, data} | null>

/** Тянет байты. 200 → ArrayBuffer, иначе бросает код ошибки. */
async function fetchBytes(id) {
  // no-store: ответ по id меняется со временем (503 без куки → 200 с мешом).
  // force-cache кешировал даже ошибки, и морф навсегда оставался боксами.
  const res = await fetch(`/api/asset/${encodeURIComponent(id)}`, { cache: 'no-store' });
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: `http-${res.status}` }));
    throw new Error(body.error || `http-${res.status}`);
  }
  const source = res.headers.get('x-asset-source') || 'unknown';
  return { buf: await res.arrayBuffer(), source };
}

function looksLikeGltf(buf) {
  const magic = new DataView(buf).getUint32(0, true);
  return magic === 0x46546c67; // "glTF"
}

function looksLikeObj(buf) {
  const head = new TextDecoder('utf-8', { fatal: false }).decode(new Uint8Array(buf, 0, Math.min(64, buf.byteLength)));
  return /^\s*(#|v\s|o\s|g\s|mtllib)/.test(head);
}

/**
 * Возвращает THREE.Object3D или null. Кэш — на уровне промиса,
 * чтобы 15 частей одного меша не тянули файл 15 раз.
 */
function fixInvertedNormals(root) {
  const box = new THREE.Box3();
  const center = new THREE.Vector3();
  root.traverse((node) => {
    const geom = node.isMesh ? node.geometry : null;
    const pos = geom?.attributes?.position;
    const norm = geom?.attributes?.normal;
    if (!pos || pos.count < 3) return;

    // Check signed volume to detect inside-out triangle winding
    const idx = geom.index;
    const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);
    if (triCount > 0) {
      let signedVol = 0;
      const step = Math.max(1, Math.floor(triCount / 2000));
      for (let t = 0; t < triCount; t += step) {
        const i0 = idx ? idx.getX(t * 3) : t * 3;
        const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
        const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
        const ax = pos.getX(i0), ay = pos.getY(i0), az = pos.getZ(i0);
        const bx = pos.getX(i1), by = pos.getY(i1), bz = pos.getZ(i1);
        const cx = pos.getX(i2), cy = pos.getY(i2), cz = pos.getZ(i2);
        signedVol += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
      }
      if (signedVol < 0 && idx) {
        for (let t = 0; t < triCount; t++) {
          const b = idx.getX(t * 3 + 1);
          const c = idx.getX(t * 3 + 2);
          idx.setX(t * 3 + 1, c);
          idx.setX(t * 3 + 2, b);
        }
        idx.needsUpdate = true;
      }
    }

    if (!norm) {
      geom.computeVertexNormals();
      return;
    }
    geom.computeBoundingBox();
    box.copy(geom.boundingBox);
    box.getCenter(center);
    let posDot = 0;
    let negDot = 0;
    const step = Math.max(1, Math.floor(pos.count / 512));
    for (let i = 0; i < pos.count; i += step) {
      const dx = pos.getX(i) - center.x;
      const dy = pos.getY(i) - center.y;
      const dz = pos.getZ(i) - center.z;
      const d = dx * norm.getX(i) + dy * norm.getY(i) + dz * norm.getZ(i);
      if (d >= 0) posDot++;
      else negDot++;
    }
    if (negDot > posDot * 2) {
      geom.computeVertexNormals();
    }
  });
}

export function loadMesh(id) {
  const key = String(id);
  if (cache.has(key)) return cache.get(key);

  const promise = (async () => {
    const { buf } = await fetchBytes(key);

    if (looksLikeGltf(buf)) {
      const loader = await loadGltfLoader();
      const gltf = await new Promise((resolve, reject) =>
        loader.parse(buf, '', resolve, reject),
      );
      fixInvertedNormals(gltf.scene);
      return { object: gltf.scene, type: 'glb' };
    }

    if (looksLikeObj(buf)) {
      const loader = await loadObjLoader();
      const text = new TextDecoder('utf-8').decode(buf);
      const object = loader.parse(text);
      // Цвет части приходит из манифеста — OBJ его не несёт.
      paintObj(object, new THREE.Color(0xb9b3a6));
      return { object, type: 'obj' };
    }

    throw new Error('unsupported-format');
  })().catch((err) => {
    cache.delete(key);
    throw err;
  });

  cache.set(key, promise);
  return promise;
}

export function clearMeshCache() {
  cache.clear();
}

export { fetchBytes };