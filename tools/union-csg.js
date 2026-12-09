/**
 * union-csg.js — сборка точной геометрии юниона из разобранных в Studio партов.
 *
 * Входное дерево:
 *   { kind: 'union', children: [...] }
 *   { kind: 'part', negate, shape, size:[3], cf:[12], sm?, smScale?:[3] }
 *
 * Выход: { vertices, triangles } для tools/glb.js (writeGLB).
 */
import * as THREE from 'three';
import { CSG } from 'three-csg-ts';
import { mergeGeometries, toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

const IDENTITY = new THREE.Matrix4();

function buildPartGeometry(node, lowPoly = false) {
  const sx = Math.max(1e-4, Number(node.size?.[0]) || 1);
  const sy = Math.max(1e-4, Number(node.size?.[1]) || 1);
  const sz = Math.max(1e-4, Number(node.size?.[2]) || 1);
  const ms = node.smScale ?? [1, 1, 1];
  const rx = sx * (Number(ms[0]) || 1);
  const ry = sy * (Number(ms[1]) || 1);
  const rz = sz * (Number(ms[2]) || 1);

  const sm = String(node.sm ?? '');
  const shape = String(node.shape ?? 'Block');
  const wSeg = lowPoly ? 16 : 26;
  const hSeg = lowPoly ? 12 : 18;

  let geom;
  if (sm === 'SpecialMesh:Sphere' || sm === 'SpecialMesh:Head' || shape === 'Ball') {
    geom = new THREE.SphereGeometry(0.5, wSeg, hSeg);
    geom.scale(rx, ry, rz);
  } else if (sm === 'CylinderMesh') {
    // CylinderMesh в Roblox: ось цилиндра по Y
    geom = new THREE.CylinderGeometry(0.5, 0.5, 1, wSeg);
    geom.scale(rx, ry, rz);
  } else if (sm === 'SpecialMesh:Cylinder' || shape === 'Cylinder') {
    // Part.Shape = Cylinder в Roblox: ось цилиндра по X
    geom = new THREE.CylinderGeometry(0.5, 0.5, 1, wSeg);
    geom.rotateZ(Math.PI / 2);
    geom.scale(rx, ry, rz);
  } else if (sm === 'SpecialMesh:Wedge' || shape === 'Wedge' || shape === 'WedgePart') {
    const hw = rx / 2, hh = ry / 2, hd = rz / 2;
    const pos = new Float32Array([
      // bottom
      -hw,-hh,-hd,  hw,-hh,-hd,  hw,-hh, hd,
      -hw,-hh,-hd,  hw,-hh, hd, -hw,-hh, hd,
      // back (+Z)
      -hw,-hh, hd,  hw,-hh, hd,  hw, hh, hd,
      -hw,-hh, hd,  hw, hh, hd, -hw, hh, hd,
      // slope (-Z..+Z)
      -hw,-hh,-hd, -hw, hh, hd,  hw, hh, hd,
      -hw,-hh,-hd,  hw, hh, hd,  hw,-hh,-hd,
      // left (-X)
      -hw,-hh,-hd, -hw,-hh, hd, -hw, hh, hd,
      // right (+X)
       hw,-hh,-hd,  hw, hh, hd,  hw,-hh, hd,
    ]);
    geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  } else {
    geom = new THREE.BoxGeometry(rx, ry, rz);
  }

  if (Array.isArray(node.cf) && node.cf.length === 12) {
    const [px, py, pz, r00, r01, r02, r10, r11, r12, r20, r21, r22] = node.cf.map(Number);
    const mat = new THREE.Matrix4().set(
      r00, r01, r02, px,
      r10, r11, r12, py,
      r20, r21, r22, pz,
      0, 0, 0, 1,
    );
    geom.applyMatrix4(mat);
  }
  // Приводим к неиндексированному виду с единым набором атрибутов (position + normal)
  const nonIdx = geom.index ? geom.toNonIndexed() : geom;
  nonIdx.deleteAttribute('uv');
  nonIdx.computeVertexNormals();
  return nonIdx;
}

function toCSG(geom) {
  const mesh = new THREE.Mesh(geom);
  mesh.updateMatrix();
  return CSG.fromMesh(mesh);
}

function evalNode(node, lowPoly = false) {
  if (!node || typeof node !== 'object') return null;

  if (node.kind === 'part') {
    return { geom: buildPartGeometry(node, lowPoly), negate: Boolean(node.negate) };
  }

  if (node.kind === 'union' && Array.isArray(node.children)) {
    const hasNeg = lowPoly || node.children.some((c) => c?.negate);
    const positives = [];
    const negatives = [];
    for (const child of node.children) {
      const res = evalNode(child, hasNeg);
      if (!res) continue;
      if (res.negate) negatives.push(res.geom);
      else positives.push(res.geom);
    }
    if (positives.length === 0) return null;

    const mergedPos = positives.length === 1 ? positives[0] : mergeGeometries(positives, false);
    if (negatives.length === 0 || negatives.length > 24 || (mergedPos?.attributes?.position?.count || 0) > 35000) {
      return { geom: mergedPos, negate: false };
    }

    let acc = toCSG(mergedPos);
    for (const neg of negatives) {
      acc = acc.subtract(toCSG(neg));
    }
    const outMesh = CSG.toMesh(acc, IDENTITY);
    const outGeom = outMesh.geometry.index ? outMesh.geometry.toNonIndexed() : outMesh.geometry;
    outGeom.deleteAttribute('uv');
    outGeom.computeVertexNormals();
    return { geom: outGeom, negate: false };
  }

  return null;
}

export function buildUnionCSG(tree) {
  const res = evalNode(tree);
  if (!res || !res.geom) {
    throw new Error('empty-csg-result');
  }

  // Сглаживаем нормали на плавных поверхностях (до 60°), сохраняя чёткие грани на CSG-срезах
  const geom = toCreasedNormals(res.geom, Math.PI / 3);
  const pos = geom.attributes.position;
  const nrm = geom.attributes.normal;
  const uv = geom.attributes.uv;
  if (!pos || pos.count < 3) {
    throw new Error('empty-geometry');
  }

  const vertices = new Array(pos.count);
  for (let i = 0; i < pos.count; i += 1) {
    vertices[i] = {
      px: pos.getX(i),
      py: pos.getY(i),
      pz: pos.getZ(i),
      nx: nrm ? nrm.getX(i) : 0,
      ny: nrm ? nrm.getY(i) : 0,
      nz: nrm ? nrm.getZ(i) : 0,
      u: uv ? uv.getX(i) : 0,
      v: uv ? uv.getY(i) : 0,
    };
  }

  const triangles = [];
  if (geom.index) {
    const idx = geom.index;
    for (let i = 0; i + 2 < idx.count; i += 3) {
      triangles.push([idx.getX(i), idx.getX(i + 1), idx.getX(i + 2)]);
    }
  } else {
    for (let i = 0; i + 2 < pos.count; i += 3) {
      triangles.push([i, i + 1, i + 2]);
    }
  }

  if (triangles.length === 0) {
    throw new Error('no-triangles');
  }
  return { vertices, triangles };
}
