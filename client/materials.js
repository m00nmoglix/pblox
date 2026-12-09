import * as THREE from 'three';

const isMobilePerf = typeof matchMedia === 'function'
  && (matchMedia('(pointer: coarse)').matches || /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent));
const cache = new Map();

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function makeCanvasPair(size = 256) {
  const cMap = document.createElement('canvas');
  cMap.width = cMap.height = size;
  const cBump = document.createElement('canvas');
  cBump.width = cBump.height = size;
  return {
    size,
    cMap,
    cBump,
    ctx: cMap.getContext('2d'),
    bctx: cBump.getContext('2d'),
  };
}

function wrapDraw(ctx, size, fn) {
  for (let ox = -1; ox <= 1; ox++) {
    for (let oy = -1; oy <= 1; oy++) {
      ctx.save();
      ctx.translate(ox * size, oy * size);
      fn();
      ctx.restore();
    }
  }
}

function fillNoise(ctx, bctx, size, rng, { base = 240, amp = 18, bumpBase = 128, bumpAmp = 28, speckle = 0 }) {
  const img = ctx.createImageData(size, size);
  const bimg = bctx.createImageData(size, size);
  const d = img.data;
  const bd = bimg.data;
  for (let i = 0; i < size * size; i++) {
    const n = (rng() - 0.5) * 2;
    let v = Math.max(0, Math.min(255, base + n * amp));
    let bv = Math.max(0, Math.min(255, bumpBase + n * bumpAmp));
    if (speckle > 0 && rng() < speckle) {
      const dark = rng() < 0.65 ? -36 : 20;
      v = Math.max(0, Math.min(255, v + dark));
      bv = Math.max(0, Math.min(255, bv + dark * 1.4));
    }
    const p = i * 4;
    d[p] = d[p + 1] = d[p + 2] = v;
    d[p + 3] = 255;
    bd[p] = bd[p + 1] = bd[p + 2] = bv;
    bd[p + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  bctx.putImageData(bimg, 0, 0);
}

function addSoftBlobs(ctx, bctx, size, rng, count, minR, maxR, deltaCol, deltaBump) {
  for (let i = 0; i < count; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const r = minR + rng() * (maxR - minR);
    const sign = rng() < 0.5 ? -1 : 1;
    const c = sign < 0 ? 'rgba(0,0,0,' : 'rgba(255,255,255,';
    wrapDraw(ctx, size, () => {
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, `${c}${deltaCol})`);
      g.addColorStop(1, `${c}0)`);
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    });
    wrapDraw(bctx, size, () => {
      const g = bctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, `${c}${deltaBump})`);
      g.addColorStop(1, `${c}0)`);
      bctx.fillStyle = g;
      bctx.beginPath();
      bctx.arc(x, y, r, 0, Math.PI * 2);
      bctx.fill();
    });
  }
}

