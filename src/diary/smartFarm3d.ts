import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp01((x - e0) / Math.max(1e-5, e1 - e0));
  return t * t * (3 - 2 * t);
}

function makeRng(seedStart: number): () => number {
  let s = seedStart >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

// ============================================================================
// 1. PROCEDURAL BOTANICAL & GREENHOUSE PBR TEXTURES (Canvas2D -> Normal/Rough/Albedo)
// ============================================================================

interface LeafPbrTextures {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
}

function createLeafPbrTextures(maxAniso: number): LeafPbrTextures {
  const W = 512;
  const H = 512;
  const height = new Float32Array(W * H);

  const albedoCanvas = document.createElement("canvas");
  albedoCanvas.width = W;
  albedoCanvas.height = H;
  const aCtx = albedoCanvas.getContext("2d")!;
  const aImg = aCtx.createImageData(W, H);
  const aData = aImg.data;
  const rand = makeRng(41029);

  const NGRID = 32;
  const noiseGrid = new Float32Array(NGRID * NGRID);
  for (let i = 0; i < noiseGrid.length; i++) noiseGrid[i] = rand();

  const sampleBilinearNoise = (u: number, v: number, freq: number): number => {
    const gx = (((u * freq) % NGRID) + NGRID) % NGRID;
    const gy = (((v * freq) % NGRID) + NGRID) % NGRID;
    const x0 = Math.floor(gx);
    const y0 = Math.floor(gy);
    const x1 = (x0 + 1) % NGRID;
    const y1 = (y0 + 1) % NGRID;
    const fx = gx - x0;
    const fy = gy - y0;
    const n00 = noiseGrid[y0 * NGRID + x0];
    const n10 = noiseGrid[y0 * NGRID + x1];
    const n01 = noiseGrid[y1 * NGRID + x0];
    const n11 = noiseGrid[y1 * NGRID + x1];
    return (
      (n00 * (1 - fx) + n10 * fx) * (1 - fy) +
      (n01 * (1 - fx) + n11 * fx) * fy
    );
  };

  for (let y = 0; y < H; y++) {
    const v = 1 - y / (H - 1);
    for (let x = 0; x < W; x++) {
      const u = x / (W - 1);
      const du = Math.abs(u - 0.5) * 2.0;

      // Central vascular midrib + 9 pairs of curved herringbone lateral veins
      const midribWidth = 0.038 * (1.0 - 0.62 * v) + 0.008;
      const midribMask = Math.exp(-Math.pow(du / midribWidth, 2.0));

      const veinCoord = v * 9.0 - Math.pow(du, 0.85) * 2.3;
      const veinFrac = veinCoord - Math.floor(veinCoord);
      const distToLateral = Math.min(veinFrac, 1 - veinFrac);
      const latWidth = 0.072 * (1.0 - 0.32 * du);
      const lateralMask =
        Math.exp(-Math.pow(distToLateral / Math.max(0.015, latWidth), 2.0)) *
        smoothstep(0.02, 0.11, du) *
        (1.0 - 0.22 * du);

      // Fine tertiary reticulate capillary vein mesh
      const subCoordA = u * 23 + v * 18 + 0.35 * Math.sin(v * 24);
      const subCoordB = u * 20 - v * 22 + 0.35 * Math.cos(u * 24);
      const subFracA = Math.abs(subCoordA - Math.floor(subCoordA) - 0.5);
      const subFracB = Math.abs(subCoordB - Math.floor(subCoordB) - 0.5);
      const capillary =
        (Math.exp(-Math.pow(subFracA / 0.085, 2)) +
          Math.exp(-Math.pow(subFracB / 0.085, 2))) *
        0.25 *
        (1 - midribMask);

      const mottle =
        sampleBilinearNoise(u, v, 7) * 0.58 + sampleBilinearNoise(u, v, 21) * 0.42;

      const mesophyllPillow =
        (1.0 - Math.max(midribMask, lateralMask * 0.88)) * 0.62 +
        mottle * 0.14 -
        capillary * 0.20;
      height[y * W + x] = clamp01(0.44 + mesophyllPillow * 0.48 - midribMask * 0.25);

      // Crisp pale yellow-green vascular vein contrast against rich lamina (multiplied by vertex & instance colors)
      const veinHighlight = clamp01(
        midribMask * 0.95 + lateralMask * 0.72 + capillary * 0.38,
      );
      const marginWarm = smoothstep(0.72, 1.0, du) * 0.12;

      const r = clamp(
        Math.round(184 + veinHighlight * 54 + marginWarm * 14 + (mottle - 0.5) * 20),
        0,
        255,
      );
      const g = clamp(
        Math.round(204 + veinHighlight * 38 - marginWarm * 10 + (mottle - 0.5) * 18),
        0,
        255,
      );
      const b = clamp(
        Math.round(162 + veinHighlight * 30 - marginWarm * 14 + (mottle - 0.5) * 14),
        0,
        255,
      );

      const idx = (y * W + x) * 4;
      aData[idx] = r;
      aData[idx + 1] = g;
      aData[idx + 2] = b;
      aData[idx + 3] = 255;
    }
  }
  aCtx.putImageData(aImg, 0, 0);

  const normCanvas = document.createElement("canvas");
  normCanvas.width = W;
  normCanvas.height = H;
  const nCtx = normCanvas.getContext("2d")!;
  const nImg = nCtx.createImageData(W, H);

  const roughCanvas = document.createElement("canvas");
  roughCanvas.width = W;
  roughCanvas.height = H;
  const rCtx = roughCanvas.getContext("2d")!;
  const rImg = rCtx.createImageData(W, H);

  const strength = 4.2;
  for (let y = 0; y < H; y++) {
    const ym = Math.max(0, y - 1);
    const yp = Math.min(H - 1, y + 1);
    for (let x = 0; x < W; x++) {
      const xm = Math.max(0, x - 1);
      const xp = Math.min(W - 1, x + 1);
      const dx = (height[y * W + xp] - height[y * W + xm]) * strength;
      const dy = (height[yp * W + x] - height[ym * W + x]) * strength;
      let nx = -dx;
      let ny = -dy;
      let nz = 1.0;
      const len = Math.hypot(nx, ny, nz) || 1;
      nx /= len;
      ny /= len;
      nz /= len;

      const idx = (y * W + x) * 4;
      nImg.data[idx] = Math.round((nx * 0.5 + 0.5) * 255);
      nImg.data[idx + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      nImg.data[idx + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      nImg.data[idx + 3] = 255;

      // Natural botanical leaf satin-velvet roughness (0.50 on pillowed lamina -> 0.80 on fibrous veins; zero plastic gloss!)
      const hVal = height[y * W + x];
      const roughVal = clamp(Math.round((0.84 - hVal * 0.34) * 255), 124, 242);
      rImg.data[idx] = roughVal;
      rImg.data[idx + 1] = roughVal;
      rImg.data[idx + 2] = roughVal;
      rImg.data[idx + 3] = 255;
    }
  }
  nCtx.putImageData(nImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);

  const map = new THREE.CanvasTexture(albedoCanvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = maxAniso;

  const normalMap = new THREE.CanvasTexture(normCanvas);
  normalMap.anisotropy = maxAniso;

  const roughnessMap = new THREE.CanvasTexture(roughCanvas);
  roughnessMap.anisotropy = maxAniso;

  return { map, normalMap, roughnessMap };
}

function createStrawberrySkinTextures(maxAniso: number): {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
} {
  const W = 256;
  const H = 256;
  const height = new Float32Array(W * H);

  const aCanvas = document.createElement("canvas");
  aCanvas.width = W;
  aCanvas.height = H;
  const aCtx = aCanvas.getContext("2d")!;
  const aImg = aCtx.createImageData(W, H);

  const nCanvas = document.createElement("canvas");
  nCanvas.width = W;
  nCanvas.height = H;
  const nCtx = nCanvas.getContext("2d")!;
  const nImg = nCtx.createImageData(W, H);

  const rCanvas = document.createElement("canvas");
  rCanvas.width = W;
  rCanvas.height = H;
  const rCtx = rCanvas.getContext("2d")!;
  const rImg = rCtx.createImageData(W, H);

  // C-infinity smooth staggered achene seed lattice:
  // Scaling horizontal UV distance by `sin(pi * v)` keeps every seed pit circular/oval in true 3D millimeter space
  // from top shoulder to bottom tip with ZERO horizontal row-jump rings and ZERO radial pole pinching!
  const cols = 13;
  const rows = 11;

  for (let y = 0; y < H; y++) {
    const v = y / (H - 1);
    const poleFade = smoothstep(0.08, 0.22, v) * (1.0 - smoothstep(0.86, 0.98, v));
    const circumScale = Math.max(0.28, Math.sin(Math.PI * clamp(v, 0.04, 0.96)));

    const rowF = v * rows;
    const rIdx = Math.floor(rowF);
    const fy = rowF - rIdx - 0.5;

    for (let x = 0; x < W; x++) {
      const u = x / (W - 1);
      const uShifted = u * cols + (rIdx % 2) * 0.5;
      const fx = uShifted - Math.floor(uShifted) - 0.5;

      const d = Math.hypot(fx * circumScale * 1.28, fy);
      const dimpleDepression = Math.exp(-Math.pow(d / 0.27, 2.0)) * poleFade;
      const seedGrain = Math.exp(-Math.pow(d / 0.082, 2.4)) * poleFade;

      height[y * W + x] = clamp01(0.72 - dimpleDepression * 0.48 + seedGrain * 0.42);

      const idx = (y * W + x) * 4;
      const isSeed = smoothstep(0.48, 0.82, seedGrain);
      // Warm pale nectar neck right under calyx (v < 0.16), deepening toward rich ruby tip (v -> 1.0)!
      const neckPale = (1.0 - smoothstep(0.02, 0.18, v)) * 0.16;
      const tipDeepen = smoothstep(0.58, 0.98, v) * 0.16;

      const baseR = clamp(
        Math.round(240 - dimpleDepression * 22 + neckPale * 15 - tipDeepen * 24),
        0,
        255,
      );
      const baseG = clamp(
        Math.round(232 - dimpleDepression * 30 + neckPale * 18 - tipDeepen * 52),
        0,
        255,
      );
      const baseB = clamp(
        Math.round(230 - dimpleDepression * 28 + neckPale * 14 - tipDeepen * 54),
        0,
        255,
      );

      aImg.data[idx] = Math.round(baseR * (1 - isSeed) + 236 * isSeed);
      aImg.data[idx + 1] = Math.round(baseG * (1 - isSeed) + 198 * isSeed);
      aImg.data[idx + 2] = Math.round(baseB * (1 - isSeed) + 92 * isSeed);
      aImg.data[idx + 3] = 255;

      // Juicy semi-gloss berry skin (~0.24) vs matte golden achene seed (~0.78)
      const rough = Math.round((0.24 + isSeed * 0.54 + dimpleDepression * 0.06) * 255);
      rImg.data[idx] = rough;
      rImg.data[idx + 1] = rough;
      rImg.data[idx + 2] = rough;
      rImg.data[idx + 3] = 255;
    }
  }
  aCtx.putImageData(aImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);

  const strength = 3.2;
  for (let y = 0; y < H; y++) {
    const ym = Math.max(0, y - 1);
    const yp = Math.min(H - 1, y + 1);
    for (let x = 0; x < W; x++) {
      const xm = (x - 1 + W) % W;
      const xp = (x + 1) % W;
      const dx = (height[y * W + xp] - height[y * W + xm]) * strength;
      const dy = (height[yp * W + x] - height[ym * W + x]) * strength;
      let nx = -dx;
      let ny = -dy;
      let nz = 1.0;
      const len = Math.hypot(nx, ny, nz) || 1;
      const idx = (y * W + x) * 4;
      nImg.data[idx] = Math.round(((nx / len) * 0.5 + 0.5) * 255);
      nImg.data[idx + 1] = Math.round(((ny / len) * 0.5 + 0.5) * 255);
      nImg.data[idx + 2] = Math.round(((nz / len) * 0.5 + 0.5) * 255);
      nImg.data[idx + 3] = 255;
    }
  }
  nCtx.putImageData(nImg, 0, 0);

  const map = new THREE.CanvasTexture(aCanvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.RepeatWrapping;
  map.anisotropy = maxAniso;

  const normalMap = new THREE.CanvasTexture(nCanvas);
  normalMap.wrapS = THREE.RepeatWrapping;
  normalMap.anisotropy = maxAniso;

  const roughnessMap = new THREE.CanvasTexture(rCanvas);
  roughnessMap.wrapS = THREE.RepeatWrapping;
  roughnessMap.anisotropy = maxAniso;

  return { map, normalMap, roughnessMap };
}

function createWetCocoPeatTextures(maxAniso: number): {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
} {
  const W = 512;
  const H = 512;
  const rand = makeRng(88417);
  const height = new Float32Array(W * H);

  const aCanvas = document.createElement("canvas");
  aCanvas.width = W;
  aCanvas.height = H;
  const aCtx = aCanvas.getContext("2d")!;

  // Rich earthy coco-peat / peat-moss brown (warm natural umber so coir fibers & black drip pipes contrast clearly!)
  aCtx.fillStyle = "#483628";
  aCtx.fillRect(0, 0, W, H);

  for (let i = 0; i < 80; i++) {
    const cx = rand() * W;
    const cy = rand() * H;
    const rad = 20 + rand() * 56;
    const g = aCtx.createRadialGradient(cx, cy, 0, cx, cy, rad);
    const dark = rand() > 0.42;
    g.addColorStop(0, dark ? "rgba(32, 22, 15, 0.52)" : "rgba(104, 79, 56, 0.36)");
    g.addColorStop(1, "rgba(72, 54, 40, 0.0)");
    aCtx.fillStyle = g;
    aCtx.beginPath();
    aCtx.arc(cx, cy, rad, 0, Math.PI * 2);
    aCtx.fill();
  }

  for (let i = 0; i < 6200; i++) {
    const x = rand() * W;
    const y = rand() * H;
    const ang = rand() * Math.PI * 2;
    const len = 3 + rand() * 15;
    const tone = rand();
    aCtx.strokeStyle =
      tone < 0.42
        ? "rgba(36, 25, 17, 0.66)"
        : tone < 0.82
          ? "rgba(116, 88, 63, 0.55)"
          : "rgba(148, 114, 82, 0.44)";
    aCtx.lineWidth = 0.8 + rand() * 1.5;
    aCtx.beginPath();
    aCtx.moveTo(x, y);
    aCtx.lineTo(x + Math.cos(ang) * len, y + Math.sin(ang) * len);
    aCtx.stroke();
  }

  // Fine horticultural perlite & vermiculite mineral specks in the peat mix
  for (let i = 0; i < 340; i++) {
    const x = rand() * W;
    const y = rand() * H;
    const r = 0.8 + rand() * 1.6;
    aCtx.fillStyle = `rgba(206, 196, 178, ${0.35 + rand() * 0.42})`;
    aCtx.beginPath();
    aCtx.arc(x, y, r, 0, Math.PI * 2);
    aCtx.fill();
  }

  const aImg = aCtx.getImageData(0, 0, W, H);
  for (let i = 0; i < W * H; i++) {
    const lum =
      (aImg.data[i * 4] * 0.3 +
        aImg.data[i * 4 + 1] * 0.59 +
        aImg.data[i * 4 + 2] * 0.11) /
      255;
    height[i] = clamp01(lum * 1.25 + (rand() - 0.5) * 0.20);
  }

  const nCanvas = document.createElement("canvas");
  nCanvas.width = W;
  nCanvas.height = H;
  const nCtx = nCanvas.getContext("2d")!;
  const nImg = nCtx.createImageData(W, H);

  const rCanvas = document.createElement("canvas");
  rCanvas.width = W;
  rCanvas.height = H;
  const rCtx = rCanvas.getContext("2d")!;
  const rImg = rCtx.createImageData(W, H);

  const strength = 5.0;
  for (let y = 0; y < H; y++) {
    const ym = (y - 1 + H) % H;
    const yp = (y + 1) % H;
    for (let x = 0; x < W; x++) {
      const xm = (x - 1 + W) % W;
      const xp = (x + 1) % W;
      const dx = (height[y * W + xp] - height[y * W + xm]) * strength;
      const dy = (height[yp * W + x] - height[ym * W + x]) * strength;
      let nx = -dx;
      let ny = -dy;
      let nz = 1.0;
      const len = Math.hypot(nx, ny, nz) || 1;
      const idx = (y * W + x) * 4;
      nImg.data[idx] = Math.round(((nx / len) * 0.5 + 0.5) * 255);
      nImg.data[idx + 1] = Math.round(((ny / len) * 0.5 + 0.5) * 255);
      nImg.data[idx + 2] = Math.round(((nz / len) * 0.5 + 0.5) * 255);
      nImg.data[idx + 3] = 255;

      const lum = aImg.data[idx] / 255;
      const rough = clamp(Math.round((0.54 + lum * 1.05) * 255), 130, 248);
      rImg.data[idx] = rough;
      rImg.data[idx + 1] = rough;
      rImg.data[idx + 2] = rough;
      rImg.data[idx + 3] = 255;
    }
  }
  nCtx.putImageData(nImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);

  const wrap = (tex: THREE.CanvasTexture) => {
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = maxAniso;
    return tex;
  };

  const map = wrap(new THREE.CanvasTexture(aCanvas));
  map.colorSpace = THREE.SRGBColorSpace;
  return {
    map,
    normalMap: wrap(new THREE.CanvasTexture(nCanvas)),
    roughnessMap: wrap(new THREE.CanvasTexture(rCanvas)),
  };
}

function createGreenhouseFloorTexture(maxAniso: number): THREE.CanvasTexture {
  const S = 512;
  const canvas = document.createElement("canvas");
  canvas.width = S;
  canvas.height = S;
  const ctx = canvas.getContext("2d")!;
  const rand = makeRng(99103);

  // Clean sunlit light-grey architectural concrete floor
  ctx.fillStyle = "#B6B3AA";
  ctx.fillRect(0, 0, S, S);

  for (let i = 0; i < 95; i++) {
    const x = rand() * S;
    const y = rand() * S;
    const r = 24 + rand() * 82;
    const g = ctx.createRadialGradient(x, y, 0, x, cyClamp(y), r);
    g.addColorStop(
      0,
      rand() > 0.48 ? "rgba(132, 128, 120, 0.22)" : "rgba(215, 212, 204, 0.20)",
    );
    g.addColorStop(1, "rgba(182, 179, 170, 0)");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.strokeStyle = "rgba(110, 106, 98, 0.36)";
  ctx.lineWidth = 2;
  for (const p of [0, 256]) {
    ctx.beginPath();
    ctx.moveTo(p, 0);
    ctx.lineTo(p, S);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, p);
    ctx.lineTo(S, p);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(6, 6);
  tex.anisotropy = maxAniso;
  return tex;
}

function cyClamp(y: number): number {
  return y;
}

function createWorkbenchTopTexture(maxAniso: number): THREE.CanvasTexture {
  const W = 512;
  const H = 512;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d")!;
  const rand = makeRng(32451);

  ctx.fillStyle = "#D4CCC0";
  ctx.fillRect(0, 0, W, H);

  for (let y = 0; y < H; y++) {
    const grain =
      Math.sin(y * 0.09 + Math.sin(y * 0.023) * 2.2) * 0.5 +
      (rand() - 0.5) * 0.35;
    const alpha = Math.abs(grain) * 0.04;
    ctx.fillStyle =
      grain >= 0 ? `rgba(250, 246, 238, ${alpha})` : `rgba(112, 98, 82, ${alpha})`;
    ctx.fillRect(0, y, W, 1);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAniso;
  return tex;
}

function createWhiteGutterTextures(maxAniso: number): {
  map: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
} {
  const W = 256;
  const H = 256;
  const rand = makeRng(61520);

  const aCanvas = document.createElement("canvas");
  aCanvas.width = W;
  aCanvas.height = H;
  const aCtx = aCanvas.getContext("2d")!;
  aCtx.fillStyle = "#F0EFE9";
  aCtx.fillRect(0, 0, W, H);

  // Subtle extruded longitudinal stiffening ribs & faint greenhouse water-mineral mist specks
  for (let x = 0; x < W; x += 16) {
    aCtx.fillStyle = x % 32 === 0 ? "rgba(210, 208, 200, 0.32)" : "rgba(255, 255, 255, 0.28)";
    aCtx.fillRect(x, 0, 3, H);
  }
  // Panel joint seam line
  aCtx.fillStyle = "rgba(155, 152, 144, 0.38)";
  aCtx.fillRect(0, 126, W, 2);

  for (let i = 0; i < 420; i++) {
    const x = rand() * W;
    const y = rand() * H;
    const r = 1 + rand() * 4.5;
    aCtx.fillStyle =
      rand() > 0.45
        ? `rgba(182, 178, 168, ${0.06 + rand() * 0.09})`
        : `rgba(255, 255, 255, ${0.08 + rand() * 0.1})`;
    aCtx.beginPath();
    aCtx.arc(x, y, r, 0, Math.PI * 2);
    aCtx.fill();
  }

  const rCanvas = document.createElement("canvas");
  rCanvas.width = W;
  rCanvas.height = H;
  const rCtx = rCanvas.getContext("2d")!;
  rCtx.fillStyle = "#787878";
  rCtx.fillRect(0, 0, W, H);
  for (let i = 0; i < 280; i++) {
    const x = rand() * W;
    const y = rand() * H;
    const r = 2 + rand() * 8;
    rCtx.fillStyle = rand() > 0.5 ? "rgba(75,75,75,0.28)" : "rgba(165,165,165,0.28)";
    rCtx.beginPath();
    rCtx.arc(x, y, r, 0, Math.PI * 2);
    rCtx.fill();
  }

  const wrap = (t: THREE.CanvasTexture) => {
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(2, 4);
    t.anisotropy = maxAniso;
    return t;
  };
  const map = wrap(new THREE.CanvasTexture(aCanvas));
  map.colorSpace = THREE.SRGBColorSpace;
  const roughnessMap = wrap(new THREE.CanvasTexture(rCanvas));
  const bumpMap = wrap(new THREE.CanvasTexture(aCanvas));
  return { map, roughnessMap, bumpMap };
}

function createCrownContactShadowTexture(): THREE.CanvasTexture {
  const S = 128;
  const canvas = document.createElement("canvas");
  canvas.width = S;
  canvas.height = S;
  const ctx = canvas.getContext("2d")!;
  const g = ctx.createRadialGradient(S * 0.5, S * 0.5, 2, S * 0.5, S * 0.5, S * 0.5);
  g.addColorStop(0, "rgba(10, 7, 4, 0.86)");
  g.addColorStop(0.45, "rgba(18, 12, 8, 0.54)");
  g.addColorStop(0.78, "rgba(24, 16, 10, 0.18)");
  g.addColorStop(1, "rgba(24, 16, 10, 0.0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, S, S);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// ============================================================================
// 2. HIGH-DETAIL SCULPTED BOTANICAL PROTOTYPE GEOMETRIES (TRUE BOTANICAL SCALE)
// ============================================================================

function ensureVertexColors(
  geo: THREE.BufferGeometry,
  r: number,
  g: number,
  b: number,
): void {
  const count = geo.attributes.position.count;
  const cols = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    cols[i * 3] = r;
    cols[i * 3 + 1] = g;
    cols[i * 3 + 2] = b;
  }
  geo.setAttribute("color", new THREE.BufferAttribute(cols, 3));
}

function buildSerratedLeafletGeometry(
  length: number,
  maxHalfWidth: number,
  droopAmount: number,
  cupAngle: number,
  toothPhase: number,
  twistRad: number,
): THREE.BufferGeometry {
  // High-density smooth bicubic mesh (22 x 32) so marginal serrations & curves are 100% free of polygon faceting!
  const segU = 22;
  const segV = 32;
  const cols = segU + 1;
  const rows = segV + 1;

  const positions = new Float32Array(cols * rows * 3);
  const uvs = new Float32Array(cols * rows * 2);
  const colors = new Float32Array(cols * rows * 3);
  const indices: number[] = [];

  for (let j = 0; j < rows; j++) {
    const v = j / segV;
    const baseEnvelope = Math.pow(Math.sin(Math.PI * Math.pow(v, 0.78)), 0.82);

    // Crisp strawberry sawtooth marginal serrations (9 teeth per side)
    const teethCount = 9.0;
    const toothWave = v * teethCount + toothPhase;
    const toothFrac = toothWave - Math.floor(toothWave);
    const sawtooth =
      (toothFrac < 0.66 ? toothFrac / 0.66 : 1.0 - (toothFrac - 0.66) / 0.34) - 0.45;
    const serrationAmp =
      0.165 * smoothstep(0.12, 0.26, v) * (1.0 - smoothstep(0.88, 0.99, v));
    const halfW =
      maxHalfWidth * Math.max(0.008, baseEnvelope * (1.0 + serrationAmp * sawtooth));

    const zPos = v * length;
    const yArch =
      Math.sin(v * Math.PI * 0.62) * length * 0.12 -
      Math.pow(v, 2.05) * droopAmount;

    for (let i = 0; i < cols; i++) {
      const uFrac = i / segU;
      const s = (uFrac - 0.5) * 2.0;
      const absS = Math.abs(s);

      // Smooth V-cup dihedral fold + gentle convex lamina arch (vein micro-relief is handled at 512px by normalMap!)
      const smoothFold = Math.sqrt(absS * absS + 0.008) - Math.sqrt(0.008);
      const vCupY =
        smoothFold * Math.sin(cupAngle) * halfW * 0.74 +
        Math.sin(absS * Math.PI) * halfW * 0.11;

      const lx = s * halfW * Math.cos(cupAngle * 0.42);
      const ly = yArch + vCupY;
      const lz = zPos - absS * absS * length * 0.04;

      const tw = twistRad * v;
      const cosT = Math.cos(tw);
      const sinT = Math.sin(tw);
      const rx = lx * cosT - ly * sinT;
      const ry = lx * sinT + ly * cosT;

      const idx = j * cols + i;
      positions[idx * 3] = rx;
      positions[idx * 3 + 1] = ry;
      positions[idx * 3 + 2] = lz;

      uvs[idx * 2] = uFrac;
      uvs[idx * 2 + 1] = v;

      // Rich natural intra-leaflet gradient: brighter vascular midrib, deeper chlorophyll body, subtle warm tooth edge
      const midribBright = Math.exp(-absS * 5.5) * 0.15;
      const edgeSun = smoothstep(0.76, 1.0, absS) * 0.06;
      const baseShade = (1.0 - smoothstep(0.0, 0.28, v)) * 0.08;
      colors[idx * 3] = clamp01(0.90 + midribBright + edgeSun - baseShade);
      colors[idx * 3 + 1] = clamp01(0.95 + midribBright * 0.85 - baseShade * 0.7);
      colors[idx * 3 + 2] = clamp01(0.84 + midribBright * 0.45 - edgeSun * 0.3);
    }
  }

  for (let j = 0; j < segV; j++) {
    for (let i = 0; i < segU; i++) {
      const a = j * cols + i;
      const b = a + 1;
      const c = a + cols;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geo.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
  geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Proportionally scaled 3D Trifoliate Strawberry Leaf + Curved Tapered Petiole!
 * Fits naturally inside a 0.56-unit hydroponic trough (total mature leaf reach ~ 0.34..0.44 units).
 */
function createTrifoliateLeafPrototype(variant: number): THREE.BufferGeometry {
  const archH = variant === 0 ? 0.27 : variant === 1 ? 0.23 : 0.19;
  const reachZ = variant === 0 ? 0.17 : variant === 1 ? 0.22 : 0.26;
  const tipPos = new THREE.Vector3(
    variant === 1 ? 0.014 : variant === 2 ? -0.012 : 0,
    archH,
    reachZ,
  );

  const curve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, -0.018, 0),
    new THREE.Vector3(0, archH * 0.45, reachZ * 0.18),
    new THREE.Vector3(tipPos.x * 0.6, archH * 0.88, reachZ * 0.58),
    tipPos,
  ]);

  const petioleSegs = 28;
  const radialSegs = 10;
  const petioleGeo = new THREE.TubeGeometry(curve, petioleSegs, 0.0062, radialSegs, false);

  const pPos = petioleGeo.attributes.position as THREE.BufferAttribute;
  const pCol = new Float32Array(pPos.count * 3);
  const centerPt = new THREE.Vector3();
  const vTmp = new THREE.Vector3();

  for (let s = 0; s <= petioleSegs; s++) {
    const t = s / petioleSegs;
    curve.getPointAt(t, centerPt);
    const radiusScale = 1.45 - 0.72 * t;
    // Authentic strawberry petiole: warm anthocyanin reddish-olive base -> fresh chartreuse-green upper stem
    const cr = 0.72 + 0.14 * t;
    const cg = 0.55 + 0.46 * t;
    const cb = 0.42 + 0.26 * t;

    for (let r = 0; r <= radialSegs; r++) {
      const idx = s * (radialSegs + 1) + r;
      vTmp
        .fromBufferAttribute(pPos, idx)
        .sub(centerPt)
        .multiplyScalar(radiusScale)
        .add(centerPt);
      pPos.setXYZ(idx, vTmp.x, vTmp.y, vTmp.z);
      pCol[idx * 3] = cr;
      pCol[idx * 3 + 1] = cg;
      pCol[idx * 3 + 2] = cb;
    }
  }
  petioleGeo.setAttribute("color", new THREE.BufferAttribute(pCol, 3));
  petioleGeo.computeVertexNormals();

  const tangent = curve.getTangentAt(1.0).normalize();
  const bladePitch =
    Math.atan2(-tangent.y, tangent.z) * 0.32 + (variant === 2 ? 0.40 : 0.22);

  const centerLen = variant === 0 ? 0.16 : variant === 1 ? 0.185 : 0.205;
  const centerHalfW = centerLen * 0.40;

  const centerBlade = buildSerratedLeafletGeometry(
    centerLen,
    centerHalfW,
    centerLen * (0.20 + variant * 0.06),
    0.26,
    variant * 0.31,
    (variant - 1) * 0.09,
  );
  centerBlade.applyMatrix4(
    new THREE.Matrix4()
      .makeTranslation(tipPos.x, tipPos.y, tipPos.z)
      .multiply(new THREE.Matrix4().makeRotationX(bladePitch)),
  );

  const sideLen = centerLen * 0.86;
  const sideHalfW = centerHalfW * 0.88;
  const splayYaw = 0.96;

  const leftBlade = buildSerratedLeafletGeometry(
    sideLen,
    sideHalfW,
    sideLen * (0.24 + variant * 0.05),
    0.24,
    0.17 + variant * 0.2,
    -0.11,
  );
  leftBlade.applyMatrix4(
    new THREE.Matrix4()
      .makeTranslation(tipPos.x - 0.005, tipPos.y - 0.002, tipPos.z - 0.003)
      .multiply(new THREE.Matrix4().makeRotationY(-splayYaw))
      .multiply(new THREE.Matrix4().makeRotationX(bladePitch + 0.12))
      .multiply(new THREE.Matrix4().makeRotationZ(0.15)),
  );

  const rightBlade = buildSerratedLeafletGeometry(
    sideLen,
    sideHalfW,
    sideLen * (0.23 + variant * 0.05),
    0.24,
    0.53 + variant * 0.2,
    0.11,
  );
  rightBlade.applyMatrix4(
    new THREE.Matrix4()
      .makeTranslation(tipPos.x + 0.005, tipPos.y - 0.002, tipPos.z - 0.003)
      .multiply(new THREE.Matrix4().makeRotationY(splayYaw))
      .multiply(new THREE.Matrix4().makeRotationX(bladePitch + 0.12))
      .multiply(new THREE.Matrix4().makeRotationZ(-0.15)),
  );

  const merged = mergeGeometries(
    [petioleGeo, centerBlade, leftBlade, rightBlade],
    false,
  );
  petioleGeo.dispose();
  centerBlade.dispose();
  leftBlade.dispose();
  rightBlade.dispose();
  return merged;
}

/**
 * Delicate emerging dicot cotyledon sprout pair (떡잎) for `0.00 - 0.15` germination stage!
 */
function createCotyledonSproutPrototype(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];

  const hypocotyl = new THREE.TubeGeometry(
    new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, -0.016, 0),
      new THREE.Vector3(0, 0.032, 0.003),
      new THREE.Vector3(0, 0.068, 0.008),
    ]),
    8,
    0.0055,
    6,
    false,
  );
  ensureVertexColors(hypocotyl, 0.82, 0.94, 0.56);
  parts.push(hypocotyl);

  for (const dir of [-1, 1]) {
    const segU = 8;
    const segV = 10;
    const cols = segU + 1;
    const rows = segV + 1;
    const pos = new Float32Array(cols * rows * 3);
    const uvs = new Float32Array(cols * rows * 2);
    const col = new Float32Array(cols * rows * 3);
    const idxArr: number[] = [];

    for (let j = 0; j < rows; j++) {
      const v = j / segV;
      const w = 0.028 * Math.sin(Math.PI * Math.pow(v, 0.72));
      const z = v * 0.068;
      const y = 0.068 + Math.sin(v * Math.PI * 0.75) * 0.018 - v * v * 0.014;
      for (let i = 0; i < cols; i++) {
        const u = i / segU;
        const s = (u - 0.5) * 2;
        const k = j * cols + i;
        pos[k * 3] = s * w;
        pos[k * 3 + 1] = y - s * s * 0.004;
        pos[k * 3 + 2] = 0.008 + z * dir;
        uvs[k * 2] = u;
        uvs[k * 2 + 1] = v;
        col[k * 3] = 0.78;
        col[k * 3 + 1] = 0.94;
        col[k * 3 + 2] = 0.46;
      }
    }
    for (let j = 0; j < segV; j++) {
      for (let i = 0; i < segU; i++) {
        const a = j * cols + i;
        const b = a + 1;
        const c = a + cols;
        const d = c + 1;
        if (dir > 0) idxArr.push(a, c, b, b, c, d);
        else idxArr.push(a, b, c, b, d, c);
      }
    }
    const blade = new THREE.BufferGeometry();
    blade.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    blade.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
    blade.setAttribute("color", new THREE.BufferAttribute(col, 3));
    blade.setIndex(idxArr);
    blade.computeVertexNormals();
    parts.push(blade);
  }

  const merged = mergeGeometries(parts, false);
  parts.forEach((p) => p.dispose());
  return merged;
}

function createStrawberryBlossomPrototype(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];

  const centerGeo = new THREE.SphereGeometry(
    0.019,
    14,
    10,
    0,
    Math.PI * 2,
    0,
    Math.PI * 0.68,
  );
  centerGeo.scale(1.0, 0.72, 1.0);
  ensureVertexColors(centerGeo, 0.94, 0.76, 0.16);
  parts.push(centerGeo);

  const stamenRing = new THREE.TorusGeometry(0.020, 0.0035, 6, 16);
  stamenRing.rotateX(Math.PI / 2);
  stamenRing.translate(0, 0.004, 0);
  ensureVertexColors(stamenRing, 0.96, 0.82, 0.24);
  parts.push(stamenRing);

  for (let p = 0; p < 5; p++) {
    const angle = (p / 5) * Math.PI * 2;
    const segU = 12;
    const segV = 14;
    const cols = segU + 1;
    const rows = segV + 1;
    const pos = new Float32Array(cols * rows * 3);
    const uvs = new Float32Array(cols * rows * 2);
    const col = new Float32Array(cols * rows * 3);
    const idxArr: number[] = [];

    for (let j = 0; j < rows; j++) {
      const v = j / segV;
      const w = 0.027 * Math.pow(Math.sin(Math.PI * Math.pow(v, 0.64)), 0.74);
      const rDist = 0.015 + v * 0.048;
      const yLift = Math.sin(v * Math.PI * 0.74) * 0.016 + v * 0.004;
      for (let i = 0; i < cols; i++) {
        const u = i / segU;
        const s = (u - 0.5) * 2;
        const k = j * cols + i;
        // Delicate radial petal pleat + concave spoon cup
        const pleat = Math.cos(s * Math.PI * 2.5) * 0.0012 * Math.sin(v * Math.PI);
        pos[k * 3] = s * w;
        pos[k * 3 + 1] = yLift + s * s * 0.0075 + pleat;
        pos[k * 3 + 2] = rDist;
        uvs[k * 2] = u;
        uvs[k * 2 + 1] = v;
        // Exposure-calibrated soft botanical ivory-cream (0.64 at greenish claw base -> 0.80 at rim)
        // Prevents #FFFFFF HDR clipping under ACES 1.24 exposure and preserves 3D petal cup shading!
        const baseTint = 1.0 - smoothstep(0.0, 0.36, v);
        const veinShade = Math.abs(Math.sin(s * Math.PI * 3.0)) * 0.03;
        col[k * 3] = 0.80 - baseTint * 0.14 - veinShade;
        col[k * 3 + 1] = 0.81 - baseTint * 0.10 - veinShade;
        col[k * 3 + 2] = 0.76 - baseTint * 0.20 - veinShade;
      }
    }
    for (let j = 0; j < segV; j++) {
      for (let i = 0; i < segU; i++) {
        const a = j * cols + i;
        const b = a + 1;
        const c = a + cols;
        const d = c + 1;
        idxArr.push(a, c, b, b, c, d);
      }
    }
    const petal = new THREE.BufferGeometry();
    petal.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    petal.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
    petal.setAttribute("color", new THREE.BufferAttribute(col, 3));
    petal.setIndex(idxArr);
    petal.rotateY(angle);
    petal.computeVertexNormals();
    parts.push(petal);
  }

  for (let p = 0; p < 5; p++) {
    const angle = ((p + 0.5) / 5) * Math.PI * 2;
    const sepal = buildSerratedLeafletGeometry(0.046, 0.012, 0.008, 0.12, 0, 0);
    ensureVertexColors(sepal, 0.36, 0.56, 0.24);
    sepal.translate(0, -0.003, 0.012);
    sepal.rotateY(angle);
    parts.push(sepal);
  }

  const merged = mergeGeometries(parts, false);
  parts.forEach((p) => p.dispose());
  return merged;
}

function createSculptedBerryBodyPrototype(): THREE.BufferGeometry {
  const segU = 36;
  const segV = 28;
  const cols = segU + 1;
  const rows = segV + 1;

  const pos = new Float32Array(cols * rows * 3);
  const uvs = new Float32Array(cols * rows * 2);
  const indices: number[] = [];

  const length = 0.128;
  const maxR = 0.054;
  const seedCols = 13;
  const seedRows = 11;

  for (let j = 0; j < rows; j++) {
    const v = j / segV;
    // Plump heart-shaped strawberry shoulder tapering smoothly to a rounded berry apex
    const shoulder = Math.sin(Math.PI * Math.pow(v, 0.58));
    const fullness = 1.0 + 0.22 * Math.sin(Math.PI * Math.pow(v, 0.42)) - 0.14 * v;
    const baseR = maxR * shoulder * fullness + (v > 0.92 ? (1 - v) * 0.008 : 0);
    const y = -v * length + (1.0 - smoothstep(0.0, 0.14, v)) * 0.004;

    const poleFade = smoothstep(0.10, 0.24, v) * (1.0 - smoothstep(0.86, 0.98, v));
    const circumScale = Math.max(0.28, Math.sin(Math.PI * clamp(v, 0.04, 0.96)));
    const rowF = v * seedRows;
    const rIdx = Math.floor(rowF);
    const fy = rowF - rIdx - 0.5;

    for (let i = 0; i < cols; i++) {
      const u = i / segU;
      const theta = u * Math.PI * 2.0;
      const organicAsym =
        1.0 + 0.042 * Math.cos(theta * 2.0 + 0.7) + 0.024 * Math.sin(theta * 3.0 - 0.4);

      const uShifted = u * seedCols + (rIdx % 2) * 0.5;
      const fx = uShifted - Math.floor(uShifted) - 0.5;
      const d = Math.hypot(fx * circumScale * 1.28, fy);
      const dimple = Math.exp(-Math.pow(d / 0.27, 2.0)) * 0.0015 * poleFade;

      const r = Math.max(0.0012, baseR * organicAsym - dimple);
      const k = j * cols + i;
      pos[k * 3] = Math.cos(theta) * r;
      pos[k * 3 + 1] = y;
      pos[k * 3 + 2] = Math.sin(theta) * r;

      uvs[k * 2] = u;
      uvs[k * 2 + 1] = v;
    }
  }

  for (let j = 0; j < segV; j++) {
    for (let i = 0; i < segU; i++) {
      const a = j * cols + i;
      const b = a + 1;
      const c = a + cols;
      const d = c + 1;
      indices.push(a, b, c, b, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Organic Crown-Seated & Tip-Reflexed 10-Sepal Strawberry Calyx (딸기 꼭지):
 * Exact clearance curve stays strictly ABOVE the berry's upper shoulder contour (`y >= +0.004 - 0.008*v^1.8`)
 * so every green leafy sepal rests cleanly ON TOP of the berry crown with ZERO subsurface clipping!
 */
function createBerryCalyxPrototype(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];

  const pedicelStub = new THREE.CylinderGeometry(0.0042, 0.0064, 0.024, 8);
  pedicelStub.translate(0, 0.014, 0);
  ensureVertexColors(pedicelStub, 0.36, 0.56, 0.23);
  parts.push(pedicelStub);

  // Small central calyx torus disc uniting the sepal bases cleanly around the stem
  const calyxDisc = new THREE.CylinderGeometry(0.012, 0.016, 0.005, 12);
  calyxDisc.translate(0, 0.005, 0);
  ensureVertexColors(calyxDisc, 0.34, 0.54, 0.22);
  parts.push(calyxDisc);

  const sepalCount = 10;
  for (let s = 0; s < sepalCount; s++) {
    const angle = (s / sepalCount) * Math.PI * 2 + (s % 2) * 0.06;
    const isOuter = s % 2 === 0;
    const segU = 8;
    const segV = 12;
    const cols = segU + 1;
    const rows = segV + 1;
    const pos = new Float32Array(cols * rows * 3);
    const uvs = new Float32Array(cols * rows * 2);
    const col = new Float32Array(cols * rows * 3);
    const idxArr: number[] = [];

    const len = isOuter ? 0.056 : 0.046;
    const maxW = isOuter ? 0.0155 : 0.0125;

    for (let j = 0; j < rows; j++) {
      const v = j / segV;
      const w = maxW * Math.pow(Math.sin(Math.PI * Math.pow(v, 0.54)), 0.80) * (1.0 - 0.28 * v);
      const rDist = 0.008 + v * len;

      // Exact berry upper shoulder height at `rDist` is ~ `0.003 -> -0.014`.
      // Keep sepal strictly above it: starts at +0.0055, arches gently over the shoulder (+0.006 -> +0.001),
      // then flicks organically upward at the pointed tip!
      const archOverShoulder = Math.sin(v * Math.PI * 0.85) * 0.0035 - Math.pow(v, 1.6) * 0.0055;
      const tipFlick = Math.pow(Math.max(0, v - 0.52) / 0.48, 2.0) * (isOuter ? 0.014 : 0.021);
      const yPos = 0.0055 + archOverShoulder + tipFlick;

      for (let i = 0; i < segU + 1; i++) {
        const u = i / segU;
        const sv = (u - 0.5) * 2;
        const k = j * cols + i;
        pos[k * 3] = sv * w;
        pos[k * 3 + 1] = yPos + sv * sv * 0.0020;
        pos[k * 3 + 2] = rDist;
        uvs[k * 2] = u;
        uvs[k * 2 + 1] = v;
        col[k * 3] = 0.86 + v * 0.10;
        col[k * 3 + 1] = 0.96;
        col[k * 3 + 2] = 0.80;
      }
    }
    for (let j = 0; j < segV; j++) {
      for (let i = 0; i < segU; i++) {
        const a = j * cols + i;
        const b = a + 1;
        const c = a + cols;
        const d = c + 1;
        idxArr.push(a, c, b, b, c, d);
      }
    }
    const sepal = new THREE.BufferGeometry();
    sepal.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    sepal.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
    sepal.setAttribute("color", new THREE.BufferAttribute(col, 3));
    sepal.setIndex(idxArr);
    sepal.rotateZ(((s % 3) - 1) * 0.06);
    sepal.rotateY(angle);
    sepal.computeVertexNormals();
    parts.push(sepal);
  }

  const merged = mergeGeometries(parts, false);
  parts.forEach((p) => p.dispose());
  return merged;
}

/**
 * High-Clearance Arching Fruiting Truss Peduncle:
 * Rises cleanly UP over the rolled white gutter lip (y = +0.165 at z = 0.22) and extends
 * outward to z = 0.355 (y = +0.095) so hanging strawberries clear the outer gutter wall (0.306)
 * by a wide margin with ZERO clipping!
 */
function createTrussPedunclePrototype(): THREE.BufferGeometry {
  const curve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, -0.018, 0),
    new THREE.Vector3(0, 0.145, 0.09),
    new THREE.Vector3(0, 0.175, 0.23),
    new THREE.Vector3(0, 0.098, 0.355),
  ]);
  const geo = new THREE.TubeGeometry(curve, 24, 0.0052, 8, false);
  ensureVertexColors(geo, 0.46, 0.64, 0.28);
  return geo;
}

// ============================================================================
// 3. PLANT & INSTANCE DESCRIPTORS
// ============================================================================

interface LeafDescriptor {
  variant: 0 | 1 | 2;
  instanceIdx: number;
  crownPos: THREE.Vector3;
  azimuth: number;
  birthGrowth: number;
  fullGrowth: number;
  maxScale: number;
  basePitch: number;
  maturePitchAdd: number;
  swayPhase: number;
  youngColor: THREE.Color;
  matureColor: THREE.Color;
}

interface CotyledonDescriptor {
  instanceIdx: number;
  crownPos: THREE.Vector3;
  azimuth: number;
  maxScale: number;
}

interface TrussItemDescriptor {
  peduncleIdx: number;
  crownPos: THREE.Vector3;
  azimuth: number;
  birthGrowth: number;
  kind: "blossom" | "berry";
  blossomIdx?: number;
  berryIdx?: number;
  ripenessBias: number;
  maxReachScale: number;
  berryScale: number;
  swayPhase: number;
}

export interface SmartFarmSystem {
  root: THREE.Group;
  heroPlantAnchor: THREE.Vector3;
  updateGrowth: (growthLevel: number, timeSec: number) => void;
  dispose: () => void;
}

// ============================================================================
// 4. MAIN 3D SMART FARM BUILDER
// ============================================================================

export function createSmartFarmEnvironment(
  maxAniso: number,
  envTexture: THREE.Texture | null,
  sunDirWorld: THREE.Vector3,
): SmartFarmSystem {
  const root = new THREE.Group();
  const disposables: Array<{ dispose: () => void }> = [];

  const leafTex = createLeafPbrTextures(maxAniso);
  const berryTex = createStrawberrySkinTextures(maxAniso);
  const peatTex = createWetCocoPeatTextures(maxAniso);
  const floorTex = createGreenhouseFloorTexture(maxAniso);
  const workbenchTex = createWorkbenchTopTexture(maxAniso);
  const gutterTex = createWhiteGutterTextures(maxAniso);
  const crownShadowTex = createCrownContactShadowTexture();
  disposables.push(
    leafTex.map,
    leafTex.normalMap,
    leafTex.roughnessMap,
    berryTex.map,
    berryTex.normalMap,
    berryTex.roughnessMap,
    peatTex.map,
    peatTex.normalMap,
    peatTex.roughnessMap,
    floorTex,
    workbenchTex,
    gutterTex.map,
    gutterTex.roughnessMap,
    gutterTex.bumpMap,
    crownShadowTex,
  );

  // --------------------------------------------------------------------------
  // A. ARCHITECTURAL & BOTANICAL PBR MATERIALS
  // --------------------------------------------------------------------------
  const aluminumMat = new THREE.MeshStandardMaterial({
    color: "#C4CBD0",
    roughness: 0.30,
    metalness: 0.82,
    envMap: envTexture,
    envMapIntensity: 0.60,
  });

  const darkSteelMat = new THREE.MeshStandardMaterial({
    color: "#32373D",
    roughness: 0.46,
    metalness: 0.66,
    envMap: envTexture,
    envMapIntensity: 0.35,
  });

  const whiteGutterMat = new THREE.MeshPhysicalMaterial({
    map: gutterTex.map,
    roughnessMap: gutterTex.roughnessMap,
    bumpMap: gutterTex.bumpMap,
    bumpScale: 0.0025,
    color: "#F3F2EC",
    roughness: 0.42,
    metalness: 0.04,
    clearcoat: 0.20,
    clearcoatRoughness: 0.36,
    envMap: envTexture,
    envMapIntensity: 0.20,
  });

  const wetPeatMat = new THREE.MeshStandardMaterial({
    map: peatTex.map,
    normalMap: peatTex.normalMap,
    normalScale: new THREE.Vector2(0.95, 0.95),
    roughnessMap: peatTex.roughnessMap,
    roughness: 0.95,
    metalness: 0.0,
  });

  const dripTubeMat = new THREE.MeshStandardMaterial({
    color: "#1B1E22",
    roughness: 0.34,
    metalness: 0.08,
    envMap: envTexture,
    envMapIntensity: 0.28,
  });

  const dripStakeMat = new THREE.MeshStandardMaterial({
    color: "#28313A",
    roughness: 0.40,
    metalness: 0.14,
  });

  const glassPaneMat = new THREE.MeshPhysicalMaterial({
    color: "#EEF4F0",
    roughness: 0.10,
    metalness: 0.0,
    transparent: true,
    opacity: 0.20,
    reflectivity: 0.88,
    envMap: envTexture,
    envMapIntensity: 0.75,
    side: THREE.DoubleSide,
    depthWrite: false,
  });

  const ledDiffuserMat = new THREE.MeshStandardMaterial({
    color: "#EAE4DC",
    emissive: new THREE.Color("#FFE4D6"),
    emissiveIntensity: 0.0,
    roughness: 0.28,
    metalness: 0.05,
  });

  // Botanical Leaf PBR + Custom Backlit Subsurface Scattering (SSS) Shader Injection
  const sssUniforms = {
    uSunDirWorld: { value: sunDirWorld.clone().normalize() },
    uSssStrength: { value: 0.65 },
  };

  const leafMat = new THREE.MeshPhysicalMaterial({
    map: leafTex.map,
    normalMap: leafTex.normalMap,
    normalScale: new THREE.Vector2(0.82, 0.82),
    roughnessMap: leafTex.roughnessMap,
    roughness: 0.64,
    metalness: 0.0,
    clearcoat: 0.0,
    sheen: 0.28,
    sheenRoughness: 0.72,
    sheenColor: new THREE.Color("#A8C66C"),
    vertexColors: true,
    side: THREE.DoubleSide,
    envMap: envTexture,
    envMapIntensity: 0.10,
  });

  leafMat.onBeforeCompile = (shader) => {
    shader.uniforms.uSunDirWorld = sssUniforms.uSunDirWorld;
    shader.uniforms.uSssStrength = sssUniforms.uSssStrength;

    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
        varying vec3 vWorldPosLeaf;
        varying vec2 vLeafUv;`,
      )
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
        vLeafUv = uv;
        vec4 wpLeaf = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          wpLeaf = instanceMatrix * wpLeaf;
        #endif
        wpLeaf = modelMatrix * wpLeaf;
        vWorldPosLeaf = wpLeaf.xyz;`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
        uniform vec3 uSunDirWorld;
        uniform float uSssStrength;
        varying vec3 vWorldPosLeaf;
        varying vec2 vLeafUv;`,
      )
      .replace(
        "#include <opaque_fragment>",
        `
        // Subsurface Scattering (SSS): warm golden-chartreuse chlorophyll translucency across thin lamina!
        vec3 viewToCam = normalize(cameraPosition - vWorldPosLeaf);
        float backSun = pow(clamp(dot(viewToCam, -uSunDirWorld), 0.0, 1.0), 1.9);
        float wrapLight = clamp(dot(normal, uSunDirWorld) * 0.5 + 0.5, 0.0, 1.0);
        float grazing = pow(clamp(1.0 - abs(dot(normal, viewToCam)), 0.0, 1.0), 2.0) * 0.38;
        float midribShadow = 1.0 - 0.52 * exp(-pow(abs(vLeafUv.x - 0.5) * 18.0, 2.0));
        float laminaThin = smoothstep(0.03, 0.28, vLeafUv.y) * midribShadow;
        vec3 sssTint = vec3(0.54, 0.72, 0.14) * diffuseColor.rgb;
        outgoingLight += sssTint * (backSun * 1.05 + grazing + wrapLight * 0.22) * laminaThin * uSssStrength;

        // Paler matte abaxial underside
        if (!gl_FrontFacing) {
          outgoingLight = mix(outgoingLight, outgoingLight * vec3(0.90, 0.98, 0.92) + vec3(0.025, 0.04, 0.025), 0.48);
        }
        #include <opaque_fragment>`,
      );
  };

  const blossomMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.52,
    metalness: 0.0,
    side: THREE.DoubleSide,
    envMap: envTexture,
    envMapIntensity: 0.22,
  });

  const berryMat = new THREE.MeshPhysicalMaterial({
    map: berryTex.map,
    normalMap: berryTex.normalMap,
    normalScale: new THREE.Vector2(0.76, 0.76),
    roughnessMap: berryTex.roughnessMap,
    roughness: 0.24,
    metalness: 0.0,
    clearcoat: 0.52,
    clearcoatRoughness: 0.20,
    sheen: 0.22,
    sheenRoughness: 0.5,
    sheenColor: new THREE.Color("#CC2830"),
    // Low envMapIntensity prevents downward-facing berry tips from reflecting bright grey floor/sky!
    envMap: envTexture,
    envMapIntensity: 0.11,
  });

  const crownShadowMat = new THREE.MeshBasicMaterial({
    map: crownShadowTex,
    transparent: true,
    depthWrite: false,
    opacity: 0.88,
  });

  disposables.push(
    aluminumMat,
    darkSteelMat,
    whiteGutterMat,
    wetPeatMat,
    dripTubeMat,
    dripStakeMat,
    glassPaneMat,
    ledDiffuserMat,
    leafMat,
    blossomMat,
    berryMat,
    crownShadowMat,
  );

  // --------------------------------------------------------------------------
  // B. WORKBENCH TABLE (y = 0) & SUNLIT CONCRETE GREENHOUSE FLOOR (y = -1.55)
  // --------------------------------------------------------------------------
  const FLOOR_Y = -1.55;
  const BED_TOP_Y = -0.76;

  const TABLE_W = 3.32;
  const TABLE_D = 2.40;
  const TABLE_THICK = 0.072;
  const TABLE_Z_CENTER = 0.03;

  const tableTopGeo = new THREE.BoxGeometry(
    TABLE_W - 0.024,
    TABLE_THICK,
    TABLE_D - 0.024,
  );
  const tableTopMat = new THREE.MeshStandardMaterial({
    map: workbenchTex,
    roughness: 0.88,
    metalness: 0.0,
  });
  disposables.push(tableTopGeo, tableTopMat);
  const tableTopMesh = new THREE.Mesh(tableTopGeo, tableTopMat);
  tableTopMesh.position.set(0, -TABLE_THICK * 0.5, TABLE_Z_CENTER);
  tableTopMesh.receiveShadow = true;
  tableTopMesh.castShadow = true;
  root.add(tableTopMesh);

  const rimThick = 0.014;
  const rimH = TABLE_THICK + 0.003;
  const rimParts = [
    {
      w: TABLE_W,
      h: rimH,
      d: rimThick,
      x: 0,
      z: TABLE_Z_CENTER - TABLE_D * 0.5 + rimThick * 0.5,
    },
    {
      w: TABLE_W,
      h: rimH,
      d: rimThick,
      x: 0,
      z: TABLE_Z_CENTER + TABLE_D * 0.5 - rimThick * 0.5,
    },
    {
      w: rimThick,
      h: rimH,
      d: TABLE_D,
      x: -TABLE_W * 0.5 + rimThick * 0.5,
      z: TABLE_Z_CENTER,
    },
    {
      w: rimThick,
      h: rimH,
      d: TABLE_D,
      x: TABLE_W * 0.5 - rimThick * 0.5,
      z: TABLE_Z_CENTER,
    },
  ];
  for (const rp of rimParts) {
    const g = new THREE.BoxGeometry(rp.w, rp.h, rp.d);
    disposables.push(g);
    const m = new THREE.Mesh(g, aluminumMat);
    m.position.set(rp.x, -rimH * 0.5 - 0.0005, rp.z);
    m.castShadow = true;
    m.receiveShadow = true;
    root.add(m);
  }

  const legH = Math.abs(FLOOR_Y) - TABLE_THICK;
  const legGeo = new THREE.CylinderGeometry(0.032, 0.032, legH, 12);
  disposables.push(legGeo);
  for (const lx of [-1.42, 1.42]) {
    for (const lz of [-0.95, 0.98]) {
      const leg = new THREE.Mesh(legGeo, darkSteelMat);
      leg.position.set(lx, -TABLE_THICK - legH * 0.5, lz);
      leg.castShadow = true;
      root.add(leg);
    }
  }

  const floorGeo = new THREE.PlaneGeometry(28, 28);
  floorGeo.rotateX(-Math.PI / 2);
  const floorMat = new THREE.MeshStandardMaterial({
    map: floorTex,
    roughness: 0.84,
    metalness: 0.04,
  });
  disposables.push(floorGeo, floorMat);
  const floorMesh = new THREE.Mesh(floorGeo, floorMat);
  floorMesh.position.y = FLOOR_Y;
  floorMesh.receiveShadow = true;
  root.add(floorMesh);

  // Clean architectural walkway drainage grate strip along aisle between workbench and rear beds
  const trenchGeo = new THREE.PlaneGeometry(9.6, 0.20);
  trenchGeo.rotateX(-Math.PI / 2);
  disposables.push(trenchGeo);
  const trenchMesh = new THREE.Mesh(trenchGeo, darkSteelMat);
  trenchMesh.position.set(0, FLOOR_Y + 0.003, -1.26);
  trenchMesh.receiveShadow = true;
  root.add(trenchMesh);

  // --------------------------------------------------------------------------
  // C. NON-INTERSECTING ELEVATED WHITE HYDROPONIC GUTTERS (WITH END-CAPS & AISLES!)
  // --------------------------------------------------------------------------
  interface GutterSpec {
    id: string;
    axis: "x" | "z";
    centerX: number;
    centerZ: number;
    length: number;
    width: number;
    plantCount: number;
  }

  // Zero intersecting "+" gutters! Side beds end cleanly at z = -1.16 with molded white end-caps,
  // leaving a realistic 24cm service aisle before the full-width rear gutters at z = -1.72 and -2.58!
  const gutterSpecs: GutterSpec[] = [
    {
      id: "rear_primary",
      axis: "x",
      centerX: 0,
      centerZ: -1.70,
      length: 6.4,
      width: 0.54,
      plantCount: 13,
    },
    {
      id: "left_wing",
      axis: "z",
      centerX: -2.28,
      centerZ: 0.14,
      length: 2.52,
      width: 0.52,
      plantCount: 6,
    },
    {
      id: "right_wing",
      axis: "z",
      centerX: 2.28,
      centerZ: 0.14,
      length: 2.52,
      width: 0.52,
      plantCount: 6,
    },
    {
      id: "rear_far",
      axis: "x",
      centerX: 0,
      centerZ: -2.56,
      length: 7.4,
      width: 0.54,
      plantCount: 14,
    },
  ];

  function buildHydroponicGutterGroup(len: number, w: number): THREE.Group {
    const grp = new THREE.Group();
    const halfW = w * 0.5;
    const depth = 0.21;
    const wall = 0.018;
    const lip = 0.036;

    const shape = new THREE.Shape();
    shape.moveTo(-halfW - lip, -0.028);
    shape.lineTo(-halfW - lip, 0.010);
    shape.lineTo(-halfW, 0.016);
    shape.lineTo(-halfW * 0.85, -depth);
    shape.lineTo(halfW * 0.85, -depth);
    shape.lineTo(halfW, 0.016);
    shape.lineTo(halfW + lip, 0.010);
    shape.lineTo(halfW + lip, -0.028);
    shape.lineTo(halfW + lip - 0.012, -0.028);
    shape.lineTo(halfW + lip - 0.012, -0.002);
    shape.lineTo(halfW - wall, 0.003);
    shape.lineTo(halfW * 0.85 - wall, -depth + wall * 1.3);
    shape.lineTo(-halfW * 0.85 + wall, -depth + wall * 1.3);
    shape.lineTo(-halfW + wall, 0.003);
    shape.lineTo(-halfW - lip + 0.012, -0.002);
    shape.lineTo(-halfW - lip + 0.012, -0.028);
    shape.closePath();

    const geo = new THREE.ExtrudeGeometry(shape, {
      depth: len,
      bevelEnabled: true,
      bevelThickness: 0.004,
      bevelSize: 0.003,
      bevelSegments: 2,
      steps: 1,
    });
    geo.translate(0, 0, -len * 0.5);
    disposables.push(geo);
    const mesh = new THREE.Mesh(geo, whiteGutterMat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    grp.add(mesh);

    // Molded White End-Caps + Vertical Black PE Feed/Drain Riser Pipes at both ends of trough!
    const capGeo = new THREE.BoxGeometry(w + lip * 1.6, depth + 0.022, 0.022);
    const riserH = Math.abs(FLOOR_Y - BED_TOP_Y);
    const riserGeo = new THREE.CylinderGeometry(0.014, 0.014, riserH, 10);
    disposables.push(capGeo, riserGeo);

    for (const endSign of [-1, 1]) {
      const cap = new THREE.Mesh(capGeo, whiteGutterMat);
      cap.position.set(0, -depth * 0.5 + 0.006, endSign * (len * 0.5 + 0.008));
      cap.castShadow = true;
      cap.receiveShadow = true;
      grp.add(cap);

      const riser = new THREE.Mesh(riserGeo, dripTubeMat);
      riser.position.set(0.09, -riserH * 0.5 + 0.01, endSign * (len * 0.5 + 0.028));
      riser.castShadow = true;
      grp.add(riser);
    }

    return grp;
  }

  function buildContouredSubstrateGeo(
    len: number,
    innerW: number,
    seed: number,
  ): THREE.BufferGeometry {
    const segL = Math.max(24, Math.round(len * 10));
    const segW = 12;
    const geo = new THREE.PlaneGeometry(innerW, len, segW, segL);
    geo.rotateX(-Math.PI / 2);

    const pos = geo.attributes.position as THREE.BufferAttribute;
    const uv = geo.attributes.uv as THREE.BufferAttribute;
    const rand = makeRng(seed);

    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      const xNorm = Math.abs(x) / (innerW * 0.5);
      const mound = (1.0 - Math.pow(xNorm, 2.3)) * 0.028;
      const ripple =
        Math.sin(z * 6.5 + x * 8.5) * 0.005 + (rand() - 0.5) * 0.0045;
      pos.setY(i, mound + ripple - 0.014);
      uv.setXY(i, (x / innerW + 0.5) * 1.4, (z / innerW) * 1.4);
    }
    geo.computeVertexNormals();
    disposables.push(geo);
    return geo;
  }

  const allCrownCenters: Array<{
    pos: THREE.Vector3;
    bedId: string;
    inwardYaw: number;
  }> = [];

  let heroPlantAnchor = new THREE.Vector3(-0.68, BED_TOP_Y, -1.62);
  const stanchionH = BED_TOP_Y - 0.21 - FLOOR_Y;
  const stanchionGeo = new THREE.CylinderGeometry(0.024, 0.026, stanchionH, 10);
  const crossBracketGeo = new THREE.BoxGeometry(0.48, 0.024, 0.036);
  const crownCollarGeo = new THREE.CylinderGeometry(0.020, 0.038, 0.038, 10);
  const shadowDecalGeo = new THREE.PlaneGeometry(0.18, 0.18);
  shadowDecalGeo.rotateX(-Math.PI / 2);
  const wetDropDecalGeo = new THREE.PlaneGeometry(0.085, 0.085);
  wetDropDecalGeo.rotateX(-Math.PI / 2);
  const stakeGeo = new THREE.ConeGeometry(0.0085, 0.068, 6);
  stakeGeo.rotateX(Math.PI);

  disposables.push(
    stanchionGeo,
    crossBracketGeo,
    crownCollarGeo,
    shadowDecalGeo,
    wetDropDecalGeo,
    stakeGeo,
  );

  const crownRng = makeRng(20261226);

  for (const bed of gutterSpecs) {
    const bedGroup = new THREE.Group();
    bedGroup.position.set(bed.centerX, BED_TOP_Y, bed.centerZ);
    if (bed.axis === "x") {
      bedGroup.rotation.y = Math.PI / 2;
    }
    root.add(bedGroup);

    const trough = buildHydroponicGutterGroup(bed.length, bed.width);
    bedGroup.add(trough);

    const subGeo = buildContouredSubstrateGeo(
      bed.length - 0.02,
      bed.width - 0.04,
      bed.plantCount * 977 + Math.round(Math.abs(bed.centerZ * 100)),
    );
    const subMesh = new THREE.Mesh(subGeo, wetPeatMat);
    subMesh.receiveShadow = true;
    bedGroup.add(subMesh);

    const numSupports = Math.max(2, Math.round(bed.length / 1.25));
    for (let s = 0; s <= numSupports; s++) {
      const lz = -bed.length * 0.43 + (s / numSupports) * (bed.length * 0.86);
      const post = new THREE.Mesh(stanchionGeo, aluminumMat);
      post.position.set(0, -0.21 - stanchionH * 0.5, lz);
      post.castShadow = true;
      bedGroup.add(post);

      const bracket = new THREE.Mesh(crossBracketGeo, darkSteelMat);
      bracket.position.set(0, -0.215, lz);
      bedGroup.add(bracket);
    }

    // Dual Matte-Black 16mm PE Main Drip Lines positioned along the outer substrate margin (dx = ±0.185)
    // so the entire continuous irrigation manifold & barbed tees stay clearly visible!
    const dripPipeGeo = new THREE.CylinderGeometry(
      0.0092,
      0.0092,
      bed.length + 0.04,
      10,
    );
    dripPipeGeo.rotateX(Math.PI / 2);
    const barbTeeGeo = new THREE.CylinderGeometry(0.0122, 0.0122, 0.022, 8);
    barbTeeGeo.rotateX(Math.PI / 2);
    disposables.push(dripPipeGeo, barbTeeGeo);
    for (const dx of [-0.185, 0.185]) {
      const pipe = new THREE.Mesh(dripPipeGeo, dripTubeMat);
      pipe.position.set(dx, 0.028, 0);
      pipe.castShadow = true;
      pipe.receiveShadow = true;
      bedGroup.add(pipe);
    }

    const margin = 0.24;
    const usableLen = bed.length - margin * 2;
    for (let p = 0; p < bed.plantCount; p++) {
      const frac = bed.plantCount > 1 ? p / (bed.plantCount - 1) : 0.5;
      const localZ =
        -usableLen * 0.5 + frac * usableLen + (crownRng() - 0.5) * 0.03;
      // Staggered double-row zig-zag planting (`rowSign = -1` sits toward +Z front lip on rear_primary!)
      const rowSign = p % 2 === 0 ? -1 : 1;
      const localX = rowSign * (0.082 + crownRng() * 0.018);
      const localY = 0.010;

      // Grounding Contact AO Ring under Crown
      const aoDecal = new THREE.Mesh(shadowDecalGeo, crownShadowMat);
      aoDecal.position.set(localX, localY + 0.0025, localZ);
      aoDecal.renderOrder = 1;
      bedGroup.add(aoDecal);

      // Fibrous Root-Crown Collar embedded into wet peat (zero floating!)
      const collar = new THREE.Mesh(crownCollarGeo, wetPeatMat);
      collar.position.set(localX, localY - 0.004, localZ);
      collar.rotation.set(
        (crownRng() - 0.5) * 0.12,
        crownRng() * Math.PI,
        (crownRng() - 0.5) * 0.12,
      );
      collar.castShadow = true;
      collar.receiveShadow = true;
      bedGroup.add(collar);

      // 4mm Micro-Drip Spaghetti Tube + Barbed Tee Collar + Angled Arrow Drip Stake + Wet Moisture Spot!
      const pipeX = rowSign * 0.185;
      const stakeX = localX + rowSign * 0.040;
      const stakeZ = localZ - 0.040;

      const tee = new THREE.Mesh(barbTeeGeo, dripStakeMat);
      tee.position.set(pipeX, 0.028, localZ - 0.082);
      bedGroup.add(tee);

      const microCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(pipeX, 0.029, localZ - 0.082),
        new THREE.Vector3(
          (pipeX + stakeX) * 0.5 + rowSign * 0.012,
          0.058,
          localZ - 0.060,
        ),
        new THREE.Vector3(stakeX, 0.032, stakeZ),
      ]);
      const microGeo = new THREE.TubeGeometry(microCurve, 8, 0.0030, 5, false);
      disposables.push(microGeo);
      const microMesh = new THREE.Mesh(microGeo, dripTubeMat);
      microMesh.castShadow = true;
      bedGroup.add(microMesh);

      const stake = new THREE.Mesh(stakeGeo, dripStakeMat);
      stake.position.set(stakeX, 0.007, stakeZ);
      stake.rotation.z = -rowSign * 0.20;
      stake.castShadow = true;
      bedGroup.add(stake);

      // Wet dark capillary moisture spot right around the arrow stake insertion point
      const wetSpot = new THREE.Mesh(wetDropDecalGeo, crownShadowMat);
      wetSpot.position.set(stakeX, localY + 0.002, stakeZ);
      wetSpot.renderOrder = 1;
      bedGroup.add(wetSpot);

      const worldPos = new THREE.Vector3(localX, localY, localZ);
      if (bed.axis === "x") {
        worldPos.set(
          bed.centerX + localZ,
          BED_TOP_Y + localY,
          bed.centerZ - localX,
        );
      } else {
        worldPos.set(
          bed.centerX + localX,
          BED_TOP_Y + localY,
          bed.centerZ + localZ,
        );
      }

      let inwardYaw = 0;
      if (bed.id === "rear_primary" || bed.id === "rear_far") {
        // Front sub-row (`rowSign === -1` -> larger world Z, closer to diary) drapes forward (+Z);
        // Back sub-row drapes slightly forward/diagonal so berries stay visible over white gutter lips!
        inwardYaw = rowSign < 0 ? 0 : 0.35;
      } else if (bed.id === "left_wing") {
        inwardYaw = Math.PI / 2;
      } else if (bed.id === "right_wing") {
        inwardYaw = -Math.PI / 2;
      }

      allCrownCenters.push({ pos: worldPos, bedId: bed.id, inwardYaw });

      // Front-row hero crown (`rowSign < 0` -> closer to front white gutter lip!) near x ≈ -1.04
      if (
        bed.id === "rear_primary" &&
        rowSign < 0 &&
        Math.abs(worldPos.x - -1.04) < Math.abs(heroPlantAnchor.x - -1.04)
      ) {
        heroPlantAnchor = worldPos.clone();
      }
    }
  }

  // --------------------------------------------------------------------------
  // D. GLASSHOUSE ALUMINUM MULLIONS, GLASS WALLS & HORTICULTURAL LED BARS
  //    (Eaves at Y = 5.4 -> high ABOVE the y = 4.78 camera so rafters NEVER cross the diary!)
  // --------------------------------------------------------------------------
  const glasshouseGroup = new THREE.Group();
  root.add(glasshouseGroup);

  const WALL_Z = -3.45;
  const SIDE_X = 3.65;
  const EAVE_Y = 5.45;
  const RIDGE_Y = 6.95;

  const mullionPostGeo = new THREE.BoxGeometry(0.055, EAVE_Y - FLOOR_Y, 0.072);
  const transomBarGeo = new THREE.BoxGeometry(SIDE_X * 2, 0.046, 0.058);
  disposables.push(mullionPostGeo, transomBarGeo);

  for (let x = -3.3; x <= 3.31; x += 1.32) {
    const post = new THREE.Mesh(mullionPostGeo, aluminumMat);
    post.position.set(x, (EAVE_Y + FLOOR_Y) * 0.5, WALL_Z);
    post.castShadow = true;
    glasshouseGroup.add(post);
  }
  for (const ty of [-0.42, 0.04, 0.62, 1.45, 2.65]) {
    const bar = new THREE.Mesh(transomBarGeo, aluminumMat);
    bar.position.set(0, ty, WALL_Z);
    bar.castShadow = true;
    glasshouseGroup.add(bar);
  }

  const sideTransomGeo = new THREE.BoxGeometry(0.058, 0.046, 6.8);
  const rafterLen = Math.hypot(SIDE_X, RIDGE_Y - EAVE_Y);
  const rafterAngle = Math.atan2(RIDGE_Y - EAVE_Y, SIDE_X);
  const rafterGeo = new THREE.BoxGeometry(rafterLen, 0.056, 0.050);
  disposables.push(sideTransomGeo, rafterGeo);

  for (const sx of [-SIDE_X, SIDE_X]) {
    for (let z = -3.45; z <= 2.4; z += 1.46) {
      const sPost = new THREE.Mesh(mullionPostGeo, aluminumMat);
      sPost.position.set(sx, (EAVE_Y + FLOOR_Y) * 0.5, z);
      glasshouseGroup.add(sPost);

      const rafter = new THREE.Mesh(rafterGeo, aluminumMat);
      rafter.position.set(sx * 0.5, (EAVE_Y + RIDGE_Y) * 0.5, z);
      rafter.rotation.z = sx < 0 ? rafterAngle : -rafterAngle;
      glasshouseGroup.add(rafter);
    }
    for (const ty of [-0.65, 0.45]) {
      const sBar = new THREE.Mesh(sideTransomGeo, aluminumMat);
      sBar.position.set(sx, ty, -0.5);
      glasshouseGroup.add(sBar);
    }
  }

  const rearGlassGeo = new THREE.PlaneGeometry(SIDE_X * 2, EAVE_Y - FLOOR_Y);
  disposables.push(rearGlassGeo);
  const rearGlass = new THREE.Mesh(rearGlassGeo, glassPaneMat);
  rearGlass.position.set(0, (EAVE_Y + FLOOR_Y) * 0.5, WALL_Z - 0.025);
  glasshouseGroup.add(rearGlass);

  // Warm Morning Sunlit Glasshouse Backdrop Canvas outside the glass wall (gives natural golden-hour
  // window gradient & soft distant foliage haze in out-of-focus macro shots!)
  const skyCanvas = document.createElement("canvas");
  skyCanvas.width = 256;
  skyCanvas.height = 256;
  const sCtx = skyCanvas.getContext("2d")!;
  const skyGrad = sCtx.createLinearGradient(0, 0, 256, 240);
  skyGrad.addColorStop(0.0, "#F6EAD2"); // Warm golden low morning sun glow on upper-left
  skyGrad.addColorStop(0.42, "#E8ECDF");
  skyGrad.addColorStop(1.0, "#CBD7C8"); // Soft sage-green distant greenhouse garden tone below
  sCtx.fillStyle = skyGrad;
  sCtx.fillRect(0, 0, 256, 256);
  // Subtle blurred distant greenhouse tree/foliage silhouette band outside the glass
  const foliageBand = sCtx.createLinearGradient(0, 145, 0, 235);
  foliageBand.addColorStop(0, "rgba(128, 152, 112, 0.0)");
  foliageBand.addColorStop(0.45, "rgba(108, 134, 92, 0.24)");
  foliageBand.addColorStop(1, "rgba(96, 118, 84, 0.32)");
  sCtx.fillStyle = foliageBand;
  sCtx.fillRect(0, 145, 256, 95);

  const skyTex = new THREE.CanvasTexture(skyCanvas);
  skyTex.colorSpace = THREE.SRGBColorSpace;
  const skyBackdropGeo = new THREE.PlaneGeometry(14.0, EAVE_Y - FLOOR_Y + 2.0);
  const skyBackdropMat = new THREE.MeshBasicMaterial({
    map: skyTex,
    fog: false,
  });
  disposables.push(skyTex, skyBackdropGeo, skyBackdropMat);
  const skyBackdrop = new THREE.Mesh(skyBackdropGeo, skyBackdropMat);
  skyBackdrop.position.set(0, (EAVE_Y + FLOOR_Y) * 0.5, WALL_Z - 0.35);
  glasshouseGroup.add(skyBackdrop);

  // Slim Suspended Horticultural LED Grow-Light Bars (positioned cleanly behind/beside beds,
  // and softly visible in the upper bokeh background of macro shots!)
  const ledBarsConfig = [
    { x: 0, y: -0.14, z: -2.10, len: 6.4, axis: "x" as const, tiltX: 0.38, tiltZ: 0 },
    { x: 0, y: -0.02, z: -2.88, len: 7.4, axis: "x" as const, tiltX: 0.32, tiltZ: 0 },
    { x: -2.72, y: 0.05, z: 0.14, len: 2.5, axis: "z" as const, tiltX: 0, tiltZ: -0.36 },
    { x: 2.72, y: 0.05, z: 0.14, len: 2.5, axis: "z" as const, tiltX: 0, tiltZ: 0.36 },
  ];

  const cableGeo = new THREE.CylinderGeometry(0.0032, 0.0032, 4.8, 5);
  disposables.push(cableGeo);

  for (const lb of ledBarsConfig) {
    const fixtureGroup = new THREE.Group();
    fixtureGroup.position.set(lb.x, lb.y, lb.z);

    const housingGeo =
      lb.axis === "x"
        ? new THREE.BoxGeometry(lb.len, 0.030, 0.068)
        : new THREE.BoxGeometry(0.068, 0.030, lb.len);
    const diffuserGeo =
      lb.axis === "x"
        ? new THREE.BoxGeometry(lb.len - 0.06, 0.008, 0.044)
        : new THREE.BoxGeometry(0.044, 0.008, lb.len - 0.06);
    disposables.push(housingGeo, diffuserGeo);

    const housing = new THREE.Mesh(housingGeo, aluminumMat);
    housing.castShadow = true;
    const diffuser = new THREE.Mesh(diffuserGeo, ledDiffuserMat);
    diffuser.position.y = -0.016;

    const head = new THREE.Group();
    head.rotation.set(lb.tiltX, 0, lb.tiltZ);
    head.add(housing, diffuser);
    fixtureGroup.add(head);

    for (const s of [-0.36, 0.36]) {
      const wire = new THREE.Mesh(cableGeo, darkSteelMat);
      if (lb.axis === "x") wire.position.set(lb.len * s, 2.4, 0);
      else wire.position.set(0, 2.4, lb.len * s);
      fixtureGroup.add(wire);
    }

    glasshouseGroup.add(fixtureGroup);
  }

  const growLightRear = new THREE.PointLight("#FFE0D4", 0.0, 4.8, 1.5);
  growLightRear.position.set(-0.45, 0.12, -1.82);
  root.add(growLightRear);

  const growLightLeft = new THREE.PointLight("#FFE2D6", 0.0, 3.8, 1.5);
  growLightLeft.position.set(-2.30, 0.10, 0.10);
  root.add(growLightLeft);

  const growLightRight = new THREE.PointLight("#FFE2D6", 0.0, 3.8, 1.5);
  growLightRight.position.set(2.30, 0.10, 0.10);
  root.add(growLightRight);

  // --------------------------------------------------------------------------
  // E. BATCHED INSTANCED BOTANICAL SYSTEM (DISTINCT 4-STAGE PROGRESSION)
  // --------------------------------------------------------------------------
  const leafProtos = [
    createTrifoliateLeafPrototype(0),
    createTrifoliateLeafPrototype(1),
    createTrifoliateLeafPrototype(2),
  ];
  const cotyledonProto = createCotyledonSproutPrototype();
  const peduncleProto = createTrussPedunclePrototype();
  const blossomProto = createStrawberryBlossomPrototype();
  const berryProto = createSculptedBerryBodyPrototype();
  const calyxProto = createBerryCalyxPrototype();

  disposables.push(
    ...leafProtos,
    cotyledonProto,
    peduncleProto,
    blossomProto,
    berryProto,
    calyxProto,
  );

  const LEAVES_PER_PLANT = 11;
  const leafDescriptors: LeafDescriptor[] = [];
  const cotyledonDescriptors: CotyledonDescriptor[] = [];
  const trussDescriptors: TrussItemDescriptor[] = [];

  const variantCounts: [number, number, number] = [0, 0, 0];
  let blossomCount = 0;
  let berryCount = 0;

  const botRng = makeRng(771239);

  // Rich natural sunlit chlorophyll greens (varied across young, sun-exposed, and shaded lower leaves)
  const sproutPalette = [
    new THREE.Color("#7FA341"),
    new THREE.Color("#759A3B"),
    new THREE.Color("#88AA48"),
  ];
  const maturePalette = [
    new THREE.Color("#486F2E"),
    new THREE.Color("#527A34"),
    new THREE.Color("#3D6227"),
    new THREE.Color("#5A823B"),
    new THREE.Color("#43692B"),
  ];

  for (let pIdx = 0; pIdx < allCrownCenters.length; pIdx++) {
    const crown = allCrownCenters[pIdx];
    const plantVigor = 0.90 + botRng() * 0.22;
    const baseAzimuth = botRng() * Math.PI * 2;

    cotyledonDescriptors.push({
      instanceIdx: pIdx,
      crownPos: crown.pos,
      azimuth: baseAzimuth,
      maxScale: 0.62 + botRng() * 0.66,
    });

    // Leaves start emerging AFTER g = 0.13 so `farm_empty` (g = 0.08) shows ONLY tiny germinating cotyledons!
    // At `farm_mid` (g = 0.50), 5-6 mid-sized leaves form crisp individual rosettes.
    // At `farm_full` (g = 0.96), all 11 leaves create a lush full canopy!
    for (let l = 0; l < LEAVES_PER_PLANT; l++) {
      const variant = (l < 3 ? 0 : l < 7 ? 1 : 2) as 0 | 1 | 2;
      const instIdx = variantCounts[variant]++;

      const birth =
        0.135 + (l / (LEAVES_PER_PLANT - 1)) * 0.62 + (botRng() - 0.5) * 0.025;
      const span = 0.20 + (l / LEAVES_PER_PLANT) * 0.12;

      const goldenAz = baseAzimuth + l * 2.39996 + (botRng() - 0.5) * 0.22;
      const yCol = sproutPalette[(pIdx + l) % sproutPalette.length].clone();
      const mCol = maturePalette[(pIdx * 3 + l) % maturePalette.length].clone();
      mCol.offsetHSL(
        (botRng() - 0.5) * 0.022,
        (botRng() - 0.5) * 0.05,
        (botRng() - 0.5) * 0.04,
      );

      leafDescriptors.push({
        variant,
        instanceIdx: instIdx,
        crownPos: crown.pos,
        azimuth: goldenAz,
        birthGrowth: clamp(birth, 0.13, 0.78),
        fullGrowth: clamp(birth + span, 0.28, 0.97),
        maxScale:
          plantVigor *
          (0.82 + (l < 6 ? l * 0.065 : 0.34) + (botRng() - 0.5) * 0.08),
        basePitch: -0.16 + (l / LEAVES_PER_PLANT) * 0.26,
        maturePitchAdd: 0.16 + (l / LEAVES_PER_PLANT) * 0.24,
        swayPhase: botRng() * Math.PI * 2,
        youngColor: yCol,
        matureColor: mCol,
      });
    }

    const lipYaw = crown.inwardYaw;
    const isBackSubRow =
      (crown.bedId === "rear_primary" || crown.bedId === "rear_far") &&
      Math.abs(lipYaw) > 0.1;

    // Natural selective flowering (1 primary blossom on ~75% of crowns + occasional secondary bud)
    // Avoids artificial "white polka-dot carpet" while keeping flowering clearly readable!
    const numBlossoms = pIdx % 4 === 2 ? 0 : pIdx % 3 === 0 ? 2 : 1;
    for (let b = 0; b < numBlossoms; b++) {
      const pedIdx = trussDescriptors.length;
      const blosIdx = blossomCount++;
      trussDescriptors.push({
        peduncleIdx: pedIdx,
        crownPos: crown.pos,
        azimuth: lipYaw + (b === 0 ? 0.52 : -0.68) + (botRng() - 0.5) * 0.22,
        birthGrowth: 0.49 + b * 0.14 + (botRng() - 0.5) * 0.03,
        kind: "blossom",
        blossomIdx: blosIdx,
        ripenessBias: 0,
        maxReachScale: plantVigor * (b === 0 ? 0.86 : 0.68) * (0.92 + botRng() * 0.16),
        berryScale: 1,
        swayPhase: botRng() * Math.PI * 2,
      });
    }

    // 3 Well-Separated Staggered Strawberries arching cleanly OVER and OUTSIDE the white gutter lip!
    // Wider angular spread (-0.42, +0.02, +0.44) + distinct reaches prevent berry-to-berry mesh overlap!
    const berryLipYaw = isBackSubRow ? Math.PI : lipYaw;
    const berryRanks = [
      { azOff: 0.02, birth: 0.66, bias: 0.08, bScale: 1.10, reach: 1.09 }, // King glossy deep-crimson berry
      { azOff: -0.44, birth: 0.71, bias: -0.10, bScale: 0.90, reach: 1.00 }, // Secondary coral-blush berry
      { azOff: 0.44, birth: 0.76, bias: -0.26, bScale: 0.72, reach: 0.95 }, // Young chartreuse-cream unripe berry
    ];

    for (const br of berryRanks) {
      const pedIdx = trussDescriptors.length;
      const berIdx = berryCount++;
      trussDescriptors.push({
        peduncleIdx: pedIdx,
        crownPos: crown.pos,
        azimuth: berryLipYaw + br.azOff + (botRng() - 0.5) * 0.08,
        birthGrowth: br.birth + (botRng() - 0.5) * 0.02,
        kind: "berry",
        berryIdx: berIdx,
        ripenessBias: br.bias + (botRng() - 0.5) * 0.03,
        maxReachScale: plantVigor * br.reach,
        berryScale: plantVigor * br.bScale,
        swayPhase: botRng() * Math.PI * 2,
      });
    }
  }

  const cotyledonInst = new THREE.InstancedMesh(
    cotyledonProto,
    leafMat,
    cotyledonDescriptors.length,
  );
  cotyledonInst.castShadow = true;
  cotyledonInst.receiveShadow = true;
  cotyledonInst.frustumCulled = false;
  root.add(cotyledonInst);

  const leafInstMeshes = [0, 1, 2].map((v) => {
    const im = new THREE.InstancedMesh(leafProtos[v], leafMat, variantCounts[v]);
    im.castShadow = true;
    im.receiveShadow = true;
    im.frustumCulled = false;
    root.add(im);
    return im;
  });

  const peduncleInst = new THREE.InstancedMesh(
    peduncleProto,
    leafMat,
    trussDescriptors.length,
  );
  peduncleInst.castShadow = true;
  peduncleInst.receiveShadow = true;
  peduncleInst.frustumCulled = false;
  root.add(peduncleInst);

  const blossomInst = new THREE.InstancedMesh(
    blossomProto,
    blossomMat,
    blossomCount,
  );
  blossomInst.castShadow = true;
  blossomInst.receiveShadow = true;
  blossomInst.frustumCulled = false;
  root.add(blossomInst);

  const berryInst = new THREE.InstancedMesh(berryProto, berryMat, berryCount);
  berryInst.castShadow = true;
  berryInst.receiveShadow = true;
  berryInst.frustumCulled = false;
  root.add(berryInst);

  const calyxMat = new THREE.MeshStandardMaterial({
    map: leafTex.map,
    normalMap: leafTex.normalMap,
    color: "#4A7230",
    roughness: 0.54,
    metalness: 0.0,
    side: THREE.DoubleSide,
  });
  disposables.push(calyxMat);
  const calyxInst = new THREE.InstancedMesh(calyxProto, calyxMat, berryCount);
  calyxInst.castShadow = true;
  calyxInst.receiveShadow = true;
  calyxInst.frustumCulled = false;
  root.add(calyxInst);

  const dummyMat = new THREE.Matrix4();
  const dummyQuat = new THREE.Quaternion();
  const dummyEuler = new THREE.Euler();
  const dummyScale = new THREE.Vector3();
  const dummyCol = new THREE.Color();
  const tipLocal = new THREE.Vector3();

  const colUnripe = new THREE.Color("#C2D288");
  const colBlush = new THREE.Color("#E86E5C");
  const colRipe = new THREE.Color("#B61B22");

  const zeroMatrix = new THREE.Matrix4().makeScale(0, 0, 0);

  for (let i = 0; i < cotyledonDescriptors.length; i++) {
    cotyledonInst.setColorAt(i, sproutPalette[0]);
  }
  for (let v = 0; v < 3; v++) {
    for (let i = 0; i < variantCounts[v]; i++) {
      leafInstMeshes[v].setColorAt(i, maturePalette[0]);
    }
  }
  for (let i = 0; i < trussDescriptors.length; i++) {
    peduncleInst.setColorAt(i, sproutPalette[1]);
  }
  for (let i = 0; i < berryCount; i++) {
    berryInst.setColorAt(i, colRipe);
  }

  function updateGrowth(growthLevel: number, timeSec: number): void {
    const g = clamp01(growthLevel);

    sssUniforms.uSssStrength.value = 0.45 + smoothstep(0.20, 0.95, g) * 0.52;

    const ledPower = smoothstep(0.45, 0.90, g);
    ledDiffuserMat.emissiveIntensity = ledPower * 1.45;
    growLightRear.intensity = ledPower * 0.52;
    growLightLeft.intensity = ledPower * 0.36;
    growLightRight.intensity = ledPower * 0.36;

    // 1) Germinating Cotyledon Sprouts (0.00 -> 1.00)
    for (const cot of cotyledonDescriptors) {
      const sproutT = smoothstep(0.0, 0.12, g);
      const s = cot.maxScale * (0.48 + 0.55 * sproutT);
      dummyEuler.set(0, cot.azimuth, 0);
      dummyQuat.setFromEuler(dummyEuler);
      dummyScale.set(s, s, s);
      dummyMat.compose(cot.crownPos, dummyQuat, dummyScale);
      cotyledonInst.setMatrixAt(cot.instanceIdx, dummyMat);
    }
    cotyledonInst.instanceMatrix.needsUpdate = true;

    // 2) Trifoliate Serrated Strawberry Leaves
    for (const ld of leafDescriptors) {
      const im = leafInstMeshes[ld.variant];
      if (g <= ld.birthGrowth) {
        im.setMatrixAt(ld.instanceIdx, zeroMatrix);
        continue;
      }

      const age = clamp01(
        (g - ld.birthGrowth) / Math.max(0.05, ld.fullGrowth - ld.birthGrowth),
      );
      const easedAge = 1 - Math.pow(1 - age, 2.1);

      const sway = Math.sin(timeSec * 1.3 + ld.swayPhase) * 0.014 * easedAge;
      // Continuous vertical height growth from 0.14 -> 0.96!
      const heightProgression = 0.56 + 0.66 * smoothstep(0.14, 0.94, g);
      const sx = ld.maxScale * (0.20 + 0.80 * easedAge);
      const sy = ld.maxScale * (0.18 + 0.82 * easedAge) * heightProgression;
      const sz = ld.maxScale * (0.22 + 0.78 * easedAge);

      const pitch = ld.basePitch + ld.maturePitchAdd * easedAge + sway;
      dummyEuler.set(pitch, ld.azimuth, sway * 0.5, "YXZ");
      dummyQuat.setFromEuler(dummyEuler);
      dummyScale.set(sx, sy, sz);
      dummyMat.compose(ld.crownPos, dummyQuat, dummyScale);
      im.setMatrixAt(ld.instanceIdx, dummyMat);

      dummyCol.lerpColors(
        ld.youngColor,
        ld.matureColor,
        smoothstep(0.12, 0.88, age),
      );
      im.setColorAt(ld.instanceIdx, dummyCol);
    }

    for (const im of leafInstMeshes) {
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
    }

    // 3) Flowering & Fruiting Trusses (local tip of createTrussPedunclePrototype is (0, 0.098, 0.355))
    for (const td of trussDescriptors) {
      if (g <= td.birthGrowth) {
        peduncleInst.setMatrixAt(td.peduncleIdx, zeroMatrix);
        if (td.kind === "blossom" && td.blossomIdx !== undefined) {
          blossomInst.setMatrixAt(td.blossomIdx, zeroMatrix);
        }
        if (td.kind === "berry" && td.berryIdx !== undefined) {
          berryInst.setMatrixAt(td.berryIdx, zeroMatrix);
          calyxInst.setMatrixAt(td.berryIdx, zeroMatrix);
        }
        continue;
      }

      const stalkAge = smoothstep(td.birthGrowth, td.birthGrowth + 0.20, g);
      const sway = Math.sin(timeSec * 1.1 + td.swayPhase) * 0.010 * stalkAge;

      // Controlled arch droop (`<= 0.16 rad`) keeps the peduncle arch well above the rolled white gutter lip
      // while positioning the hanging berries completely outside the outer lip wall (`z > 0.38`)!
      const berryWeightDroop =
        td.kind === "berry"
          ? smoothstep(0.68, 0.96, g + td.ripenessBias * 0.4) * 0.15
          : -0.34;

      const reach = td.maxReachScale * (0.34 + 0.66 * stalkAge);
      const heightScale =
        td.kind === "blossom"
          ? reach * 1.32
          : reach * (1.06 - berryWeightDroop * 0.15);

      dummyEuler.set(berryWeightDroop + sway, td.azimuth, 0, "YXZ");
      dummyQuat.setFromEuler(dummyEuler);
      dummyScale.set(reach, heightScale, reach);
      dummyMat.compose(td.crownPos, dummyQuat, dummyScale);
      peduncleInst.setMatrixAt(td.peduncleIdx, dummyMat);

      tipLocal
        .set(0, 0.098 * heightScale, 0.355 * reach)
        .applyQuaternion(dummyQuat)
        .add(td.crownPos);

      if (td.kind === "blossom" && td.blossomIdx !== undefined) {
        const bloomOpen = smoothstep(
          td.birthGrowth + 0.04,
          td.birthGrowth + 0.18,
          g,
        );
        const bs = td.maxReachScale * (0.24 + 0.84 * bloomOpen);
        dummyEuler.set(0.38 + sway, td.azimuth, 0, "YXZ");
        dummyQuat.setFromEuler(dummyEuler);
        dummyScale.set(bs, bs, bs);
        dummyMat.compose(tipLocal, dummyQuat, dummyScale);
        blossomInst.setMatrixAt(td.blossomIdx, dummyMat);
      } else if (td.kind === "berry" && td.berryIdx !== undefined) {
        const fruitStage = clamp01(
          (g - td.birthGrowth) / 0.26 + td.ripenessBias,
        );
        const swell = smoothstep(0.0, 0.85, clamp01((g - td.birthGrowth) / 0.22));
        const fs = td.berryScale * (0.30 + 0.76 * swell);

        dummyEuler.set(0.14 + sway * 0.8, td.azimuth, sway * 0.5, "YXZ");
        dummyQuat.setFromEuler(dummyEuler);
        dummyScale.set(fs, fs, fs);
        dummyMat.compose(tipLocal, dummyQuat, dummyScale);
        berryInst.setMatrixAt(td.berryIdx, dummyMat);
        calyxInst.setMatrixAt(td.berryIdx, dummyMat);

        if (fruitStage < 0.44) {
          dummyCol.lerpColors(
            colUnripe,
            colBlush,
            smoothstep(0.08, 0.44, fruitStage),
          );
        } else {
          dummyCol.lerpColors(
            colBlush,
            colRipe,
            smoothstep(0.44, 0.86, fruitStage),
          );
        }
        berryInst.setColorAt(td.berryIdx, dummyCol);
      }
    }

    peduncleInst.instanceMatrix.needsUpdate = true;
    blossomInst.instanceMatrix.needsUpdate = true;
    berryInst.instanceMatrix.needsUpdate = true;
    calyxInst.instanceMatrix.needsUpdate = true;
    if (berryInst.instanceColor) berryInst.instanceColor.needsUpdate = true;
  }

  updateGrowth(0.5, 0);

  return {
    root,
    heroPlantAnchor,
    updateGrowth,
    dispose: () => {
      for (const d of disposables) d.dispose();
    },
  };
}
