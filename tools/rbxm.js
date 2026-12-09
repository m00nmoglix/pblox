/**
 * rbxm.js — вытаскивает .mesh из .rbxm/.rbxmx (Save to File из Studio).
 *
 * .rbxm — это контейнер Roblox, внутри которого лежит MeshPart с бинарным
 * содержимым меша. Нам не нужен полный парсер RBX-контейнера: достаточно
 * найти в байтах заголовок `version X.YY\n`, с которого начинается .mesh,
 * и отдать остаток нашему mesh-парсеру.
 *
 * .rbxmx — XML-вариант: там меш лежит в base64 внутри тега <Binary>.
 */
function lz4DecompressBlock(src, outLen) {
  const out = Buffer.alloc(outLen);
  let sp = 0;
  let dp = 0;
  while (sp < src.length) {
    const tok = src[sp++];
    let lit = tok >> 4;
    if (lit === 15) {
      let b;
      do {
        b = src[sp++];
        lit += b;
      } while (b === 255 && sp < src.length);
    }
    if (lit > 0) {
      src.copy(out, dp, sp, sp + lit);
      sp += lit;
      dp += lit;
    }
    if (sp >= src.length) break;
    const off = src.readUInt16LE(sp);
    sp += 2;
    if (off === 0) break;
    let m = (tok & 15) + 4;
    if (m === 19) {
      let b;
      do {
        b = src[sp++];
        m += b;
      } while (b === 255 && sp < src.length);
    }
    for (let i = 0; i < m && dp < outLen; i++) {
      out[dp] = out[dp - off];
      dp++;
    }
  }
  return out;
}

/**
 * Извлекает MeshId, BaseTextureId и OverlayTextureId из CharacterMesh (R6) внутри .rbxm / .rbxmx.
 * Возвращает { meshId, baseTextureId, overlayTextureId } или null, если часть тела только для R15.
 */
export function extractCharacterMeshData(raw) {
  if (!raw || raw.length < 16) return null;
  const head = raw.subarray(0, 200).toString('latin1');
  if (head.includes('<roblox') && !head.startsWith('<roblox!')) {
    const text = raw.toString('utf8');
    if (!/CharacterMesh/.test(text)) return null;
    const readIntProp = (prop) => {
      const re = new RegExp(`<int64 name="${prop}">(\\d+)<\\/int64>|${prop}[^>]*>[^<]*?(\\d{4,20})`);
      const m = text.match(re);
      const v = m ? (m[1] || m[2]) : null;
      return v && v !== '0' ? v : null;
    };
    const meshId = readIntProp('MeshId');
    if (!meshId) return null;
    return {
      meshId,
      baseTextureId: readIntProp('BaseTextureId'),
      overlayTextureId: readIntProp('OverlayTextureId'),
    };
  }
  if (!head.startsWith('<roblox!')) return null;

  let p = 32;
  let cmIdx = -1;
  let meshId = null;
  let baseTextureId = null;
  let overlayTextureId = null;
  const decodePropId = (pt, val) => {
    if (pt === 27 && val.length >= 8) {
      const zz = val.readBigUInt64BE(0);
      const id = (zz >> 1n) ^ -(zz & 1n);
      return id > 0n ? id.toString() : null;
    }
    if (pt === 1 && val.length >= 4) {
      const sl = val.readUInt32LE(0);
      const s = val.subarray(4, 4 + sl).toString('utf8');
      const m = s.match(/(\d{4,20})/);
      return m ? m[1] : null;
    }
    return null;
  };

  while (p + 16 <= raw.length) {
    const tag = raw.subarray(p, p + 4).toString('ascii');
    const cl = raw.readUInt32LE(p + 4);
    const ul = raw.readUInt32LE(p + 8);
    p += 16;
    const sliceLen = cl === 0 ? ul : cl;
    if (p + sliceLen > raw.length) break;
    const chunk = cl === 0 ? raw.subarray(p, p + ul) : lz4DecompressBlock(raw.subarray(p, p + cl), ul);
    p += sliceLen;

    if (tag === 'INST' && chunk.length >= 8) {
      const ci = chunk.readUInt32LE(0);
      const nl = chunk.readUInt32LE(4);
      const cls = chunk.subarray(8, 8 + nl).toString('utf8');
      if (cls === 'CharacterMesh') cmIdx = ci;
    } else if (tag === 'PROP' && cmIdx >= 0 && chunk.length >= 9) {
      const ci = chunk.readUInt32LE(0);
      if (ci === cmIdx) {
        const nl = chunk.readUInt32LE(4);
        const pn = chunk.subarray(8, 8 + nl).toString('utf8');
        const pt = chunk[8 + nl];
        const val = chunk.subarray(9 + nl);
        if (pn === 'MeshId') meshId = decodePropId(pt, val) || meshId;
        else if (pn === 'BaseTextureId') baseTextureId = decodePropId(pt, val) || baseTextureId;
        else if (pn === 'OverlayTextureId') overlayTextureId = decodePropId(pt, val) || overlayTextureId;
      }
    } else if (tag === 'END\0') {
      break;
    }
  }
  return meshId ? { meshId, baseTextureId, overlayTextureId } : null;
}

