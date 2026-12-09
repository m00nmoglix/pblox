/**
 * glb.js — минимальный писатель glTF 2.0 binary (.glb).
 *
 * Без зависимостей: один меш, один примитив, POSITION + NORMAL + TEXCOORD_0,
 * индексы uint32. Roblox отдаёт Y-up, как glTF, — оси не трогаем.
 */
function mat3ToQuat(r00, r01, r02, r10, r11, r12, r20, r21, r22) {
  const tr = r00 + r11 + r22;
  let qx, qy, qz, qw;
  if (tr > 0) {
    const s = Math.sqrt(tr + 1) * 2;
    qw = 0.25 * s;
    qx = (r21 - r12) / s;
    qy = (r02 - r20) / s;
    qz = (r10 - r01) / s;
  } else if (r00 > r11 && r00 > r22) {
    const s = Math.sqrt(1 + r00 - r11 - r22) * 2;
    qw = (r21 - r12) / s;
    qx = 0.25 * s;
    qy = (r01 + r10) / s;
    qz = (r02 + r20) / s;
  } else if (r11 > r22) {
    const s = Math.sqrt(1 + r11 - r00 - r22) * 2;
    qw = (r02 - r20) / s;
    qx = (r01 + r10) / s;
    qy = 0.25 * s;
    qz = (r12 + r21) / s;
  } else {
    const s = Math.sqrt(1 + r22 - r00 - r11) * 2;
    qw = (r10 - r01) / s;
    qx = (r02 + r20) / s;
    qy = (r12 + r21) / s;
    qz = 0.25 * s;
  }
  const len = Math.hypot(qx, qy, qz, qw) || 1;
  return [qx / len, qy / len, qz / len, qw / len];
}

