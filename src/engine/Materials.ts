import * as THREE from 'three';
import type { MaterialPalette } from './types';

function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0xffffffff;
  };
}

function makeCanvas(width: number, height: number): {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
} {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Failed to acquire 2D canvas context for procedural textures');
  }
  return { canvas, ctx };
}

function configureTexture(
  canvas: HTMLCanvasElement,
  isColor: boolean,
  repeatX = 1,
  repeatY = 1,
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = 4;
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function buildBoardFormedConcrete(): {
  map: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
} {
  const size = 512;
  const rng = createRng(104729);
  const { canvas: albedoC, ctx: aCtx } = makeCanvas(size, size);
  const { canvas: bumpC, ctx: bCtx } = makeCanvas(size, size);
  const { canvas: roughC, ctx: rCtx } = makeCanvas(size, size);

  // Base off-white brutalist concrete (#ddd9d0)
  aCtx.fillStyle = '#ddd9d0';
  aCtx.fillRect(0, 0, size, size);
  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, size, size);
  rCtx.fillStyle = '#d6d6d6'; // ~0.84 base roughness
  rCtx.fillRect(0, 0, size, size);

  const plankCount = 8;
  const plankH = size / plankCount;

  // Individual horizontal formwork planks
  for (let i = 0; i < plankCount; i++) {
    const y = i * plankH;
    const toneShift = Math.floor((rng() - 0.5) * 14);
    const r = 221 + toneShift;
    const g = 217 + toneShift;
    const b = 208 + toneShift;
    aCtx.fillStyle = `rgb(${r},${g},${b})`;
    aCtx.fillRect(0, y, size, plankH);

    const bVal = 128 + Math.floor((rng() - 0.5) * 18);
    bCtx.fillStyle = `rgb(${bVal},${bVal},${bVal})`;
    bCtx.fillRect(0, y, size, plankH);

    const rVal = 208 + Math.floor((rng() - 0.5) * 20);
    rCtx.fillStyle = `rgb(${rVal},${rVal},${rVal})`;
    rCtx.fillRect(0, y, size, plankH);

    // Subtle horizontal wood-formwork grain lines pressed into concrete
    for (let gLine = 0; gLine < 18; gLine++) {
      const ly = y + rng() * plankH;
      const alpha = 0.025 + rng() * 0.04;
      const dark = rng() > 0.4;
      aCtx.fillStyle = dark ? `rgba(110,104,95,${alpha})` : `rgba(245,242,235,${alpha})`;
      aCtx.fillRect(0, ly, size, 1 + (rng() > 0.7 ? 1 : 0));
      bCtx.fillStyle = dark ? `rgba(90,90,90,${alpha * 2})` : `rgba(165,165,165,${alpha * 2})`;
      bCtx.fillRect(0, ly, size, 1);
    }

    // Horizontal seam groove
    aCtx.fillStyle = 'rgba(128,122,112,0.48)';
    aCtx.fillRect(0, y, size, 2);
    aCtx.fillStyle = 'rgba(246,243,237,0.35)';
    aCtx.fillRect(0, y + 2, size, 1);

    bCtx.fillStyle = 'rgb(42,42,42)';
    bCtx.fillRect(0, y, size, 2);
    bCtx.fillStyle = 'rgb(162,162,162)';
    bCtx.fillRect(0, y + 2, size, 1);

    rCtx.fillStyle = 'rgb(245,245,245)';
    rCtx.fillRect(0, y, size, 2);

    // Vertical board butt joint staggered per row
    const vx = Math.floor(((i % 2 === 0 ? 0.5 : 0.25) + (rng() - 0.5) * 0.02) * size);
    aCtx.fillStyle = 'rgba(130,124,114,0.32)';
    aCtx.fillRect(vx, y, 2, plankH);
    bCtx.fillStyle = 'rgb(65,65,65)';
    bCtx.fillRect(vx, y, 2, plankH);
  }

  // Fine mineral aggregate speckles
  const speckCount = 11000;
  for (let i = 0; i < speckCount; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const w = rng() > 0.85 ? 2 : 1;
    if (rng() > 0.5) {
      const a = 0.04 + rng() * 0.06;
      aCtx.fillStyle = `rgba(92,88,80,${a})`;
      bCtx.fillStyle = `rgba(85,85,85,${a * 2})`;
      rCtx.fillStyle = `rgba(235,235,235,${a * 2})`;
    } else {
      const a = 0.03 + rng() * 0.05;
      aCtx.fillStyle = `rgba(248,246,240,${a})`;
      bCtx.fillStyle = `rgba(170,170,170,${a * 2})`;
      rCtx.fillStyle = `rgba(190,190,190,${a * 2})`;
    }
    aCtx.fillRect(x, y, w, w);
    bCtx.fillRect(x, y, w, w);
    rCtx.fillRect(x, y, w, w);
  }

  // Subtle vertical curing/rain mottling streaks
  for (let s = 0; s < 16; s++) {
    const sx = rng() * size;
    const sw = 10 + rng() * 28;
    const grad = aCtx.createLinearGradient(0, 0, 0, size);
    const alpha = 0.02 + rng() * 0.03;
    grad.addColorStop(0, `rgba(118,113,104,${alpha})`);
    grad.addColorStop(0.5, `rgba(118,113,104,0)`);
    grad.addColorStop(1, `rgba(118,113,104,${alpha})`);
    aCtx.fillStyle = grad;
    aCtx.fillRect(sx, 0, sw, size);
  }

  // Architectural formwork tie-rod dots (crisp 2x2 grid per tile)
  const tieCoords = [
    [size * 0.25, size * 0.25],
    [size * 0.75, size * 0.25],
    [size * 0.25, size * 0.75],
    [size * 0.75, size * 0.75],
  ];
  for (const [tx, ty] of tieCoords) {
    aCtx.beginPath();
    aCtx.arc(tx, ty, 5.5, 0, Math.PI * 2);
    aCtx.fillStyle = 'rgba(155,150,141,0.55)';
    aCtx.fill();

    aCtx.beginPath();
    aCtx.arc(tx, ty, 3.0, 0, Math.PI * 2);
    aCtx.fillStyle = 'rgba(84,80,74,0.8)';
    aCtx.fill();

    bCtx.beginPath();
    bCtx.arc(tx, ty, 5.5, 0, Math.PI * 2);
    bCtx.fillStyle = 'rgb(28,28,28)';
    bCtx.fill();

    rCtx.beginPath();
    rCtx.arc(tx, ty, 5.5, 0, Math.PI * 2);
    rCtx.fillStyle = 'rgb(248,248,248)';
    rCtx.fill();
  }

  return {
    map: configureTexture(albedoC, true),
    bumpMap: configureTexture(bumpC, false),
    roughnessMap: configureTexture(roughC, false),
  };
}