export function extractCharacterMeshId(raw) {
  return extractCharacterMeshData(raw)?.meshId ?? null;
}

/**
 * Извлекает данные аксессуара (meshId, textureId, scale, attachmentName, attachmentCFrame) из XML/RBXM.
 */
export function extractAccessoryData(raw) {
  if (!raw || raw.length < 16) return null;
  const head = raw.subarray(0, 200).toString('latin1');
  if (head.includes('<roblox') && !head.startsWith('<roblox!')) {
    const text = raw.toString('utf8');
    const idFromTag = (tagPattern) => {
      const m = text.match(tagPattern);
      if (!m) return null;
      const num = m[1].match(/(\d{4,20})/);
      return num ? num[1] : null;
    };
    const meshId = idFromTag(/<Content name="MeshId">([\s\S]*?)<\/Content>/);
    if (!meshId) return null;
    const textureId = idFromTag(/<Content name="(?:TextureId|TextureID)">([\s\S]*?)<\/Content>/);
    const nameM = text.match(/<Item class="(?:Accessory|Hat)"[\s\S]*?<string name="Name">([^<]+)<\/string>/);
    let scale = [1, 1, 1];
    const sclM = text.match(/<Vector3 name="Scale">\s*<X>([^<]+)<\/X>\s*<Y>([^<]+)<\/Y>\s*<Z>([^<]+)<\/Z>/);
    if (sclM) scale = [Number(sclM[1]) || 1, Number(sclM[2]) || 1, Number(sclM[3]) || 1];

    const attItemM = text.match(/<Item class="Attachment"[\s\S]*?<Properties>([\s\S]*?)<\/Properties>/);
    let attachmentName = 'HatAttachment';
    let cfBlock = null;
    if (attItemM) {
      const an = attItemM[1].match(/<string name="Name">([^<]+)<\/string>/);
      if (an) attachmentName = an[1].trim();
      const cfM = attItemM[1].match(/<CoordinateFrame name="CFrame">([\s\S]*?)<\/CoordinateFrame>/);
      if (cfM) cfBlock = cfM[1];
    }
    if (!cfBlock) {
      const apM = text.match(/<CoordinateFrame name="AttachmentPoint">([\s\S]*?)<\/CoordinateFrame>/);
      if (apM) cfBlock = apM[1];
    }
    let attachmentCFrame = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1];
    if (cfBlock) {
      const tags = ['X', 'Y', 'Z', 'R00', 'R01', 'R02', 'R10', 'R11', 'R12', 'R20', 'R21', 'R22'];
      attachmentCFrame = tags.map((t, idx) => {
        const m = cfBlock.match(new RegExp(`<${t}>([^<]+)<\\/${t}>`));
        return m ? Number(m[1]) : (idx === 3 || idx === 7 || idx === 11 ? 1 : 0);
      });
    }
    return {
      name: nameM ? nameM[1].trim() : 'Accessory',
      meshId,
      textureId,
      scale,
      attachmentName,
      attachmentCFrame,
    };
  }
  if (!head.startsWith('<roblox!')) return null;

  const normals = [[1,0,0],[0,1,0],[0,0,1],[-1,0,0],[0,-1,0],[0,0,-1]];
  const readRbxFloat = (buf, offset) => {
    const u = buf.readUInt32BE(offset);
    const b = Buffer.allocUnsafe(4);
    b.writeUInt32BE(((u >>> 1) | ((u & 1) << 31)) >>> 0, 0);
    return b.readFloatBE(0);
  };
  const readStr = (val) => {
    if (val.length < 4) return null;
    const sl = val.readUInt32LE(0);
    return sl <= val.length - 4 ? val.subarray(4, 4 + sl).toString('utf8') : null;
  };
  const readId = (val) => {
    const s = readStr(val);
    const m = s?.match(/(\d{4,20})/);
    return m ? m[1] : null;
  };
  const readCFrame = (val) => {
    if (val.length < 13) return null;
    const oid = val[0];
    let r = [1,0,0, 0,1,0, 0,0,1];
    let off = 1;
    if (oid === 0 && val.length >= 49) {
      r = Array.from({ length: 9 }, (_, i) => val.readFloatLE(1 + i * 4));
      off = 37;
    } else if (oid > 0 && oid <= 36) {
      const r0 = normals[Math.floor((oid - 1) / 6)] || [1,0,0];
      const r1 = normals[(oid - 1) % 6] || [0,1,0];
      const r2 = [
        r0[1] * r1[2] - r0[2] * r1[1],
        r0[2] * r1[0] - r0[0] * r1[2],
        r0[0] * r1[1] - r0[1] * r1[0],
      ];
      r = [r0[0], r1[0], r2[0], r0[1], r1[1], r2[1], r0[2], r1[2], r2[2]];
    }
    if (off + 12 > val.length) return null;
    const x = readRbxFloat(val, off);
    const y = readRbxFloat(val, off + 4);
    const z = readRbxFloat(val, off + 8);
    return [x, y, z, ...r];
  };

  let p = 32;
  let accIdx = -1, meshIdx = -1, attIdx = -1;
  let name = 'Accessory', meshId = null, textureId = null, scale = [1, 1, 1];
  let attachmentName = 'HatAttachment';
  let attachmentCFrame = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1];
  let gotAttCf = false;

  while (p + 16 <= raw.length) {
    const tag = raw.subarray(p, p + 4).toString('ascii');
    const cl = raw.readUInt32LE(p + 4);
    const ul = raw.readUInt32LE(p + 8);
    p += 16;
    const sliceLen = cl === 0 ? ul : cl;
    if (p + sliceLen > raw.length) break;
    const chunk = cl === 0 ? raw.subarray(p, p + ul) : lz4DecompressBlock(raw.subarray(p, p + cl), ul);
    p += sliceLen;

    if (tag === 'INST' && chunk.length >= 8) {
      const ci = chunk.readUInt32LE(0);
      const nl = chunk.readUInt32LE(4);
      const cls = chunk.subarray(8, 8 + nl).toString('utf8');
      if (cls === 'Accessory' || cls === 'Hat') accIdx = ci;
      else if (cls === 'SpecialMesh' || cls === 'MeshPart') meshIdx = ci;
      else if (cls === 'Attachment') attIdx = ci;
    } else if (tag === 'PROP' && chunk.length >= 9) {
      const ci = chunk.readUInt32LE(0);
      const nl = chunk.readUInt32LE(4);
      const pn = chunk.subarray(8, 8 + nl).toString('utf8');
      const pt = chunk[8 + nl];
      const val = chunk.subarray(9 + nl);
      if (ci === accIdx) {
        if (pn === 'Name' && pt === 1) name = readStr(val) || name;
        else if (pn === 'AttachmentPoint' && pt === 16 && !gotAttCf) {
          attachmentCFrame = readCFrame(val) || attachmentCFrame;
        }
      } else if (ci === meshIdx) {
        if (pn === 'MeshId' && pt === 1) meshId = readId(val) || meshId;
        else if ((pn === 'TextureId' || pn === 'TextureID') && pt === 1) textureId = readId(val) || textureId;
        else if (pn === 'Scale' && pt === 12 && val.length >= 12) {
          scale = [readRbxFloat(val, 0) || 1, readRbxFloat(val, 4) || 1, readRbxFloat(val, 8) || 1];
        }
      } else if (ci === attIdx) {
        if (pn === 'Name' && pt === 1) {
          const s = readStr(val);
          if (s && /Attachment$/i.test(s)) attachmentName = s.trim();
        } else if (pn === 'CFrame' && pt === 16) {
          const cf = readCFrame(val);
          if (cf) { attachmentCFrame = cf; gotAttCf = true; }
        }
      }
    } else if (tag === 'END\0') {
      break;
    }
  }
  return meshId ? { name, meshId, textureId, scale, attachmentName, attachmentCFrame } : null;
}

