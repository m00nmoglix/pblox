/**
 * rbmesh.js — разбор бинарного формата Roblox FileMesh по спецификации.
 *
 * Источник: https://devforum.roblox.com/t/roblox-mesh-format/326114
 * (MaximumADHD, ревизия 3/30/2025; локальная копия — tools/_meshspec.txt).
 *
 * Заголовок: ASCII "version X.YZ\n" (старые файлы с CRLF).
 *
 * v1.00/1.01 — текст: строка num_faces, затем num_faces*9 векторов
 *   [pos][normal][uv] — по 3 угла на треугольник, без индексов.
 *   v1.00 позиции вдвое крупнее нужного → scale 0.5; V перевёрнут → 1-v.
 *
 * v2.00: ushort sizeofHeader(12); byte sizeofVertex(36|40); byte sizeofFace(12);
 *        uint numVerts; uint numFaces; verts; faces.
 * v3.x:  ushort sizeofHeader(16); byte sizeofVertex; byte sizeofFace;
 *        ushort sizeofLodOffset(4); ushort numLodOffsets;
 *        uint numVerts; uint numFaces; verts; faces; lodOffsets[].
 *        LOD0 = faces[0 .. lodOffsets[1]).
 * v4.x:  ushort sizeofHeader(24); ushort lodType; uint numVerts; uint numFaces;
 *        ushort numLodOffsets; ushort numBones; uint sizeofBoneNames;
 *        ushort numSubsets; byte numHighQualityLODs; byte unused.
 *        verts; skinning[numVerts]*8B если numBones>0; faces; lodOffsets; bones…
 * v5.00: заголовок v4 + uint facsDataFormat; uint facsDataSize (32B), хвост FACS.
 * v6.00: чанки; COREMESH ищем сканом валидного v4-заголовка.
 * v7.00: Draco — явная ошибка (нужен декодер).
 *
 * Вершина: float3 pos; float3 normal; float2 uv; sbyte4 tangent; [byte4 rgba].
 * Грань: 3 × uint32.
 */

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const HEADER_V2 = 12;
const HEADER_V3 = 16;
const HEADER_V4 = 24;
const HEADER_V5 = 32;

let _dracoPromise = null;
function getDracoDecoder() {
  if (_dracoPromise) return _dracoPromise;
  _dracoPromise = (async () => {
    const req = createRequire(import.meta.url);
    const p = path.resolve(import.meta.dirname, '../node_modules/three/examples/jsm/libs/draco/draco_decoder.js');
    const code = fs.readFileSync(p, 'utf8');
    const mod = { exports: {} };
    const fn = vm.runInThisContext('(function(exports, require, module, __dirname, __filename){ ' + code + '\n})');
    fn(mod.exports, req, mod, path.dirname(p), p);
    return mod.exports();
  })();
  return _dracoPromise;
}
/**
 * v1.xx — текст. Каждая тройка [pos][norm][uv] — угол треугольника.
 * Дедуплицируем вершины по ключу → индексированная сетка.
 */
