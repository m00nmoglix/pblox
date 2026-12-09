/**
 * rbx-anim.js — парсер KeyframeSequence и папок из Roblox .rbxm (binary) и .rbxmx/.rbxlx (XML).
 */
import zlib from 'node:zlib';

function lz4DecompressBlock(src, outLen) {
  const out = Buffer.alloc(outLen);
  let sp = 0, dp = 0;
  while (sp < src.length) {
    const tok = src[sp++];
    let lit = tok >> 4;
    if (lit === 15) {
      let b;
      do { b = src[sp++]; lit += b; } while (b === 255 && sp < src.length);
    }
    if (lit > 0) { src.copy(out, dp, sp, sp + lit); sp += lit; dp += lit; }
    if (sp >= src.length) break;
    const off = src.readUInt16LE(sp);
    sp += 2;
    if (off === 0) break;
    let m = (tok & 15) + 4;
    if (m === 19) {
      let b;
      do { b = src[sp++]; m += b; } while (b === 255 && sp < src.length);
    }
    for (let i = 0; i < m && dp < outLen; i++) { out[dp] = out[dp - off]; dp++; }
  }
  return out;
}

function unrotate32(u) {
  return (u >>> 1) ^ -(u & 1);
}

function readRbxFloat(u32) {
  const rotated = ((u32 >>> 1) | ((u32 & 1) << 31)) >>> 0;
  const b = Buffer.allocUnsafe(4);
  b.writeUInt32BE(rotated, 0);
  return b.readFloatBE(0);
}

function readInterleavedInt32(buf, off, count) {
  const res = new Int32Array(count);
  for (let i = 0; i < count; i++) {
    const u = ((buf[off + i] << 24) | (buf[off + count + i] << 16) | (buf[off + count * 2 + i] << 8) | buf[off + count * 3 + i]) >>> 0;
    res[i] = unrotate32(u);
  }
  return res;
}

function readInterleavedFloat(buf, off, count) {
  const res = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const u = ((buf[off + i] << 24) | (buf[off + count + i] << 16) | (buf[off + count * 2 + i] << 8) | buf[off + count * 3 + i]) >>> 0;
    res[i] = readRbxFloat(u);
  }
  return res;
}

function readReferents(buf, off, count) {
  const diffs = readInterleavedInt32(buf, off, count);
  const refs = new Int32Array(count);
  let cur = 0;
  for (let i = 0; i < count; i++) { cur += diffs[i]; refs[i] = cur; }
  return refs;
}

// Roblox normalId -> 3x3 rotation matrix for CFrame orientation byte
const R_ID = [
  [1, 0, 0], [0, 1, 0], [0, 0, 1],
  [-1, 0, 0], [0, -1, 0], [0, 0, -1],
];
function orientFromId(id) {
  if (id > 0 && id <= 36) {
    const idx = id - 1;
    const c0 = R_ID[Math.floor(idx / 6)];
    const c1 = R_ID[idx % 6];
    if (c0 && c1) {
      const c2 = [
        c0[1] * c1[2] - c0[2] * c1[1],
        c0[2] * c1[0] - c0[0] * c1[2],
        c0[0] * c1[1] - c0[1] * c1[0],
      ];
      return [c0[0], c1[0], c2[0], c0[1], c1[1], c2[1], c0[2], c1[2], c2[2]];
    }
  }
  return null;
}

function parseBinaryRbxm(buf) {
  let pos = 32; // skip 32-byte header
  const insts = new Map(); // id -> { id, className, props: {}, children: [] }
  const classGroups = new Map(); // classIndex -> ids[]
  const roots = [];

  while (pos + 16 <= buf.length) {
    const tag = buf.subarray(pos, pos + 4).toString('ascii');
    const compLen = buf.readUInt32LE(pos + 4);
    const uncompLen = buf.readUInt32LE(pos + 8);
    pos += 16;
    if (tag === 'END\0') break;
    let payload;
    if (compLen === 0) {
      payload = buf.subarray(pos, pos + uncompLen);
      pos += uncompLen;
    } else {
      const comp = buf.subarray(pos, pos + compLen);
      pos += compLen;
      if (comp.length >= 4 && comp[0] === 0x28 && comp[1] === 0xb5 && comp[2] === 0x2f && comp[3] === 0xfd) {
        payload = zlib.zstdDecompressSync(comp);
      } else {
        payload = lz4DecompressBlock(comp, uncompLen);
      }
    }

    if (tag === 'INST') {
      let p = 0;
      const classIdx = payload.readUInt32LE(p); p += 4;
      const nameLen = payload.readUInt32LE(p); p += 4;
      const className = payload.subarray(p, p + nameLen).toString('utf8'); p += nameLen;
      p += 1; // objectFormat
      const count = payload.readUInt32LE(p); p += 4;
      const ids = readReferents(payload, p, count);
      const arr = [];
      for (const id of ids) {
        const node = { id, className, props: {}, children: [] };
        insts.set(id, node);
        arr.push(id);
      }
      classGroups.set(classIdx, arr);
    } else if (tag === 'PROP') {
      let p = 0;
      const classIdx = payload.readUInt32LE(p); p += 4;
      const nameLen = payload.readUInt32LE(p); p += 4;
      const propName = payload.subarray(p, p + nameLen).toString('utf8'); p += nameLen;
      const typeId = payload[p++];
      const ids = classGroups.get(classIdx) || [];
      const count = ids.length;
      if (count === 0) continue;

      if (typeId === 1) { // String
        for (let i = 0; i < count; i++) {
          const sl = payload.readUInt32LE(p); p += 4;
          insts.get(ids[i]).props[propName] = payload.subarray(p, p + sl).toString('utf8');
          p += sl;
        }
      } else if (typeId === 2) { // Bool
        for (let i = 0; i < count; i++) insts.get(ids[i]).props[propName] = payload[p++] !== 0;
      } else if (typeId === 4) { // Float32
        const vals = readInterleavedFloat(payload, p, count);
        for (let i = 0; i < count; i++) insts.get(ids[i]).props[propName] = vals[i];
      } else if (typeId === 16) { // CFrame
        const rots = [];
        for (let i = 0; i < count; i++) {
          const oid = payload[p++];
          const preset = orientFromId(oid);
          if (preset) {
            rots.push(preset);
          } else {
            const m = [];
            for (let k = 0; k < 9; k++) { m.push(payload.readFloatLE(p)); p += 4; }
            rots.push(m);
          }
        }
        const xs = readInterleavedFloat(payload, p, count); p += count * 4;
        const ys = readInterleavedFloat(payload, p, count); p += count * 4;
        const zs = readInterleavedFloat(payload, p, count);
        for (let i = 0; i < count; i++) {
          const r = rots[i];
          insts.get(ids[i]).props[propName] = [xs[i], ys[i], zs[i], ...r];
        }
      }
    } else if (tag === 'PRNT') {
      let p = 1; // version
      const count = payload.readUInt32LE(p); p += 4;
      const ch = readReferents(payload, p, count); p += count * 4;
      const par = readReferents(payload, p, count);
      for (let i = 0; i < count; i++) {
        const cNode = insts.get(ch[i]);
        const pNode = insts.get(par[i]);
        if (cNode && pNode) pNode.children.push(cNode);
        else if (cNode) roots.push(cNode);
      }
    }
  }
  return roots;
}