function buildTextures(name) {
  const rng = mulberry32(hashStr(name));
  const { size, cMap, cBump, ctx, bctx } = makeCanvasPair(isMobilePerf ? 128 : 256);

  switch (name) {
    case 'Brick': {
      fillNoise(ctx, bctx, size, rng, { base: 232, amp: 14, bumpBase: 140, bumpAmp: 22, speckle: 0.02 });
      const rows = 8;
      const cols = 4;
      const rh = size / rows;
      const cw = size / cols;
      ctx.strokeStyle = 'rgba(130, 125, 118, 0.72)';
      ctx.lineWidth = 3;
      bctx.strokeStyle = 'rgba(25, 25, 25, 0.9)';
      bctx.lineWidth = 3.5;
      for (let r = 0; r < rows; r++) {
        const y = r * rh;
        const off = (r % 2) * (cw * 0.5);
        for (let c = -1; c <= cols; c++) {
          const x = c * cw + off;
          const shade = 215 + Math.floor(rng() * 35);
          ctx.fillStyle = `rgba(${shade},${shade},${shade},0.22)`;
          ctx.fillRect(x + 2, y + 2, cw - 4, rh - 4);
          ctx.strokeRect(x, y, cw, rh);
          bctx.strokeRect(x, y, cw, rh);
        }
      }
      break;
    }

    case 'Cobblestone':
    case 'Pavement': {
      fillNoise(ctx, bctx, size, rng, { base: 226, amp: 16, bumpBase: 148, bumpAmp: 24, speckle: 0.02 });
      const rows = name === 'Pavement' ? 4 : 6;
      const cols = name === 'Pavement' ? 4 : 5;
      const rh = size / rows;
      const cw = size / cols;
      for (let r = 0; r < rows; r++) {
        const off = name === 'Pavement' ? 0 : (r % 2) * (cw * 0.5);
        for (let c = -1; c <= cols; c++) {
          const x = c * cw + off;
          const y = r * rh;
          const v = 200 + Math.floor(rng() * 48);
          ctx.fillStyle = `rgba(${v},${v},${v},0.28)`;
          ctx.fillRect(x + 2, y + 2, cw - 4, rh - 4);
          ctx.strokeStyle = 'rgba(95,95,95,0.65)';
          ctx.lineWidth = 3;
          ctx.strokeRect(x + 1, y + 1, cw - 2, rh - 2);
          bctx.strokeStyle = 'rgba(20,20,20,0.88)';
          bctx.lineWidth = 4;
          bctx.strokeRect(x + 1, y + 1, cw - 2, rh - 2);
        }
      }
      break;
    }

    case 'ClayRoofTiles': {
      fillNoise(ctx, bctx, size, rng, { base: 230, amp: 14, bumpBase: 140, bumpAmp: 20 });
      const rows = 6;
      const cols = 6;
      const rh = size / rows;
      const cw = size / cols;
      for (let r = 0; r < rows; r++) {
        const y = r * rh;
        const off = (r % 2) * (cw * 0.5);
        for (let c = -1; c <= cols; c++) {
          const x = c * cw + off;
          const g = ctx.createLinearGradient(x, y, x + cw, y);
          g.addColorStop(0, 'rgba(120,120,120,0.28)');
          g.addColorStop(0.5, 'rgba(255,255,255,0.22)');
          g.addColorStop(1, 'rgba(110,110,110,0.32)');
          ctx.fillStyle = g;
          ctx.fillRect(x, y, cw, rh);
          ctx.fillStyle = 'rgba(40,40,40,0.32)';
          ctx.fillRect(x, y + rh - 3, cw, 3);

          const bg = bctx.createLinearGradient(x, y, x + cw, y);
          bg.addColorStop(0, 'rgba(70,70,70,0.7)');
          bg.addColorStop(0.5, 'rgba(240,240,240,0.7)');
          bg.addColorStop(1, 'rgba(60,60,60,0.7)');
          bctx.fillStyle = bg;
          bctx.fillRect(x, y, cw, rh);
          bctx.fillStyle = 'rgba(15,15,15,0.85)';
          bctx.fillRect(x, y + rh - 4, cw, 4);
        }
      }
      break;
    }

    case 'DiamondPlate': {
      fillNoise(ctx, bctx, size, rng, { base: 234, amp: 8, bumpBase: 110, bumpAmp: 10 });
      const step = 32;
      for (let y = 0; y < size; y += step) {
        for (let x = 0; x < size; x += step) {
          const rot = (((x + y) / step) % 2 === 0) ? Math.PI / 4 : -Math.PI / 4;
          const drawTick = (tctx, color) => {
            tctx.save();
            tctx.translate(x + step * 0.5, y + step * 0.5);
            tctx.rotate(rot);
            tctx.fillStyle = color;
            tctx.beginPath();
            tctx.ellipse(0, 0, 10, 3.2, 0, 0, Math.PI * 2);
            tctx.fill();
            tctx.restore();
          };
          drawTick(ctx, 'rgba(255,255,255,0.32)');
          drawTick(bctx, 'rgba(245,245,245,0.9)');
        }
      }
      break;
    }

    case 'Wood':
    case 'WoodPlanks': {
      fillNoise(ctx, bctx, size, rng, { base: 232, amp: 10, bumpBase: 128, bumpAmp: 16 });
      for (let y = 0; y < size; y += 2) {
        const wave = Math.sin((y / size) * Math.PI * 10 + rng() * 0.4) * 14;
        const v = Math.max(170, Math.min(255, 224 + wave + (rng() - 0.5) * 18));
        ctx.fillStyle = `rgba(${v},${v},${v},0.35)`;
        ctx.fillRect(0, y, size, 2);
        const bv = Math.max(80, Math.min(180, 128 + wave * 1.4));
        bctx.fillStyle = `rgba(${bv},${bv},${bv},0.4)`;
        bctx.fillRect(0, y, size, 2);
      }
      if (name === 'WoodPlanks') {
        const planks = 4;
        const ph = size / planks;
        ctx.fillStyle = 'rgba(70,60,50,0.55)';
        bctx.fillStyle = 'rgba(20,20,20,0.85)';
        for (let i = 0; i < planks; i++) {
          ctx.fillRect(0, i * ph, size, 2);
          bctx.fillRect(0, i * ph, size, 3);
        }
      }
      break;
    }

    case 'Metal': {
      fillNoise(ctx, bctx, size, rng, { base: 236, amp: 8, bumpBase: 128, bumpAmp: 12 });
      for (let i = 0; i < 180; i++) {
        const y = rng() * size;
        const a = 0.04 + rng() * 0.08;
        ctx.fillStyle = rng() < 0.5 ? `rgba(255,255,255,${a})` : `rgba(0,0,0,${a})`;
        ctx.fillRect(0, y, size, 1);
        bctx.fillStyle = rng() < 0.5 ? `rgba(180,180,180,${a * 2})` : `rgba(80,80,80,${a * 2})`;
        bctx.fillRect(0, y, size, 1);
      }
      break;
    }

    case 'CorrodedMetal': {
      fillNoise(ctx, bctx, size, rng, { base: 222, amp: 20, bumpBase: 128, bumpAmp: 34, speckle: 0.04 });
      addSoftBlobs(ctx, bctx, size, rng, 28, 12, 42, 0.22, 0.28);
      for (let i = 0; i < 16; i++) {
        const x = rng() * size;
        const y = rng() * size;
        const r = 6 + rng() * 18;
        wrapDraw(ctx, size, () => {
          ctx.fillStyle = 'rgba(135, 72, 34, 0.34)';
          ctx.beginPath();
          ctx.arc(x, y, r, 0, Math.PI * 2);
          ctx.fill();
        });
      }
      break;
    }

    case 'Foil': {
      fillNoise(ctx, bctx, size, rng, { base: 236, amp: 14, bumpBase: 128, bumpAmp: 40 });
      for (let i = 0; i < 45; i++) {
        const x = rng() * size;
        const y = rng() * size;
        const w = 16 + rng() * 44;
        const h = 16 + rng() * 44;
        const v = rng() < 0.5 ? 255 : 165;
        wrapDraw(ctx, size, () => {
          ctx.fillStyle = `rgba(${v},${v},${v},0.16)`;
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(x + w, y + (rng() - 0.5) * h);
          ctx.lineTo(x + (rng() - 0.5) * w, y + h);
          ctx.closePath();
          ctx.fill();
        });
        wrapDraw(bctx, size, () => {
          bctx.fillStyle = `rgba(${v},${v},${v},0.34)`;
          bctx.beginPath();
          bctx.moveTo(x, y);
          bctx.lineTo(x + w, y + (rng() - 0.5) * h);
          bctx.lineTo(x + (rng() - 0.5) * w, y + h);
          bctx.closePath();
          bctx.fill();
        });
      }
      break;
    }

    case 'Fabric': {
      fillNoise(ctx, bctx, size, rng, { base: 234, amp: 10, bumpBase: 128, bumpAmp: 16 });
      const step = 6;
      for (let i = 0; i < size; i += step) {
        ctx.fillStyle = 'rgba(0,0,0,0.09)';
        ctx.fillRect(i, 0, 2, size);
        ctx.fillRect(0, i, size, 2);
        bctx.fillStyle = 'rgba(70,70,70,0.42)';
        bctx.fillRect(i, 0, 2, size);
        bctx.fillRect(0, i, size, 2);
      }
      break;
    }

    case 'Asphalt': {
      fillNoise(ctx, bctx, size, rng, { base: 222, amp: 24, bumpBase: 128, bumpAmp: 42, speckle: 0.06 });
      addSoftBlobs(ctx, bctx, size, rng, 18, 14, 38, 0.14, 0.16);
      break;
    }

    case 'Concrete': {
      fillNoise(ctx, bctx, size, rng, { base: 232, amp: 16, bumpBase: 128, bumpAmp: 26, speckle: 0.025 });
      addSoftBlobs(ctx, bctx, size, rng, 22, 16, 48, 0.12, 0.14);
      break;
    }

    case 'Slate':
    case 'Rock':
    case 'Basalt':
    case 'Limestone':
    case 'Granite':
    case 'Pebble': {
      fillNoise(ctx, bctx, size, rng, { base: 226, amp: 22, bumpBase: 128, bumpAmp: 38, speckle: 0.03 });
      addSoftBlobs(ctx, bctx, size, rng, 26, 10, 36, 0.18, 0.26);
      break;
    }

    case 'Marble': {
      fillNoise(ctx, bctx, size, rng, { base: 244, amp: 6, bumpBase: 128, bumpAmp: 8 });
      for (let i = 0; i < 8; i++) {
        let x = rng() * size;
        let y = rng() * size;
        ctx.strokeStyle = 'rgba(130,130,135,0.2)';
        ctx.lineWidth = 1.5 + rng() * 2;
        ctx.beginPath();
        ctx.moveTo(x, y);
        for (let s = 0; s < 10; s++) {
          x += 18 + rng() * 14;
          y += (rng() - 0.5) * 24;
          ctx.lineTo(x % size, (y + size) % size);
        }
        ctx.stroke();
      }
      break;
    }

    case 'Grass':
    case 'LeafyGrass': {
      fillNoise(ctx, bctx, size, rng, { base: 226, amp: 22, bumpBase: 128, bumpAmp: 34, speckle: 0.03 });
      for (let i = 0; i < 320; i++) {
        const x = rng() * size;
        const y = rng() * size;
        const len = 4 + rng() * 8;
        const dx = (rng() - 0.5) * 4;
        wrapDraw(ctx, size, () => {
          ctx.strokeStyle = rng() < 0.5 ? 'rgba(255,255,255,0.14)' : 'rgba(0,0,0,0.16)';
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(x + dx, y - len);
          ctx.stroke();
        });
      }
      break;
    }

    case 'Mud':
    case 'Ground': {
      fillNoise(ctx, bctx, size, rng, { base: 220, amp: 24, bumpBase: 128, bumpAmp: 42, speckle: 0.04 });
      addSoftBlobs(ctx, bctx, size, rng, 30, 8, 28, 0.2, 0.28);
      break;
    }

    case 'Sand':
    case 'Salt':
    case 'Snow': {
      fillNoise(ctx, bctx, size, rng, { base: 238, amp: 14, bumpBase: 128, bumpAmp: 22, speckle: 0.02 });
      for (let y = 0; y < size; y += 6) {
        ctx.fillStyle = 'rgba(255,255,255,0.06)';
        ctx.fillRect(0, y, size, 2);
        bctx.fillStyle = 'rgba(155,155,155,0.22)';
        bctx.fillRect(0, y, size, 2);
      }
      break;
    }

    case 'Plastic': {
      fillNoise(ctx, bctx, size, rng, { base: 245, amp: 7, bumpBase: 128, bumpAmp: 12 });
      break;
    }

    case 'Leather': {
      fillNoise(ctx, bctx, size, rng, { base: 228, amp: 14, bumpBase: 128, bumpAmp: 24, speckle: 0.025 });
      addSoftBlobs(ctx, bctx, size, rng, 20, 6, 18, 0.14, 0.22);
      break;
    }

    case 'ForceField': {
      ctx.fillStyle = 'rgba(255,255,255,0.35)';
      ctx.fillRect(0, 0, size, size);
      ctx.strokeStyle = 'rgba(255,255,255,0.9)';
      ctx.lineWidth = 2;
      const step = 32;
      for (let i = 0; i < size; i += step) {
        ctx.beginPath();
        ctx.moveTo(i, 0); ctx.lineTo(i, size);
        ctx.moveTo(0, i); ctx.lineTo(size, i);
        ctx.stroke();
      }
      bctx.fillStyle = '#808080';
      bctx.fillRect(0, 0, size, size);
      break;
    }

    case 'Rubber': {
      fillNoise(ctx, bctx, size, rng, { base: 236, amp: 12, bumpBase: 128, bumpAmp: 20, speckle: 0.02 });
      break;
    }

    default: {
      fillNoise(ctx, bctx, size, rng, { base: 242, amp: 8, bumpBase: 128, bumpAmp: 12 });
      break;
    }
  }

  const map = new THREE.CanvasTexture(cMap);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.anisotropy = isMobilePerf ? 1 : 4;

  let bumpMap = null;
  if (!isMobilePerf) {
    bumpMap = new THREE.CanvasTexture(cBump);
    bumpMap.wrapS = THREE.RepeatWrapping;
    bumpMap.wrapT = THREE.RepeatWrapping;
    bumpMap.anisotropy = 4;
  }

  return { map, bumpMap };
}