export function extractMeshFromContainer(raw) {
  // ── XML-вариант (.rbxmx) ─────────────────────────────────────────────
  const head = raw.subarray(0, 200).toString('latin1');
  if (head.includes('<roblox')) {
    const text = raw.toString('latin1');
    // <Binary name="MeshData">base64</Binary> — самый частый случай
    const binaryBlocks = [...text.matchAll(/<Binary[^>]*>([A-Za-z0-9+/=\s]+)<\/Binary>/g)];
    for (const block of binaryBlocks) {
      const data = Buffer.from(block[1].replace(/\s+/g, ''), 'base64');
      const mesh = findMeshInBytes(data);
      if (mesh) return mesh;
    }
    return null;
  }

  // ── Бинарный вариант (.rbxm) ─────────────────────────────────────────
  return findMeshInBytes(raw);
}

/**
 * Ищет в байтах начало .mesh (`version N.NN\n` или `vN.NN\n`) и отрезает
 * ровно столько, сколько занимает меш: длина подбирается так, чтобы
 * арифметика файла сходилась (как в основном парсере).
 */
export function findMeshInBytes(raw) {
  const needles = ['version ', 'v4.00', 'v3.00', 'v1.00'];

  for (const needle of needles) {
    let from = 0;
    for (let guard = 0; guard < 256; guard += 1) {
      const at = raw.indexOf(needle, from);
      if (at < 0) break;
      from = at + 1;

      const nl = raw.indexOf(0x0a, at);
      if (nl < 0 || nl - at > 32) continue;

      const header = raw.subarray(at, nl).toString('latin1').replace(/\r$/, '');
      if (!/^(?:version\s+)?v?\d+\.\d{2}$/.test(header)) continue;

      const slice = trimToMesh(raw, at);
      if (slice) return slice;
    }
  }
  return null;
}