function parseTextMesh(text, minor) {
  const lines = text.split(/\r?\n/);
  if (lines.length < 3) throw new Error('v1: меньше трёх строк');
  const numFaces = Number(lines[1].trim());
  if (!Number.isInteger(numFaces) || numFaces <= 0 || numFaces > 2_000_000) {
    throw new Error(`v1: плохой num_faces=${lines[1].slice(0, 24)}`);
  }

  const data = lines.slice(2).join('');
  const groups = data.match(/\[[^\]]*\]/g);
  if (!groups || groups.length < numFaces * 9) {
    throw new Error(`v1: векторов ${groups?.length ?? 0}, нужно ${numFaces * 9}`);
  }

  // v1.00 хранит позиции вдвое крупнее реального размера (док спеки).
  const posScale = minor === 0 ? 0.5 : 1;

  const vertices = [];
  const triangles = [];
  const indexByKey = new Map();
  const nums = (chunk) => chunk.slice(1, -1).split(',').map((s) => Number(s.trim()));

  for (let f = 0; f < numFaces; f += 1) {
    const tri = [];
    for (let corner = 0; corner < 3; corner += 1) {
      const base = (f * 3 + corner) * 3;
      const p = nums(groups[base]);
      const n = nums(groups[base + 1]);
      const uv = nums(groups[base + 2]);
      if (p.length < 3 || n.length < 3 || uv.length < 2) continue;
      const v = {
        px: p[0] * posScale, py: p[1] * posScale, pz: p[2] * posScale,
        nx: n[0], ny: n[1], nz: n[2],
        u: uv[0], v: 1 - uv[1], // V в v1 перевёрнут (док спеки)
      };
      const key = `${v.px},${v.py},${v.pz},${v.nx},${v.ny},${v.nz},${v.u},${v.v}`;
      let idx = indexByKey.get(key);
      if (idx === undefined) {
        idx = vertices.length;
        indexByKey.set(key, idx);
        vertices.push(v);
      }
      tri.push(idx);
    }
    if (tri.length === 3) triangles.push(tri);
  }

  if (vertices.length === 0 || triangles.length === 0) throw new Error('v1: геометрия пустая');

  return {
    vertices,
    triangles,
    version: `1.${String(minor).padStart(2, '0')}`,
    layout: 'text-indexed',
    dropped: 0,
  };
}

export async function parseRobloxMeshAsync(buf, options = {}) {
  const nl = buf.indexOf(0x0a, 0);
  if (nl < 0 || nl > 64) throw new Error('не mesh: нет заголовка');
  const rawHeader = buf.subarray(0, nl).toString('ascii').replace(/\r$/, '').trim();
  const match = rawHeader.match(/^(?:version\s+|v)?(\d+)\.(\d+)$/i);
  if (!match) throw new Error(`неизвестный заголовок: ${rawHeader.slice(0, 24)}`);
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const version = `${major}.${String(minor).padStart(2, '0')}`;
  if (major === 7) return parseV7(buf, nl + 1, version);
  return parseRobloxMesh(buf, options);
}

