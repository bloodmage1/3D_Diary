import * as THREE from "three";

function createPrng(seedInit: number) {
  let seed = seedInit >>> 0;
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

/**
 * Procedurally generates seamless-feeling fine cellulose paper fiber Normal Map & Roughness Map
 * using 2D Canvas API so paper catches raking light organically without plastic specular shine.
 */
export function createPaperPbrMaps(maxAnisotropy = 8): {
  normalMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
} {
  const size = 512;
  const heightField = new Float32Array(size * size);
  const rand = createPrng(20261224);

  // 1) Base multi-frequency value noise + fine cellulose fiber streaks
  const coarseGrid = 32;
  const coarse = new Float32Array(coarseGrid * coarseGrid);
  for (let i = 0; i < coarse.length; i++) coarse[i] = rand();

  for (let y = 0; y < size; y++) {
    const gy = (y / size) * coarseGrid;
    const y0 = Math.floor(gy) % coarseGrid;
    const y1 = (y0 + 1) % coarseGrid;
    const fy = gy - Math.floor(gy);

    for (let x = 0; x < size; x++) {
      const gx = (x / size) * coarseGrid;
      const x0 = Math.floor(gx) % coarseGrid;
      const x1 = (x0 + 1) % coarseGrid;
      const fx = gx - Math.floor(gx);

      const c00 = coarse[y0 * coarseGrid + x0];
      const c10 = coarse[y0 * coarseGrid + x1];
      const c01 = coarse[y1 * coarseGrid + x0];
      const c11 = coarse[y1 * coarseGrid + x1];
      const lowFreq =
        (c00 * (1 - fx) + c10 * fx) * (1 - fy) +
        (c01 * (1 - fx) + c11 * fx) * fy;

      const microGrain = (rand() - 0.5) * 0.42;
      heightField[y * size + x] = 0.5 + (lowFreq - 0.5) * 0.34 + microGrain;
    }
  }

  // 2) Etch criss-crossing micro cellulose fibers (laid/wove cotton-ivory paper feel)
  for (let f = 0; f < 3400; f++) {
    let fx = rand() * size;
    let fy = rand() * size;
    const angle = rand() * Math.PI * 2;
    const dx = Math.cos(angle);
    const dy = Math.sin(angle);
    const len = 6 + Math.floor(rand() * 20);
    const amp = (rand() - 0.46) * 0.16;
    for (let s = 0; s < len; s++) {
      const ix = ((Math.floor(fx) % size) + size) % size;
      const iy = ((Math.floor(fy) % size) + size) % size;
      heightField[iy * size + ix] = Math.max(
        0,
        Math.min(1, heightField[iy * size + ix] + amp),
      );
      fx += dx;
      fy += dy;
    }
  }

  // Build Bump, Normal, and Roughness canvases
  const bumpCanvas = document.createElement("canvas");
  bumpCanvas.width = size;
  bumpCanvas.height = size;
  const bumpCtx = bumpCanvas.getContext("2d")!;
  const bumpImg = bumpCtx.createImageData(size, size);

  const normCanvas = document.createElement("canvas");
  normCanvas.width = size;
  normCanvas.height = size;
  const normCtx = normCanvas.getContext("2d")!;
  const normImg = normCtx.createImageData(size, size);

  const roughCanvas = document.createElement("canvas");
  roughCanvas.width = size;
  roughCanvas.height = size;
  const roughCtx = roughCanvas.getContext("2d")!;
  const roughImg = roughCtx.createImageData(size, size);

  const strength = 1.9;
  for (let y = 0; y < size; y++) {
    const ym = (y - 1 + size) % size;
    const yp = (y + 1) % size;
    for (let x = 0; x < size; x++) {
      const xm = (x - 1 + size) % size;
      const xp = (x + 1) % size;
      const hC = heightField[y * size + x];
      const hL = heightField[y * size + xm];
      const hR = heightField[y * size + xp];
      const hU = heightField[ym * size + x];
      const hD = heightField[yp * size + x];

      const dX = (hL - hR) * strength;
      const dY = (hU - hD) * strength;
      const invLen = 1 / Math.hypot(dX, dY, 1);

      const nx = Math.round((dX * invLen * 0.5 + 0.5) * 255);
      const ny = Math.round((dY * invLen * 0.5 + 0.5) * 255);
      const nz = Math.round((1 * invLen * 0.5 + 0.5) * 255);

      const p4 = (y * size + x) * 4;
      normImg.data[p4] = nx;
      normImg.data[p4 + 1] = ny;
      normImg.data[p4 + 2] = nz;
      normImg.data[p4 + 3] = 255;

      const bVal = Math.round(hC * 255);
      bumpImg.data[p4] = bVal;
      bumpImg.data[p4 + 1] = bVal;
      bumpImg.data[p4 + 2] = bVal;
      bumpImg.data[p4 + 3] = 255;

      // High matte roughness [218..248] (/255 => 0.85..0.97) eliminating any plastic gloss
      const rVal = Math.round(224 + (1 - hC) * 26);
      roughImg.data[p4] = rVal;
      roughImg.data[p4 + 1] = rVal;
      roughImg.data[p4 + 2] = rVal;
      roughImg.data[p4 + 3] = 255;
    }
  }

  bumpCtx.putImageData(bumpImg, 0, 0);
  normCtx.putImageData(normImg, 0, 0);
  roughCtx.putImageData(roughImg, 0, 0);

  const wrap = (canvas: HTMLCanvasElement, repeatX: number, repeatY: number) => {
    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(repeatX, repeatY);
    tex.anisotropy = maxAnisotropy;
    return tex;
  };

  return {
    normalMap: wrap(normCanvas, 3.5, 5.0),
    roughnessMap: wrap(roughCanvas, 3.5, 5.0),
    bumpMap: wrap(bumpCanvas, 3.5, 5.0),
  };
}

/**
 * Procedural fine linen bookcloth Normal + Roughness + Albedo texture for Hardcover boards.
 */
export function createBookclothMaps(baseHex: string, maxAnisotropy = 8): {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
} {
  const size = 256;
  const rand = createPrng(991177);

  const colCanvas = document.createElement("canvas");
  colCanvas.width = size;
  colCanvas.height = size;
  const colCtx = colCanvas.getContext("2d")!;
  colCtx.fillStyle = baseHex;
  colCtx.fillRect(0, 0, size, size);

  const normCanvas = document.createElement("canvas");
  normCanvas.width = size;
  normCanvas.height = size;
  const normCtx = normCanvas.getContext("2d")!;
  const normImg = normCtx.createImageData(size, size);

  const roughCanvas = document.createElement("canvas");
  roughCanvas.width = size;
  roughCanvas.height = size;
  const roughCtx = roughCanvas.getContext("2d")!;
  const roughImg = roughCtx.createImageData(size, size);

  // Subtle woven linen threads
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const weaveX = Math.sin((x / size) * Math.PI * 64);
      const weaveY = Math.sin((y / size) * Math.PI * 64);
      const grain = (rand() - 0.5) * 0.35;
      const dx = weaveX * 0.25 + grain * 0.2;
      const dy = weaveY * 0.25 + grain * 0.2;
      const p4 = (y * size + x) * 4;

      normImg.data[p4] = Math.round((dx * 0.5 + 0.5) * 255);
      normImg.data[p4 + 1] = Math.round((dy * 0.5 + 0.5) * 255);
      normImg.data[p4 + 2] = 242;
      normImg.data[p4 + 3] = 255;

      const r = Math.round(206 + (weaveX * weaveY * 0.5 + 0.5) * 30);
      roughImg.data[p4] = r;
      roughImg.data[p4 + 1] = r;
      roughImg.data[p4 + 2] = r;
      roughImg.data[p4 + 3] = 255;

      if ((x + y) % 3 === 0) {
        colCtx.fillStyle =
          weaveX + weaveY > 0
            ? "rgba(255,250,240,0.025)"
            : "rgba(10,10,12,0.045)";
        colCtx.fillRect(x, y, 1, 1);
      }
    }
  }
  normCtx.putImageData(normImg, 0, 0);
  roughCtx.putImageData(roughImg, 0, 0);

  const cfg = (c: HTMLCanvasElement, isSrgb: boolean) => {
    const t = new THREE.CanvasTexture(c);
    if (isSrgb) t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(5, 7);
    t.anisotropy = maxAnisotropy;
    return t;
  };

  return {
    map: cfg(colCanvas, true),
    normalMap: cfg(normCanvas, false),
    roughnessMap: cfg(roughCanvas, false),
  };
}

