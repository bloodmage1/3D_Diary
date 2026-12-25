import * as THREE from "three";
import { DESIGN_PAGE_HEIGHT, DESIGN_PAGE_WIDTH } from "./pageLayoutConstants";
import { StickerKind, StickerRecord } from "./types";

const RADIAL_SEGMENTS = 16; // 16 radial rings x 56 angular segments = 896 quads (> 16x16 spec!)
const ANGULAR_SEGMENTS = 56;
const STICKER_SURFACE_OFFSET = 0.0021; // 0.21mm physical offset above getPageHeight(x,z) (inside 0.15-0.3mm)
const STICKER_EDGE_SKIRT = 0.0019;

const UNIT_TO_DESIGN_X = DESIGN_PAGE_WIDTH / 1.48;
const UNIT_TO_DESIGN_Y = DESIGN_PAGE_HEIGHT / 2.1;

export interface StickerDimensions {
  widthUnit: number;
  heightUnit: number;
  isRound: boolean;
}

export function getStickerDimensions(kind: StickerKind): StickerDimensions {
  if (kind === "done_tab") {
    return { widthUnit: 0.236, heightUnit: 0.112, isRound: false };
  }
  if (kind === "amber_ring") {
    return { widthUnit: 0.152, heightUnit: 0.152, isRound: true };
  }
  return { widthUnit: 0.162, heightUnit: 0.162, isRound: true };
}

export type SurfaceSamplerFn = (
  designX: number,
  designY: number,
  outPos: THREE.Vector3,
  outNorm: THREE.Vector3,
) => void;

const stickerTexCache = new Map<StickerKind, THREE.CanvasTexture>();
const stickerNormCache = new Map<StickerKind, THREE.CanvasTexture>();

/**
 * Generates exact stadium / circle perimeter points (bx, by) in physical 3D units
 * so both round seals and rounded pill tabs have 100% smooth die-cut boundaries with zero corner artifacts!
 */
function buildSmoothBoundaryPoints(dims: StickerDimensions): Array<[number, number]> {
  const hw = dims.widthUnit * 0.5;
  const hh = dims.heightUnit * 0.5;

  if (dims.isRound) {
    const pts: Array<[number, number]> = [];
    for (let m = 0; m <= ANGULAR_SEGMENTS; m++) {
      const theta = (m / ANGULAR_SEGMENTS) * Math.PI * 2;
      pts.push([hw * Math.cos(theta), hh * Math.sin(theta)]);
    }
    return pts;
  }

  // Exact arc-length parameterized stadium/capsule perimeter
  const r = hh;
  const halfStraight = Math.max(0, hw - r);
  const straightLen = 2 * halfStraight;
  const arcLen = Math.PI * r;
  const totalPerim = 2 * straightLen + 2 * arcLen;

  const pts: Array<[number, number]> = [];
  for (let m = 0; m <= ANGULAR_SEGMENTS; m++) {
    let s = (m / ANGULAR_SEGMENTS) * totalPerim;
    if (s < arcLen * 0.5) {
      // Right cap lower half: angle 0 -> +PI/2
      const ang = (s / arcLen) * Math.PI;
      pts.push([halfStraight + r * Math.cos(ang), r * Math.sin(ang)]);
    } else if ((s -= arcLen * 0.5) < straightLen) {
      // Bottom straight edge: +halfStraight -> -halfStraight, y = +r
      const t = s / straightLen;
      pts.push([halfStraight * (1 - 2 * t), r]);
    } else if ((s -= straightLen) < arcLen) {
      // Left semicircular cap: +PI/2 -> +3PI/2
      const ang = Math.PI * 0.5 + (s / arcLen) * Math.PI;
      pts.push([-halfStraight + r * Math.cos(ang), r * Math.sin(ang)]);
    } else if ((s -= arcLen) < straightLen) {
      // Top straight edge: -halfStraight -> +halfStraight, y = -r
      const t = s / straightLen;
      pts.push([-halfStraight + 2 * halfStraight * t, -r]);
    } else {
      // Right cap upper half: -PI/2 -> 0
      s -= straightLen;
      const ang = -Math.PI * 0.5 + (s / arcLen) * Math.PI;
      pts.push([halfStraight + r * Math.cos(ang), r * Math.sin(ang)]);
    }
  }
  return pts;
}