async function parseV7(buf, dataStart, version) {
  let off = dataStart;
  let corePayload = null;
  let skinPayload = null;
  while (off + 16 <= buf.length) {
    const tag = buf.subarray(off, off + 8).toString('ascii').replace(/\0+$/, '');
    const ver = buf.readUInt32LE(off + 8);
    const sz = buf.readUInt32LE(off + 12);
    const payload = buf.subarray(off + 16, off + 16 + sz);
    if (tag === 'COREMESH') corePayload = { ver, payload };
    else if (tag === 'SKINNING') skinPayload = { ver, payload };
    off += 16 + sz;
  }
  if (!corePayload) throw new Error('v7.00: COREMESH не найден');
  const { payload } = corePayload;
  if (payload.length < 8) throw new Error('v7.00: COREMESH слишком короткий');
  const bitSz = payload.readUInt32LE(0);
  const dracoBytes = new Uint8Array(payload.subarray(4, 4 + bitSz));

  const draco = await getDracoDecoder();
  const decoder = new draco.Decoder();
  const dbuf = new draco.DecoderBuffer();
  dbuf.Init(dracoBytes, dracoBytes.length);
  const mesh = new draco.Mesh();
  try {
    const status = decoder.DecodeBufferToMesh(dbuf, mesh);
    if (!status.ok()) throw new Error(`v7.00: Draco decode failed: ${status.error_msg()}`);
    const numVerts = mesh.num_points();
    const numFaces = mesh.num_faces();

    const getAttrFloats = (type, stride) => {
      const id = decoder.GetAttributeId(mesh, type);
      if (id < 0) return null;
      const attr = decoder.GetAttribute(mesh, id);
      if (!attr || attr.data_type() === 0 || attr.num_components() === 0) return null;
      const arr = new draco.DracoFloat32Array();
      decoder.GetAttributeFloatForAllPoints(mesh, attr, arr);
      const out = new Float32Array(numVerts * stride);
      for (let i = 0; i < out.length; i++) out[i] = arr.GetValue(i);
      draco.destroy(arr);
      return out;
    };

    const pos = getAttrFloats(draco.POSITION, 3);
    let norm = getAttrFloats(draco.NORMAL, 3);
    const uv = getAttrFloats(draco.TEX_COORD, 2);
    if (!pos) throw new Error('v7.00: POSITION отсутствует');

    const triangles = new Array(numFaces);
    const faceArr = new draco.DracoInt32Array();
    for (let f = 0; f < numFaces; f++) {
      decoder.GetFaceFromMesh(mesh, f, faceArr);
      triangles[f] = [faceArr.GetValue(0), faceArr.GetValue(1), faceArr.GetValue(2)];
    }
    draco.destroy(faceArr);

    if (!norm) {
      norm = new Float32Array(numVerts * 3);
      for (let f = 0; f < numFaces; f++) {
        const [i0, i1, i2] = triangles[f];
        const ax = pos[i0 * 3], ay = pos[i0 * 3 + 1], az = pos[i0 * 3 + 2];
        const bx = pos[i1 * 3] - ax, by = pos[i1 * 3 + 1] - ay, bz = pos[i1 * 3 + 2] - az;
        const cx = pos[i2 * 3] - ax, cy = pos[i2 * 3 + 1] - ay, cz = pos[i2 * 3 + 2] - az;
        const nx = by * cz - bz * cy;
        const ny = bz * cx - bx * cz;
        const nz = bx * cy - by * cx;
        norm[i0 * 3] += nx; norm[i0 * 3 + 1] += ny; norm[i0 * 3 + 2] += nz;
        norm[i1 * 3] += nx; norm[i1 * 3 + 1] += ny; norm[i1 * 3 + 2] += nz;
        norm[i2 * 3] += nx; norm[i2 * 3 + 1] += ny; norm[i2 * 3 + 2] += nz;
      }
      for (let i = 0; i < numVerts; i++) {
        const x = norm[i * 3], y = norm[i * 3 + 1], z = norm[i * 3 + 2];
        const len = Math.hypot(x, y, z) || 1;
        norm[i * 3] = x / len; norm[i * 3 + 1] = y / len; norm[i * 3 + 2] = z / len;
      }
    }

    const vertices = new Array(numVerts);
    for (let i = 0; i < numVerts; i++) {
      vertices[i] = {
        px: pos[i * 3], py: pos[i * 3 + 1], pz: pos[i * 3 + 2],
        nx: norm[i * 3], ny: norm[i * 3 + 1], nz: norm[i * 3 + 2],
        u: uv ? uv[i * 2] : 0, v: uv ? uv[i * 2 + 1] : 0,
      };
    }

    let skin = null;
    if (skinPayload && skinPayload.payload.length >= 12) {
      const sp = skinPayload.payload;
      const numSkinned = sp.readUInt32LE(0);
      if (numSkinned === numVerts && 4 + numSkinned * 8 + 8 <= sp.length) {
        const skinAt = 4;
        const tailAt = 4 + numSkinned * 8;
        const numBones = sp.readUInt32LE(tailAt);
        const bonesAt = tailAt + 4;
        const namesLenAt = bonesAt + numBones * 60;
        if (numBones > 0 && namesLenAt + 4 <= sp.length) {
          const sizeofBoneNames = sp.readUInt32LE(namesLenAt);
          const namesAt = namesLenAt + 4;
          const numSubsetsAt = namesAt + sizeofBoneNames;
          if (numSubsetsAt + 4 <= sp.length) {
            const numSubsets = sp.readUInt32LE(numSubsetsAt);
            const subsetsAt = numSubsetsAt + 4;
            if (numSubsets > 0 && subsetsAt + numSubsets * 72 <= sp.length) {
              const bones = [];
              for (let i = 0; i < numBones; i++) {
                const o = bonesAt + i * 60;
                const nameIdx = sp.readUInt32LE(o);
                const rawParent = sp.readUInt16LE(o + 4);
                const parentIndex = rawParent === 0xffff || rawParent >= numBones ? -1 : rawParent;
                let end = sp.indexOf(0, namesAt + nameIdx);
                if (end < 0 || end > namesAt + sizeofBoneNames) end = namesAt + sizeofBoneNames;
                const name = sp.subarray(namesAt + nameIdx, end).toString('utf8');
                bones.push({
                  name, parentIndex,
                  r00: sp.readFloatLE(o + 12), r01: sp.readFloatLE(o + 16), r02: sp.readFloatLE(o + 20),
                  r10: sp.readFloatLE(o + 24), r11: sp.readFloatLE(o + 28), r12: sp.readFloatLE(o + 32),
                  r20: sp.readFloatLE(o + 36), r21: sp.readFloatLE(o + 40), r22: sp.readFloatLE(o + 44),
                  px: sp.readFloatLE(o + 48), py: sp.readFloatLE(o + 52), pz: sp.readFloatLE(o + 56),
                });
              }
              const joints = new Uint16Array(numVerts * 4);
              const weights = new Float32Array(numVerts * 4);
              const touched = new Uint8Array(numVerts);
              for (let s = 0; s < numSubsets; s++) {
                const so = subsetsAt + s * 72;
                const vertsBegin = sp.readUInt32LE(so + 8);
                const vertsLength = sp.readUInt32LE(so + 12);
                const vertsEnd = Math.min(numVerts, vertsBegin + vertsLength);
                const boneIndices = new Array(26);
                for (let k = 0; k < 26; k++) boneIndices[k] = sp.readUInt16LE(so + 20 + k * 2);
                for (let vi = vertsBegin; vi < vertsEnd; vi++) {
                  const vo = skinAt + vi * 8;
                  let sum = 0;
                  for (let j = 0; j < 4; j++) {
                    const subIdx = sp.readUInt8(vo + j);
                    const w = sp.readUInt8(vo + 4 + j) / 255;
                    const bIdx = subIdx < 26 ? boneIndices[subIdx] : 0xffff;
                    if (w > 0 && bIdx < numBones) {
                      joints[vi * 4 + j] = bIdx;
                      weights[vi * 4 + j] = w;
                      sum += w;
                    }
                  }
                  if (sum > 0) {
                    for (let j = 0; j < 4; j++) weights[vi * 4 + j] /= sum;
                    touched[vi] = 1;
                  }
                }
              }
              for (let vi = 0; vi < numVerts; vi++) {
                if (!touched[vi]) weights[vi * 4] = 1;
              }
              skin = { bones, joints, weights };
            }
          }
        }
      }
    }

    return { vertices, triangles, skin, version, layout: 'v7-draco', dropped: 0 };
  } finally {
    draco.destroy(mesh);
    draco.destroy(dbuf);
    draco.destroy(decoder);
  }
}