const MATERIAL_SPECS = {
  SmoothPlastic: { roughness: 0.55, metalness: 0.04, bumpScale: 0.0, tileSize: 8, noMap: true },
  Plastic: { roughness: 0.72, metalness: 0.03, bumpScale: 0.015, tileSize: 4 },
  Neon: { roughness: 0.35, metalness: 0.0, bumpScale: 0.0, tileSize: 8, noMap: true },
  Glass: { roughness: 0.08, metalness: 0.14, bumpScale: 0.0, tileSize: 8, noMap: true },
  Ice: { roughness: 0.18, metalness: 0.08, bumpScale: 0.02, tileSize: 8 },
  Metal: { roughness: 0.36, metalness: 0.76, bumpScale: 0.022, tileSize: 6 },
  CorrodedMetal: { roughness: 0.68, metalness: 0.52, bumpScale: 0.05, tileSize: 6 },
  DiamondPlate: { roughness: 0.38, metalness: 0.75, bumpScale: 0.07, tileSize: 4 },
  Foil: { roughness: 0.25, metalness: 0.86, bumpScale: 0.06, tileSize: 4 },
  Concrete: { roughness: 0.92, metalness: 0.02, bumpScale: 0.045, tileSize: 8 },
  Asphalt: { roughness: 0.94, metalness: 0.02, bumpScale: 0.055, tileSize: 8 },
  Brick: { roughness: 0.9, metalness: 0.02, bumpScale: 0.07, tileSize: 6 },
  Cobblestone: { roughness: 0.88, metalness: 0.02, bumpScale: 0.06, tileSize: 6 },
  Pavement: { roughness: 0.88, metalness: 0.02, bumpScale: 0.05, tileSize: 6 },
  ClayRoofTiles: { roughness: 0.82, metalness: 0.02, bumpScale: 0.07, tileSize: 5 },
  Wood: { roughness: 0.82, metalness: 0.02, bumpScale: 0.04, tileSize: 6 },
  WoodPlanks: { roughness: 0.84, metalness: 0.02, bumpScale: 0.05, tileSize: 6 },
  Fabric: { roughness: 0.95, metalness: 0.0, bumpScale: 0.04, tileSize: 3 },
  Grass: { roughness: 0.94, metalness: 0.0, bumpScale: 0.05, tileSize: 6 },
  LeafyGrass: { roughness: 0.94, metalness: 0.0, bumpScale: 0.05, tileSize: 6 },
  Mud: { roughness: 0.86, metalness: 0.02, bumpScale: 0.06, tileSize: 6 },
  Ground: { roughness: 0.92, metalness: 0.02, bumpScale: 0.05, tileSize: 6 },
  Sand: { roughness: 0.92, metalness: 0.0, bumpScale: 0.03, tileSize: 6 },
  Snow: { roughness: 0.85, metalness: 0.0, bumpScale: 0.025, tileSize: 6 },
  Salt: { roughness: 0.82, metalness: 0.0, bumpScale: 0.03, tileSize: 6 },
  Slate: { roughness: 0.88, metalness: 0.04, bumpScale: 0.055, tileSize: 8 },
  Rock: { roughness: 0.9, metalness: 0.02, bumpScale: 0.06, tileSize: 8 },
  Basalt: { roughness: 0.88, metalness: 0.04, bumpScale: 0.06, tileSize: 8 },
  Limestone: { roughness: 0.89, metalness: 0.02, bumpScale: 0.05, tileSize: 8 },
  Granite: { roughness: 0.72, metalness: 0.05, bumpScale: 0.04, tileSize: 8 },
  Pebble: { roughness: 0.88, metalness: 0.02, bumpScale: 0.055, tileSize: 6 },
  Marble: { roughness: 0.34, metalness: 0.04, bumpScale: 0.015, tileSize: 8 },
  Rubber: { roughness: 0.96, metalness: 0.0, bumpScale: 0.03, tileSize: 4 },
  Leather: { roughness: 0.72, metalness: 0.02, bumpScale: 0.035, tileSize: 4 },
  ForceField: { roughness: 0.2, metalness: 0.0, bumpScale: 0.0, tileSize: 4 },
};