/**
 * Отрезает от `start` ровно длину меша по спеке заголовка версии.
 * v2: 12B, v3: 16B, v4: 24B, v5: 32B; counts внутри заголовка.
 */
function trimToMesh(raw, start) {
  const nl = raw.indexOf(0x0a, start);
  if (nl < 0) return null;
  const header = raw.subarray(start, nl).toString('latin1').replace(/\r$/, '');
  const m = header.match(/^(?:version\s+)?v?(\d+)\.\d{2}$/);
  if (!m) return null;
  const major = Number(m[1]);

  const dataStart = nl + 1;
  const headerSize = major === 2 ? 12 : major === 3 ? 16 : major === 4 ? 24 : major === 5 ? 32 : 0;
  if (!headerSize || dataStart + headerSize > raw.length) return null;

  let numVerts, numFaces, numBones = 0, stride;
  if (major === 2 || major === 3) {
    stride = raw.readUInt8(dataStart + 2);
    if (stride !== 36 && stride !== 40) return null;
    numVerts = major === 2 ? raw.readUInt32LE(dataStart + 4) : raw.readUInt32LE(dataStart + 8);
    numFaces = major === 2 ? raw.readUInt32LE(dataStart + 8) : raw.readUInt32LE(dataStart + 12);
  } else {
    stride = 40;
    numVerts = raw.readUInt32LE(dataStart + 4);
    numFaces = raw.readUInt32LE(dataStart + 8);
    numBones = raw.readUInt16LE(dataStart + 14);
  }
  if (numVerts === 0 || numVerts > 3_000_000 || numFaces === 0 || numFaces > 5_000_000) return null;

  const skinBytes = (major >= 4 && numBones > 0) ? numVerts * 8 : 0;
  const facesAt = dataStart + headerSize + numVerts * stride + skinBytes;
  const end = facesAt + numFaces * 12;
  if (end > raw.length) return null;
  if (!plausibleFaces(raw, facesAt, numFaces, numVerts)) return null;

  // Хвост (LOD/bones/FACS) не нужен парсеру для LOD0 — отрезаем до конца граней.
  return raw.subarray(start, end);
}

function plausibleFaces(buf, facesAt, fcount, vcount) {
  const probe = Math.min(fcount, 32);
  if (probe === 0) return false;
  if (facesAt + probe * 12 > buf.length) return false;
  let good = 0;
  for (let i = 0; i < probe; i += 1) {
    const p = facesAt + i * 12;
    if (
      buf.readUInt32LE(p) < vcount &&
      buf.readUInt32LE(p + 4) < vcount &&
      buf.readUInt32LE(p + 8) < vcount
    ) {
      good += 1;
    }
  }
  return good === probe;
}