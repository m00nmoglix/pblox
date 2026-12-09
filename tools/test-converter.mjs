/**
 * test-converter.mjs — проверка конвертера без Roblox.
 *
 * Собирает валидный .mesh v3.00 в памяти, парсит, пишет .glb,
 * затем читает .glb обратно и сверяет вершины/грани.
 */
import { parseRobloxMesh } from './rbmesh.js';
import { writeGLB } from './glb.js';

let pass = 0;
let fail = 0;
const check = (name, cond, extra = '') => {
  if (cond) {
    pass += 1;
    console.log(`  ok   ${name}`);
  } else {
    fail += 1;
    console.log(`  FAIL ${name}${extra ? ` — ${extra}` : ''}`);
  }
};

/**
 * Собирает .mesh v4.01 по спеке FileMesh:
 *   "version 4.01\n" + ushort sizeofHeader(24) + ushort lodType
 *   + uint numVerts + uint numFaces + ushort numLodOffsets + ushort numBones
 *   + uint sizeofBoneNames + ushort numSubsets + byte numHighQualityLODs + byte unused
 *   + вершины (40 байт) + грани (12 байт)
 */
function buildMesh(verts, tris) {
  const STRIDE = 40;
  const header = Buffer.from('version 4.01\n', 'ascii');

  const inner = Buffer.alloc(24);
  inner.writeUInt16LE(24, 0);          // sizeofHeader
  inner.writeUInt16LE(0, 2);           // lodType
  inner.writeUInt32LE(verts.length, 4);
  inner.writeUInt32LE(tris.length, 8);
  inner.writeUInt16LE(0, 12);          // numLodOffsets
  inner.writeUInt16LE(0, 14);          // numBones
  inner.writeUInt32LE(0, 16);          // sizeofBoneNames
  inner.writeUInt16LE(0, 20);          // numSubsets
  inner.writeUInt8(0, 22);             // numHighQualityLODs
  inner.writeUInt8(0, 23);             // unused

  const vbody = Buffer.alloc(verts.length * STRIDE);
  verts.forEach((v, i) => {
    const at = i * STRIDE;
    vbody.writeFloatLE(v.p[0], at);
    vbody.writeFloatLE(v.p[1], at + 4);
    vbody.writeFloatLE(v.p[2], at + 8);
    vbody.writeFloatLE(v.n[0], at + 12);
    vbody.writeFloatLE(v.n[1], at + 16);
    vbody.writeFloatLE(v.n[2], at + 20);
    vbody.writeFloatLE(v.uv[0], at + 24);
    vbody.writeFloatLE(v.uv[1], at + 28);
    vbody.writeFloatLE(0, at + 32);
    vbody.writeUInt32LE(0xff000000, at + 36);
  });
  const fbody = Buffer.alloc(tris.length * 12);
  tris.forEach((t, i) => {
    fbody.writeUInt32LE(t[0], i * 12);
    fbody.writeUInt32LE(t[1], i * 12 + 4);
    fbody.writeUInt32LE(t[2], i * 12 + 8);
  });

  // v4: counts в заголовке, сразу за ним вершины, затем грани.
  return Buffer.concat([header, inner, vbody, fbody]);
}

const verts = [
  { p: [0, 0, 0], n: [0, 1, 0], uv: [0, 0] },
  { p: [1, 0, 0], n: [0, 1, 0], uv: [1, 0] },
  { p: [1, 1, 0], n: [0, 1, 0], uv: [1, 1] },
  { p: [0, 1, 0], n: [0, 1, 0], uv: [0, 1] },
];
const tris = [[0, 1, 2], [0, 2, 3]];

console.log('\n── parse ──');
const meshBuf = buildMesh(verts, tris);
const parsed = parseRobloxMesh(meshBuf);
check('версия распознана', parsed.version === '4.01', `version=${parsed.version}`);
check('4 вершины', parsed.vertices.length === 4, `got=${parsed.vertices.length}`);
check('2 грани', parsed.triangles.length === 2, `got=${parsed.triangles.length}`);
check('позиция 0', parsed.vertices[0].px === 0 && parsed.vertices[0].py === 0);
check('позиция 2 верно', parsed.vertices[2].px === 1 && parsed.vertices[2].py === 1);
check('UV читаются как есть', parsed.vertices[1].u === 1 && parsed.vertices[1].v === 0, `u=${parsed.vertices[1].u} v=${parsed.vertices[1].v}`);
check('нормаль', Math.abs(parsed.vertices[0].ny - 1) < 1e-6);

