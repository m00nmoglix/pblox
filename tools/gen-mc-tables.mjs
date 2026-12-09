#!/usr/bin/env node
/**
 * gen-mc-tables.mjs — собирает studio-plugin/MCTables.lua из канонических
 * таблиц Marching Cubes (Bourke, 256 случаев).
 * Источник: web/tools/_edge.json и web/tools/_tri.json, извлечённые из
 * node_modules/three/examples/jsm/objects/MarchingCubes.js.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const edge = JSON.parse(fs.readFileSync(path.join(here, '_edge.json'), 'utf8'));
const tri = JSON.parse(fs.readFileSync(path.join(here, '_tri.json'), 'utf8'));

if (edge.length !== 256) throw new Error('edgeTable: ожидалось 256, получено ' + edge.length);
if (tri.length !== 4096) throw new Error('triTable: ожидалось 4096, получено ' + tri.length);

const lines = [];
lines.push('-- MCTables: канонические таблицы Marching Cubes (Bourke, 256 случаев).');
lines.push('-- Сгенерировано web/tools/gen-mc-tables.mjs. M.EDGE — 256 чисел, M.TRI — 256 строк по 16.');
lines.push('local M = {}');
lines.push('');
lines.push('M.EDGE = {');
for (let i = 0; i < 256; i += 8) {
  lines.push('\t' + edge.slice(i, i + 8).map((n) => '0x' + n.toString(16)).join(',') + ',');
}
lines.push('}');
lines.push('');
lines.push('M.TRI = {');
for (let i = 0; i < 4096; i += 16) {
  lines.push('\t{' + tri.slice(i, i + 16).map((n) => (n < 0 ? '-1' : String(n))).join(',') + '},');
}
lines.push('}');
lines.push('');
lines.push('return M');
lines.push('');

const out = lines.join('\n');
const dest = path.resolve(here, '..', '..', 'studio-plugin', 'MCTables.lua');
fs.writeFileSync(dest, out, 'utf8');
console.log('written', dest, out.length, 'bytes; edge', edge.length, 'tri rows', tri.length / 16);