export function parseRobloxMesh(buf, options = {}) {
  const nl = buf.indexOf(0x0a, 0);
  if (nl < 0 || nl > 64) throw new Error('не mesh: нет заголовка');

  const rawHeader = buf.subarray(0, nl).toString('ascii').replace(/\r$/, '').trim();
  const match = rawHeader.match(/^(?:version\s+|v)?(\d+)\.(\d+)$/i);
  if (!match) throw new Error(`неизвестный заголовок: ${rawHeader.slice(0, 24)}`);

  const major = Number(match[1]);
  const minor = Number(match[2]);
  const version = `${major}.${String(minor).padStart(2, '0')}`;

  if (major === 1) return parseTextMesh(buf.toString('latin1'), minor);
  if (major === 7) throw new Error('v7.00: Draco-сжатие не поддерживается (нужен декодер)');
  if (major < 2 || major > 6) throw new Error(`версия ${major} не поддерживается`);

  const dataStart = nl + 1;
  if (major === 6) return parseV6(buf, dataStart, version);

  const headerSize = major === 2 ? HEADER_V2 : major === 3 ? HEADER_V3 : major === 4 ? HEADER_V4 : HEADER_V5;
  if (dataStart + headerSize > buf.length) throw new Error('файл короче заголовка');

  let numVerts, numFaces, numLodOffsets = 0, numBones = 0, sizeofBoneNames = 0, numSubsets = 0, vertexStride;

  if (major === 2 || major === 3) {
    const sizeofHeader = buf.readUInt16LE(dataStart);
    vertexStride = buf.readUInt8(dataStart + 2);
    const sizeofFace = buf.readUInt8(dataStart + 3);
    if (sizeofFace !== 12) throw new Error(`v${major}: sizeofFace=${sizeofFace}, ждём 12`);
    if (vertexStride !== 36 && vertexStride !== 40) {
      throw new Error(`v${major}: sizeofVertex=${vertexStride}, ждём 36/40`);
    }
    if (major === 2) {
      numVerts = buf.readUInt32LE(dataStart + 4);
      numFaces = buf.readUInt32LE(dataStart + 8);
    } else {
      numLodOffsets = buf.readUInt16LE(dataStart + 6);
      numVerts = buf.readUInt32LE(dataStart + 8);
      numFaces = buf.readUInt32LE(dataStart + 12);
    }
    if (sizeofHeader !== headerSize && options.strict) {
      throw new Error(`v${major}: sizeofHeader=${sizeofHeader}, ждём ${headerSize}`);
    }
  } else {
    const sizeofHeader = buf.readUInt16LE(dataStart);
    if (sizeofHeader !== headerSize && options.strict) {
      throw new Error(`v${major}: sizeofHeader=${sizeofHeader}, ждём ${headerSize}`);
    }
    numVerts = buf.readUInt32LE(dataStart + 4);
    numFaces = buf.readUInt32LE(dataStart + 8);
    numLodOffsets = buf.readUInt16LE(dataStart + 12);
    numBones = buf.readUInt16LE(dataStart + 14);
    sizeofBoneNames = buf.readUInt32LE(dataStart + 16);
    numSubsets = buf.readUInt16LE(dataStart + 20);
    vertexStride = 40;
  }

  if (numVerts === 0 || numVerts > 3_000_000) throw new Error(`numVerts=${numVerts} вне диапазона`);
  if (numFaces === 0 || numFaces > 5_000_000) throw new Error(`numFaces=${numFaces} вне диапазона`);

  const vertsAt = dataStart + headerSize;
  const skinBytes = (major >= 4 && numBones > 0) ? numVerts * 8 : 0;
  const facesAt = vertsAt + numVerts * vertexStride + skinBytes;
  const facesEnd = facesAt + numFaces * 12;
  const lodsAt = facesEnd;
  const lodsEnd = lodsAt + numLodOffsets * 4;

  if (facesEnd > buf.length) {
    throw new Error(`структура не сходится: faces до ${facesEnd} > ${buf.length}`);
  }

  const vertices = readVertices(buf, vertsAt, numVerts, vertexStride);
  let triangles = readTriangles(buf, facesAt, numFaces);

  // LOD0: грани [0, lodOffsets[1]) — остальные LOD не нужны.
  if (numLodOffsets >= 2 && lodsEnd <= buf.length) {
    const lod0End = buf.readUInt32LE(lodsAt + 4);
    if (lod0End > 0 && lod0End < triangles.length) {
      triangles = triangles.slice(0, lod0End);
    }
  }

  const bad = triangles.filter((t) => t[0] >= numVerts || t[1] >= numVerts || t[2] >= numVerts).length;
  if (bad / triangles.length > 0.02) {
    throw new Error(`индексы вне диапазона: ${((bad / triangles.length) * 100).toFixed(1)}%`);
  }
  triangles = triangles.filter((t) => t[0] < numVerts && t[1] < numVerts && t[2] < numVerts);

  const skin = readSkinningAndBones(buf, {
    skinAt: vertsAt + numVerts * vertexStride,
    numVerts,
    lodsEnd,
    numBones,
    sizeofBoneNames,
    numSubsets,
  });

  return { vertices, triangles, skin, version, layout: `v${major}-spec`, dropped: bad };
}