function getStickerNormalMap(kind: StickerKind): THREE.CanvasTexture {
  const cached = stickerNormCache.get(kind);
  if (cached) return cached;

  const dims = getStickerDimensions(kind);
  const w = dims.isRound ? 256 : 512;
  const h = 256;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  const img = ctx.createImageData(w, h);

  const aspect = dims.widthUnit / dims.heightUnit; // 1.0 for round, ~2.107 for pill
  const halfStraightNorm = Math.max(0, aspect - 1);

  for (let y = 0; y < h; y++) {
    const py = (y / (h - 1)) * 2 - 1; // -1..1
    for (let x = 0; x < w; x++) {
      const px = ((x / (w - 1)) * 2 - 1) * aspect; // -aspect..+aspect

      const clampedSpineX = Math.max(
        -halfStraightNorm,
        Math.min(halfStraightNorm, px),
      );
      const dx = px - clampedSpineX;
      const dy = py;
      const dist = Math.hypot(dx, dy); // 0 at spine -> 1.0 at exact stadium/circle perimeter!

      // Rounded vinyl die-cut edge bevel + kiss-cut groove + subtle coated dome gradient
      let slope = dist * 0.14;
      if (dist > 0.85) {
        slope += Math.min(1, (dist - 0.85) / 0.15) * 0.72;
      } else if (Math.abs(dist - 0.81) < 0.03) {
        slope += ((dist - 0.81) / 0.03) * 0.22;
      }

      const len = dist > 1e-5 ? dist : 1;
      const nx = (dx / len) * slope;
      const ny = -(dy / len) * slope;
      const inv = 1 / Math.hypot(nx, ny, 1);

      const p4 = (y * w + x) * 4;
      img.data[p4] = Math.round((nx * inv * 0.5 + 0.5) * 255);
      img.data[p4 + 1] = Math.round((ny * inv * 0.5 + 0.5) * 255);
      img.data[p4 + 2] = Math.round((inv * 0.5 + 0.5) * 255);
      img.data[p4 + 3] = 255;
    }
  }

  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.anisotropy = 4;
  stickerNormCache.set(kind, tex);
  return tex;
}