export function writeGLB({ vertices, triangles, skin = null }) {
  if (!triangles || triangles.length === 0) {
    throw new Error('нечего писать: нет граней');
  }
  if (!vertices || vertices.length === 0) {
    throw new Error('нечего писать: нет вершин');
  }

  // ── буферы атрибутов ─────────────────────────────────────────────────
  const pos = new Float32Array(vertices.length * 3);
  const nrm = new Float32Array(vertices.length * 3);
  const uv = new Float32Array(vertices.length * 2);
  const idx = new Uint32Array(triangles.length * 3);

  for (let i = 0; i < vertices.length; i += 1) {
    const v = vertices[i];
    pos[i * 3] = v.px;
    pos[i * 3 + 1] = v.py;
    pos[i * 3 + 2] = v.pz;
    // Нормали обязаны быть единичными: битые/нулевые → пересчёт по граням ниже.
    const len = Math.hypot(v.nx, v.ny, v.nz);
    if (Number.isFinite(len) && len > 1e-6) {
      nrm[i * 3] = v.nx / len;
      nrm[i * 3 + 1] = v.ny / len;
      nrm[i * 3 + 2] = v.nz / len;
    } else {
      nrm[i * 3] = 0;
      nrm[i * 3 + 1] = 0;
      nrm[i * 3 + 2] = 0;
    }
    uv[i * 2] = v.u;
    uv[i * 2 + 1] = v.v;
  }

  // Пересчёт нормалей для вершин с нулевой нормалью: усредняем нормали граней.
  const zeroNormals = [];
  for (let i = 0; i < vertices.length; i += 1) {
    if (nrm[i * 3] === 0 && nrm[i * 3 + 1] === 0 && nrm[i * 3 + 2] === 0) zeroNormals.push(i);
  }
  if (zeroNormals.length > 0) {
    const acc = new Float32Array(vertices.length * 3);
    for (const t of triangles) {
      const [a, b, c] = t;
      const ax = pos[a * 3], ay = pos[a * 3 + 1], az = pos[a * 3 + 2];
      const e1x = pos[b * 3] - ax, e1y = pos[b * 3 + 1] - ay, e1z = pos[b * 3 + 2] - az;
      const e2x = pos[c * 3] - ax, e2y = pos[c * 3 + 1] - ay, e2z = pos[c * 3 + 2] - az;
      const cx = e1y * e2z - e1z * e2y;
      const cy = e1z * e2x - e1x * e2z;
      const cz = e1x * e2y - e1y * e2x;
      for (const idx of t) {
        acc[idx * 3] += cx;
        acc[idx * 3 + 1] += cy;
        acc[idx * 3 + 2] += cz;
      }
    }
    for (const i of zeroNormals) {
      const x = acc[i * 3], y = acc[i * 3 + 1], z = acc[i * 3 + 2];
      const len = Math.hypot(x, y, z);
      if (len > 1e-9) {
        nrm[i * 3] = x / len;
        nrm[i * 3 + 1] = y / len;
        nrm[i * 3 + 2] = z / len;
      } else {
        nrm[i * 3 + 1] = 1; // вырожденная вершина — вверх
      }
    }
  }
  for (let i = 0; i < triangles.length; i += 1) {
    const t = triangles[i];
    idx[i * 3] = t[0];
    idx[i * 3 + 1] = t[1];
    idx[i * 3 + 2] = t[2];
  }

  // ── упаковка в один binary buffer ────────────────────────────────────
  const blocks = [
    { data: pos, target: 34962, type: 'VEC3', name: 'POSITION' },
    { data: nrm, target: 34962, type: 'VEC3', name: 'NORMAL' },
    { data: uv, target: 34962, type: 'VEC2', name: 'TEXCOORD_0' },
    { data: idx, target: 34963, type: 'SCALAR', name: 'INDICES' },
  ];

  const hasSkin = Boolean(skin && Array.isArray(skin.bones) && skin.bones.length > 0 && skin.joints && skin.weights);
  if (hasSkin) {
    blocks.push({ data: skin.joints, target: 34962, type: 'VEC4', name: 'JOINTS_0' });
    blocks.push({ data: skin.weights, target: 34962, type: 'VEC4', name: 'WEIGHTS_0' });
    const ibm = new Float32Array(skin.bones.length * 16);
    for (let i = 0; i < skin.bones.length; i += 1) {
      const b = skin.bones[i];
      const o = i * 16;
      // Transpose of 3x3 rotation, translation = -R^T * p (column-major)
      ibm[o + 0] = b.r00; ibm[o + 1] = b.r01; ibm[o + 2] = b.r02; ibm[o + 3] = 0;
      ibm[o + 4] = b.r10; ibm[o + 5] = b.r11; ibm[o + 6] = b.r12; ibm[o + 7] = 0;
      ibm[o + 8] = b.r20; ibm[o + 9] = b.r21; ibm[o + 10] = b.r22; ibm[o + 11] = 0;
      ibm[o + 12] = -(b.r00 * b.px + b.r10 * b.py + b.r20 * b.pz);
      ibm[o + 13] = -(b.r01 * b.px + b.r11 * b.py + b.r21 * b.pz);
      ibm[o + 14] = -(b.r02 * b.px + b.r12 * b.py + b.r22 * b.pz);
      ibm[o + 15] = 1;
    }
    blocks.push({ data: ibm, target: undefined, type: 'MAT4', name: 'IBM' });
  }

  const byteChunks = [];
  let offset = 0;
  const bufferViews = [];
  const accessors = [];

  for (const block of blocks) {
    // выравнивание по 4 байта обязательно для accessor'ов
    while (offset % 4 !== 0) {
      byteChunks.push(Buffer.alloc(1));
      offset += 1;
    }
    const bytes = Buffer.from(block.data.buffer, block.data.byteOffset, block.data.byteLength);
    const start = offset;
    byteChunks.push(bytes);
    offset += bytes.length;

    const bv = {
      buffer: 0,
      byteOffset: start,
      byteLength: bytes.length,
    };
    if (block.target !== undefined) bv.target = block.target;
    bufferViews.push(bv);

    const componentType = block.data instanceof Float32Array ? 5126 : block.data instanceof Uint16Array ? 5123 : 5125;
    const typeCount = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 }[block.type];
    accessors.push({
      bufferView: bufferViews.length - 1,
      componentType,
      count: block.data.length / typeCount,
      type: block.type,
    });
  }

  // POSITION обязан иметь min/max — без них часть вьюеров отказывает
  const posAccessor = accessors[0];
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < vertices.length; i += 1) {
    const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }
  posAccessor.min = [minX, minY, minZ];
  posAccessor.max = [maxX, maxY, maxZ];

  const binary = Buffer.concat(byteChunks);

  // ── JSON-часть ───────────────────────────────────────────────────────
  const attributes = { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 };
  const nodes = [{ mesh: 0 }];
  const sceneNodes = [0];
  let skins;

  if (hasSkin) {
    attributes.JOINTS_0 = 4;
    attributes.WEIGHTS_0 = 5;
    nodes[0].skin = 0;
    const jointIndices = [];
    for (let i = 0; i < skin.bones.length; i += 1) {
      const b = skin.bones[i];
      let lx = b.px, ly = b.py, lz = b.pz;
      let lr00 = b.r00, lr01 = b.r01, lr02 = b.r02;
      let lr10 = b.r10, lr11 = b.r11, lr12 = b.r12;
      let lr20 = b.r20, lr21 = b.r21, lr22 = b.r22;
      if (b.parentIndex >= 0 && b.parentIndex < skin.bones.length) {
        const p = skin.bones[b.parentIndex];
        const dx = b.px - p.px, dy = b.py - p.py, dz = b.pz - p.pz;
        lx = p.r00 * dx + p.r10 * dy + p.r20 * dz;
        ly = p.r01 * dx + p.r11 * dy + p.r21 * dz;
        lz = p.r02 * dx + p.r12 * dy + p.r22 * dz;
        lr00 = p.r00 * b.r00 + p.r10 * b.r10 + p.r20 * b.r20;
        lr01 = p.r00 * b.r01 + p.r10 * b.r11 + p.r20 * b.r21;
        lr02 = p.r00 * b.r02 + p.r10 * b.r12 + p.r20 * b.r22;
        lr10 = p.r01 * b.r00 + p.r11 * b.r10 + p.r21 * b.r20;
        lr11 = p.r01 * b.r01 + p.r11 * b.r11 + p.r21 * b.r21;
        lr12 = p.r01 * b.r02 + p.r11 * b.r12 + p.r21 * b.r22;
        lr20 = p.r02 * b.r00 + p.r12 * b.r10 + p.r22 * b.r20;
        lr21 = p.r02 * b.r01 + p.r12 * b.r11 + p.r22 * b.r21;
        lr22 = p.r02 * b.r02 + p.r12 * b.r12 + p.r22 * b.r22;
      }
      const nodeIdx = nodes.length;
      jointIndices.push(nodeIdx);
      nodes.push({
        name: b.name || `Bone${i}`,
        translation: [lx, ly, lz],
        rotation: mat3ToQuat(lr00, lr01, lr02, lr10, lr11, lr12, lr20, lr21, lr22),
      });
    }
    for (let i = 0; i < skin.bones.length; i += 1) {
      const pi = skin.bones[i].parentIndex;
      if (pi >= 0 && pi < skin.bones.length) {
        const parentNode = nodes[pi + 1];
        parentNode.children = parentNode.children || [];
        parentNode.children.push(i + 1);
      } else {
        sceneNodes.push(i + 1);
      }
    }
    skins = [{ inverseBindMatrices: 6, joints: jointIndices }];
  }

  const json = {
    asset: { version: '2.0', generator: 'morph-test/rbmesh' },
    scene: 0,
    scenes: [{ nodes: sceneNodes }],
    nodes,
    meshes: [
      {
        primitives: [
          {
            attributes,
            indices: 3,
            mode: 4,
          },
        ],
      },
    ],
    ...(skins ? { skins } : {}),
    accessors,
    bufferViews,
    buffers: [{ byteLength: binary.length }],
  };

  let jsonBuf = Buffer.from(JSON.stringify(json), 'utf8');
  while (jsonBuf.length % 4 !== 0) {
    jsonBuf = Buffer.concat([jsonBuf, Buffer.from(' ')]);
  }
  let binBuf = binary;
  while (binBuf.length % 4 !== 0) {
    binBuf = Buffer.concat([binBuf, Buffer.alloc(1)]);
  }

  // ── контейнер GLB ────────────────────────────────────────────────────
  const total = 12 + 8 + jsonBuf.length + 8 + binBuf.length;
  const out = Buffer.alloc(total);
  let p = 0;

  out.writeUInt32LE(0x46546c67, p); p += 4; // "glTF"
  out.writeUInt32LE(2, p); p += 4;          // version
  out.writeUInt32LE(total, p); p += 4;      // total length

  out.writeUInt32LE(jsonBuf.length, p); p += 4;
  out.writeUInt32LE(0x4e4f534a, p); p += 4; // "JSON"
  jsonBuf.copy(out, p); p += jsonBuf.length;

  out.writeUInt32LE(binBuf.length, p); p += 4;
  out.writeUInt32LE(0x004e4942, p); p += 4; // "BIN\0"
  binBuf.copy(out, p);

  return out;
}