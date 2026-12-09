import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { loadMesh } from './meshes.js';
import { loadRobloxTexture } from './effects.js';
import { getRobloxMaterialSpec, scaleBoxUVs } from './materials.js';

const isMobilePerf = typeof matchMedia === 'function'
  && (matchMedia('(pointer: coarse)').matches || /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent));

function makePrimGeom(p) {
  const [sx, sy, sz] = p.size || [1, 1, 1];
  const ms = p.ms || [1, 1, 1];
  const rx = sx * ms[0], ry = sy * ms[1], rz = sz * ms[2];
  if (p.shape === 'sphere') {
    const g = new THREE.SphereGeometry(0.5, 20, 14);
    g.scale(rx, ry, rz);
    return g;
  }
  if (p.shape === 'cylinder') {
    const r = Math.min(ry, rz) / 2;
    const g = new THREE.CylinderGeometry(r, r, rx, 18);
    g.rotateZ(Math.PI / 2);
    return g;
  }
  if (p.shape === 'cylinderY') {
    const g = new THREE.CylinderGeometry(0.5, 0.5, 1, 18);
    g.scale(rx, ry, rz);
    return g;
  }
  if (p.shape === 'wedge') {
    const hw = rx / 2, hh = ry / 2, hd = rz / 2;
    const pos = new Float32Array([
      -hw,-hh,-hd,  hw,-hh,-hd,  hw,-hh, hd,
      -hw,-hh,-hd,  hw,-hh, hd, -hw,-hh, hd,
      -hw,-hh, hd,  hw,-hh, hd,  hw, hh, hd,
      -hw,-hh, hd,  hw, hh, hd, -hw, hh, hd,
      -hw,-hh,-hd, -hw, hh, hd,  hw, hh, hd,
      -hw,-hh,-hd,  hw, hh, hd,  hw,-hh,-hd,
      -hw,-hh,-hd, -hw,-hh, hd, -hw, hh, hd,
       hw,-hh,-hd,  hw, hh, hd,  hw,-hh, hd,
    ]);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array((pos.length / 3) * 2), 2));
    g.computeVertexNormals();
    return g;
  }
  const g = new THREE.BoxGeometry(rx, ry, rz);
  if (!p.texId) {
    const spec = getRobloxMaterialSpec(p.mat);
    scaleBoxUVs(g, [rx, ry, rz], spec.tileSize);
  }
  return g;
}

const mapMatCache = new Map();

function makeMapMaterial(p) {
  const [r, g, b] = p.col || [163, 162, 165];
  const tr = Math.round((p.tr || 0) * 100) / 100;
  const matName = p.mat || 'Plastic';
  const meshDecal = p.meshId && !p.texId && Array.isArray(p.decals) ? p.decals.find((d) => d?.texId) : null;
  const effTexId = p.texId || meshDecal?.texId || '';
  const texKey = meshDecal?.isTex ? `${effTexId}:t${meshDecal.tileU || 4}x${meshDecal.tileV || 4}` : effTexId;
  const key = `${r},${g},${b}|${matName}|${tr}|${texKey}`;
  if (mapMatCache.has(key)) return mapMatCache.get(key);

  const isNeon = matName === 'Neon';
  const spec = getRobloxMaterialSpec(matName);
  const color = effTexId
    ? new THREE.Color(0xffffff)
    : new THREE.Color().setRGB(r / 255, g / 255, b / 255, THREE.SRGBColorSpace);

  const mat = ((isMobilePerf || (!isNeon && !effTexId && spec.metalness < 0.2 && !spec.bumpMap)) && !isNeon && !effTexId && spec.metalness < 0.2)
    ? new THREE.MeshLambertMaterial({
        color,
        map: spec.map || null,
        transparent: tr > 0.01,
        opacity: 1 - tr,
      })
    : new THREE.MeshStandardMaterial({
        color,
        emissive: isNeon ? color.clone() : new THREE.Color(0x000000),
        emissiveIntensity: isNeon ? 1.4 : 0,
        roughness: spec.roughness,
        metalness: spec.metalness,
        transparent: tr > 0.01,
        opacity: 1 - tr,
      });
  if (effTexId) {
    let tex = loadRobloxTexture(effTexId, { flipY: false });
    if (meshDecal?.isTex) {
      const sz = p.size || [2, 2, 2];
      tex = tex.clone();
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.RepeatWrapping;
      tex.repeat.set(Math.max(0.5, sz[0] / (meshDecal.tileU || 4)), Math.max(0.5, sz[2] / (meshDecal.tileV || 4)));
      tex.needsUpdate = true;
    }
    mat.map = tex;
    if (meshDecal?.col) {
      const [cr, cg, cb] = meshDecal.col;
      mat.color.setRGB(cr / 255, cg / 255, cb / 255, THREE.SRGBColorSpace);
    }
  } else {
    if (spec.map && !mat.map) mat.map = spec.map;
    if (spec.bumpMap && mat.isMeshStandardMaterial) {
      mat.bumpMap = spec.bumpMap;
      mat.bumpScale = spec.bumpScale;
    }
  }
  mapMatCache.set(key, mat);
  return mat;
}