function buildFloorConcreteTiles(): {
  map: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
} {
  const size = 512;
  const rng = createRng(229937);
  const { canvas: albedoC, ctx: aCtx } = makeCanvas(size, size);
  const { canvas: bumpC, ctx: bCtx } = makeCanvas(size, size);
  const { canvas: roughC, ctx: rCtx } = makeCanvas(size, size);

  // Base floor concrete (#cbc6bc)
  aCtx.fillStyle = '#cbc6bc';
  aCtx.fillRect(0, 0, size, size);
  bCtx.fillStyle = '#888888';
  bCtx.fillRect(0, 0, size, size);
  rCtx.fillStyle = '#cccccc';
  rCtx.fillRect(0, 0, size, size);

  const tiles = 2;
  const tileSize = size / tiles;

  for (let ty = 0; ty < tiles; ty++) {
    for (let tx = 0; tx < tiles; tx++) {
      const x = tx * tileSize;
      const y = ty * tileSize;
      const shift = Math.floor((rng() - 0.5) * 10);
      aCtx.fillStyle = `rgb(${203 + shift},${198 + shift},${188 + shift})`;
      aCtx.fillRect(x, y, tileSize, tileSize);

      const rShift = 200 + Math.floor((rng() - 0.5) * 24);
      rCtx.fillStyle = `rgb(${rShift},${rShift},${rShift})`;
      rCtx.fillRect(x, y, tileSize, tileSize);

      // Faint inner trowel sheen variation
      const grad = aCtx.createRadialGradient(
        x + tileSize * (0.35 + rng() * 0.3),
        y + tileSize * (0.35 + rng() * 0.3),
        12,
        x + tileSize * 0.5,
        y + tileSize * 0.5,
        tileSize * 0.72,
      );
      grad.addColorStop(0, 'rgba(235,231,223,0.12)');
      grad.addColorStop(1, 'rgba(130,125,116,0.08)');
      aCtx.fillStyle = grad;
      aCtx.fillRect(x, y, tileSize, tileSize);
    }
  }

  // Mineral grain & subtle pitting
  for (let i = 0; i < 12000; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const s = rng() > 0.88 ? 2 : 1;
    const dark = rng() > 0.45;
    const a = 0.04 + rng() * 0.06;
    aCtx.fillStyle = dark ? `rgba(82,78,72,${a})` : `rgba(240,236,228,${a})`;
    bCtx.fillStyle = dark ? `rgba(75,75,75,${a * 2})` : `rgba(170,170,170,${a * 2})`;
    rCtx.fillStyle = dark ? `rgba(240,240,240,${a * 1.8})` : `rgba(175,175,175,${a * 1.8})`;
    aCtx.fillRect(x, y, s, s);
    bCtx.fillRect(x, y, s, s);
    rCtx.fillRect(x, y, s, s);
  }

  // Crisp brutalist expansion joints for speed/scale perception
  const drawJointLine = (horizontal: boolean, pos: number) => {
    if (horizontal) {
      aCtx.fillStyle = 'rgba(72,69,64,0.82)';
      aCtx.fillRect(0, pos - 2, size, 4);
      aCtx.fillStyle = 'rgba(238,234,226,0.28)';
      aCtx.fillRect(0, pos + 2, size, 2);

      bCtx.fillStyle = 'rgb(20,20,20)';
      bCtx.fillRect(0, pos - 2, size, 4);
      bCtx.fillStyle = 'rgb(168,168,168)';
      bCtx.fillRect(0, pos + 2, size, 2);

      rCtx.fillStyle = 'rgb(245,245,245)';
      rCtx.fillRect(0, pos - 3, size, 6);
    } else {
      aCtx.fillStyle = 'rgba(72,69,64,0.82)';
      aCtx.fillRect(pos - 2, 0, 4, size);
      aCtx.fillStyle = 'rgba(238,234,226,0.28)';
      aCtx.fillRect(pos + 2, 0, 2, size);

      bCtx.fillStyle = 'rgb(20,20,20)';
      bCtx.fillRect(pos - 2, 0, 4, size);
      bCtx.fillStyle = 'rgb(168,168,168)';
      bCtx.fillRect(pos + 2, 0, 2, size);

      rCtx.fillStyle = 'rgb(245,245,245)';
      rCtx.fillRect(pos - 3, 0, 6, size);
    }
  };

  for (let i = 0; i < tiles; i++) {
    const p = i * tileSize;
    drawJointLine(true, p === 0 ? 2 : p);
    drawJointLine(false, p === 0 ? 2 : p);
  }

  // Secondary subtle score lines halfway inside each slab
  aCtx.fillStyle = 'rgba(105,100,92,0.26)';
  bCtx.fillStyle = 'rgb(70,70,70)';
  for (const frac of [0.25, 0.75]) {
    const p = size * frac;
    aCtx.fillRect(0, p, size, 1);
    aCtx.fillRect(p, 0, 1, size);
    bCtx.fillRect(0, p, size, 1);
    bCtx.fillRect(p, 0, 1, size);
  }

  return {
    map: configureTexture(albedoC, true),
    bumpMap: configureTexture(bumpC, false),
    roughnessMap: configureTexture(roughC, false),
  };
}

