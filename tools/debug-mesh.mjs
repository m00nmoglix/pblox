/**
 * debug-mesh.mjs — печатает структуру одного .mesh файла.
 *
 * Запуск: node tools/debug-mesh.mjs <путь-к-файлу>
 *
 * Нужен, когда парсер падает: показывает заголовок, первые счётчики
 * и места, где должно быть выравнивание.
 */
import fs from 'node:fs/promises';

const file = process.argv[2];
if (!file) {
  console.error('usage: node tools/debug-mesh.mjs <file>');
  process.exit(1);
}

const buf = await fs.readFile(file);
console.log(`файл: ${file}`);
console.log(`размер: ${buf.length} байт\n`);

// ── заголовок ─────────────────────────────────────────────────────────
const nl = buf.indexOf(0x0a, 0);
const header = buf.subarray(0, nl).toString('ascii');
console.log(`заголовок: "${header}"  (${nl} байт до \\n)`);

const hex = (from, to) =>
  buf.subarray(from, Math.min(to, buf.length))
    .reduce((acc, b, i) => acc + (i && i % 16 === 0 ? '\n  ' : i ? ' ' : '  ') + b.toString(16).padStart(2, '0'), '');

const ascii = (from, to) =>
  buf.subarray(from, Math.min(to, buf.length))
    .reduce((acc, b) => acc + (b >= 32 && b < 127 ? String.fromCharCode(b) : '.'), '');

console.log('\nпервые 64 байта:');
console.log(hex(0, 64));
console.log(`ascii: ${ascii(0, 64)}`);

// ── прогон по предполагаемым точкам ───────────────────────────────────
let cursor = nl + 1;
const v2plus = !/v?1\./.test(header);
if (v2plus) {
  console.log(`\nвыравнивание v2+: 16 байт с ${cursor}`);
  console.log(`  содержимое: ${ascii(cursor, cursor + 16)}`);
  cursor += 0x10;
}

console.log('\n── попытка чтения подряд ──');
for (let step = 0; step < 12 && cursor + 4 <= buf.length; step += 1) {
  const u32 = buf.readUInt32LE(cursor);
  const f32 = buf.readFloatLE(cursor);
  const marker = buf.subarray(cursor, cursor + 4).toString('latin1');
  const printable = /^[\x20-\x7e]{4}$/.test(marker);
  console.log(
    `@${cursor}: u32=${u32}${printable ? ` ("${marker}")` : ''} f32=${f32.toFixed(3)}`,
  );

  // эвристика: разумный vcount → пропускаем вершины и грани
  if (u32 > 0 && u32 < 500000 && !printable) {
    const stride = 0x28;
    const afterVerts = cursor + 4 + u32 * stride;
    if (afterVerts + 4 <= buf.length) {
      const fcount = buf.readUInt32LE(afterVerts);
      console.log(`   → если это vcount=${u32}: вершины до ${afterVerts}, там fcount=${fcount}`);
      if (fcount > 0 && fcount < 1500000) {
        const afterFaces = afterVerts + 4 + fcount * 12;
        console.log(`   → грани до ${afterFaces}, дальше: ${ascii(afterFaces, afterFaces + 8)}`);
        cursor = afterFaces;
        continue;
      }
    }
  }
  cursor += 4;
}

// ── поиск маркеров ────────────────────────────────────────────────────
console.log('\n── маркеры в файле ──');
for (const marker of ['gnl!', 'LOD', 'MESH', 'TEX']) {
  const idx = buf.indexOf(marker, 0, 'latin1');
  console.log(`  "${marker}": ${idx >= 0 ? `найдено @${idx}` : 'нет'}`);
}