/**
 * Procedural warm matte architectural desk surface texture (subtle travertine/warm linen studio mat)
 * so low-angle studio light falloff and contact shadows look grounded and natural.
 */
export function createDeskSurfaceTexture(): THREE.CanvasTexture {
  const size = 1024;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;

  const grad = ctx.createRadialGradient(
    size * 0.44,
    size * 0.46,
    size * 0.06,
    size * 0.5,
    size * 0.5,
    size * 0.72,
  );
  grad.addColorStop(0, "#C9C0B2");
  grad.addColorStop(0.55, "#B8AFA0");
  grad.addColorStop(1, "#A19889");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const rand = createPrng(445566);
  for (let i = 0; i < 18000; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const w = 1 + rand() * 3;
    ctx.fillStyle =
      rand() > 0.5 ? "rgba(255, 251, 244, 0.032)" : "rgba(72, 62, 50, 0.032)";
    ctx.fillRect(x, y, w, 1);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Soft multi-layered contact ambient occlusion shadow texture placed directly beneath the hardcover
 * so the diary sits heavy and flush on the desk with zero floating gap.
 */
export function createContactShadowTexture(): THREE.CanvasTexture {
  const w = 512;
  const h = 512;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;

  ctx.clearRect(0, 0, w, h);

  // Outer soft ambient penumbra shifted toward bottom-right (+X, +Z) matching low-angle key light
  ctx.save();
  ctx.filter = "blur(26px)";
  ctx.fillStyle = "rgba(24, 19, 14, 0.42)";
  ctx.fillRect(56, 58, w - 92, h - 94);
  ctx.restore();

  // Tight dark contact occlusion directly under cover perimeter & center spine
  ctx.save();
  ctx.filter = "blur(8px)";
  ctx.fillStyle = "rgba(14, 11, 8, 0.68)";
  ctx.fillRect(46, 46, w - 92, h - 92);
  ctx.restore();

  const tex = new THREE.CanvasTexture(canvas);
  return tex;
}