function buildSlateTextures(): {
  map: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
} {
  const size = 256;
  const rng = createRng(881313);
  const { canvas: albedoC, ctx: aCtx } = makeCanvas(size, size);
  const { canvas: bumpC, ctx: bCtx } = makeCanvas(size, size);
  const { canvas: roughC, ctx: rCtx } = makeCanvas(size, size);

  // Matte architectural slate (#3b4046)
  aCtx.fillStyle = '#3b4046';
  aCtx.fillRect(0, 0, size, size);
  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, size, size);
  rCtx.fillStyle = '#d4d4d4';
  rCtx.fillRect(0, 0, size, size);

  // Subtle horizontal striations
  for (let i = 0; i < 42; i++) {
    const y = rng() * size;
    const h = 1 + rng() * 3;
    const light = rng() > 0.5;
    aCtx.fillStyle = light ? 'rgba(92,100,108,0.08)' : 'rgba(22,25,28,0.11)';
    aCtx.fillRect(0, y, size, h);
    bCtx.fillStyle = light ? 'rgba(155,155,155,0.15)' : 'rgba(95,95,95,0.15)';
    bCtx.fillRect(0, y, size, h);
  }

  // Micro-grain
  for (let i = 0; i < 6000; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const light = rng() > 0.5;
    aCtx.fillStyle = light ? 'rgba(110,118,128,0.07)' : 'rgba(18,20,24,0.09)';
    bCtx.fillStyle = light ? 'rgba(165,165,165,0.2)' : 'rgba(85,85,85,0.2)';
    rCtx.fillStyle = light ? 'rgba(205,205,205,0.25)' : 'rgba(242,242,242,0.25)';
    aCtx.fillRect(x, y, 1, 1);
    bCtx.fillRect(x, y, 1, 1);
    rCtx.fillRect(x, y, 1, 1);
  }

  return {
    map: configureTexture(albedoC, true),
    bumpMap: configureTexture(bumpC, false),
    roughnessMap: configureTexture(roughC, false),
  };
}