export function getRobloxMaterialSpec(matName) {
  const key = matName || 'Plastic';
  if (cache.has(key)) return cache.get(key);
  const base = MATERIAL_SPECS[key] || { roughness: 0.85, metalness: 0.03, bumpScale: 0.03, tileSize: 6 };
  const tex = base.noMap ? { map: null, bumpMap: null } : buildTextures(key);
  const spec = { ...base, ...tex };
  cache.set(key, spec);
  return spec;
}

/**
 * Пересчитывает UV для BoxGeometry в мировых единицах (студах),
 * чтобы текстура материала повторялась с естественным масштабом Roblox.
 */
export function scaleBoxUVs(geometry, [sx, sy, sz], tileSize = 6) {
  const uv = geometry.attributes.uv;
  if (!uv || uv.count !== 24) return;
  // BoxGeometry faces order: +X, -X, +Y, -Y, +Z, -Z (4 vertices each)
  const faceDims = [
    [sz, sy],
    [sz, sy],
    [sx, sz],
    [sx, sz],
    [sx, sy],
    [sx, sy],
  ];
  const inv = 1 / Math.max(0.5, tileSize);
  for (let f = 0; f < 6; f++) {
    const [w, h] = faceDims[f];
    const uScale = Math.max(0.25, w * inv);
    const vScale = Math.max(0.25, h * inv);
    const base = f * 4;
    for (let i = 0; i < 4; i++) {
      uv.setXY(base + i, uv.getX(base + i) * uScale, uv.getY(base + i) * vScale);
    }
  }
  uv.needsUpdate = true;
}
