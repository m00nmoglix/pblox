/**
 * test-rbxm.mjs — извлечение .mesh из контейнера .rbxm/.rbxmx.
 *
 * Собирает поддельный контейнер (мусор + настоящий .mesh внутри),
 * проверяет, что extractMeshFromContainer находит его и что результат
 * проходит через основной парсер.
 */
import { extractMeshFromContainer, findMeshInBytes } from './rbxm.js';
import { parseRobloxMesh } from './rbmesh.js';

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

/** Минимальный валидный .mesh v4.01 по спеке:
 *  "version 4.01\n" + заголовок 24B (counts внутри) + вершины + грани.
 */
function buildMesh() {
  const STRIDE = 40;
  const header = Buffer.from('version 4.01\n', 'ascii');

  const verts = [
    { p: [0, 0, 0], n: [0, 1, 0], uv: [0, 0] },
    { p: [1, 0, 0], n: [0, 1, 0], uv: [1, 0] },
    { p: [1, 1, 0], n: [0, 1, 0], uv: [1, 1] },
  ];
  const tris = [[0, 1, 2]];

  const inner = Buffer.alloc(24);
  inner.writeUInt16LE(24, 0);
  inner.writeUInt32LE(verts.length, 4);
  inner.writeUInt32LE(tris.length, 8);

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
    vbody.writeUInt32LE(0xff000000, at + 36);
  });
  const fb = Buffer.alloc(tris.length * 12);
  tris.forEach((t, i) => {
    fb.writeUInt32LE(t[0], i * 12);
    fb.writeUInt32LE(t[1], i * 12 + 4);
    fb.writeUInt32LE(t[2], i * 12 + 8);
  });

  return Buffer.concat([header, inner, vbody, fb]);
}

const mesh = buildMesh();

console.log('\n── поиск в байтах ──');
const wrapped = Buffer.concat([Buffer.alloc(512, 0xab), mesh]);
const found = findMeshInBytes(wrapped);
check('находит mesh внутри мусора', found !== null);
check('отрезан ровно меш', found && found.equals(mesh), `len=${found?.length} vs ${mesh.length}`);

const parsed = parseRobloxMesh(found);
check('найденное парсится', parsed.vertices.length === 3 && parsed.triangles.length === 1,
  `v=${parsed.vertices.length} t=${parsed.triangles.length}`);

console.log('\n── .rbxm (бинарный) ──');
const rbxm = Buffer.concat([Buffer.alloc(1024, 0x42), mesh, Buffer.alloc(256, 0x00)]);
const fromRbxm = extractMeshFromContainer(rbxm);
check('извлекает из .rbxm', fromRbxm !== null);
check('.rbxm парсится', fromRbxm && parseRobloxMesh(fromRbxm).vertices.length === 3);

console.log('\n── .rbxmx (XML) ──');
const b64 = mesh.toString('base64');
const rbxmx = Buffer.from(
  `<?xml version="1.0"?><roblox version="4"><Item class="MeshPart"><Properties>` +
  `<Binary name="MeshData">${b64}</Binary>` +
  `</Properties></Item></roblox>`,
  'latin1',
);
const fromXml = extractMeshFromContainer(rbxmx);
check('извлекает из .rbxmx', fromXml !== null);
check('.rbxmx парсится', fromXml && parseRobloxMesh(fromXml).vertices.length === 3,
  fromXml ? `len=${fromXml.length}` : 'null');

console.log('\n── отказы ──');
check('мусор без mesh → null', findMeshInBytes(Buffer.alloc(500, 0x11)) === null);
check('пустой буфер → null', findMeshInBytes(Buffer.alloc(0)) === null);
check('XML без Binary → null', extractMeshFromContainer(Buffer.from('<roblox></roblox>')) === null);

console.log(`\n${fail === 0 ? 'ВСЁ ЗЕЛЁНОЕ' : 'ЕСТЬ ПАДЕНИЯ'}: ${pass} ok / ${fail} fail\n`);
process.exit(fail === 0 ? 0 : 1);