function readSkinningAndBones(buf, { skinAt, numVerts, lodsEnd, numBones, sizeofBoneNames, numSubsets }) {
  if (!numBones || numBones <= 0 || numSubsets <= 0) return null;
  const bonesAt = lodsEnd;
  const namesAt = bonesAt + numBones * 60;
  const subsetsAt = namesAt + sizeofBoneNames;
  if (subsetsAt + numSubsets * 72 > buf.length) return null;

  const bones = [];
  for (let i = 0; i < numBones; i += 1) {
    const o = bonesAt + i * 60;
    const nameIdx = buf.readUInt32LE(o);
    const rawParent = buf.readUInt16LE(o + 4);
    const parentIndex = rawParent === 0xffff || rawParent >= numBones ? -1 : rawParent;
    let end = buf.indexOf(0, namesAt + nameIdx);
    if (end < 0 || end > namesAt + sizeofBoneNames) end = namesAt + sizeofBoneNames;
    const name = buf.subarray(namesAt + nameIdx, end).toString('utf8');
    bones.push({
      name,
      parentIndex,
      r00: buf.readFloatLE(o + 12), r01: buf.readFloatLE(o + 16), r02: buf.readFloatLE(o + 20),
      r10: buf.readFloatLE(o + 24), r11: buf.readFloatLE(o + 28), r12: buf.readFloatLE(o + 32),
      r20: buf.readFloatLE(o + 36), r21: buf.readFloatLE(o + 40), r22: buf.readFloatLE(o + 44),
      px: buf.readFloatLE(o + 48), py: buf.readFloatLE(o + 52), pz: buf.readFloatLE(o + 56),
    });
  }

  const joints = new Uint16Array(numVerts * 4);
  const weights = new Float32Array(numVerts * 4);
  const touched = new Uint8Array(numVerts);

  for (let s = 0; s < numSubsets; s += 1) {
    const so = subsetsAt + s * 72;
    const vertsBegin = buf.readUInt32LE(so + 8);
    const vertsLength = buf.readUInt32LE(so + 12);
    const vertsEnd = Math.min(numVerts, vertsBegin + vertsLength);
    const boneIndices = new Array(26);
    for (let k = 0; k < 26; k += 1) {
      boneIndices[k] = buf.readUInt16LE(so + 20 + k * 2);
    }

    for (let vi = vertsBegin; vi < vertsEnd; vi += 1) {
      const vo = skinAt + vi * 8;
      let sum = 0;
      for (let j = 0; j < 4; j += 1) {
        const subIdx = buf.readUInt8(vo + j);
        const w = buf.readUInt8(vo + 4 + j) / 255;
        const bIdx = subIdx < 26 ? boneIndices[subIdx] : 0xffff;
        if (w > 0 && bIdx < numBones) {
          joints[vi * 4 + j] = bIdx;
          weights[vi * 4 + j] = w;
          sum += w;
        }
      }
      if (sum > 0) {
        for (let j = 0; j < 4; j += 1) weights[vi * 4 + j] /= sum;
        touched[vi] = 1;
      }
    }
  }

  for (let vi = 0; vi < numVerts; vi += 1) {
    if (!touched[vi]) weights[vi * 4] = 1;
  }

  return { bones, joints, weights };
}