function createStickerAlbedoTexture(kind: StickerKind): THREE.CanvasTexture {
  const cached = stickerTexCache.get(kind);
  if (cached) return cached;

  if (kind === "done_tab") {
    const w = 512;
    const h = 243; // Exact 0.236 : 0.112 aspect ratio!
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d")!;

    ctx.fillStyle = "#F6F1E7";
    ctx.fillRect(0, 0, w, h);

    const pad = 18;
    const r = (h - pad * 2) * 0.5;
    // Rich deep botanical-forest sage pigment (contrasts strongly with semi-gloss white specular sheen!)
    ctx.fillStyle = "#2D4A3E";
    ctx.beginPath();
    ctx.roundRect(pad, pad, w - pad * 2, h - pad * 2, r);
    ctx.fill();

    ctx.strokeStyle = "rgba(248, 244, 236, 0.38)";
    ctx.lineWidth = 3.2;
    ctx.beginPath();
    ctx.roundRect(pad + 11, pad + 11, w - (pad + 11) * 2, h - (pad + 11) * 2, r - 11);
    ctx.stroke();

    ctx.strokeStyle = "#FAF7F0";
    ctx.lineWidth = 15;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(86, 122);
    ctx.lineTo(114, 150);
    ctx.lineTo(164, 92);
    ctx.stroke();

    ctx.fillStyle = "#FAF7F0";
    ctx.font = '700 76px "JetBrains Mono", "Consolas", sans-serif';
    ctx.textBaseline = "middle";
    ctx.fillText("DONE", 198, 124);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    stickerTexCache.set(kind, tex);
    return tex;
  }

  const size = 512;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;

  ctx.fillStyle = "#F6F1E7";
  ctx.fillRect(0, 0, size, size);

  const cx = size * 0.5;
  const cy = size * 0.5;
  const colorR = size * 0.432;

  // Deep saturated stationery seal pigment (rich terracotta-vermilion / deep slate-navy)
  ctx.fillStyle = kind === "check_seal" ? "#A64432" : "#2B4054";
  ctx.beginPath();
  ctx.arc(cx, cy, colorR, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = "rgba(250, 246, 238, 0.40)";
  ctx.lineWidth = 4.2;
  ctx.beginPath();
  ctx.arc(cx, cy, colorR - 22, 0, Math.PI * 2);
  ctx.stroke();

  ctx.strokeStyle = "#FAF7F0";
  ctx.lineWidth = 25;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(cx - 70, cy + 4);
  ctx.lineTo(cx - 16, cy + 58);
  ctx.lineTo(cx + 80, cy - 52);
  ctx.stroke();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  stickerTexCache.set(kind, tex);
  return tex;
}

function paintDynamicStickerShadow(
  canvas: HTMLCanvasElement,
  dims: StickerDimensions,
  progress: number,
): void {
  const w = 256;
  const h = 256;
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext("2d")!;
  ctx.clearRect(0, 0, w, h);

  const t = Math.max(0, Math.min(1, progress));
  const liftAmount = 1 - t;

  const cx = w * 0.5;
  const cy = h * 0.5;
  // Decal spans 1.65x dims.widthUnit x 1.65x dims.heightUnit
  const rx = 77.5;
  const ry = 77.5;
  const pillCornerRatio = dims.heightUnit / dims.widthUnit;

  const drawShapePath = (offsetX: number, offsetY: number, scaleX = 1, scaleY = 1) => {
    ctx.beginPath();
    if (dims.isRound) {
      ctx.ellipse(
        cx + offsetX,
        cy + offsetY,
        rx * scaleX,
        ry * scaleY,
        0,
        0,
        Math.PI * 2,
      );
    } else {
      const sw = rx * 2 * scaleX;
      const sh = ry * 2 * scaleY;
      // Exact capsule end radius in UV-scaled canvas space
      const radX = sw * 0.5 * pillCornerRatio;
      const radY = sh * 0.5;
      ctx.roundRect(
        cx + offsetX - sw * 0.5,
        cy + offsetY - sh * 0.5,
        sw,
        sh,
        [Math.min(radX, radY)],
      );
    }
  };

  if (t >= 0.995) {
    // 100% Attached: Crisp, dark die-cut rim contact shadow hugging the 0.21mm step edge
    ctx.save();
    ctx.filter = "blur(2.2px)";
    ctx.fillStyle = "rgba(14, 11, 8, 0.78)";
    drawShapePath(2.5, 2.3, 1.01, 1.01);
    ctx.fill();
    ctx.restore();

    ctx.save();
    ctx.filter = "blur(5.0px)";
    ctx.fillStyle = "rgba(24, 18, 12, 0.24)";
    drawShapePath(3.8, 3.4, 1.022, 1.022);
    ctx.fill();
    ctx.restore();
    return;
  }

  // Partial Curl (e.g. t = 0.50): Tight dark contact shadow under stuck left half -> wide soft penumbra under lifted right curl!
  const splitLineOffset = (t - 0.48) * 155;

  ctx.save();
  ctx.beginPath();
  ctx.translate(cx, cy);
  ctx.rotate(Math.atan2(0.475, 0.88));
  ctx.rect(-180, -180, 180 + splitLineOffset + 10, 360);
  ctx.clip();
  ctx.setTransform(1, 0, 0, 1, 0, 0);

  ctx.filter = "blur(2.3px)";
  ctx.fillStyle = "rgba(14, 11, 8, 0.76)";
  drawShapePath(2.4, 2.2, 1.01, 1.01);
  ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.beginPath();
  ctx.translate(cx, cy);
  ctx.rotate(Math.atan2(0.475, 0.88));
  ctx.rect(splitLineOffset - 12, -180, 220, 360);
  ctx.clip();
  ctx.setTransform(1, 0, 0, 1, 0, 0);

  const blurPx = 7.5 + liftAmount * 18.5;
  const shiftX = 5.5 + liftAmount * 31;
  const shiftY = 4.5 + liftAmount * 25;
  ctx.filter = `blur(${blurPx.toFixed(1)}px)`;
  ctx.fillStyle = `rgba(22, 17, 12, ${(0.26 + 0.24 * t).toFixed(2)})`;
  drawShapePath(shiftX, shiftY, 0.94 + liftAmount * 0.15, 0.96 + liftAmount * 0.13);
  ctx.fill();
  ctx.restore();
}

export interface Sticker3DInstance {
  record: StickerRecord;
  group: THREE.Group;
  stickerMesh: THREE.Mesh;
  shadowMesh: THREE.Mesh;
  attachProgress: number;
  isAnimatingAttach: boolean;
  attachStartTime: number;
  attachDurationMs: number;
  updateGeometry: (
    sampler: SurfaceSamplerFn,
    progress: number,
    lightDirWorld: THREE.Vector3,
  ) => void;
  dispose: () => void;
}

export function createSticker3DInstance(
  record: StickerRecord,
  envMap?: THREE.Texture | null,
  initialProgress = 1.0,
): Sticker3DInstance {
  const dims = getStickerDimensions(record.kind);
  const hw = dims.widthUnit * 0.5;
  const hh = dims.heightUnit * 0.5;
  const halfStraight = dims.isRound ? 0 : Math.max(0, hw - hh);

  // Build smooth stadium/circle radial-ring mesh (17 radial rings x 57 angular columns) -> ZERO corner ears!
  const boundaryPts = buildSmoothBoundaryPoints(dims);
  const ringCols = ANGULAR_SEGMENTS + 1;
  const ringRows = RADIAL_SEGMENTS + 1;
  const gridVertCount = ringRows * ringCols;
  const skirtCount = ringCols;
  const totalVerts = gridVertCount + skirtCount;

  const stickerGeo = new THREE.BufferGeometry();
  const posArr = new Float32Array(totalVerts * 3);
  const normArr = new Float32Array(totalVerts * 3);
  const uvArr = new Float32Array(totalVerts * 2);

  // Physical local offsets (physU, physV) in 3D units from sticker center, and radial distance ratio [0..1]
  const physU = new Float32Array(gridVertCount);
  const physV = new Float32Array(gridVertCount);
  const radialFrac = new Float32Array(gridVertCount);

  for (let j = 0; j < ringRows; j++) {
    const rFrac = j / RADIAL_SEGMENTS; // 0 (medial spine) .. 1 (smooth die-cut perimeter)
    for (let m = 0; m < ringCols; m++) {
      const [bx, by] = boundaryPts[m];
      const spineX = Math.max(-halfStraight, Math.min(halfStraight, bx));
      const lx = spineX + rFrac * (bx - spineX);
      const ly = rFrac * by;

      const idx = j * ringCols + m;
      physU[idx] = lx;
      physV[idx] = ly;
      radialFrac[idx] = rFrac;

      uvArr[idx * 2] = lx / dims.widthUnit + 0.5;
      uvArr[idx * 2 + 1] = 1 - (ly / dims.heightUnit + 0.5);
      normArr[idx * 3 + 1] = 1;
    }
  }

  // Outer perimeter ring is row j = RADIAL_SEGMENTS
  const outerRowStart = RADIAL_SEGMENTS * ringCols;
  for (let m = 0; m < skirtCount; m++) {
    const dst = gridVertCount + m;
    uvArr[dst * 2] = 0.005; // Pure cream vinyl border stock
    uvArr[dst * 2 + 1] = 0.5;
    normArr[dst * 3 + 1] = 1;
  }

  const indices: number[] = [];
  for (let j = 0; j < RADIAL_SEGMENTS; j++) {
    for (let m = 0; m < ANGULAR_SEGMENTS; m++) {
      const a = j * ringCols + m;
      const b = a + 1;
      const c = a + ringCols;
      const d = c + 1;
      indices.push(a, b, c, b, d, c);
    }
  }
  // Connect smooth perimeter ring to bottom skirt ring for solid 0.21mm physical sticker edge!
  for (let m = 0; m < ANGULAR_SEGMENTS; m++) {
    const topA = outerRowStart + m;
    const topB = topA + 1;
    const botA = gridVertCount + m;
    const botB = botA + 1;
    indices.push(topA, botA, topB, topB, botA, botB);
  }

  stickerGeo.setIndex(indices);
  stickerGeo.setAttribute("position", new THREE.BufferAttribute(posArr, 3));
  stickerGeo.setAttribute("normal", new THREE.BufferAttribute(normArr, 3));
  stickerGeo.setAttribute("uv", new THREE.BufferAttribute(uvArr, 2));

  const tex = createStickerAlbedoTexture(record.kind);
  const normMap = getStickerNormalMap(record.kind);

  // Calibrated Semi-Gloss Coated Vinyl PBR:
  // Low envMapIntensity (0.16) keeps deep rich ink saturation (no milky wash!),
  // while low roughness (0.23) + clearcoat (0.94, roughness 0.14) catches a crisp directional studio light sheen!
  const stickerMat = new THREE.MeshPhysicalMaterial({
    map: tex,
    normalMap: normMap,
    normalScale: new THREE.Vector2(0.88, 0.88),
    roughness: 0.23,
    metalness: 0.02,
    clearcoat: 0.94,
    clearcoatRoughness: 0.14,
    reflectivity: 0.9,
    envMap: envMap ?? null,
    envMapIntensity: 0.16,
    side: THREE.DoubleSide,
  });

  const stickerMesh = new THREE.Mesh(stickerGeo, stickerMat);
  stickerMesh.castShadow = false;
  stickerMesh.receiveShadow = true;

  const SH_SEG = 16;
  const shCols = SH_SEG + 1;
  const shVerts = shCols * shCols;
  const shadowGeo = new THREE.BufferGeometry();
  const shPos = new Float32Array(shVerts * 3);
  const shUv = new Float32Array(shVerts * 2);
  const shIdx: number[] = [];

  for (let j = 0; j < shCols; j++) {
    for (let i = 0; i < shCols; i++) {
      const idx = j * shCols + i;
      shUv[idx * 2] = i / SH_SEG;
      shUv[idx * 2 + 1] = 1 - j / SH_SEG;
    }
  }
  for (let j = 0; j < SH_SEG; j++) {
    for (let i = 0; i < SH_SEG; i++) {
      const a = j * shCols + i;
      const b = a + 1;
      const c = a + shCols;
      const d = c + 1;
      shIdx.push(a, c, b, b, c, d);
    }
  }
  shadowGeo.setIndex(shIdx);
  shadowGeo.setAttribute("position", new THREE.BufferAttribute(shPos, 3));
  shadowGeo.setAttribute("uv", new THREE.BufferAttribute(shUv, 2));

  const shadowCanvas = document.createElement("canvas");
  paintDynamicStickerShadow(shadowCanvas, dims, initialProgress);
  const shadowTex = new THREE.CanvasTexture(shadowCanvas);

  const shadowMat = new THREE.MeshBasicMaterial({
    map: shadowTex,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const shadowMesh = new THREE.Mesh(shadowGeo, shadowMat);
  shadowMesh.renderOrder = 5;

  const group = new THREE.Group();
  group.add(shadowMesh, stickerMesh);

  const rotRad = THREE.MathUtils.degToRad(record.rotationDeg || 0);
  const cosR = Math.cos(rotRad);
  const sinR = Math.sin(rotRad);

  const peelDirX = 0.88;
  const peelDirY = 0.475;

  const pSurf = new THREE.Vector3();
  const nSurf = new THREE.Vector3();
  const pAnchor = new THREE.Vector3();
  const pPlusX = new THREE.Vector3();
  const tangentPeel3D = new THREE.Vector3();

  const CURL_STEPS = 64;
  const curlPullBack = new Float32Array(CURL_STEPS + 1);
  const curlLiftHeight = new Float32Array(CURL_STEPS + 1);
  let lastPaintedShadowProgress = -999;

  const updateGeometry = (
    sampler: SurfaceSamplerFn,
    rawProgress: number,
  ) => {
    const t = rawProgress < 0 ? 0 : rawProgress > 1 ? 1 : rawProgress;

    if (Math.abs(t - lastPaintedShadowProgress) > 0.012) {
      paintDynamicStickerShadow(shadowCanvas, dims, t);
      shadowTex.needsUpdate = true;
      lastPaintedShadowProgress = t;
    }

    const easedT =
      t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
    const sContact = t >= 0.999 ? 1.0 : 0.04 + 0.96 * easedT;

    const maxCurlAngle = (1 - Math.pow(t, 1.32)) * 2.04;
    const peelSpanUnit = Math.hypot(
      dims.widthUnit * peelDirX,
      dims.heightUnit * peelDirY,
    );
    const dsUnit = peelSpanUnit / CURL_STEPS;

    curlPullBack[0] = 0;
    curlLiftHeight[0] = 0;
    let accPull = 0;
    let accLift = 0;

    for (let k = 1; k <= CURL_STEPS; k++) {
      const sMid = (k - 0.5) / CURL_STEPS;
      let alpha = 0;
      if (sMid > sContact && sContact < 1.0) {
        const uCurl = (sMid - sContact) / Math.max(1e-4, 1 - sContact);
        alpha = maxCurlAngle * Math.pow(uCurl, 1.16);
      }
      accPull += (1 - Math.cos(alpha)) * dsUnit;
      accLift += Math.sin(alpha) * dsUnit;
      curlPullBack[k] = accPull;
      curlLiftHeight[k] = accLift;
    }

    sampler(record.designX, record.designY, pAnchor, nSurf);
    sampler(
      record.designX + peelDirX * 14,
      record.designY + peelDirY * 14,
      pPlusX,
      pSurf,
    );
    tangentPeel3D.subVectors(pPlusX, pAnchor);
    if (tangentPeel3D.lengthSq() < 1e-8) {
      tangentPeel3D.set(1, 0, 0);
    }
    tangentPeel3D.normalize();

    const pAttr = stickerGeo.getAttribute("position") as THREE.BufferAttribute;
    const nAttr = stickerGeo.getAttribute("normal") as THREE.BufferAttribute;
    const pOut = pAttr.array as Float32Array;

    for (let idx = 0; idx < gridVertCount; idx++) {
      const lu = physU[idx];
      const lv = physV[idx];

      const ru = lu * cosR - lv * sinR;
      const rv = lu * sinR + lv * cosR;

      const projPeel =
        (ru * peelDirX + rv * peelDirY) / Math.max(1e-5, peelSpanUnit) + 0.5;
      const sClamped = projPeel < 0 ? 0 : projPeel > 1 ? 1 : projPeel;
      const fIdx = sClamped * CURL_STEPS;
      const k0 = Math.min(CURL_STEPS - 1, Math.floor(fIdx));
      const kf = fIdx - k0;

      const pullUnit =
        curlPullBack[k0] * (1 - kf) + curlPullBack[k0 + 1] * kf;
      const liftUnit =
        curlLiftHeight[k0] * (1 - kf) + curlLiftHeight[k0 + 1] * kf;

      const dxDesign = record.designX + ru * UNIT_TO_DESIGN_X;
      const dyDesign = record.designY + rv * UNIT_TO_DESIGN_Y;
      sampler(dxDesign, dyDesign, pSurf, nSurf);

      // Gentle 0.28mm convex vinyl cushion dome so clearcoat catches a sweeping semi-gloss highlight band!
      const r2 = radialFrac[idx] * radialFrac[idx];
      const cushionDome = (1 - r2) * 0.0028;
      const totalNormalOffset = STICKER_SURFACE_OFFSET + cushionDome + liftUnit;

      const p3 = idx * 3;
      pOut[p3] =
        pSurf.x + nSurf.x * totalNormalOffset - tangentPeel3D.x * pullUnit;
      pOut[p3 + 1] =
        pSurf.y + nSurf.y * totalNormalOffset - tangentPeel3D.y * pullUnit;
      pOut[p3 + 2] =
        pSurf.z + nSurf.z * totalNormalOffset - tangentPeel3D.z * pullUnit;
    }

    for (let m = 0; m < skirtCount; m++) {
      const src = outerRowStart + m;
      const dst = gridVertCount + m;
      const s3 = src * 3;
      const d3 = dst * 3;
      pOut[d3] = pOut[s3] - nSurf.x * STICKER_EDGE_SKIRT;
      pOut[d3 + 1] = pOut[s3 + 1] - nSurf.y * STICKER_EDGE_SKIRT;
      pOut[d3 + 2] = pOut[s3 + 2] - nSurf.z * STICKER_EDGE_SKIRT;
    }

    const spAttr = shadowGeo.getAttribute("position") as THREE.BufferAttribute;
    const spOut = spAttr.array as Float32Array;
    const decalScale = 1.65;

    for (let j = 0; j < shCols; j++) {
      const vNorm = j / SH_SEG - 0.5;
      for (let i = 0; i < shCols; i++) {
        const uNorm = i / SH_SEG - 0.5;
        const idx = j * shCols + i;
        const lu = uNorm * dims.widthUnit * decalScale;
        const lv = vNorm * dims.heightUnit * decalScale;
        const ru = lu * cosR - lv * sinR;
        const rv = lu * sinR + lv * cosR;

        const dx = record.designX + ru * UNIT_TO_DESIGN_X;
        const dy = record.designY + rv * UNIT_TO_DESIGN_Y;
        sampler(dx, dy, pSurf, nSurf);

        const p3 = idx * 3;
        spOut[p3] = pSurf.x + nSurf.x * 0.00055;
        spOut[p3 + 1] = pSurf.y + nSurf.y * 0.00055;
        spOut[p3 + 2] = pSurf.z + nSurf.z * 0.00055;
      }
    }

    pAttr.needsUpdate = true;
    spAttr.needsUpdate = true;
    stickerGeo.computeVertexNormals();
    nAttr.needsUpdate = true;
    stickerGeo.computeBoundingSphere();
    shadowGeo.computeBoundingSphere();
  };

  const dispose = () => {
    stickerGeo.dispose();
    stickerMat.dispose();
    shadowGeo.dispose();
    shadowMat.dispose();
    shadowTex.dispose();
  };

  return {
    record,
    group,
    stickerMesh,
    shadowMesh,
    attachProgress: initialProgress,
    isAnimatingAttach: false,
    attachStartTime: 0,
    attachDurationMs: 430,
    updateGeometry,
    dispose,
  };
}