const DECAL_FACES = {
  Front:  { dir: [0, 0, -1], rot: [0, Math.PI, 0], axes: [0, 1] },
  Back:   { dir: [0, 0, 1],  rot: [0, 0, 0],       axes: [0, 1] },
  Right:  { dir: [1, 0, 0],  rot: [0, Math.PI / 2, 0], axes: [2, 1] },
  Left:   { dir: [-1, 0, 0], rot: [0, -Math.PI / 2, 0], axes: [2, 1] },
  Top:    { dir: [0, 1, 0],  rot: [-Math.PI / 2, 0, 0], axes: [0, 2] },
  Bottom: { dir: [0, -1, 0], rot: [Math.PI / 2, 0, 0],  axes: [0, 2] },
};

const decalMatCache = new Map();

function getDecalMaterial(d, w, h) {
  const [cr, cg, cb] = d.col || [255, 255, 255];
  const op = Math.round(Math.max(0, 1 - (d.tr || 0)) * 100) / 100;
  const repX = d.isTex ? Math.round(Math.max(0.25, w / (d.tileU || 4)) * 100) / 100 : 1;
  const repY = d.isTex ? Math.round(Math.max(0.25, h / (d.tileV || 4)) * 100) / 100 : 1;
  const key = `${d.texId}|${cr},${cg},${cb}|${op}|${d.isTex ? 1 : 0}|${repX}x${repY}`;
  if (decalMatCache.has(key)) return decalMatCache.get(key);

  let tex = loadRobloxTexture(d.texId, { flipY: true });
  if (d.isTex) {
    tex = tex.clone();
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(repX, repY);
    tex.needsUpdate = true;
  }
  const dMat = new THREE.MeshLambertMaterial({
    map: tex,
    color: new THREE.Color().setRGB(cr / 255, cg / 255, cb / 255, THREE.SRGBColorSpace),
    transparent: true,
    opacity: op,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  decalMatCache.set(key, dMat);
  return dMat;
}

const _decalLocalMat = new THREE.Matrix4();
const _decalEuler = new THREE.Euler();
const _decalPos = new THREE.Vector3();
const _decalQuat = new THREE.Quaternion();
const _decalScale = new THREE.Vector3(1, 1, 1);

function collectPartDecalsToBuckets(p, partMat4, decalBuckets) {
  if (!Array.isArray(p.decals) || p.decals.length === 0) return;
  const size = p.size || [1, 1, 1];
  const ms = p.ms || [1, 1, 1];
  const dims = [size[0] * ms[0], size[1] * ms[1], size[2] * ms[2]];

  for (const d of p.decals) {
    if (!d?.texId) continue;
    const f = DECAL_FACES[d.face || 'Front'] || DECAL_FACES.Front;
    const w = dims[f.axes[0]];
    const h = dims[f.axes[1]];
    if (w <= 0.001 || h <= 0.001) continue;

    const dMat = getDecalMaterial(d, w, h);
    const pg = new THREE.PlaneGeometry(w, h).toNonIndexed();
    const eps = 0.004;
    _decalPos.set(
      f.dir[0] * (dims[0] * 0.5 + eps),
      f.dir[1] * (dims[1] * 0.5 + eps),
      f.dir[2] * (dims[2] * 0.5 + eps),
    );
    _decalEuler.set(f.rot[0], f.rot[1], f.rot[2]);
    _decalQuat.setFromEuler(_decalEuler);
    _decalLocalMat.compose(_decalPos, _decalQuat, _decalScale);
    pg.applyMatrix4(_decalLocalMat);
    pg.applyMatrix4(partMat4);

    let bucket = decalBuckets.get(dMat.uuid);
    if (!bucket) {
      bucket = { mat: dMat, geoms: [] };
      decalBuckets.set(dMat.uuid, bucket);
    }
    bucket.geoms.push(pg);
  }
}

function applyCFrame(obj, cf) {
  const [px, py, pz, r00, r01, r02, r10, r11, r12, r20, r21, r22] = cf;
  const m = new THREE.Matrix4().set(
    r00, r01, r02, px,
    r10, r11, r12, py,
    r20, r21, r22, pz,
    0, 0, 0, 1,
  );
  obj.matrixAutoUpdate = false;
  obj.matrix.copy(m);
}

const collideEntries = []; // { mesh, box }
const _raycaster = new THREE.Raycaster();
const _origin = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _down = new THREE.Vector3(0, -1, 0);
const _tmpBox = new THREE.Box3();
const _wallDirs = [
  new THREE.Vector3(1, 0, 0),
  new THREE.Vector3(-1, 0, 0),
  new THREE.Vector3(0, 0, 1),
  new THREE.Vector3(0, 0, -1),
  new THREE.Vector3(0.707, 0, 0.707),
  new THREE.Vector3(-0.707, 0, 0.707),
  new THREE.Vector3(0.707, 0, -0.707),
  new THREE.Vector3(-0.707, 0, -0.707),
];

function registerColliderMesh(root, tag = 'alley') {
  root.updateMatrixWorld(true);
  root.traverse((n) => {
    if (!n.isMesh || !n.geometry || n.userData?.isDecal) return;
    const vCount = n.geometry.getAttribute('position')?.count || 0;
    if (vCount > 900 && !n.userData?.isMergedStruct) return;
    _tmpBox.setFromObject(n);
    if (_tmpBox.isEmpty()) return;
    collideEntries.push({ mesh: n, box: _tmpBox.clone(), tag });
  });
}

function raycastEntries(origin, dir, maxDist) {
  _raycaster.set(origin, dir);
  _raycaster.near = 0;
  _raycaster.far = maxDist;

  const endX = origin.x + dir.x * maxDist;
  const endY = origin.y + dir.y * maxDist;
  const endZ = origin.z + dir.z * maxDist;
  const minX = Math.min(origin.x, endX) - 0.1;
  const maxX = Math.max(origin.x, endX) + 0.1;
  const minY = Math.min(origin.y, endY) - 0.1;
  const maxY = Math.max(origin.y, endY) + 0.1;
  const minZ = Math.min(origin.z, endZ) - 0.1;
  const maxZ = Math.max(origin.z, endZ) + 0.1;

  const activeTag = activeRoomGroup ? 'room' : 'alley';
  const candidates = [];
  for (let i = 0; i < collideEntries.length; i++) {
    const e = collideEntries[i];
    if (e.tag !== activeTag) continue;
    const b = e.box;
    if (b.max.x < minX || b.min.x > maxX || b.max.y < minY || b.min.y > maxY || b.max.z < minZ || b.min.z > maxZ) continue;
    candidates.push(e.mesh);
  }
  if (candidates.length === 0) return null;
  const hits = _raycaster.intersectObjects(candidates, false);
  return hits.length > 0 ? hits[0] : null;
}

const _hitNormal = new THREE.Vector3();

export function resolveMapCollision(pos, velY, radius = 0.85, checkWalls = true) {
  if (collideEntries.length === 0) {
    const grounded = pos.y <= 0.001;
    if (pos.y <= 0) { pos.y = 0; velY = 0; }
    return { velY, grounded };
  }

  // 1. Горизонтальные стены (на уровне груди, чтобы не цепляться за ступеньки/рампы)
  if (checkWalls) {
    _origin.set(pos.x, pos.y + 2.6, pos.z);
    for (let i = 0; i < 4; i++) {
      const hit = raycastEntries(_origin, _wallDirs[i], radius);
      if (hit && hit.distance < radius) {
        if (hit.face) {
          _hitNormal.copy(hit.face.normal).transformDirection(hit.object.matrixWorld);
          if (_hitNormal.y > 0.25) continue; // рампа / наклонная лестница — не отталкиваем
        }
        const push = radius - hit.distance;
        pos.x -= _wallDirs[i].x * push;
        pos.z -= _wallDirs[i].z * push;
        _origin.set(pos.x, pos.y + 2.6, pos.z);
      }
    }
  }

  // 2. Пол / ступеньки / крыши
  const stepUp = 1.85;
  _origin.set(pos.x, pos.y + stepUp, pos.z);
  const downHit = raycastEntries(_origin, _down, stepUp + 20);
  const groundY = downHit ? downHit.point.y : -12;

  let grounded = false;
  if (pos.y <= groundY + 0.04 && velY <= 0.5) {
    pos.y = groundY;
    velY = 0;
    grounded = true;
  } else if (pos.y < groundY) {
    pos.y = groundY;
    if (velY < 0) velY = 0;
    grounded = true;
  }
  return { velY, grounded };
}

let _camCacheT = new THREE.Vector3(NaN, NaN, NaN);
let _camCacheW = new THREE.Vector3(NaN, NaN, NaN);
let _camCacheHit = null;

export function clipCameraRay(target, wanted) {
  if (collideEntries.length === 0) return;
  if (_camCacheT.distanceToSquared(target) < 0.0025 && _camCacheW.distanceToSquared(wanted) < 0.0025) {
    if (_camCacheHit !== null) {
      _dir.subVectors(wanted, target);
      const dist = _dir.length();
      if (dist >= 0.5 && _camCacheHit < dist) {
        _dir.divideScalar(dist);
        wanted.copy(target).addScaledVector(_dir, Math.max(0.8, _camCacheHit - 0.35));
      }
    }
    return;
  }
  _camCacheT.copy(target);
  _camCacheW.copy(wanted);
  _dir.subVectors(wanted, target);
  const dist = _dir.length();
  if (dist < 0.5) { _camCacheHit = null; return; }
  _dir.divideScalar(dist);
  const hit = raycastEntries(target, _dir, dist);
  _camCacheHit = hit && hit.distance > 0.6 ? hit.distance : null;
  if (_camCacheHit !== null) {
    wanted.copy(target).addScaledVector(_dir, Math.max(0.8, _camCacheHit - 0.35));
  }
}

function cfToMat4(cf) {
  const [px, py, pz, r00, r01, r02, r10, r11, r12, r20, r21, r22] = cf;
  return new THREE.Matrix4().set(
    r00, r01, r02, px,
    r10, r11, r12, py,
    r20, r21, r22, pz,
    0, 0, 0, 1,
  );
}

async function buildMapIntoGroup(group, data, tag, maxLights = 6, allowShadows = true, onFloorReady = null) {
  const prims = [];
  const meshes = [];
  for (const p of data.parts || []) {
    if (p.meshId) meshes.push(p);
    else prims.push(p);
  }

  group.updateMatrixWorld(true);
  const mergeBuckets = new Map(); // bucketKey -> { mat, castShadow, geoms: [] }
  const decalBuckets = new Map(); // mat.uuid -> { mat, geoms: [] }

  for (const p of prims) {
    const geom = makePrimGeom(p);
    const mat = makeMapMaterial(p);
    const sz = p.size || [1, 1, 1];
    const maxDim = Math.max(sz[0], sz[1], sz[2]);
    const castSh = allowShadows && (p.tr || 0) < 0.2 && maxDim >= 4;
    const partMat4 = cfToMat4(p.cf);

    if (p.colli !== false) {
      // Отдельный лёгкий коллайдер (не добавляется в рендер, только для raycastEntries)
      const colMesh = new THREE.Mesh(geom);
      colMesh.matrixAutoUpdate = false;
      colMesh.matrix.copy(partMat4);
      colMesh.matrixWorld.multiplyMatrices(group.matrixWorld, colMesh.matrix);
      if (!geom.boundingBox) geom.computeBoundingBox();
      _tmpBox.copy(geom.boundingBox).applyMatrix4(colMesh.matrixWorld);
      if (!_tmpBox.isEmpty()) {
        collideEntries.push({ mesh: colMesh, box: _tmpBox.clone(), tag });
      }
    }

    if (Array.isArray(p.decals) && p.decals.length > 0) {
      collectPartDecalsToBuckets(p, partMat4, decalBuckets);
    }

    const gNonIdx = geom.index ? geom.toNonIndexed() : geom.clone();
    gNonIdx.applyMatrix4(partMat4);
    const bKey = `${mat.uuid}|${castSh ? 1 : 0}`;
    let bucket = mergeBuckets.get(bKey);
    if (!bucket) {
      bucket = { mat, castShadow: castSh, geoms: [] };
      mergeBuckets.set(bKey, bucket);
    }
    bucket.geoms.push(gNonIdx);
  }

  for (const bucket of mergeBuckets.values()) {
    const merged = mergeGeometries(bucket.geoms, false);
    for (const g of bucket.geoms) g.dispose();
    if (!merged) continue;
    const mMesh = new THREE.Mesh(merged, bucket.mat);
    mMesh.castShadow = bucket.castShadow;
    mMesh.receiveShadow = tag !== 'room';
    group.add(mMesh);
  }

  for (const bucket of decalBuckets.values()) {
    const merged = mergeGeometries(bucket.geoms, false);
    for (const g of bucket.geoms) g.dispose();
    if (!merged) continue;
    const dMesh = new THREE.Mesh(merged, bucket.mat);
    dMesh.receiveShadow = tag !== 'room';
    dMesh.userData.isDecal = true;
    group.add(dMesh);
  }

  const sortedLights = [...(data.lights || [])]
    .sort((a, b) => ((b.br || 1) * (b.range || 16)) - ((a.br || 1) * (a.range || 16)))
    .slice(0, maxLights);
  for (const l of sortedLights) {
    const [r, g, b] = l.col || [255, 220, 180];
    const light = new THREE.PointLight(
      new THREE.Color().setRGB(r / 255, g / 255, b / 255, THREE.SRGBColorSpace),
      Math.min(3.5, (l.br || 1) * 1.2),
      Math.max(12, (l.range || 16) * 1.4),
      1.6,
    );
    light.position.set(l.pos[0], l.pos[1], l.pos[2]);
    group.add(light);
  }

  onFloorReady?.();

  const meshMergeBuckets = new Map();
  const BATCH = 20;
  for (let i = 0; i < meshes.length; i += BATCH) {
    if (tag === 'room' && activeRoomGroup !== group) return;
    if (tag === 'alley' && alleyMapGroup !== group) return;
    const chunk = meshes.slice(i, i + BATCH);
    await Promise.all(
      chunk.map(async (p) => {
        const mat = makeMapMaterial(p);
        const sz = p.size || [1, 1, 1];
        const castSh = allowShadows && (p.tr || 0) < 0.2 && Math.max(sz[0], sz[1], sz[2]) >= 4;
        const partMat4 = cfToMat4(p.cf);
        try {
          const { object } = await loadMesh(p.meshId);
          const clone = object.clone();
          if (p.scale) clone.scale.set(p.scale[0], p.scale[1], p.scale[2]);
          clone.updateMatrixWorld(true);

          clone.traverse((n) => {
            if (!n.isMesh || !n.geometry) return;
            const worldMat4 = new THREE.Matrix4().multiplyMatrices(partMat4, n.matrixWorld);
            if (p.colli !== false) {
              if (!n.geometry.boundingBox) n.geometry.computeBoundingBox();
              const bb = n.geometry.boundingBox;
              const vCount = n.geometry.getAttribute('position')?.count || 0;
              let colGeom = n.geometry;
              if (vCount > 25000 && bb && !bb.isEmpty()) {
                const bsz = new THREE.Vector3();
                const bctr = new THREE.Vector3();
                bb.getSize(bsz);
                bb.getCenter(bctr);
                colGeom = new THREE.BoxGeometry(Math.max(0.05, bsz.x), Math.max(0.05, bsz.y), Math.max(0.05, bsz.z));
                colGeom.translate(bctr.x, bctr.y, bctr.z);
                colGeom.computeBoundingBox();
              }
              const colMesh = new THREE.Mesh(colGeom);
              colMesh.matrixAutoUpdate = false;
              colMesh.matrix.copy(worldMat4);
              colMesh.matrixWorld.multiplyMatrices(group.matrixWorld, worldMat4);
              _tmpBox.copy(colGeom.boundingBox).applyMatrix4(colMesh.matrixWorld);
              if (!_tmpBox.isEmpty()) {
                collideEntries.push({ mesh: colMesh, box: _tmpBox.clone(), tag });
              }
            }
            const g = n.geometry.index ? n.geometry.toNonIndexed() : n.geometry.clone();
            for (const attr of Object.keys(g.attributes)) {
              if (attr !== 'position' && attr !== 'normal' && attr !== 'uv') g.deleteAttribute(attr);
            }
            if (!g.attributes.normal) g.computeVertexNormals();
            if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
            g.applyMatrix4(worldMat4);
            const bKey = `${mat.uuid}|${castSh ? 1 : 0}`;
            let bucket = meshMergeBuckets.get(bKey);
            if (!bucket) {
              bucket = { mat, castShadow: castSh, geoms: [] };
              meshMergeBuckets.set(bKey, bucket);
            }
            bucket.geoms.push(g);
          });
        } catch {
          const boxGeom = new THREE.BoxGeometry(...sz);
          if (p.colli !== false) {
            const colMesh = new THREE.Mesh(boxGeom);
            colMesh.matrixAutoUpdate = false;
            colMesh.matrix.copy(partMat4);
            colMesh.matrixWorld.multiplyMatrices(group.matrixWorld, partMat4);
            boxGeom.computeBoundingBox();
            _tmpBox.copy(boxGeom.boundingBox).applyMatrix4(colMesh.matrixWorld);
            if (!_tmpBox.isEmpty()) collideEntries.push({ mesh: colMesh, box: _tmpBox.clone(), tag });
          }
          const gNonIdx = boxGeom.index ? boxGeom.toNonIndexed() : boxGeom;
          gNonIdx.applyMatrix4(partMat4);
          const bKey = `${mat.uuid}|${castSh ? 1 : 0}`;
          let bucket = meshMergeBuckets.get(bKey);
          if (!bucket) {
            bucket = { mat, castShadow: castSh, geoms: [] };
            meshMergeBuckets.set(bKey, bucket);
          }
          bucket.geoms.push(gNonIdx);
        }
      }),
    );
  }
  for (const bucket of meshMergeBuckets.values()) {
    const merged = mergeGeometries(bucket.geoms, false);
    for (const g of bucket.geoms) g.dispose();
    if (!merged) continue;
    const mMesh = new THREE.Mesh(merged, bucket.mat);
    mMesh.castShadow = bucket.castShadow;
    mMesh.receiveShadow = tag !== 'room';
    group.add(mMesh);
  }
}

let alleyMapGroup = null;

const mapDataCache = {};
let activeMapPlace = null;
let alleyLoadPromise = null;

function disposeGroupGeometries(group) {
  if (!group) return;
  group.traverse((n) => {
    if (n.isMesh && n.geometry) n.geometry.dispose?.();
  });
}

export function unloadAlleyMap(scene) {
  if (alleyMapGroup) {
    scene.remove(alleyMapGroup);
    disposeGroupGeometries(alleyMapGroup);
    alleyMapGroup = null;
  }
  activeMapPlace = null;
  for (let i = collideEntries.length - 1; i >= 0; i--) {
    if (collideEntries[i].tag === 'alley') collideEntries.splice(i, 1);
  }
}

export async function loadAlleyMap(scene, place = 'goat', mapSlug = null) {
  const targetPlace = place === 'sword' ? 'sword' : 'goat';
  const cacheKey = mapSlug ? `${targetPlace}:${mapSlug}` : targetPlace;
  if (alleyMapGroup && activeMapPlace === cacheKey && mapDataCache[cacheKey]) {
    return mapDataCache[cacheKey];
  }
  if (alleyLoadPromise) await alleyLoadPromise;
  if (alleyMapGroup && activeMapPlace === cacheKey && mapDataCache[cacheKey]) {
    return mapDataCache[cacheKey];
  }
  alleyLoadPromise = (async () => {
    try {
      if (!mapDataCache[cacheKey]) {
        const q = mapSlug ? `&map=${encodeURIComponent(mapSlug)}` : '';
        const res = await fetch(`/api/map?place=${encodeURIComponent(targetPlace)}${q}`);
        if (!res.ok) return null;
        mapDataCache[cacheKey] = await res.json();
      }
      if (activeRoomGroup) return mapDataCache[cacheKey];
      unloadAlleyMap(scene);
      const mapGroup = new THREE.Group();
      mapGroup.name = `map:${cacheKey}`;
      alleyMapGroup = mapGroup;
      activeMapPlace = cacheKey;
      scene.add(mapGroup);
      await buildMapIntoGroup(mapGroup, mapDataCache[cacheKey], 'alley', isMobilePerf ? 1 : 3, !isMobilePerf);
      return mapDataCache[cacheKey];
    } catch {
      return null;
    } finally {
      alleyLoadPromise = null;
    }
  })();
  return alleyLoadPromise;
}

let activeRoomGroup = null;
let activeRoomKey = null;

export function unloadPrivateRoom(scene, restorePlace = null) {
  if (activeRoomGroup) {
    scene.remove(activeRoomGroup);
    disposeGroupGeometries(activeRoomGroup);
    activeRoomGroup = null;
  }
  activeRoomKey = null;
  for (let i = collideEntries.length - 1; i >= 0; i--) {
    if (collideEntries[i].tag === 'room') collideEntries.splice(i, 1);
  }
  const p = restorePlace === 'sword' ? 'sword' : restorePlace === false ? null : (activeMapPlace || 'goat');
  if (p && !alleyMapGroup && mapDataCache[p]) {
    loadAlleyMap(scene, p);
  }
}

export async function loadPrivateRoom(scene, slug, worldPos, onFloorReady = null) {
  const key = `${slug}:${worldPos.join(',')}`;
  if (activeRoomKey === key && activeRoomGroup) {
    unloadAlleyMap(scene);
    onFloorReady?.();
    return true;
  }
  unloadPrivateRoom(scene, false);
  unloadAlleyMap(scene);
  try {
    const res = await fetch(`/api/room/${encodeURIComponent(slug)}`);
    if (!res.ok) return false;
    const data = await res.json();
    const roomGroup = new THREE.Group();
    roomGroup.name = `room:${slug}`;
    roomGroup.position.set(worldPos[0], worldPos[1], worldPos[2]);
    scene.add(roomGroup);
    roomGroup.updateMatrixWorld(true);
    activeRoomGroup = roomGroup;
    activeRoomKey = key;
    await buildMapIntoGroup(roomGroup, data, 'room', 0, false, onFloorReady);
    return true;
  } catch {
    return false;
  }
}