function buildOchreRoughness(): THREE.CanvasTexture {
  const size = 128;
  const rng = createRng(44191);
  const { canvas, ctx } = makeCanvas(size, size);
  ctx.fillStyle = '#9e9e9e'; // ~0.62 roughness
  ctx.fillRect(0, 0, size, size);
  for (let i = 0; i < 1800; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const v = 135 + Math.floor(rng() * 55);
    ctx.fillStyle = `rgba(${v},${v},${v},0.35)`;
    ctx.fillRect(x, y, 2, 1);
  }
  return configureTexture(canvas, false);
}

function createJumpPadMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uAccent: { value: new THREE.Color('#be5338') },
      uBase: { value: new THREE.Color('#23272c') },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uAccent;
      uniform vec3 uBase;
      varying vec2 vUv;

      void main() {
        vec2 p = vUv - 0.5;
        float dist = length(p);

        // Directional chevron pattern moving along +Y
        float chevronCoord = vUv.y * 4.0 - abs(p.x) * 3.0 - uTime * 2.4;
        float stripe = fract(chevronCoord);
        float chevronMask = smoothstep(0.08, 0.16, stripe) * (1.0 - smoothstep(0.42, 0.52, stripe));

        // Inner circular plate framing
        float plateMask = 1.0 - smoothstep(0.45, 0.49, dist);
        float rimRing = smoothstep(0.39, 0.42, dist) * (1.0 - smoothstep(0.44, 0.47, dist));
        float pulse = 0.65 + 0.35 * sin(uTime * 5.2);

        // Clip chevron inside pad center
        float innerMask = 1.0 - smoothstep(0.32, 0.38, dist);
        float chevronGlow = chevronMask * innerMask;

        vec3 color = uBase;
        color = mix(color, uAccent * (1.25 + 0.35 * pulse), chevronGlow * 0.92);
        color = mix(color, uAccent * (1.0 + 0.35 * pulse), rimRing * 0.95);

        // Crisp subtle dark outer bezel
        color *= mix(0.65, 1.0, plateMask);

        gl_FragColor = vec4(color, 1.0);
      }
    `,
    toneMapped: true,
  });
}

function createSkyMaterial(): THREE.ShaderMaterial {
  const sunDir = new THREE.Vector3(0.48, 0.72, 0.5).normalize();
  return new THREE.ShaderMaterial({
    uniforms: {
      uSunDir: { value: sunDir },
      uHorizonColor: { value: new THREE.Color('#e8e3d9') },
      uZenithColor: { value: new THREE.Color('#c8d3dc') },
      uGroundColor: { value: new THREE.Color('#cbc6bc') },
      uSunColor: { value: new THREE.Color('#fff5e4') },
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorldDir;
      void main() {
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vWorldDir = normalize(position);
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunDir;
      uniform vec3 uHorizonColor;
      uniform vec3 uZenithColor;
      uniform vec3 uGroundColor;
      uniform vec3 uSunColor;
      varying vec3 vWorldDir;

      void main() {
        vec3 dir = normalize(vWorldDir);
        float h = dir.y;

        // Warm brutalist horizon (#e8e3d9) to cool architectural zenith (#c8d3dc)
        float skyT = pow(clamp(h, 0.0, 1.0), 0.55);
        vec3 sky = mix(uHorizonColor, uZenithColor, skyT);

        // Soft below-horizon bounce so reflections/edges stay warm
        float groundT = smoothstep(0.0, -0.25, h);
        sky = mix(sky, uGroundColor, groundT);

        // Subtle horizon atmospheric band
        float horizonGlow = exp(-abs(h) * 8.0) * 0.12;
        sky += uSunColor * horizonGlow;

        // Soft solar disc aligned with directional sun light
        float sunDot = max(dot(dir, normalize(uSunDir)), 0.0);
        float sunHalo = pow(sunDot, 22.0) * 0.28 + pow(sunDot, 160.0) * 0.5;
        float sunDisc = smoothstep(0.9965, 0.9988, sunDot);
        sky += uSunColor * (sunHalo + sunDisc * 1.15);

        gl_FragColor = vec4(sky, 1.0);
      }
    `,
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
  });
}