function parseXmlRbx(xml) {
  const stack = [{ className: 'Root', props: { Name: 'Root' }, children: [] }];
  const re = /<(\/?)(Item|Properties|string|bool|float|CoordinateFrame)\b([^>]*)>([^<]*)/g;
  let curProp = null;
  let m;
  while ((m = re.exec(xml)) !== null) {
    const [, close, tag, attrs, text] = m;
    if (tag === 'Item') {
      if (close) {
        if (stack.length > 1) stack.pop();
      } else {
        const cm = attrs.match(/class="([^"]+)"/);
        const node = { className: cm ? cm[1] : 'Instance', props: {}, children: [] };
        stack[stack.length - 1].children.push(node);
        stack.push(node);
      }
    } else if (!close && (tag === 'string' || tag === 'bool' || tag === 'float' || tag === 'CoordinateFrame')) {
      const nm = attrs.match(/name="([^"]+)"/);
      curProp = nm ? nm[1] : null;
      if (curProp) {
        const node = stack[stack.length - 1];
        if (tag === 'string') node.props[curProp] = text;
        else if (tag === 'bool') node.props[curProp] = text.trim() === 'true';
        else if (tag === 'float') node.props[curProp] = Number(text.trim()) || 0;
        else if (tag === 'CoordinateFrame') {
          const endIdx = xml.indexOf('</CoordinateFrame>', m.index);
          if (endIdx > m.index) {
            const inner = xml.slice(m.index, endIdx);
            const nums = ['X', 'Y', 'Z', 'R00', 'R01', 'R02', 'R10', 'R11', 'R12', 'R20', 'R21', 'R22'].map((k) => {
              const km = inner.match(new RegExp(`<${k}>([^<]+)</${k}>`));
              return km ? Number(km[1]) || 0 : 0;
            });
            node.props[curProp] = nums;
          }
        }
      }
    }
  }
  return stack[0].children;
}

function extractKeyframeSequence(kfs) {
  const name = String(kfs.props.Name || 'Anim');
  const loop = kfs.props.Loop !== false;
  const frames = [];
  for (const kf of kfs.children) {
    if (kf.className !== 'Keyframe') continue;
    const time = Number(kf.props.Time) || 0;
    const poses = {};
    const walkPose = (p) => {
      if (p.className === 'Pose' && p.props.Name && Array.isArray(p.props.CFrame)) {
        const w = p.props.Weight;
        if (w === undefined || w > 0) {
          poses[p.props.Name] = p.props.CFrame.map((n) => Number(n.toFixed(4)));
        }
      }
      for (const ch of p.children) walkPose(ch);
    };
    for (const ch of kf.children) walkPose(ch);
    frames.push({ time, poses });
  }
  frames.sort((a, b) => a.time - b.time);
  const length = frames.length > 0 ? Math.max(0.05, frames[frames.length - 1].time) : 1;
  return { name, loop, length, frames };
}

/**
 * Парсит .rbxm / .rbxmx и возвращает список папок с KeyframeSequence:
 * [{ folderPath, folderName, anims: [{ name, loop, length, frames }] }]
 */
export function extractAnimFoldersFromRbx(buf) {
  const isBin = buf.subarray(0, 8).toString('ascii') === '<roblox!';
  const roots = isBin ? parseBinaryRbxm(buf) : parseXmlRbx(buf.toString('utf8'));
  const folders = new Map();

  function walk(node, pathParts) {
    if (node.className === 'KeyframeSequence') {
      const folderPath = pathParts.join('/') || '(Корень файла)';
      const folderName = pathParts[pathParts.length - 1] || '(Корень)';
      if (!folders.has(folderPath)) folders.set(folderPath, { folderPath, folderName, anims: [] });
      folders.get(folderPath).anims.push(extractKeyframeSequence(node));
      return;
    }
    const nextPath = [...pathParts, node.props.Name || node.className];
    for (const ch of node.children) walk(ch, nextPath);
  }
  for (const r of roots) walk(r, []);
  return [...folders.values()];
}