function readVertices(buf, at, count, stride) {
  const vertices = new Array(count);
  for (let i = 0; i < count; i += 1) {
    const p = at + i * stride;
    vertices[i] = {
      px: buf.readFloatLE(p),
      py: buf.readFloatLE(p + 4),
      pz: buf.readFloatLE(p + 8),
      nx: buf.readFloatLE(p + 12),
      ny: buf.readFloatLE(p + 16),
      nz: buf.readFloatLE(p + 20),
      u: buf.readFloatLE(p + 24),
      v: buf.readFloatLE(p + 28),
    };
  }
  return vertices;
}

function readTriangles(buf, at, count) {
  const triangles = new Array(count);
  for (let i = 0; i < count; i += 1) {
    const p = at + i * 12;
    triangles[i] = [buf.readUInt32LE(p), buf.readUInt32LE(p + 4), buf.readUInt32LE(p + 8)];
  }
  return triangles;
}

/**
 * v6.00 — чанки. COREMESH содержит v4-подобный заголовок; ищем сканом
 * uint16=24 на 4-выровненных позициях с валидными counts и нормалями.
 */
function parseV6(buf, dataStart, version) {
  for (let at = dataStart; at + HEADER_V4 <= buf.length - 16; at += 4) {
    if (buf.readUInt16LE(at) !== HEADER_V4) continue;
    const numVerts = buf.readUInt32LE(at + 4);
    const numFaces = buf.readUInt32LE(at + 8);
    const numLodOffsets = buf.readUInt16LE(at + 12);
    const numBones = buf.readUInt16LE(at + 14);
    const sizeofBoneNames = buf.readUInt32LE(at + 16);
    const numSubsets = buf.readUInt16LE(at + 20);
    if (numVerts === 0 || numVerts > 3_000_000 || numFaces === 0 || numFaces > 5_000_000) continue;

    const vertsAt = at + HEADER_V4;
    const skinBytes = numBones > 0 ? numVerts * 8 : 0;
    const facesAt = vertsAt + numVerts * 40 + skinBytes;
    const facesEnd = facesAt + numFaces * 12;
    if (facesEnd > buf.length) continue;

    let good = 0;
    const probe = Math.min(numVerts, 16);
    for (let i = 0; i < probe; i += 1) {
      const p = vertsAt + i * 40;
      const nx = buf.readFloatLE(p + 12), ny = buf.readFloatLE(p + 16), nz = buf.readFloatLE(p + 20);
      const len = Math.hypot(nx, ny, nz);
      if (Number.isFinite(len) && Math.abs(len - 1) < 0.1) good += 1;
    }
    if (good / probe < 0.75) continue;

    const vertices = readVertices(buf, vertsAt, numVerts, 40);
    let triangles = readTriangles(buf, facesAt, numFaces);
    const lodsAt = facesEnd;
    if (numLodOffsets >= 2 && lodsAt + numLodOffsets * 4 <= buf.length) {
      const lod0End = buf.readUInt32LE(lodsAt + 4);
      if (lod0End > 0 && lod0End < triangles.length) triangles = triangles.slice(0, lod0End);
    }
    const bad = triangles.filter((t) => t[0] >= numVerts || t[1] >= numVerts || t[2] >= numVerts).length;
    if (bad / triangles.length > 0.02) continue;
    triangles = triangles.filter((t) => t[0] < numVerts && t[1] < numVerts && t[2] < numVerts);
    const lodsEnd = lodsAt + numLodOffsets * 4;
    const skin = readSkinningAndBones(buf, {
      skinAt: vertsAt + numVerts * 40,
      numVerts,
      lodsEnd,
      numBones,
      sizeofBoneNames,
      numSubsets,
    });
    return { vertices, triangles, skin, version, layout: 'v6-chunk-scan', dropped: bad };
  }
  throw new Error('v6.00: COREMESH не найден');
}