console.log('\n── glb ──');
const glb = writeGLB(parsed);
check('glb magic', glb.readUInt32LE(0) === 0x46546c67);
check('glb версия 2', glb.readUInt32LE(4) === 2);
check('длина в заголовке верна', glb.readUInt32LE(8) === glb.length, `${glb.readUInt32LE(8)} vs ${glb.length}`);
check('длина кратна 4', glb.length % 4 === 0, `len=${glb.length}`);

const jsonLen = glb.readUInt32LE(12);
const jsonType = glb.readUInt32LE(16);
check('JSON chunk type', jsonType === 0x4e4f534a);
const json = JSON.parse(glb.subarray(20, 20 + jsonLen).toString('utf8'));
check('asset.version 2.0', json.asset?.version === '2.0');
check('один меш', json.meshes?.length === 1);
check('примитив mode 4', json.meshes?.[0]?.primitives?.[0]?.mode === 4);
check('POSITION accessor', json.accessors?.[0]?.type === 'VEC3');
check('POSITION count 4', json.accessors?.[0]?.count === 4);
check('indices count 6', json.accessors?.[3]?.count === 6);
check('min/max на POSITION', Array.isArray(json.accessors?.[0]?.min) && Array.isArray(json.accessors?.[0]?.max));
check('min = [0,0,0]', JSON.stringify(json.accessors[0].min) === '[0,0,0]', JSON.stringify(json.accessors[0].min));
check('max = [1,1,0]', JSON.stringify(json.accessors[0].max) === '[1,1,0]', JSON.stringify(json.accessors[0].max));

const binStart = 20 + jsonLen + 8;
const binLen = glb.readUInt32LE(20 + jsonLen);
check('BIN chunk есть', glb.readUInt32LE(20 + jsonLen + 4) === 0x004e4942);
const posView = json.bufferViews[0];
// readPos(n) = n-й float в POSITION; вершина i занимает [3i, 3i+1, 3i+2]
const readPos = (n) => glb.readFloatLE(binStart + posView.byteOffset + n * 4);
check('bin POSITION[0] = 0', readPos(0) === 0);
check(
  'bin POSITION вершины 2 = (1,1)',
  Math.abs(readPos(6) - 1) < 1e-6 && Math.abs(readPos(7) - 1) < 1e-6,
  `x=${readPos(6)} y=${readPos(7)}`,
);
check(
  'bin POSITION вершины 1 = (1,0)',
  Math.abs(readPos(3) - 1) < 1e-6 && Math.abs(readPos(4)) < 1e-6,
  `x=${readPos(3)} y=${readPos(4)}`,
);

// индексы: проверим, что первый треугольник = 0,1,2
const idxView = json.bufferViews[3];
const readIdx = (n) => glb.readUInt32LE(binStart + idxView.byteOffset + n * 4);
check(
  'индексы 0,1,2',
  readIdx(0) === 0 && readIdx(1) === 1 && readIdx(2) === 2,
  `${readIdx(0)},${readIdx(1)},${readIdx(2)}`,
);

console.log('\n── ошибки ──');
const badCases = [
  ['пустой буфер', Buffer.alloc(0)],
  ['мусор', Buffer.from('not a mesh at all')],
  ['обрезка', meshBuf.subarray(0, 60)],
];
for (const [label, buf] of badCases) {
  let threw = false;
  try {
    parseRobloxMesh(buf);
  } catch {
    threw = true;
  }
  check(`падает на: ${label}`, threw);
}

console.log(`\n${fail === 0 ? 'ВСЁ ЗЕЛЁНОЕ' : 'ЕСТЬ ПАДЕНИЯ'}: ${pass} ok / ${fail} fail\n`);
process.exit(fail === 0 ? 0 : 1);