export function createMaterialPalette(): MaterialPalette {
  const concreteTex = buildBoardFormedConcrete();
  const floorTex = buildFloorConcreteTiles();
  const slateTex = buildSlateTextures();
  const ochreRough = buildOchreRoughness();

  const concrete = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: concreteTex.map,
    bumpMap: concreteTex.bumpMap,
    bumpScale: 0.035,
    roughnessMap: concreteTex.roughnessMap,
    roughness: 0.92,
    metalness: 0.04,
  });

  const floor = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: floorTex.map,
    bumpMap: floorTex.bumpMap,
    bumpScale: 0.04,
    roughnessMap: floorTex.roughnessMap,
    roughness: 0.88,
    metalness: 0.05,
  });

  const slate = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: slateTex.map,
    bumpMap: slateTex.bumpMap,
    bumpScale: 0.025,
    roughnessMap: slateTex.roughnessMap,
    roughness: 0.85,
    metalness: 0.12,
  });

  const ochre = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#be5338'),
    roughnessMap: ochreRough,
    roughness: 0.62,
    metalness: 0.08,
  });

  const jumpPad = createJumpPadMaterial();

  const enemyBody = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#16181c'),
    roughness: 0.68,
    metalness: 0.25,
    flatShading: true,
  });

  const enemyHead = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#e02438'),
    emissive: new THREE.Color('#b01224'),
    emissiveIntensity: 0.42,
    roughness: 0.34,
    metalness: 0.12,
    flatShading: true,
  });

  const enemyGlint = new THREE.MeshBasicMaterial({
    color: new THREE.Color('#ff3344'),
    transparent: true,
    opacity: 0.92,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: false,
  });

  const skyMaterial = createSkyMaterial();

  const textures = [
    concreteTex.map,
    concreteTex.bumpMap,
    concreteTex.roughnessMap,
    floorTex.map,
    floorTex.bumpMap,
    floorTex.roughnessMap,
    slateTex.map,
    slateTex.bumpMap,
    slateTex.roughnessMap,
    ochreRough,
  ];

  const materials: THREE.Material[] = [
    concrete,
    floor,
    slate,
    ochre,
    jumpPad,
    enemyBody,
    enemyHead,
    enemyGlint,
    skyMaterial,
  ];

  return {
    concrete,
    floor,
    slate,
    ochre,
    jumpPad,
    enemyBody,
    enemyHead,
    enemyGlint,
    skyMaterial,
    update(time: number): void {
      jumpPad.uniforms.uTime.value = time;
    },
    dispose(): void {
      for (const tex of textures) {
        tex.dispose();
      }
      for (const mat of materials) {
        mat.dispose();
      }
    },
  };
}

export function createSkyDome(mat: THREE.ShaderMaterial): THREE.Mesh {
  const geo = new THREE.SphereGeometry(280, 32, 20);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'snap_sky_dome';
  mesh.frustumCulled = false;
  mesh.renderOrder = -1000;
  return mesh;
}
