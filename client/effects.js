import * as THREE from 'three';

const texLoader = new THREE.TextureLoader();
const texCache = new Map();

export function loadRobloxTexture(id, { flipY = true } = {}) {
  const key = `${id}:${flipY ? 1 : 0}`;
  if (texCache.has(key)) return texCache.get(key);
  const tex = texLoader.load(`/api/texture/${encodeURIComponent(id)}`);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.flipY = flipY;
  texCache.set(key, tex);
  return tex;
}

function makeParticleMaterial(eff, isSteam) {
  const [r, g, b] = eff.col || [255, 255, 255];
  const map = eff.texId ? loadRobloxTexture(eff.texId, { flipY: true }) : null;
  const baseOpacity = isSteam
    ? Math.min(0.28, Math.max(0.08, 1 - (Number(eff.tr) || 0.78)))
    : Math.max(0.15, 1 - (Number(eff.tr) || 0));

  return new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color(r / 255, g / 255, b / 255) },
      uMap: { value: map },
      uHasMap: { value: map ? 1 : 0 },
      uOpacity: { value: baseOpacity },
    },
    vertexShader: `
      attribute float aSize;
      attribute float aAlpha;
      varying float vAlpha;
      void main() {
        vAlpha = aAlpha;
        vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = max(1.0, aSize * (280.0 / max(0.2, -mvPosition.z)));
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: `
      uniform vec3 uColor;
      uniform sampler2D uMap;
      uniform float uHasMap;
      uniform float uOpacity;
      varying float vAlpha;
      void main() {
        if (vAlpha <= 0.004) discard;
        vec4 tex = uHasMap > 0.5 ? texture2D(uMap, gl_PointCoord) : vec4(1.0);
        if (uHasMap < 0.5) {
          float d = length(gl_PointCoord - vec2(0.5)) * 2.0;
          tex.a = smoothstep(1.0, 0.2, d);
        }
        float alpha = tex.a * uOpacity * vAlpha;
        if (alpha <= 0.004) discard;
        gl_FragColor = vec4(uColor * tex.rgb, alpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.NormalBlending,
  });
}

/**
 * Создаёт ParticleEmitter (пар или вылет) и прикрепляет к target.
 */
export function attachEffect(target, eff) {
  if (!eff || typeof eff !== 'object') return;
  if (eff.kind === 'light') {
    const [r, g, b] = eff.col || [255, 255, 255];
    const light = new THREE.PointLight(
      new THREE.Color(r / 255, g / 255, b / 255),
      Number(eff.brightness) || 1,
      Number(eff.range) || 8,
    );
    light.visible = eff.enabled !== false;
    light.userData.effectKind = 'light';
    target.add(light);
    return;
  }

  if (eff.kind === 'particle') {
    const rate = Math.max(1, Number(eff.rate) || 20);
    const [sMin, sMax] = Array.isArray(eff.speed) ? eff.speed : [2, 4];
    const [lMin, lMax] = Array.isArray(eff.life) ? eff.life : [0.8, 1.5];
    const isSteam = eff.enabled !== false && sMax <= 2.5;
    const maxCount = Math.min(200, Math.max(36, Math.ceil(rate * Math.max(0.2, lMax) * 1.25)));

    const positions = new Float32Array(maxCount * 3);
    const sizes = new Float32Array(maxCount);
    const alphas = new Float32Array(maxCount);
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geom.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
    geom.setAttribute('aAlpha', new THREE.BufferAttribute(alphas, 1));

    const mat = makeParticleMaterial(eff, isSteam);
    const points = new THREE.Points(geom, mat);
    points.frustumCulled = false;
    points.visible = eff.enabled !== false;

    const particles = [];
    for (let i = 0; i < maxCount; i++) {
      particles.push({ age: 0, life: 0, vx: 0, vy: 0, vz: 0, active: false });
    }
    points.userData.particleEmitter = {
      eff,
      isSteam,
      defaultEnabled: eff.enabled !== false,
      enabled: eff.enabled !== false,
      acc: 0,
      particles,
      positions,
      sizes,
      alphas,
      geom,
      baseSize: Math.max(0.05, Number(eff.size) || 0.2),
      sMin,
      sMax,
      lMin,
      lMax,
      rate,
    };
    target.add(points);
  }
}

/**
 * Обновляет все ParticleEmitter-ы на аватаре (отдельно физика пара и вылета).
 */
export function stepEffects(avatarOrRoot, dt) {
  const root = avatarOrRoot?.root ?? avatarOrRoot;
  if (!root || typeof root.traverse !== 'function' || dt <= 0) return;
  const stepDt = Math.min(dt, 0.05);
  root.traverse((node) => {
    const em = node.userData?.particleEmitter;
    if (!em) return;
    const hasActive = em.particles.some((p) => p.active);
    node.visible = em.enabled || hasActive;
    if (!node.visible) return;

    if (em.enabled) {
      em.acc = Math.min(em.acc + em.rate * stepDt, em.particles.length);
    }

    const pos = em.positions;
    const sizes = em.sizes;
    const alphas = em.alphas;
    let dirty = false;

    for (let i = 0; i < em.particles.length; i++) {
      const p = em.particles[i];
      if (!p.active && em.enabled && em.acc >= 1) {
        em.acc -= 1;
        p.active = true;
        p.age = 0;
        p.life = em.lMin + Math.random() * Math.max(0.05, em.lMax - em.lMin);
        const spd = em.sMin + Math.random() * Math.max(0, em.sMax - em.sMin);
        const theta = Math.random() * Math.PI * 2;
        if (em.isSteam) {
          // Пар/дым: мягко поднимается вверх (+Y) с небольшим разбросом
          const spread = 0.25;
          p.vx = Math.cos(theta) * spread * spd;
          p.vy = Math.max(0.25, spd * (0.8 + Math.random() * 0.4));
          p.vz = Math.sin(theta) * spread * spd;
          pos[i * 3] = (Math.random() - 0.5) * 0.25;
          pos[i * 3 + 1] = (Math.random() - 0.5) * 0.15;
          pos[i * 3 + 2] = (Math.random() - 0.5) * 0.25;
        } else {
          // Вылет/брызги: летит вперёд (-Z) с лёгким разбросом и падает по параболе
          const spread = 0.22;
          p.vx = Math.cos(theta) * spread * spd;
          p.vy = spd * (0.25 + Math.random() * 0.2);
          p.vz = -spd * (0.85 + Math.random() * 0.2);
          pos[i * 3] = (Math.random() - 0.5) * 0.06;
          pos[i * 3 + 1] = (Math.random() - 0.5) * 0.06;
          pos[i * 3 + 2] = -0.05;
        }
        sizes[i] = em.baseSize * (em.isSteam ? 0.85 : 1.0);
        alphas[i] = em.isSteam ? 0.05 : 1.0;
        dirty = true;
      } else if (p.active) {
        p.age += stepDt;
        if (p.age >= p.life) {
          p.active = false;
          alphas[i] = 0;
          sizes[i] = 0;
        } else {
          const t = p.age / p.life;
          if (em.isSteam) {
            p.vy += 0.35 * stepDt; // лёгкая плавучесть вверх
            p.vx *= 1 - 0.8 * stepDt;
            p.vz *= 1 - 0.8 * stepDt;
            // Плавное появление (0..0.2) и исчезновение (0.2..1) + расширение пара
            alphas[i] = t < 0.2 ? t / 0.2 : Math.max(0, 1 - (t - 0.2) / 0.8);
            sizes[i] = em.baseSize * (0.85 + t * 0.6);
          } else {
            p.vy -= 9.8 * stepDt;
            alphas[i] = t > 0.75 ? Math.max(0, 1 - (t - 0.75) / 0.25) : 1.0;
            sizes[i] = em.baseSize * (1.0 - t * 0.25);
          }
          pos[i * 3] += p.vx * stepDt;
          pos[i * 3 + 1] += p.vy * stepDt;
          pos[i * 3 + 2] += p.vz * stepDt;
        }
        dirty = true;
      }
    }
    if (dirty) {
      em.geom.attributes.position.needsUpdate = true;
      em.geom.attributes.aSize.needsUpdate = true;
      em.geom.attributes.aAlpha.needsUpdate = true;
    }
  });
}
