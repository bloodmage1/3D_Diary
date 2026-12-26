import opentype from "opentype.js";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import layoutConfig from "../../layout.json";
import {
  getPageCells,
  hitTestPageCell,
  PageCellDef,
  readCellTextFromEntry,
} from "./pageCells";
import {
  blitActiveInkFromBaseCanvas,
  clearCellAreaFromBaseCanvas,
  DESIGN_PAGE_HEIGHT,
  DESIGN_PAGE_WIDTH,
  PAGE_TEX_HEIGHT,
  PAGE_TEX_WIDTH,
  renderPageToCanvas,
} from "./pageRenderer";
import {
  createBookclothMaps,
  createContactShadowTexture,
  createPaperPbrMaps,
} from "./pbrTextures";
import { OpticalDofRenderer } from "./dofRenderer";
import { createPen3D, Pen3DAssembly } from "./pen3d";
import {
  createSmartFarmEnvironment,
  SmartFarmSystem,
} from "./smartFarm3d";
import {
  createSticker3DInstance,
  Sticker3DInstance,
  SurfaceSamplerFn,
} from "./sticker3d";
import { BOOKMARK_TABS, TOTAL_SHEETS } from "./storage";
import {
  buildLiveCellWritingPlan,
  buildWritingPlan,
  ensureWritingFontLoaded,
  LiveCellWritingPlan,
  sampleWritingPlanAtT,
  WritingPlan,
} from "./svgPathWriting";
import {
  ActiveCellOverlayRect,
  CameraPresetName,
  CapturePoseName,
  HandwrittenInkRecord,
  PageEntry,
  StickerKind,
  StickerRecord,
} from "./types";

const W = layoutConfig.paper.widthUnit; // 1.48
const H = layoutConfig.paper.heightUnit; // 2.10
const CORNER_R = layoutConfig.paper.cornerRadiusUnit; // 0.048
const SHEET_THICK =
  layoutConfig.paper.sheetThicknessUnit * layoutConfig.paper.visualBulkFactor;
const RAW_HALF_THICK = layoutConfig.paper.sheetThicknessUnit * 0.5;
const SEG_X = layoutConfig.paper.segmentsX; // 72
const SEG_Y = layoutConfig.paper.segmentsY; // 48

const SHEET_SPINE_OFFSET = 0.0014;
const COVER_SPINE_HALF = layoutConfig.cover.spineGapUnit * 0.5;

const COVER_W = layoutConfig.cover.widthUnit; // 1.53
const COVER_H = layoutConfig.cover.heightUnit; // 2.18
const COVER_THICK = layoutConfig.cover.thicknessUnit; // 0.028

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function outerProfileWidth(vNorm: number): number {
  const zAbs = Math.abs(vNorm * H);
  const straightHalfH = H * 0.5 - CORNER_R;
  if (zAbs <= straightHalfH) return W;
  const dz = Math.min(CORNER_R, zAbs - straightHalfH);
  const inset = CORNER_R - Math.sqrt(Math.max(0, CORNER_R * CORNER_R - dz * dz));
  return W - inset;
}

interface PaperPbrBundle {
  normalMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
}

interface DualSheetMesh {
  group: THREE.Group;
  frontGeo: THREE.BufferGeometry;
  backGeo: THREE.BufferGeometry;
  frontMat: THREE.MeshStandardMaterial;
  backMat: THREE.MeshStandardMaterial;
  frontMesh: THREE.Mesh;
  backMesh: THREE.Mesh;
}

function createDualSheetMesh(
  frontTex: THREE.Texture,
  backTex: THREE.Texture,
  paperPbr: PaperPbrBundle,
): DualSheetMesh {
  const cols = SEG_X + 1;
  const rows = SEG_Y + 1;
  const count = cols * rows;

  const makeGeo = (isBack: boolean) => {
    const geo = new THREE.BufferGeometry();
    const pos = new Float32Array(count * 3);
    const norm = new Float32Array(count * 3);
    const uv = new Float32Array(count * 2);

    for (let j = 0; j < rows; j++) {
      const vFrac = j / SEG_Y;
      for (let i = 0; i < cols; i++) {
        const uFrac = i / SEG_X;
        const idx = j * cols + i;
        uv[idx * 2] = isBack ? 1 - uFrac : uFrac;
        uv[idx * 2 + 1] = 1 - vFrac;
        norm[idx * 3 + 1] = isBack ? -1 : 1;
      }
    }

    const indices: number[] = [];
    for (let j = 0; j < SEG_Y; j++) {
      for (let i = 0; i < SEG_X; i++) {
        const a = j * cols + i;
        const b = a + 1;
        const c = a + cols;
        const d = c + 1;
        if (!isBack) {
          indices.push(a, c, b, b, c, d);
        } else {
          indices.push(a, b, c, b, d, c);
        }
      }
    }

    geo.setIndex(indices);
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    geo.setAttribute("normal", new THREE.BufferAttribute(norm, 3));
    geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
    return geo;
  };

  const frontGeo = makeGeo(false);
  const backGeo = makeGeo(true);

  const matParams: THREE.MeshStandardMaterialParameters = {
    color: "#FFFDF9",
    normalMap: paperPbr.normalMap,
    normalScale: new THREE.Vector2(0.32, 0.32),
    bumpMap: paperPbr.bumpMap,
    bumpScale: 0.0018,
    roughnessMap: paperPbr.roughnessMap,
    roughness: 0.94,
    metalness: 0.0,
    envMapIntensity: 0.08,
    side: THREE.FrontSide,
  };

  const frontMat = new THREE.MeshStandardMaterial({
    ...matParams,
    map: frontTex,
  });

  const backMat = new THREE.MeshStandardMaterial({
    ...matParams,
    map: backTex,
  });

  const frontMesh = new THREE.Mesh(frontGeo, frontMat);
  const backMesh = new THREE.Mesh(backGeo, backMat);
  frontMesh.castShadow = true;
  frontMesh.receiveShadow = true;
  backMesh.castShadow = true;
  backMesh.receiveShadow = true;

  const group = new THREE.Group();
  group.add(frontMesh, backMesh);

  return { group, frontGeo, backGeo, frontMat, backMat, frontMesh, backMesh };
}

const colsCount = SEG_X + 1;
const rowsCount = SEG_Y + 1;
const gridX = new Float32Array(colsCount * rowsCount);
const gridY = new Float32Array(colsCount * rowsCount);
const gridZ = new Float32Array(colsCount * rowsCount);

function computeRestingRightAngle(
  u: number,
  spineY: number,
  targetOuterY: number,
  archHeight: number,
): number {
  const eps = 0.004;
  const u0 = Math.max(0, u - eps);
  const u1 = Math.min(1, u + eps);
  const evalY = (t: number) => {
    const baseRamp = spineY + (targetOuterY - spineY) * Math.pow(t, 0.78);
    const bell = archHeight * Math.sin(Math.PI * Math.pow(t, 0.68)) * (1 - 0.22 * t);
    return baseRamp + bell;
  };
  const dydx = (evalY(u1) - evalY(u0)) / ((u1 - u0) * W);
  return Math.atan(dydx);
}

function sampleTurnSpline(
  p: number,
  y0: number,
  y25: number,
  y50: number,
  y75: number,
  y100: number,
): number {
  const knots = [y0, y25, y50, y75, y100];
  const scaled = clamp01(p) * 4;
  const seg = Math.min(3, Math.floor(scaled));
  const t = scaled - seg;

  const p0 = knots[Math.max(0, seg - 1)];
  const p1 = knots[seg];
  const p2 = knots[seg + 1];
  const p3 = knots[Math.min(4, seg + 2)];

  const m1 = 0.5 * (p2 - p0);
  const m2 = 0.5 * (p3 - p1);
  const t2 = t * t;
  const t3 = t2 * t;

  return (
    (2 * t3 - 3 * t2 + 1) * p1 +
    (t3 - 2 * t2 + t) * m1 +
    (-2 * t3 + 3 * t2) * p2 +
    (t3 - t2) * m2
  );
}

function deformDualSheet(
  sheet: DualSheetMesh,
  spatialProgress: number,
  rightStackTopY: number,
  leftStackTopY: number,
  spineValleyY: number,
): void {
  const p = clamp01(spatialProgress);
  const sinP = Math.sin(Math.PI * p);
  const cornerLead = layoutConfig.animation.cornerLeadFactor;
  const archAmp = layoutConfig.paper.restingArchHeightMm * 0.01;

  for (let j = 0; j < rowsCount; j++) {
    const vFrac = j / SEG_Y;
    const vNorm = vFrac - 0.5;
    const rowWidth = outerProfileWidth(vNorm);
    const ds = rowWidth / SEG_X;

    const leadDelta = cornerLead * sinP * (vNorm + 0.12);
    const pLocal = clamp01(p + leadDelta);
    const localSin = Math.sin(Math.PI * pLocal);

    const x0 = SHEET_SPINE_OFFSET * (1 - 2 * pLocal);
    const y0 = spineValleyY + 0.0028 * localSin;
    const microWaveZ = Math.sin(vFrac * Math.PI * 3.0) * 0.0007;
    const baseZ = vNorm * H + microWaveZ;

    let curX = x0;
    let curY = y0;
    let rightStaticY = spineValleyY;
    let leftStaticY = spineValleyY;

    const rowOffset = j * colsCount;
    gridX[rowOffset] = curX;
    gridY[rowOffset] = curY;
    gridZ[rowOffset] = baseZ;

    for (let i = 1; i <= SEG_X; i++) {
      const u = (i - 0.5) / SEG_X;

      const restRight = computeRestingRightAngle(u, spineValleyY, rightStackTopY, archAmp);
      const restLeft =
        Math.PI - computeRestingRightAngle(u, spineValleyY, leftStackTopY, archAmp);

      rightStaticY += Math.sin(restRight) * ds;
      leftStaticY += Math.sin(restLeft) * ds;

      const theta25 = restRight + 1.28 * Math.pow(u, 1.48);
      const theta50 =
        0.68 +
        2.0 * Math.pow(u, 0.78) -
        0.34 * Math.pow(Math.max(0, u - 0.58) / 0.42, 1.7);
      const theta75 = 2.02 + 1.15 * Math.pow(u, 1.15);

      const theta = sampleTurnSpline(
        pLocal,
        restRight,
        theta25,
        theta50,
        theta75,
        restLeft,
      );

      curX += Math.cos(theta) * ds;
      curY += Math.sin(theta) * ds;

      if (p > 0.001 && p < 0.999) {
        const underlyingY = curX >= 0 ? rightStaticY : leftStaticY;
        const minClearY = underlyingY + 0.0024;
        if (curY < minClearY) {
          curY = minClearY;
        }
      }

      const zConicalPull = -leadDelta * 0.046 * u * localSin;

      gridX[rowOffset + i] = curX;
      gridY[rowOffset + i] = curY;
      gridZ[rowOffset + i] = baseZ + zConicalPull;
    }
  }

  const fPos = sheet.frontGeo.getAttribute("position") as THREE.BufferAttribute;
  const fNorm = sheet.frontGeo.getAttribute("normal") as THREE.BufferAttribute;
  const bPos = sheet.backGeo.getAttribute("position") as THREE.BufferAttribute;
  const bNorm = sheet.backGeo.getAttribute("normal") as THREE.BufferAttribute;

  const fp = fPos.array as Float32Array;
  const fn = fNorm.array as Float32Array;
  const bp = bPos.array as Float32Array;
  const bn = bNorm.array as Float32Array;

  for (let j = 0; j < rowsCount; j++) {
    const jPrev = Math.max(0, j - 1);
    const jNext = Math.min(SEG_Y, j + 1);
    for (let i = 0; i < colsCount; i++) {
      const iPrev = Math.max(0, i - 1);
      const iNext = Math.min(SEG_X, i + 1);

      const idx = j * colsCount + i;
      const idxU0 = j * colsCount + iPrev;
      const idxU1 = j * colsCount + iNext;
      const idxV0 = jPrev * colsCount + i;
      const idxV1 = jNext * colsCount + i;

      const tux = gridX[idxU1] - gridX[idxU0];
      const tuy = gridY[idxU1] - gridY[idxU0];
      const tuz = gridZ[idxU1] - gridZ[idxU0];

      const tvx = gridX[idxV1] - gridX[idxV0];
      const tvy = gridY[idxV1] - gridY[idxV0];
      const tvz = gridZ[idxV1] - gridZ[idxV0];

      let nx = tvy * tuz - tvz * tuy;
      let ny = tvz * tux - tvx * tuz;
      let nz = tvx * tuy - tvy * tux;
      const len = Math.hypot(nx, ny, nz) || 1;
      nx /= len;
      ny /= len;
      nz /= len;

      const x = gridX[idx];
      const y = gridY[idx];
      const z = gridZ[idx];
      const p3 = idx * 3;

      fp[p3] = x + nx * RAW_HALF_THICK;
      fp[p3 + 1] = y + ny * RAW_HALF_THICK;
      fp[p3 + 2] = z + nz * RAW_HALF_THICK;
      fn[p3] = nx;
      fn[p3 + 1] = ny;
      fn[p3 + 2] = nz;

      bp[p3] = x - nx * RAW_HALF_THICK;
      bp[p3 + 1] = y - ny * RAW_HALF_THICK;
      bp[p3 + 2] = z - nz * RAW_HALF_THICK;
      bn[p3] = -nx;
      bn[p3 + 1] = -ny;
      bn[p3 + 2] = -nz;
    }
  }

  fPos.needsUpdate = true;
  fNorm.needsUpdate = true;
  bPos.needsUpdate = true;
  bNorm.needsUpdate = true;
  sheet.frontGeo.computeBoundingSphere();
  sheet.backGeo.computeBoundingSphere();
}

function buildLayeredPageStackGeometry(
  side: "left" | "right",
  sheetCount: number,
  baseY: number,
  spineValleyY: number,
): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  const count = Math.max(1, sheetCount);
  const dir = side === "right" ? 1 : -1;

  const perimSamples: Array<{
    xLocal: number;
    z: number;
    outX: number;
    outZ: number;
    sCoord: number;
  }> = [];

  let runningS = 0;
  const pushSample = (xLocal: number, z: number, outX: number, outZ: number) => {
    if (perimSamples.length > 0) {
      const prev = perimSamples[perimSamples.length - 1];
      runningS += Math.hypot(xLocal - prev.xLocal, z - prev.z);
    }
    perimSamples.push({ xLocal, z, outX, outZ, sCoord: runningS });
  };

  const spineStart = 0.06;
  const topSteps = 8;
  for (let s = 0; s <= topSteps; s++) {
    const t = s / topSteps;
    pushSample(
      spineStart + t * (SHEET_SPINE_OFFSET + W - CORNER_R - spineStart),
      -H * 0.5,
      0,
      -1,
    );
  }
  const cornerSteps = 5;
  for (let s = 1; s <= cornerSteps; s++) {
    const ang = -Math.PI * 0.5 + (s / cornerSteps) * (Math.PI * 0.5);
    pushSample(
      SHEET_SPINE_OFFSET + (W - CORNER_R) + Math.cos(ang) * CORNER_R,
      -(H * 0.5 - CORNER_R) + Math.sin(ang) * CORNER_R,
      Math.cos(ang),
      Math.sin(ang),
    );
  }
  const foreSteps = 16;
  for (let s = 1; s < foreSteps; s++) {
    const t = s / foreSteps;
    pushSample(
      SHEET_SPINE_OFFSET + W,
      -(H * 0.5 - CORNER_R) + t * (H - 2 * CORNER_R),
      1,
      0,
    );
  }
  for (let s = 0; s <= cornerSteps; s++) {
    const ang = (s / cornerSteps) * (Math.PI * 0.5);
    pushSample(
      SHEET_SPINE_OFFSET + (W - CORNER_R) + Math.cos(ang) * CORNER_R,
      H * 0.5 - CORNER_R + Math.sin(ang) * CORNER_R,
      Math.cos(ang),
      Math.sin(ang),
    );
  }
  for (let s = 1; s <= topSteps; s++) {
    const t = 1 - s / topSteps;
    pushSample(
      spineStart + t * (SHEET_SPINE_OFFSET + W - CORNER_R - spineStart),
      H * 0.5,
      0,
      1,
    );
  }

  const P = perimSamples.length;
  const positions: number[] = [];
  const colors: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const jitterAmp = layoutConfig.paper.edgeJitterMm * 0.01;

  for (let k = 0; k < count; k++) {
    const hash =
      Math.sin((k + 1) * 12.9898 + (side === "right" ? 3.1 : 7.7)) * 43758.5453;
    const rand = hash - Math.floor(hash);
    const hash2 = Math.sin((k + 1) * 78.233 + 1.9) * 19341.123;
    const rand2 = hash2 - Math.floor(hash2);

    const sheetOffset = (rand - 0.5) * 2 * jitterAmp;
    const fanPull = -k * 0.000088;

    const yBot = baseY + k * SHEET_THICK;
    const yMid = yBot + SHEET_THICK * (0.48 + (rand2 - 0.5) * 0.14);
    const yTop = yBot + SHEET_THICK;

    const ridgeTone = 0.96 + (rand - 0.5) * 0.05;
    const grooveTone = 0.64 + (rand2 - 0.5) * 0.08;

    const baseVert = positions.length / 3;
    const rings = [
      { y: yBot, bulge: -0.00085, c: grooveTone, vOff: 0 },
      { y: yMid, bulge: 0.00075, c: ridgeTone, vOff: 0.5 },
      { y: yTop, bulge: -0.00085, c: grooveTone * 1.04, vOff: 1 },
    ];

    for (const ring of rings) {
      for (let p = 0; p < P; p++) {
        const sample = perimSamples[p];
        const alongWave =
          Math.sin(sample.sCoord * 5.2 + rand * 6.28) * 0.00095 +
          Math.cos(sample.sCoord * 13.7 + rand2 * 6.28) * 0.0005;
        const radialOffset = fanPull + sheetOffset + alongWave + ring.bulge;
        const x = dir * (sample.xLocal + radialOffset * sample.outX);
        const z = sample.z + (sheetOffset * 0.4 + alongWave * 0.6 + ring.bulge) * sample.outZ;

        const uSpine = clamp01((sample.xLocal - 0.04) / 0.26);
        const smoothTaper = uSpine * uSpine * (3 - 2 * uSpine);
        const yTapered =
          (spineValleyY - 0.002) * (1 - smoothTaper) + ring.y * smoothTaper;

        positions.push(x, yTapered, z);
        colors.push(ring.c * 0.98, ring.c * 0.95, ring.c * 0.89);
        uvs.push(sample.sCoord * 1.5, (k + ring.vOff) * 0.15);
      }
    }

    for (let r = 0; r < 2; r++) {
      const r0 = baseVert + r * P;
      const r1 = baseVert + (r + 1) * P;
      for (let p = 0; p < P - 1; p++) {
        const a = r0 + p;
        const b = r0 + p + 1;
        const c = r1 + p;
        const d = r1 + p + 1;
        if (dir > 0) {
          indices.push(a, b, c, b, d, c);
        } else {
          indices.push(a, c, b, b, c, d);
        }
      }
    }
  }

  geo.setIndex(indices);
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geo.computeVertexNormals();
  return geo;
}

export interface DiarySceneCallbacks {
  onSpreadChange?: (spreadIndex: number) => void;
  onOpenChange?: (isOpen: boolean) => void;
  onCellCheckboxToggle?: (pageNumber: number, cell: PageCellDef) => void;
  onActiveCellChange?: (overlay: ActiveCellOverlayRect | null) => void;
  onHandwrittenCommit?: (pageNumber: number, record: HandwrittenInkRecord) => void;
  onStickersChange?: (pageNumber: number, stickers: StickerRecord[]) => void;
  onWritingStateChange?: (isWriting: boolean, progress: number) => void;
}

export class DiarySceneController {
  private container: HTMLElement;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private callbacks: DiarySceneCallbacks;

  private paperPbr: PaperPbrBundle;
  private diaryRoot = new THREE.Group();
  private frontCoverPivot = new THREE.Group();
  private contactShadowMesh!: THREE.Mesh;
  private leftStackMesh: THREE.Mesh;
  private rightStackMesh: THREE.Mesh;
  private stackMaterial: THREE.MeshStandardMaterial;

  private leftSheet: DualSheetMesh;
  private rightSheet: DualSheetMesh;
  private turnSheet: DualSheetMesh;
  private spineShadowStrip: THREE.Mesh;
  private pen3d: Pen3DAssembly;
  private stickersRoot = new THREE.Group();
  private stickerInstances = new Map<string, Sticker3DInstance>();
  private keyLightDir = new THREE.Vector3(-3.0, 2.33, -1.18).normalize();
  private tabMeshes: Array<{
    mesh: THREE.Mesh;
    spreadIndex: number;
    zPos: number;
  }> = [];

  private canvases = new Map<string, HTMLCanvasElement>();
  private baseCanvases = new Map<string, HTMLCanvasElement>();
  private textures = new Map<string, THREE.CanvasTexture>();
  private envTexture: THREE.Texture | null = null;

  private entries: Record<number, PageEntry>;
  private spreadIndex: number;
  private isOpen = true;
  private coverCloseProgress = 0;
  private targetCoverClose = 0;

  // On-Page Interactive Cell Hover & Active Inline Editing State
  private hoveredCell: { side: "left" | "right"; cellId: string } | null = null;
  private editingCell: {
    side: "left" | "right";
    pageNumber: number;
    cell: PageCellDef;
  } | null = null;
  private lastProjectedOverlayKey = "";

  // Page turn state
  private isTurning = false;
  private turnDirection: "next" | "prev" = "next";
  private turnStartTime = 0;
  private turnProgress = 0;
  private frozenTurnProgress: number | null = null;
  private pendingTargetSpread: number | null = null;

  // 3D Pen writing & SVG-Path 1:1 ink state
  private loadedFont: opentype.Font | null = null;
  private activePlan: WritingPlan | null = null;
  private activeTargetCellId: string | undefined = undefined;
  private commitAsHandwrittenRecord = false;
  private isWriting = false;
  private writeStartProgress = 0;
  private writeStartTime = 0;
  private writeDurationMs = 2400;
  private writeProgress = 0;
  private frozenWriteProgress: number | null = null;
  private followCloseupWhileWriting = false;

  // Live per-Jamo keystroke pen writing state
  private liveCellPrevText = "";
  private liveCellPrevPlan: LiveCellWritingPlan | null = null;
  private liveHoverTargetCanvas = { x: 0, y: 0 };
  private liveHoverCurrentCanvas = { x: 0, y: 0 };
  private liveHoverCurrentLift = 0.018;
  private liveHoverDir = { x: 0.72, y: 0.69 };

  // 3D Smart-Farm Background & Page-Fill Growth Sync + Optical DoF
  private smartFarm!: SmartFarmSystem;
  private dofRenderer!: OpticalDofRenderer;
  private targetSpreadFillRatio = 0.5;
  private currentGrowth = 0.5;
  private forcedGrowthOverride: number | null = null;
  private isMacroFarmDetailView = false;
  private lastAnimTime = 0;
  private captureSnapshotEntries: Record<number, PageEntry> | null = null;

  private camAnim: {
    startPos: THREE.Vector3;
    endPos: THREE.Vector3;
    startTarget: THREE.Vector3;
    endTarget: THREE.Vector3;
    startTime: number;
    durationMs: number;
  } | null = null;

  private rafId = 0;
  private frameTimes: number[] = [];
  private currentFps = 60;
  private ready = false;
  private raycaster = new THREE.Raycaster();
  private pointerDownPos = { x: 0, y: 0 };

  private tmpPos = new THREE.Vector3();
  private tmpNorm = new THREE.Vector3(0, 1, 0);
  private tmpDirXZ = new THREE.Vector2();

  constructor(
    container: HTMLElement,
    initialEntries: Record<number, PageEntry>,
    initialSpread: number,
    callbacks: DiarySceneCallbacks = {},
  ) {
    this.container = container;
    this.entries = initialEntries;
    this.spreadIndex = Math.max(1, Math.min(59, initialSpread));
    this.callbacks = callbacks;

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: "high-performance",
      preserveDrawingBuffer: true,
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(container.clientWidth || 1440, container.clientHeight || 1024);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.24;
    container.appendChild(this.renderer.domElement);

    const maxAniso = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    this.paperPbr = createPaperPbrMaps(maxAniso);

    const initW = container.clientWidth || 1440;
    const initH = container.clientHeight || 1024;

    this.scene = new THREE.Scene();
    // Warm morning sunlit glasshouse sky/atmosphere & gentle distance FogExp2
    this.scene.background = new THREE.Color("#DCE3D8");
    this.scene.fog = new THREE.FogExp2("#DCE3D8", 0.026);

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const roomEnv = new RoomEnvironment();
    this.envTexture = pmrem.fromScene(roomEnv, 0.04).texture;
    this.scene.environment = null;
    roomEnv.dispose();
    pmrem.dispose();

    this.camera = new THREE.PerspectiveCamera(
      layoutConfig.camera.fov,
      initW / initH,
      layoutConfig.camera.near,
      layoutConfig.camera.far,
    );

    this.dofRenderer = new OpticalDofRenderer(this.renderer, initW, initH);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.enablePan = false;
    this.controls.minDistance = layoutConfig.camera.orbitLimits.minDistance;
    this.controls.maxDistance = layoutConfig.camera.orbitLimits.maxDistance;
    this.controls.minPolarAngle = THREE.MathUtils.degToRad(
      layoutConfig.camera.orbitLimits.minPolarDeg,
    );
    this.controls.maxPolarAngle = THREE.MathUtils.degToRad(
      layoutConfig.camera.orbitLimits.maxPolarDeg,
    );
    this.controls.minAzimuthAngle = THREE.MathUtils.degToRad(
      layoutConfig.camera.orbitLimits.minAzimuthDeg,
    );
    this.controls.maxAzimuthAngle = THREE.MathUtils.degToRad(
      layoutConfig.camera.orbitLimits.maxAzimuthDeg,
    );

    this.setupLightingAndDesk(maxAniso);
    this.scene.add(this.diaryRoot);

    this.stackMaterial = new THREE.MeshStandardMaterial({
      color: "#FFFDF8",
      vertexColors: true,
      normalMap: this.paperPbr.normalMap,
      normalScale: new THREE.Vector2(0.28, 0.28),
      roughnessMap: this.paperPbr.roughnessMap,
      roughness: 0.95,
      metalness: 0.0,
      envMapIntensity: 0.08,
    });

    this.leftStackMesh = new THREE.Mesh(new THREE.BufferGeometry(), this.stackMaterial);
    this.rightStackMesh = new THREE.Mesh(new THREE.BufferGeometry(), this.stackMaterial);
    this.leftStackMesh.castShadow = true;
    this.leftStackMesh.receiveShadow = true;
    this.rightStackMesh.castShadow = true;
    this.rightStackMesh.receiveShadow = true;

    this.buildHardcoverAndTabs(maxAniso);
    this.diaryRoot.add(this.leftStackMesh, this.rightStackMesh);

    this.leftSheet = createDualSheetMesh(
      this.getSlotTexture("leftFront"),
      this.getSlotTexture("leftBack"),
      this.paperPbr,
    );
    this.rightSheet = createDualSheetMesh(
      this.getSlotTexture("rightFront"),
      this.getSlotTexture("rightBack"),
      this.paperPbr,
    );
    this.turnSheet = createDualSheetMesh(
      this.getSlotTexture("turnFront"),
      this.getSlotTexture("turnBack"),
      this.paperPbr,
    );
    this.turnSheet.group.visible = false;

    this.diaryRoot.add(this.leftSheet.group, this.rightSheet.group, this.turnSheet.group);

    this.spineShadowStrip = this.createSpineCreaseMesh();
    this.diaryRoot.add(this.spineShadowStrip);

    this.diaryRoot.add(this.stickersRoot);

    this.pen3d = createPen3D(this.envTexture);
    this.pen3d.setVisible(false);
    this.diaryRoot.add(this.pen3d.root, this.pen3d.contactDecal);

    this.setCameraPreset("front", true);
    this.rebuildSpreadVisuals();
    this.recomputeTargetGrowth();
    this.currentGrowth = this.targetSpreadFillRatio;
    this.smartFarm.updateGrowth(this.currentGrowth, 0);
    this.bindEvents();

    ensureWritingFontLoaded()
      .then((font) => {
        this.loadedFont = font;
        this.rebuildSpreadVisuals();
      })
      .catch(() => {});

    this.ready = true;
    this.animate(performance.now());
  }

  private getSlotTexture(slot: string): THREE.CanvasTexture {
    let tex = this.textures.get(slot);
    if (!tex) {
      const canvas = document.createElement("canvas");
      canvas.width = PAGE_TEX_WIDTH;
      canvas.height = PAGE_TEX_HEIGHT;
      this.canvases.set(slot, canvas);

      const baseCanvas = document.createElement("canvas");
      baseCanvas.width = PAGE_TEX_WIDTH;
      baseCanvas.height = PAGE_TEX_HEIGHT;
      this.baseCanvases.set(slot, baseCanvas);

      tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
      tex.minFilter = THREE.LinearMipmapLinearFilter;
      tex.magFilter = THREE.LinearFilter;
      this.textures.set(slot, tex);
    }
    return tex;
  }

  private paintSlot(slot: string, pageNumber: number, fastInkOnly = false): void {
    const canvas = this.canvases.get(slot);
    const baseCanvas = this.baseCanvases.get(slot);
    const tex = this.textures.get(slot);
    if (!canvas || !baseCanvas || !tex) return;

    const sideForSlot: "left" | "right" | null =
      slot === "leftBack" ? "left" : slot === "rightFront" ? "right" : null;

    const highlight = sideForSlot
      ? {
          hoveredCellId:
            this.hoveredCell?.side === sideForSlot ? this.hoveredCell.cellId : null,
          editingCellId:
            this.editingCell?.side === sideForSlot ? this.editingCell.cell.id : null,
        }
      : undefined;

    const activeOverlay =
      this.activePlan && this.activePlan.pageNumber === pageNumber
        ? {
            plan: this.activePlan,
            progress: this.writeProgress,
            targetCellId: this.activeTargetCellId,
            clearBox:
              this.editingCell && this.editingCell.pageNumber === pageNumber
                ? this.editingCell.cell.box
                : undefined,
          }
        : null;

    if (fastInkOnly && activeOverlay) {
      blitActiveInkFromBaseCanvas(canvas, baseCanvas, activeOverlay);
      tex.needsUpdate = true;
      return;
    }

    renderPageToCanvas(
      baseCanvas,
      this.entries[pageNumber],
      pageNumber,
      activeOverlay ? { ...activeOverlay, progress: 0 } : null,
      this.loadedFont,
      highlight,
    );
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(baseCanvas, 0, 0);
    }
    if (activeOverlay) {
      blitActiveInkFromBaseCanvas(canvas, baseCanvas, activeOverlay);
    }
    tex.needsUpdate = true;
  }

  private sampleCurvedGeometryUV(
    geo: THREE.BufferGeometry,
    isMirroredU: boolean,
    designX: number,
    designY: number,
    outPos: THREE.Vector3,
    outNorm: THREE.Vector3,
  ): void {
    const posAttr = geo.getAttribute("position") as THREE.BufferAttribute;
    const normAttr = geo.getAttribute("normal") as THREE.BufferAttribute;
    const posArr = posAttr.array as Float32Array;
    const normArr = normAttr.array as Float32Array;

    const uFrac = isMirroredU
      ? clamp01(1 - designX / DESIGN_PAGE_WIDTH)
      : clamp01(designX / DESIGN_PAGE_WIDTH);
    const vFrac = clamp01(designY / DESIGN_PAGE_HEIGHT);

    const uGrid = uFrac * SEG_X;
    const vGrid = vFrac * SEG_Y;
    const i0 = Math.min(SEG_X - 1, Math.max(0, Math.floor(uGrid)));
    const j0 = Math.min(SEG_Y - 1, Math.max(0, Math.floor(vGrid)));
    const fu = uGrid - i0;
    const fv = vGrid - j0;

    const a = j0 * colsCount + i0;
    const b = a + 1;
    const c = a + colsCount;
    const d = c + 1;

    const readVec = (arr: Float32Array, idx: number, v: THREE.Vector3) =>
      v.set(arr[idx * 3], arr[idx * 3 + 1], arr[idx * 3 + 2]);

    const pA = new THREE.Vector3();
    const pB = new THREE.Vector3();
    const pC = new THREE.Vector3();
    const pD = new THREE.Vector3();

    if (fu + fv <= 1) {
      const wA = 1 - fu - fv;
      const wB = fu;
      const wC = fv;
      readVec(posArr, a, pA);
      readVec(posArr, b, pB);
      readVec(posArr, c, pC);
      outPos
        .set(0, 0, 0)
        .addScaledVector(pA, wA)
        .addScaledVector(pB, wB)
        .addScaledVector(pC, wC);

      readVec(normArr, a, pA);
      readVec(normArr, b, pB);
      readVec(normArr, c, pC);
      outNorm
        .set(0, 0, 0)
        .addScaledVector(pA, wA)
        .addScaledVector(pB, wB)
        .addScaledVector(pC, wC)
        .normalize();
    } else {
      const wD = fu + fv - 1;
      const wB = 1 - fv;
      const wC = 1 - fu;
      readVec(posArr, b, pB);
      readVec(posArr, c, pC);
      readVec(posArr, d, pD);
      outPos
        .set(0, 0, 0)
        .addScaledVector(pB, wB)
        .addScaledVector(pC, wC)
        .addScaledVector(pD, wD);

      readVec(normArr, b, pB);
      readVec(normArr, c, pC);
      readVec(normArr, d, pD);
      outNorm
        .set(0, 0, 0)
        .addScaledVector(pB, wB)
        .addScaledVector(pC, wC)
        .addScaledVector(pD, wD)
        .normalize();
    }
  }

  private sampleCurvedPageFromCanvas(
    side: "left" | "right",
    designX: number,
    designY: number,
    outPos: THREE.Vector3,
    outNorm: THREE.Vector3,
  ): void {
    const geo =
      side === "right" ? this.rightSheet.frontGeo : this.leftSheet.backGeo;
    this.sampleCurvedGeometryUV(
      geo,
      side === "left",
      designX,
      designY,
      outPos,
      outNorm,
    );
  }

  public getPageHeight(worldX: number, worldZ: number): number {
    const side: "left" | "right" = worldX >= 0 ? "right" : "left";
    const geo =
      side === "right" ? this.rightSheet.frontGeo : this.leftSheet.backGeo;
    const posArr = (geo.getAttribute("position") as THREE.BufferAttribute)
      .array as Float32Array;

    const vFrac = clamp01(worldZ / H + 0.5);
    const vGrid = vFrac * SEG_Y;
    const j0 = Math.min(SEG_Y - 1, Math.max(0, Math.floor(vGrid)));
    const fv = vGrid - j0;

    let bestI = 0;
    let bestFu = 0;
    for (let i = 0; i < SEG_X; i++) {
      const idx0 = (j0 * colsCount + i) * 3;
      const idx1 = idx0 + 3;
      const x0 = posArr[idx0];
      const x1 = posArr[idx1];
      const minX = Math.min(x0, x1);
      const maxX = Math.max(x0, x1);
      if (worldX >= minX - 1e-4 && worldX <= maxX + 1e-4) {
        bestI = i;
        bestFu = Math.abs(x1 - x0) > 1e-6 ? clamp01((worldX - x0) / (x1 - x0)) : 0;
        break;
      }
      if (i === SEG_X - 1) {
        bestI = SEG_X - 1;
        bestFu = 1;
      }
    }

    const a = j0 * colsCount + bestI;
    const b = a + 1;
    const c = a + colsCount;
    const d = c + 1;

    if (bestFu + fv <= 1) {
      const wA = 1 - bestFu - fv;
      return (
        wA * posArr[a * 3 + 1] +
        bestFu * posArr[b * 3 + 1] +
        fv * posArr[c * 3 + 1]
      );
    }
    const wD = bestFu + fv - 1;
    return (
      (1 - fv) * posArr[b * 3 + 1] +
      (1 - bestFu) * posArr[c * 3 + 1] +
      wD * posArr[d * 3 + 1]
    );
  }

  /**
   * Projects a 2D logical cell box on the curved 3D sheet into exact screen CSS coordinates
   * so the HTML text box sits directly inside that notebook cell!
   */
  private projectCellToScreenRect(
    side: "left" | "right",
    box: { x: number; y: number; w: number; h: number },
  ): { left: number; top: number; width: number; height: number; rotationDeg: number } {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const w = rect.width || 1440;
    const h = rect.height || 1024;

    const pTL = new THREE.Vector3();
    const pTR = new THREE.Vector3();
    const pBL = new THREE.Vector3();
    const pBR = new THREE.Vector3();
    const nDummy = new THREE.Vector3();

    this.sampleCurvedPageFromCanvas(side, box.x, box.y, pTL, nDummy);
    this.sampleCurvedPageFromCanvas(side, box.x + box.w, box.y, pTR, nDummy);
    this.sampleCurvedPageFromCanvas(side, box.x, box.y + box.h, pBL, nDummy);
    this.sampleCurvedPageFromCanvas(side, box.x + box.w, box.y + box.h, pBR, nDummy);

    const toScreen = (v: THREE.Vector3) => {
      const proj = v.clone().project(this.camera);
      return {
        x: (proj.x * 0.5 + 0.5) * w,
        y: (-proj.y * 0.5 + 0.5) * h,
      };
    };

    const sTL = toScreen(pTL);
    const sTR = toScreen(pTR);
    const sBL = toScreen(pBL);
    const sBR = toScreen(pBR);

    const rotationDeg =
      (Math.atan2(sTR.y - sTL.y, sTR.x - sTL.x) * 180) / Math.PI;
    const topMidX = (sTL.x + sTR.x) * 0.5;
    const topMidY = (sTL.y + sTR.y) * 0.5;
    const botMidX = (sBL.x + sBR.x) * 0.5;
    const botMidY = (sBL.y + sBR.y) * 0.5;

    const projWidth =
      (Math.hypot(sTR.x - sTL.x, sTR.y - sTL.y) +
        Math.hypot(sBR.x - sBL.x, sBR.y - sBL.y)) *
      0.5;
    const projHeight = Math.hypot(botMidX - topMidX, botMidY - topMidY);
    const centerX = (topMidX + botMidX) * 0.5;
    const centerY = (topMidY + botMidY) * 0.5;

    return {
      left: Math.round(centerX - projWidth * 0.5),
      top: Math.round(centerY - projHeight * 0.5),
      width: Math.max(60, Math.round(projWidth)),
      height: Math.max(24, Math.round(projHeight)),
      rotationDeg: Math.round(rotationDeg * 100) / 100,
    };
  }

  public openCellEditor(side: "left" | "right", cellId: string): boolean {
    if (!this.isOpen) return false;
    const pageNumber =
      side === "right" ? 2 * this.spreadIndex + 1 : 2 * this.spreadIndex;
    const entry = this.entries[pageNumber];
    const cells = getPageCells(entry, pageNumber);
    const found = cells.find((c) => c.id === cellId);
    if (!found) return false;

    // Cancel any ongoing batch pen animation cleanly before editing
    this.isWriting = false;
    this.writeStartProgress = 0;
    this.frozenWriteProgress = null;
    this.commitAsHandwrittenRecord = false;

    // If viewed from steep side angle, gently ease back toward readable front view
    const azim = Math.abs(this.controls.getAzimuthalAngle());
    if (azim > 0.45) {
      this.setCameraPreset("front", false);
    }

    this.editingCell = { side, pageNumber, cell: found };
    this.activeTargetCellId = found.id;
    this.lastProjectedOverlayKey = "";

    const curText = readCellTextFromEntry(entry, found);
    this.liveCellPrevText = curText;

    if (this.loadedFont && curText.trim().length > 0) {
      const plan = buildLiveCellWritingPlan(this.loadedFont, {
        pageNumber,
        side,
        text: curText,
        startX: found.penStart.x,
        baselineY: found.penStart.baselineY,
        fontSizePx: found.penStart.fontSizePx,
        maxWidth: found.penStart.maxWidth,
        lineHeight: found.penStart.lineHeight,
        maxLines: found.penStart.maxLines,
      });
      this.activePlan = plan;
      this.liveCellPrevPlan = plan;
      this.writeProgress = 1.0;
      this.liveHoverTargetCanvas = {
        x: plan.cursorEnd.x,
        y: plan.cursorEnd.y - found.penStart.fontSizePx * 0.2,
      };
    } else {
      this.activePlan = null;
      this.liveCellPrevPlan = null;
      this.writeProgress = 0;
      this.liveHoverTargetCanvas = {
        x: found.penStart.x,
        y: found.penStart.baselineY - found.penStart.fontSizePx * 0.2,
      };
      if (!this.loadedFont) {
        ensureWritingFontLoaded()
          .then((font) => {
            this.loadedFont = font;
            if (
              this.editingCell &&
              this.editingCell.pageNumber === pageNumber &&
              this.editingCell.cell.id === cellId &&
              this.liveCellPrevText.trim().length > 0
            ) {
              this.openCellEditor(side, cellId);
            }
          })
          .catch(() => {});
      }
    }

    this.liveHoverCurrentCanvas = { ...this.liveHoverTargetCanvas };
    this.liveHoverCurrentLift = 0.018;
    this.liveHoverDir = { x: 0.72, y: 0.69 };
    this.updateLivePenHoverPose(side);

    this.paintSlot(side === "right" ? "rightFront" : "leftBack", pageNumber);
    this.emitEditingOverlay(true);
    return true;
  }

  private updateLivePenHoverPose(side: "left" | "right"): void {
    this.sampleCurvedPageFromCanvas(
      side,
      this.liveHoverCurrentCanvas.x,
      this.liveHoverCurrentCanvas.y,
      this.tmpPos,
      this.tmpNorm,
    );
    this.tmpDirXZ.set(this.liveHoverDir.x, this.liveHoverDir.y);
    this.pen3d.setVisible(true);
    this.pen3d.updatePose(
      this.tmpPos.x,
      this.tmpPos.y,
      this.tmpPos.z,
      this.tmpNorm,
      this.liveHoverCurrentLift,
      this.tmpDirXZ,
    );
  }

  public setEntriesSilent(newEntries: Record<number, PageEntry>): void {
    this.entries = newEntries;
    this.recomputeTargetGrowth();
  }

  /**
   * Computes normalized [0.00 - 1.00] fill ratio of the currently open spread
   * based on character count + handwritten strokes + completed checkboxes + 3D stickers.
   */
  private computeEntryContentScore(entry: PageEntry | undefined): number {
    if (!entry) return 0;
    let charCount = 0;
    let checkCount = 0;

    for (const row of entry.schedule) {
      const t = (row.title || "").replace(/\s+/g, "");
      charCount += t.length;
      if (row.done) checkCount++;
    }
    for (let i = 0; i < entry.focusItems.length; i++) {
      const f = (entry.focusItems[i] || "").replace(/\s+/g, "");
      charCount += f.length;
      if (entry.focusDone?.[i]) checkCount++;
    }
    const cleanMemo = (entry.memo || "")
      .replace(/^MEMO\s*\n?/i, "")
      .replace(/\s+/g, "");
    charCount += cleanMemo.length;

    const handwrittenBonus = (entry.handwritten?.length ?? 0) * 18;
    const stickerBonus = (entry.stickers?.length ?? 0) * 22;
    const checkBonus = checkCount * 10;

    return charCount + handwrittenBonus + stickerBonus + checkBonus;
  }

  private recomputeTargetGrowth(): void {
    const leftPage = 2 * this.spreadIndex;
    const rightPage = 2 * this.spreadIndex + 1;
    const totalScore =
      this.computeEntryContentScore(this.entries[leftPage]) +
      this.computeEntryContentScore(this.entries[rightPage]);

    // 0 score -> ~0.04 (bare wet substrate + germinating cotyledons)
    // ~135 score -> ~0.50 (mid-height leafy stems)
    // ~265+ score -> 0.95..1.00 (full canopy + white blossoms + ripe crimson berries + warm LED glow)
    this.targetSpreadFillRatio = clamp01(0.035 + totalScore / 275);
  }

  public setGrowthOverride(level: number | null, instant = false): void {
    this.forcedGrowthOverride = level === null ? null : clamp01(level);
    if (instant) {
      const g =
        this.forcedGrowthOverride !== null
          ? this.forcedGrowthOverride
          : this.targetSpreadFillRatio;
      this.currentGrowth = g;
      this.smartFarm.updateGrowth(this.currentGrowth, performance.now() * 0.001);
    }
  }

  public getGrowthState(): { pageFillRatio: number; currentGrowth: number } {
    return {
      pageFillRatio: Math.round(this.targetSpreadFillRatio * 1000) / 1000,
      currentGrowth: Math.round(this.currentGrowth * 1000) / 1000,
    };
  }

  private syncDofToCamera(): void {
    const focusDist = this.camera.position.distanceTo(this.controls.target);
    if (this.isMacroFarmDetailView) {
      // Macro DSLR lens focus locked sharply onto foreground hero strawberry plant, berries & wet bed
      this.dofRenderer.setFocusParams({
        focusDist,
        safeHalfSpan: 0.24,
        focalFalloff: 0.95,
        maxBlurPx: 10.5,
      });
    } else {
      // Diary priority focus: 100% of the diary pages, pen, and 3D stickers have 0.0 blur,
      // while sunken & rear greenhouse beds gently defocus with natural optical bokeh!
      this.dofRenderer.setFocusParams({
        focusDist,
        safeHalfSpan: Math.max(0.52, focusDist * 0.135),
        focalFalloff: 1.55,
        maxBlurPx: 6.4,
      });
    }
  }

  /**
   * Real-time per-Jamo keystroke 3D pen writing handler!
   * Immediately writes every newly typed Korean Jamo (ㅎ -> 하 -> 한 -> 한글), English letter,
   * number, or punctuation stroke directly onto the curved notebook cell.
   */
  public syncLiveCellText(nextText: string, isDelete = false): void {
    if (!this.editingCell) return;
    const { side, pageNumber, cell } = this.editingCell;
    const slot = side === "right" ? "rightFront" : "leftBack";

    if (!this.loadedFont) {
      this.liveCellPrevText = nextText;
      ensureWritingFontLoaded()
        .then((font) => {
          this.loadedFont = font;
          if (
            this.editingCell &&
            this.editingCell.pageNumber === pageNumber &&
            this.editingCell.cell.id === cell.id
          ) {
            const latest = this.liveCellPrevText;
            this.liveCellPrevText = "";
            this.syncLiveCellText(latest, isDelete);
          }
        })
        .catch(() => {});
      return;
    }

    const prevText = this.liveCellPrevText;
    const prevPlan = this.liveCellPrevPlan;
    const prevActualProgress = this.activePlan ? this.writeProgress : 1.0;
    const prevInkedWeight = prevPlan
      ? prevActualProgress * prevPlan.totalWeight
      : 0;
    this.liveCellPrevText = nextText;

    // 1) All visible glyphs cleared -> clear cell ink & glide hovering pen to caret
    if (nextText.trim().length === 0) {
      this.isWriting = false;
      this.activePlan = null;
      this.liveCellPrevPlan = null;
      this.writeProgress = 0;

      const emptyPlan = buildLiveCellWritingPlan(this.loadedFont, {
        pageNumber,
        side,
        text: nextText,
        startX: cell.penStart.x,
        baselineY: cell.penStart.baselineY,
        fontSizePx: cell.penStart.fontSizePx,
        maxWidth: cell.penStart.maxWidth,
        lineHeight: cell.penStart.lineHeight,
        maxLines: cell.penStart.maxLines,
      });
      this.liveHoverTargetCanvas = {
        x: emptyPlan.cursorEnd.x,
        y: emptyPlan.cursorEnd.y - cell.penStart.fontSizePx * 0.2,
      };

      const canvas = this.canvases.get(slot);
      const baseCanvas = this.baseCanvases.get(slot);
      const tex = this.textures.get(slot);
      if (canvas && baseCanvas && tex) {
        clearCellAreaFromBaseCanvas(canvas, baseCanvas, cell.box);
        tex.needsUpdate = true;
      }
      return;
    }

    const nextPlan = buildLiveCellWritingPlan(this.loadedFont, {
      pageNumber,
      side,
      text: nextText,
      startX: cell.penStart.x,
      baselineY: cell.penStart.baselineY,
      fontSizePx: cell.penStart.fontSizePx,
      maxWidth: cell.penStart.maxWidth,
      lineHeight: cell.penStart.lineHeight,
      maxLines: cell.penStart.maxLines,
    });

    this.liveCellPrevPlan = nextPlan;
    this.activePlan = nextPlan;
    this.activeTargetCellId = cell.id;
    this.commitAsHandwrittenRecord = false;
    this.liveHoverTargetCanvas = {
      x: nextPlan.cursorEnd.x,
      y: nextPlan.cursorEnd.y - cell.penStart.fontSizePx * 0.2,
    };

    // 2) Backspace / deletion -> immediately update ink to remaining strokes & hover pen at cursor
    if (isDelete || nextText.length < prevText.length) {
      this.isWriting = false;
      this.writeStartProgress = 1.0;
      this.writeProgress = 1.0;
      this.paintSlot(slot, pageNumber, true);
      return;
    }

    // 3) Trailing space / newline typed -> advance hover cursor without re-drawing earlier strokes
    if (
      nextText.startsWith(prevText) &&
      nextText.slice(prevText.length).trim().length === 0
    ) {
      if (!this.isWriting || prevActualProgress >= 1.0) {
        this.isWriting = false;
        this.writeStartProgress = 1.0;
        this.writeProgress = 1.0;
        this.paintSlot(slot, pageNumber, true);
      }
      return;
    }

    // 4) Find common character prefix between prevText and nextText
    let common = 0;
    const lim = Math.min(prevText.length, nextText.length);
    while (common < lim && prevText[common] === nextText[common]) {
      common++;
    }

    let targetStartT = 0;

    if (common === prevText.length && nextText.length > prevText.length) {
      // Appended new character(s) (e.g. "" -> "ㅎ", "한" -> "한ㄱ", "a" -> "ab")
      targetStartT = nextPlan.chars[common]?.tStart ?? 0;
      if (prevPlan && prevActualProgress < 1.0) {
        const catchupT =
          prevInkedWeight / Math.max(1e-5, nextPlan.totalWeight);
        targetStartT = Math.min(targetStartT, catchupT);
      }
    } else if (
      common === prevText.length - 1 &&
      nextText.length === prevText.length
    ) {
      // Same-syllable Korean Jamo composition (e.g. "ㅎ" -> "하" -> "한")
      const nextCharMeta = nextPlan.chars[common];
      const prevCharMeta = prevPlan?.chars[common];
      if (nextCharMeta && nextCharMeta.downSegTStarts.length > 0) {
        let prevReached = prevCharMeta?.strokeCount ?? 0;
        if (prevCharMeta && prevActualProgress < prevCharMeta.tEnd) {
          const span = Math.max(1e-5, prevCharMeta.tEnd - prevCharMeta.tStart);
          const localFrac = clamp01(
            (prevActualProgress - prevCharMeta.tStart) / span,
          );
          prevReached = Math.floor(localFrac * prevCharMeta.strokeCount);
        }

        if (nextCharMeta.strokeCount > (prevCharMeta?.strokeCount ?? 0)) {
          const strokeIdx = Math.min(
            prevReached,
            nextCharMeta.downSegTStarts.length - 1,
          );
          targetStartT = nextCharMeta.downSegTStarts[strokeIdx];
        } else {
          // Vowel combination with equal stroke count: write the final stroke of the syllable
          const strokeIdx = Math.max(
            0,
            nextCharMeta.downSegTStarts.length - 1,
          );
          targetStartT = nextCharMeta.downSegTStarts[strokeIdx];
        }
      } else {
        targetStartT = nextCharMeta?.tStart ?? 0;
      }
    } else if (
      common === prevText.length - 1 &&
      nextText.length === prevText.length + 1
    ) {
      // Korean Hangul batchim split across syllables (e.g. "살" + "ㅏ" -> "사라", "한" + "ㅏ" -> "하나")
      targetStartT =
        nextPlan.chars[common + 1]?.tStart ??
        nextPlan.chars[common]?.tStart ??
        0;
    } else {
      // Mid-string insertion / edit
      const idx = Math.min(common, Math.max(0, nextPlan.chars.length - 1));
      targetStartT = nextPlan.chars[idx]?.tStart ?? 0;
    }

    targetStartT = Math.max(0, Math.min(0.985, targetStartT));
    const remWeight = Math.max(8, (1 - targetStartT) * nextPlan.totalWeight);

    this.writeStartProgress = targetStartT;
    this.writeProgress = targetStartT;
    this.writeStartTime = performance.now();
    this.writeDurationMs = Math.max(85, Math.min(235, remWeight * 1.16));
    this.frozenWriteProgress = null;
    this.followCloseupWhileWriting = false;
    this.isWriting = true;
    this.syncPenAndInkToProgress(targetStartT);
  }

  public closeCellEditor(): void {
    if (!this.editingCell) return;
    const prev = this.editingCell;
    this.editingCell = null;
    this.isWriting = false;
    this.writeStartProgress = 0;
    this.activePlan = null;
    this.liveCellPrevPlan = null;
    this.liveCellPrevText = "";
    this.activeTargetCellId = undefined;
    this.pen3d.setVisible(false);
    this.lastProjectedOverlayKey = "";
    this.paintSlot(
      prev.side === "right" ? "rightFront" : "leftBack",
      prev.pageNumber,
    );
    this.callbacks.onActiveCellChange?.(null);
  }

  private emitEditingOverlay(force = false): void {
    if (!this.editingCell) return;
    const { side, pageNumber, cell } = this.editingCell;
    const screenRect = this.projectCellToScreenRect(side, cell.box);
    const key = `${pageNumber}_${cell.id}_${screenRect.left}_${screenRect.top}_${screenRect.width}_${screenRect.height}_${screenRect.rotationDeg}`;
    if (!force && key === this.lastProjectedOverlayKey) return;
    this.lastProjectedOverlayKey = key;

    this.callbacks.onActiveCellChange?.({
      pageNumber,
      side,
      cellId: cell.id,
      kind: cell.kind,
      index: cell.index,
      multiline: cell.multiline,
      label: cell.label,
      placeholder: cell.placeholder,
      penStart: cell.penStart,
      screenRect,
    });
  }

  private setupLightingAndDesk(maxAniso: number): void {
    const hemi = new THREE.HemisphereLight("#FFFDF6", "#9AA38E", 0.80);
    this.scene.add(hemi);

    const lampPositions: Array<[number, number, number, number, number]> = [
      // Tight high-texel shadow frustum dedicated to the diary pages, 3D pen nib, and 3D stickers
      [-3.25, 2.24, -1.45, 1.02, 2.55],
      // Wide glasshouse natural sun shadow frustum covering all hydroponic gutters, leaves & mullions
      [-2.75, 2.42, -0.92, 0.86, 4.65],
    ];

    for (const [lx, ly, lz, intensity, d] of lampPositions) {
      const light = new THREE.DirectionalLight("#FFF5E4", intensity);
      light.position.set(lx, ly, lz);
      light.castShadow = true;
      light.shadow.mapSize.set(2048, 2048);
      light.shadow.camera.near = 0.5;
      light.shadow.camera.far = 16;
      light.shadow.camera.left = -d;
      light.shadow.camera.right = d;
      light.shadow.camera.top = d;
      light.shadow.camera.bottom = -d;
      light.shadow.bias = -0.00028;
      light.shadow.normalBias = 0.006;
      light.shadow.radius = 6.0;
      this.scene.add(light);
    }

    const windowFill = new THREE.DirectionalLight("#EEF4FA", 0.44);
    windowFill.position.set(2.9, 2.05, 1.7);
    this.scene.add(windowFill);

    const edgeGrazing = new THREE.DirectionalLight("#FFF9EE", 0.34);
    edgeGrazing.position.set(2.5, 0.72, 2.35);
    this.scene.add(edgeGrazing);

    // Subtle overhead-back studio softbox highlight light:
    // Imperceptible on Roughness 0.94 matte ivory paper, but produces a crisp semi-gloss
    // specular highlight streak across the clearcoated domed 3D stickers & glossy berries!
    const coatingSpecLight = new THREE.DirectionalLight("#FFFFFF", 0.34);
    coatingSpecLight.position.set(-0.65, 2.4, -1.55);
    this.scene.add(coatingSpecLight);

    // 3D Smart-Farm Greenhouse Workbench + Elevated White Hydroponic Gutters + Procedural Strawberry Crops!
    const sunDir = new THREE.Vector3(-3.0, 2.32, -1.25).normalize();
    this.smartFarm = createSmartFarmEnvironment(maxAniso, this.envTexture, sunDir);
    this.scene.add(this.smartFarm.root);

    const contactTex = createContactShadowTexture();
    const contactGeo = new THREE.PlaneGeometry(COVER_W * 2 + 0.36, COVER_H + 0.34);
    contactGeo.rotateX(-Math.PI / 2);
    const contactMat = new THREE.MeshBasicMaterial({
      map: contactTex,
      transparent: true,
      depthWrite: false,
    });
    this.contactShadowMesh = new THREE.Mesh(contactGeo, contactMat);
    this.contactShadowMesh.position.set(0.025, 0.0006, 0.025);
    this.diaryRoot.add(this.contactShadowMesh);
  }

  private buildHardcoverAndTabs(maxAniso: number): void {
    const cloth = createBookclothMaps(layoutConfig.cover.colorHex, maxAniso);
    const coverMat = new THREE.MeshStandardMaterial({
      map: cloth.map,
      normalMap: cloth.normalMap,
      normalScale: new THREE.Vector2(0.45, 0.45),
      roughnessMap: cloth.roughnessMap,
      roughness: 0.88,
      metalness: 0.02,
    });

    const endpaperMat = new THREE.MeshStandardMaterial({
      color: layoutConfig.cover.endpaperHex,
      normalMap: this.paperPbr.normalMap,
      normalScale: new THREE.Vector2(0.25, 0.25),
      roughnessMap: this.paperPbr.roughnessMap,
      roughness: 0.93,
      metalness: 0.0,
    });

    const makeCoverBoardGeo = () => {
      const shape = new THREE.Shape();
      const hw = COVER_W * 0.5;
      const hh = COVER_H * 0.5;
      const r = 0.055;
      shape.moveTo(-hw, -hh);
      shape.lineTo(hw - r, -hh);
      shape.quadraticCurveTo(hw, -hh, hw, -hh + r);
      shape.lineTo(hw, hh - r);
      shape.quadraticCurveTo(hw, hh, hw - r, hh);
      shape.lineTo(-hw, hh);
      shape.closePath();

      const extrude = new THREE.ExtrudeGeometry(shape, {
        depth: COVER_THICK - 0.004,
        bevelEnabled: true,
        bevelThickness: 0.002,
        bevelSize: 0.002,
        bevelSegments: 2,
      });
      extrude.rotateX(Math.PI / 2);
      return extrude;
    };

    const rightBoardGeo = makeCoverBoardGeo();
    const rightBoard = new THREE.Mesh(rightBoardGeo, coverMat);
    rightBoard.position.set(
      COVER_SPINE_HALF + COVER_W * 0.5,
      0.002 + COVER_THICK,
      0,
    );
    rightBoard.castShadow = true;
    rightBoard.receiveShadow = true;
    this.diaryRoot.add(rightBoard);

    const rightLiner = new THREE.Mesh(
      new THREE.PlaneGeometry(COVER_W - 0.036, COVER_H - 0.046),
      endpaperMat,
    );
    rightLiner.rotation.x = -Math.PI / 2;
    rightLiner.position.set(
      COVER_SPINE_HALF + COVER_W * 0.5 - 0.006,
      0.0045 + COVER_THICK,
      0,
    );
    rightLiner.receiveShadow = true;
    this.diaryRoot.add(rightLiner);

    const spineGeo = new THREE.BoxGeometry(
      COVER_SPINE_HALF * 2 + 0.032,
      COVER_THICK * 0.85,
      COVER_H,
    );
    const spineMesh = new THREE.Mesh(spineGeo, coverMat);
    spineMesh.position.set(0, 0.001 + COVER_THICK * 0.42, 0);
    spineMesh.castShadow = true;
    spineMesh.receiveShadow = true;
    this.diaryRoot.add(spineMesh);

    this.frontCoverPivot.position.set(-COVER_SPINE_HALF, 0.002 + COVER_THICK, 0);
    const leftBoardGeo = makeCoverBoardGeo();
    leftBoardGeo.scale(-1, 1, 1);
    const leftIdx = leftBoardGeo.index;
    if (leftIdx) {
      const arr = leftIdx.array as Uint16Array | Uint32Array;
      for (let i = 0; i < arr.length; i += 3) {
        const tmp = arr[i + 1];
        arr[i + 1] = arr[i + 2];
        arr[i + 2] = tmp;
      }
    }
    leftBoardGeo.computeVertexNormals();

    const leftBoard = new THREE.Mesh(leftBoardGeo, coverMat);
    leftBoard.position.set(-COVER_W * 0.5, 0, 0);
    leftBoard.castShadow = true;
    leftBoard.receiveShadow = true;

    const leftLiner = new THREE.Mesh(
      new THREE.PlaneGeometry(COVER_W - 0.036, COVER_H - 0.046),
      endpaperMat,
    );
    leftLiner.rotation.x = -Math.PI / 2;
    leftLiner.position.set(-COVER_W * 0.5 + 0.006, 0.0025, 0);
    leftLiner.receiveShadow = true;

    const plaque = new THREE.Mesh(
      new THREE.BoxGeometry(0.5, 0.0015, 0.2),
      new THREE.MeshStandardMaterial({
        color: "#CFC7B8",
        roughness: 0.72,
        metalness: 0.06,
      }),
    );
    plaque.position.set(-COVER_W * 0.5, -COVER_THICK - 0.0025, -0.36);

    this.frontCoverPivot.add(leftBoard, leftLiner, plaque);
    this.diaryRoot.add(this.frontCoverPivot);

    const tabSpanZ = H - 0.44;
    BOOKMARK_TABS.forEach((tab, idx) => {
      const zPos = -tabSpanZ * 0.5 + (idx / (BOOKMARK_TABS.length - 1)) * tabSpanZ;
      const tabGeo = new THREE.BoxGeometry(0.034, 0.0007, 0.125);
      const tabMat = new THREE.MeshStandardMaterial({
        color: tab.accentHex,
        normalMap: this.paperPbr.normalMap,
        normalScale: new THREE.Vector2(0.18, 0.18),
        roughness: 0.9,
        metalness: 0.0,
      });
      const tabMesh = new THREE.Mesh(tabGeo, tabMat);
      tabMesh.castShadow = true;
      tabMesh.receiveShadow = true;
      tabMesh.userData = { bookmarkSpread: tab.spreadIndex };
      this.diaryRoot.add(tabMesh);
      this.tabMeshes.push({ mesh: tabMesh, spreadIndex: tab.spreadIndex, zPos });
    });
  }

  private createSpineCreaseMesh(): THREE.Mesh {
    const canvas = document.createElement("canvas");
    canvas.width = 256;
    canvas.height = 32;
    const ctx = canvas.getContext("2d")!;
    const grad = ctx.createLinearGradient(0, 0, 256, 0);
    grad.addColorStop(0, "rgba(38, 30, 22, 0.0)");
    grad.addColorStop(0.24, "rgba(38, 30, 22, 0.08)");
    grad.addColorStop(0.42, "rgba(30, 23, 16, 0.28)");
    grad.addColorStop(0.5, "rgba(18, 13, 9, 0.62)");
    grad.addColorStop(0.58, "rgba(30, 23, 16, 0.28)");
    grad.addColorStop(0.76, "rgba(38, 30, 22, 0.08)");
    grad.addColorStop(1, "rgba(38, 30, 22, 0.0)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 256, 32);

    const tex = new THREE.CanvasTexture(canvas);
    const geo = new THREE.PlaneGeometry(0.22, H - 0.008);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({
      map: tex,
      transparent: true,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.renderOrder = 4;
    return mesh;
  }

  private getStackCounts(effectiveLeftSheets?: number): {
    leftCount: number;
    rightCount: number;
    leftTopY: number;
    rightTopY: number;
    spineY: number;
  } {
    const baseY = 0.0045 + COVER_THICK;
    const leftCount =
      effectiveLeftSheets !== undefined ? effectiveLeftSheets : this.spreadIndex;
    const rightCount = Math.max(1, TOTAL_SHEETS - leftCount);
    const leftTopY = baseY + Math.max(1, leftCount) * SHEET_THICK;
    const rightTopY = baseY + rightCount * SHEET_THICK;
    const spineY = baseY + Math.min(leftCount, rightCount) * SHEET_THICK * 0.55 + 0.004;
    return { leftCount, rightCount, leftTopY, rightTopY, spineY };
  }

  public rebuildSpreadVisuals(): void {
    const baseY = 0.0045 + COVER_THICK;

    let staticLeftPage = 2 * this.spreadIndex;
    let staticRightPage = 2 * this.spreadIndex + 1;
    let leftSheetsUnder = this.spreadIndex;

    if (this.isTurning || this.frozenTurnProgress !== null) {
      if (this.turnDirection === "next" && this.spreadIndex < 59) {
        staticLeftPage = 2 * this.spreadIndex;
        staticRightPage = 2 * (this.spreadIndex + 1) + 1;
        this.paintSlot("turnFront", 2 * this.spreadIndex + 1);
        this.paintSlot("turnBack", 2 * (this.spreadIndex + 1));
        leftSheetsUnder = this.spreadIndex;
      } else if (this.turnDirection === "prev" && this.spreadIndex > 1) {
        staticLeftPage = 2 * (this.spreadIndex - 1);
        staticRightPage = 2 * this.spreadIndex + 1;
        this.paintSlot("turnFront", 2 * (this.spreadIndex - 1) + 1);
        this.paintSlot("turnBack", 2 * this.spreadIndex);
        leftSheetsUnder = this.spreadIndex - 1;
      }
    }

    const { leftCount, rightCount, leftTopY, rightTopY, spineY } =
      this.getStackCounts(leftSheetsUnder);

    this.leftStackMesh.geometry.dispose();
    this.leftStackMesh.geometry = buildLayeredPageStackGeometry(
      "left",
      Math.max(1, leftCount - 1),
      baseY,
      spineY,
    );

    const rightUnderCount =
      this.isTurning || this.frozenTurnProgress !== null
        ? Math.max(1, rightCount - 2)
        : Math.max(1, rightCount - 1);
    this.rightStackMesh.geometry.dispose();
    this.rightStackMesh.geometry = buildLayeredPageStackGeometry(
      "right",
      rightUnderCount,
      baseY,
      spineY,
    );

    deformDualSheet(this.leftSheet, 1.0, rightTopY, leftTopY, spineY);
    deformDualSheet(this.rightSheet, 0.0, rightTopY, leftTopY, spineY);

    this.paintSlot("leftBack", staticLeftPage);
    this.paintSlot("rightFront", staticRightPage);

    for (const tab of this.tabMeshes) {
      const onLeft = tab.spreadIndex <= leftSheetsUnder;
      if (onLeft) {
        const sheetIdxFromBottom = Math.max(0, tab.spreadIndex - 1);
        const y = baseY + Math.min(leftCount - 1, sheetIdxFromBottom) * SHEET_THICK;
        const fanPull = -sheetIdxFromBottom * 0.000088;
        tab.mesh.position.set(
          -(SHEET_SPINE_OFFSET + W + fanPull + 0.014),
          y,
          tab.zPos,
        );
      } else {
        const sheetIdxFromBottom = Math.max(0, TOTAL_SHEETS - tab.spreadIndex);
        const y =
          baseY + Math.min(rightUnderCount, sheetIdxFromBottom) * SHEET_THICK;
        const fanPull = -sheetIdxFromBottom * 0.000088;
        tab.mesh.position.set(
          SHEET_SPINE_OFFSET + W + fanPull + 0.014,
          y,
          tab.zPos,
        );
      }
      tab.mesh.visible = this.isOpen;
    }

    this.spineShadowStrip.position.set(0, spineY + 0.006, 0);

    if (this.frozenTurnProgress !== null) {
      this.turnSheet.group.visible = true;
      deformDualSheet(
        this.turnSheet,
        this.frozenTurnProgress,
        rightTopY + RAW_HALF_THICK * 2,
        leftTopY + RAW_HALF_THICK * 2,
        spineY + 0.0012,
      );
    } else if (!this.isTurning) {
      this.turnSheet.group.visible = false;
    }

    if (this.activePlan && (this.isWriting || this.frozenWriteProgress !== null)) {
      this.syncPenAndInkToProgress(this.writeProgress);
    }

    this.syncStickersToCurrentSheets();
    this.recomputeTargetGrowth();
  }

  /**
   * Resolves which live deformed 3D sheet BufferGeometry currently hosts `pageNumber`
   * (including `turnSheet.frontGeo` and `turnSheet.backGeo` mid-turn!) and deforms every
   * 24x24 3D sticker mesh to follow its host sheet's exact curvature + curl progress.
   */
  private resolvePageHostGeometry(
    pageNumber: number,
  ): { geo: THREE.BufferGeometry; isMirroredU: boolean } | null {
    if (this.coverCloseProgress > 0.35) return null;

    if (this.isTurning || this.frozenTurnProgress !== null) {
      if (this.turnDirection === "next" && this.spreadIndex < 59) {
        if (pageNumber === 2 * this.spreadIndex + 1) {
          return { geo: this.turnSheet.frontGeo, isMirroredU: false };
        }
        if (pageNumber === 2 * (this.spreadIndex + 1)) {
          return { geo: this.turnSheet.backGeo, isMirroredU: true };
        }
        if (pageNumber === 2 * this.spreadIndex) {
          return { geo: this.leftSheet.backGeo, isMirroredU: true };
        }
        if (pageNumber === 2 * (this.spreadIndex + 1) + 1) {
          return { geo: this.rightSheet.frontGeo, isMirroredU: false };
        }
        return null;
      }
      if (this.turnDirection === "prev" && this.spreadIndex > 1) {
        if (pageNumber === 2 * (this.spreadIndex - 1) + 1) {
          return { geo: this.turnSheet.frontGeo, isMirroredU: false };
        }
        if (pageNumber === 2 * this.spreadIndex) {
          return { geo: this.turnSheet.backGeo, isMirroredU: true };
        }
        if (pageNumber === 2 * (this.spreadIndex - 1)) {
          return { geo: this.leftSheet.backGeo, isMirroredU: true };
        }
        if (pageNumber === 2 * this.spreadIndex + 1) {
          return { geo: this.rightSheet.frontGeo, isMirroredU: false };
        }
        return null;
      }
    }

    if (pageNumber === 2 * this.spreadIndex) {
      return { geo: this.leftSheet.backGeo, isMirroredU: true };
    }
    if (pageNumber === 2 * this.spreadIndex + 1) {
      return { geo: this.rightSheet.frontGeo, isMirroredU: false };
    }
    return null;
  }

  private syncStickersToCurrentSheets(): void {
    // Determine candidate visible pages around current spread
    const candidatePages = new Set<number>([
      2 * this.spreadIndex,
      2 * this.spreadIndex + 1,
      2 * (this.spreadIndex + 1),
      2 * (this.spreadIndex + 1) + 1,
      2 * (this.spreadIndex - 1),
      2 * (this.spreadIndex - 1) + 1,
    ]);

    const activeIds = new Set<string>();
    for (const pNum of candidatePages) {
      const list = this.entries[pNum]?.stickers;
      if (!list) continue;
      for (const rec of list) {
        activeIds.add(rec.id);
        let inst = this.stickerInstances.get(rec.id);
        if (!inst) {
          inst = createSticker3DInstance(rec, this.envTexture, 1.0);
          this.stickerInstances.set(rec.id, inst);
          this.stickersRoot.add(inst.group);
        } else {
          inst.record = rec;
        }
      }
    }

    // Prune removed sticker instances
    for (const [id, inst] of this.stickerInstances.entries()) {
      if (!activeIds.has(id)) {
        this.stickersRoot.remove(inst.group);
        inst.dispose();
        this.stickerInstances.delete(id);
      }
    }

    // Update 3D vertex deformation for all visible sticker meshes
    for (const inst of this.stickerInstances.values()) {
      const host = this.resolvePageHostGeometry(inst.record.pageNumber);
      if (!host) {
        inst.group.visible = false;
        continue;
      }
      inst.group.visible = true;
      const sampler: SurfaceSamplerFn = (dx, dy, outP, outN) => {
        this.sampleCurvedGeometryUV(
          host.geo,
          host.isMirroredU,
          dx,
          dy,
          outP,
          outN,
        );
      };
      inst.updateGeometry(sampler, inst.attachProgress, this.keyLightDir);
    }
  }

  /**
   * Attaches a new 3D sticker mesh at (designX, designY) with 0.43s peel->curl->flatten animation
   * (or freezes at `freezeProgress` for deterministic inspection/capture).
   */
  public attachSticker(
    side: "left" | "right",
    kind: StickerKind,
    designX: number,
    designY: number,
    options: {
      rotationDeg?: number;
      linkedCellId?: string;
      freezeProgress?: number | null;
      closeupCamera?: boolean;
      targetPageNumber?: number;
    } = {},
  ): StickerRecord | null {
    if (!this.isOpen) this.setOpen(true, true);
    const pageNumber =
      options.targetPageNumber ??
      (side === "right" ? 2 * this.spreadIndex + 1 : 2 * this.spreadIndex);
    const entry = this.entries[pageNumber];
    if (!entry) return null;

    const clampedX = Math.max(95, Math.min(DESIGN_PAGE_WIDTH - 95, designX));
    const clampedY = Math.max(110, Math.min(DESIGN_PAGE_HEIGHT - 105, designY));

    const record: StickerRecord = {
      id: `stk_${pageNumber}_${Date.now()}_${Math.floor(Math.random() * 999)}`,
      pageNumber,
      kind,
      designX: Math.round(clampedX),
      designY: Math.round(clampedY),
      rotationDeg: options.rotationDeg ?? -2.5,
      linkedCellId: options.linkedCellId,
    };

    // Replace existing sticker linked to same cell if any
    const prevList = (entry.stickers ?? []).filter(
      (s) => !options.linkedCellId || s.linkedCellId !== options.linkedCellId,
    );
    const nextStickers = [...prevList, record];
    this.entries[pageNumber] = { ...entry, stickers: nextStickers };

    const isFrozen =
      options.freezeProgress !== undefined && options.freezeProgress !== null;
    const initProg = isFrozen ? clamp01(options.freezeProgress!) : 0.0;

    const inst = createSticker3DInstance(record, this.envTexture, initProg);
    if (!isFrozen) {
      inst.isAnimatingAttach = true;
      inst.attachStartTime = performance.now();
    }
    this.stickerInstances.set(record.id, inst);
    this.stickersRoot.add(inst.group);

    this.syncStickersToCurrentSheets();
    this.callbacks.onStickersChange?.(pageNumber, nextStickers);

    if (options.closeupCamera) {
      this.focusStickerCloseupCamera(side, record.designX, record.designY, isFrozen);
    }

    return record;
  }

  public removeStickerByLinkedCell(pageNumber: number, linkedCellId: string): void {
    const entry = this.entries[pageNumber];
    if (!entry?.stickers) return;
    const nextStickers = entry.stickers.filter(
      (s) => s.linkedCellId !== linkedCellId,
    );
    this.entries[pageNumber] = { ...entry, stickers: nextStickers };
    this.syncStickersToCurrentSheets();
    this.callbacks.onStickersChange?.(pageNumber, nextStickers);
  }

  public handleDropStickerAtClientPos(
    kind: StickerKind,
    clientX: number,
    clientY: number,
  ): boolean {
    const hit = this.raycastPageUV(clientX, clientY);
    if (!hit) return false;
    this.attachSticker(hit.side, kind, hit.designX, hit.designY, {
      rotationDeg: (Math.random() - 0.5) * 7,
    });
    return true;
  }

  private focusStickerCloseupCamera(
    side: "left" | "right",
    designX: number,
    designY: number,
    instant: boolean,
  ): void {
    const center3D = new THREE.Vector3();
    const norm3D = new THREE.Vector3();
    this.sampleCurvedPageFromCanvas(side, designX, designY, center3D, norm3D);

    const target = new THREE.Vector3(
      center3D.x - 0.025,
      center3D.y + 0.008,
      center3D.z + 0.006,
    );
    // Lower-right grazing macro angle opposite the (-3.15, 2.28, -1.32) key lamp:
    // Catches the semi-gloss clearcoat specular highlight directly across the sticker dome & rim,
    // AND looks straight into the curled 3D arch & soft dynamic shadow underneath!
    const endPos = new THREE.Vector3(
      target.x + 0.19,
      target.y + 0.21,
      target.z + 0.34,
    );

    if (instant) {
      this.camAnim = null;
      this.camera.position.copy(endPos);
      this.controls.target.copy(target);
      this.controls.update();
    } else {
      this.camAnim = {
        startPos: this.camera.position.clone(),
        endPos,
        startTarget: this.controls.target.clone(),
        endTarget: target,
        startTime: performance.now(),
        durationMs: 420,
      };
    }
  }

  private syncPenAndInkToProgress(t: number): void {
    if (!this.activePlan) return;
    const progress = clamp01(t);
    this.writeProgress = progress;

    const sample = sampleWritingPlanAtT(this.activePlan, progress);
    this.sampleCurvedPageFromCanvas(
      this.activePlan.side,
      sample.canvasX,
      sample.canvasY,
      this.tmpPos,
      this.tmpNorm,
    );

    const maxLift = layoutConfig.pen.penUpLiftUnit;
    const liftUnit = sample.isPenDown
      ? 0
      : maxLift * Math.sin(Math.PI * sample.penUpPhase);

    this.tmpDirXZ.set(sample.dirX, sample.dirY);
    this.liveHoverCurrentCanvas.x = sample.canvasX;
    this.liveHoverCurrentCanvas.y = sample.canvasY;
    this.liveHoverCurrentLift = liftUnit;
    this.liveHoverDir.x = sample.dirX;
    this.liveHoverDir.y = sample.dirY;

    this.pen3d.setVisible(true);
    this.pen3d.updatePose(
      this.tmpPos.x,
      this.tmpPos.y,
      this.tmpPos.z,
      this.tmpNorm,
      liftUnit,
      this.tmpDirXZ,
    );

    const slot = this.activePlan.side === "right" ? "rightFront" : "leftBack";
    this.paintSlot(slot, this.activePlan.pageNumber, true);
  }

  public async startPenWriting(
    text: string,
    options: {
      side?: "left" | "right";
      freezeProgress?: number | null;
      closeupCamera?: boolean;
      startX?: number;
      baselineY?: number;
      fontSizePx?: number;
      targetCellId?: string;
      persistAsHandwritten?: boolean;
    } = {},
  ): Promise<void> {
    // Only write the first visible line with the 3D pen if multi-line memo was pasted
    const firstLine = text.split("\n")[0]?.trim() || "";
    if (!firstLine) return;

    const font = await ensureWritingFontLoaded();
    this.loadedFont = font;

    if (!this.isOpen) {
      this.setOpen(true, true);
    }
    this.closeCellEditor();
    this.setTurnFreeze(null);
    this.isTurning = false;
    this.turnSheet.group.visible = false;

    const side = options.side ?? "right";
    const pageNumber =
      side === "right" ? 2 * this.spreadIndex + 1 : 2 * this.spreadIndex;
    const entry = this.entries[pageNumber];
    const existingCount = entry?.handwritten?.length ?? 0;

    const defaultStartX = side === "right" ? 86 : 68;
    const baseMemoLineY =
      entry?.kind === "weekly"
        ? 1352
        : entry?.kind === "daily"
          ? 1268
          : 620;
    const defaultBaselineY = Math.min(1368, baseMemoLineY + existingCount * 72);
    const fontSizePx = options.fontSizePx ?? 58;

    const plan = buildWritingPlan(font, {
      pageNumber,
      side,
      text: firstLine,
      startX: options.startX ?? defaultStartX,
      baselineY: options.baselineY ?? defaultBaselineY,
      fontSizePx,
    });

    this.activePlan = plan;
    this.activeTargetCellId = options.targetCellId;
    this.commitAsHandwrittenRecord =
      options.persistAsHandwritten ?? !options.targetCellId;

    // Refresh baseCanvas with `activeTargetCellId` suppressed so the pen writes onto a clean cell!
    const slot = side === "right" ? "rightFront" : "leftBack";
    this.writeProgress = 0;
    this.paintSlot(slot, pageNumber, false);

    const totalStrokePx = plan.segments.reduce(
      (acc, s) => acc + (s.kind === "down" ? s.totalLength : s.totalLength * 0.25),
      0,
    );
    this.writeDurationMs = Math.max(1100, Math.min(3800, totalStrokePx * 2.2));

    if (
      options.freezeProgress !== undefined &&
      options.freezeProgress !== null
    ) {
      this.isWriting = false;
      this.frozenWriteProgress = clamp01(options.freezeProgress);
      this.syncPenAndInkToProgress(this.frozenWriteProgress);
      if (options.closeupCamera) {
        this.focusWriteCloseupCamera(true);
      }
      this.callbacks.onWritingStateChange?.(false, this.frozenWriteProgress);
      return;
    }

    this.frozenWriteProgress = null;
    this.writeStartProgress = 0;
    this.isWriting = true;
    this.writeStartTime = performance.now();
    this.followCloseupWhileWriting = Boolean(options.closeupCamera);
    this.syncPenAndInkToProgress(0);
    if (options.closeupCamera) {
      this.focusWriteCloseupCamera(false);
    }
    this.callbacks.onWritingStateChange?.(true, 0);
  }

  public setWriteFreeze(progress: number | null): void {
    if (progress === null) {
      this.frozenWriteProgress = null;
      this.isWriting = false;
      this.activePlan = null;
      this.activeTargetCellId = undefined;
      this.pen3d.setVisible(false);
      this.rebuildSpreadVisuals();
      return;
    }
    this.isWriting = false;
    this.frozenWriteProgress = clamp01(progress);
    if (this.activePlan) {
      this.syncPenAndInkToProgress(this.frozenWriteProgress);
    }
  }

  private focusWriteCloseupCamera(instant: boolean): void {
    if (!this.activePlan) return;
    const midCanvasX =
      (this.activePlan.bounds.minX +
        Math.min(this.activePlan.bounds.maxX, this.activePlan.bounds.minX + 460)) *
      0.5;
    const midCanvasY =
      (this.activePlan.bounds.minY + this.activePlan.bounds.maxY) * 0.5;

    const lineCenter3D = new THREE.Vector3();
    const dummyNorm = new THREE.Vector3();
    this.sampleCurvedPageFromCanvas(
      this.activePlan.side,
      midCanvasX,
      midCanvasY,
      lineCenter3D,
      dummyNorm,
    );

    const target = new THREE.Vector3(
      lineCenter3D.x * 0.28 + this.tmpPos.x * 0.72 + 0.05,
      this.tmpPos.y + 0.04,
      this.tmpPos.z - 0.01,
    );
    const endPos = new THREE.Vector3(
      target.x - 0.52,
      target.y + 0.58,
      target.z + 0.68,
    );

    if (instant) {
      this.camAnim = null;
      this.camera.position.copy(endPos);
      this.controls.target.copy(target);
      this.controls.update();
    } else {
      this.camAnim = {
        startPos: this.camera.position.clone(),
        endPos,
        startTarget: this.controls.target.clone(),
        endTarget: target,
        startTime: performance.now(),
        durationMs: 480,
      };
    }
  }

  public updateEntries(newEntries: Record<number, PageEntry>): void {
    this.entries = newEntries;
    this.rebuildSpreadVisuals();
  }

  public turnNext(): void {
    if (!this.isOpen) {
      this.setOpen(true);
      return;
    }
    if (this.isTurning || this.spreadIndex >= 59) return;
    this.closeCellEditor();
    this.setWriteFreeze(null);
    this.frozenTurnProgress = null;
    this.isTurning = true;
    this.turnDirection = "next";
    this.turnStartTime = performance.now();
    this.turnProgress = 0;
    this.turnSheet.group.visible = true;
    this.rebuildSpreadVisuals();
  }

  public turnPrev(): void {
    if (!this.isOpen) {
      this.setOpen(true);
      return;
    }
    if (this.isTurning || this.spreadIndex <= 1) return;
    this.closeCellEditor();
    this.setWriteFreeze(null);
    this.frozenTurnProgress = null;
    this.isTurning = true;
    this.turnDirection = "prev";
    this.turnStartTime = performance.now();
    this.turnProgress = 1;
    this.turnSheet.group.visible = true;
    this.rebuildSpreadVisuals();
  }

  public goToSpread(targetSpread: number, instant = false): void {
    const clamped = Math.max(1, Math.min(59, Math.round(targetSpread)));
    this.closeCellEditor();
    this.setWriteFreeze(null);
    this.frozenTurnProgress = null;
    if (!this.isOpen) {
      this.setOpen(true, instant);
    }
    if (instant || clamped === this.spreadIndex) {
      this.isTurning = false;
      this.pendingTargetSpread = null;
      this.spreadIndex = clamped;
      this.turnSheet.group.visible = false;
      this.rebuildSpreadVisuals();
      this.callbacks.onSpreadChange?.(this.spreadIndex);
      return;
    }

    if (clamped > this.spreadIndex) {
      this.spreadIndex = clamped - 1;
      this.pendingTargetSpread = clamped;
      this.isTurning = false;
      this.turnNext();
    } else {
      this.spreadIndex = clamped + 1;
      this.pendingTargetSpread = clamped;
      this.isTurning = false;
      this.turnPrev();
    }
  }

  public setOpen(open: boolean, instant = false): void {
    this.closeCellEditor();
    this.isOpen = open;
    this.targetCoverClose = open ? 0 : 1;
    this.setWriteFreeze(null);
    this.frozenTurnProgress = null;
    this.isTurning = false;
    this.turnSheet.group.visible = false;
    if (instant) {
      this.coverCloseProgress = this.targetCoverClose;
      this.applyCoverPose();
    }
    this.setCameraPreset(open ? "front" : "closed", instant);
    this.callbacks.onOpenChange?.(open);
  }

  private applyCoverPose(): void {
    const t = easeInOutCubic(this.coverCloseProgress);
    const totalRightHeight = TOTAL_SHEETS * SHEET_THICK + COVER_THICK;
    this.frontCoverPivot.rotation.z = -Math.PI * t;
    this.frontCoverPivot.position.y =
      0.002 + COVER_THICK + Math.sin(t * Math.PI * 0.5) * totalRightHeight;
    this.frontCoverPivot.position.x = -COVER_SPINE_HALF + t * COVER_SPINE_HALF * 2;

    const showOpenContents = t < 0.35;
    this.leftSheet.group.visible = showOpenContents;
    this.leftStackMesh.visible = showOpenContents;
    this.spineShadowStrip.visible = showOpenContents;
    this.stickersRoot.visible = showOpenContents;
    this.rightSheet.group.visible = t < 0.85;
    this.contactShadowMesh.scale.x = 1 - 0.48 * t;
    this.contactShadowMesh.position.x = 0.025 + 0.76 * t;
    for (const tab of this.tabMeshes) {
      tab.mesh.visible = showOpenContents;
    }
  }

  public setCameraPreset(preset: CameraPresetName, instant = false): void {
    this.isMacroFarmDetailView = false;
    if (preset === "write") {
      if (this.activePlan) {
        this.focusWriteCloseupCamera(instant);
      }
      return;
    }
    const cfg = layoutConfig.camera.presets[preset];
    const endPos = new THREE.Vector3(cfg.position[0], cfg.position[1], cfg.position[2]);
    const endTarget = new THREE.Vector3(cfg.target[0], cfg.target[1], cfg.target[2]);

    if (instant) {
      this.camAnim = null;
      this.camera.position.copy(endPos);
      this.controls.target.copy(endTarget);
      this.controls.update();
      return;
    }

    this.camAnim = {
      startPos: this.camera.position.clone(),
      endPos,
      startTarget: this.controls.target.clone(),
      endTarget,
      startTime: performance.now(),
      durationMs: 560,
    };
  }

  public setTurnFreeze(progress: number | null): void {
    this.closeCellEditor();
    this.isTurning = false;
    this.turnDirection = "next";
    this.frozenTurnProgress = progress === null ? null : clamp01(progress);
    this.rebuildSpreadVisuals();
  }

  private applyFarmSpreadDensityDemo(mode: "empty" | "mid" | "full"): void {
    if (!this.captureSnapshotEntries) {
      this.captureSnapshotEntries = JSON.parse(JSON.stringify(this.entries));
    } else {
      this.entries = JSON.parse(JSON.stringify(this.captureSnapshotEntries));
    }

    const pLeft = 2 * this.spreadIndex;
    const pRight = 2 * this.spreadIndex + 1;
    const left = this.entries[pLeft];
    const right = this.entries[pRight];

    if (mode === "empty") {
      if (left) {
        left.schedule = left.schedule.map((s, idx) => ({
          ...s,
          title: idx === 0 ? "주간 계획 시작" : "",
          done: false,
        }));
        left.focusItems = ["", "", ""];
        left.focusDone = [false, false, false];
        left.memo = "";
        left.stickers = [];
        left.handwritten = [];
      }
      if (right) {
        right.schedule = right.schedule.map((s) => ({ ...s, title: "", done: false }));
        right.focusItems = ["", "", ""];
        right.focusDone = [false, false, false];
        right.memo = "";
        right.stickers = [];
        right.handwritten = [];
      }
    } else if (mode === "mid") {
      if (left) {
        left.schedule = left.schedule.map((s, idx) => ({
          ...s,
          title: idx < 3 ? s.title : "",
          done: idx < 2,
        }));
        left.focusItems = [left.focusItems[0] || "주간 핵심 목표 점검", "", ""];
        left.memo = "";
        left.stickers = [];
      }
      if (right) {
        right.schedule = right.schedule.map((s, idx) => ({
          ...s,
          title: idx < 2 ? s.title : "",
          done: idx === 0,
        }));
        right.focusItems = [
          right.focusItems[0] || "온실 환경 센서 로그 확인",
          "오전 집중 블록 진행",
          "",
        ];
        right.focusDone = [true, false, false];
        right.memo = "";
        right.stickers = [];
      }
    } else if (mode === "full") {
      if (left) {
        left.schedule = left.schedule.map((s, idx) => ({
          ...s,
          title: s.title || `주간 핵심 마일스톤 ${idx + 1} 완료 점검`,
          done: idx < 5,
        }));
        left.stickers = [];
      }
      if (right) {
        right.focusDone = [true, true, true];
        right.schedule = right.schedule.map((s) => ({ ...s, done: true }));
        right.memo =
          "• 하루 일과와 핵심 우선순위를 모두 채워 넣은 날\n• 수경재배 딸기 화방 개화 및 착과 상태 최상\n• 저녁 회고 및 내일 타임라인 준비 완료";
        right.stickers = [];
      }
    }

    this.rebuildSpreadVisuals();
    if (mode === "full") {
      this.attachSticker("right", "done_tab", 848, 304, {
        rotationDeg: -2,
        linkedCellId: "farm_full_tab",
        freezeProgress: 1.0,
      });
      this.attachSticker("right", "check_seal", 872, 608, {
        rotationDeg: 3,
        linkedCellId: "farm_full_seal",
        freezeProgress: 1.0,
      });
      this.attachSticker("left", "check_seal", 860, 404, {
        rotationDeg: -3,
        linkedCellId: "farm_full_left",
        freezeProgress: 1.0,
      });
    }
  }

  public async prepareCapturePose(pose: CapturePoseName): Promise<void> {
    await ensureWritingFontLoaded().then((f) => {
      this.loadedFont = f;
    });
    this.hoveredCell = null;
    this.closeCellEditor();
    this.isMacroFarmDetailView = false;

    if (!pose.startsWith("farm_") && this.captureSnapshotEntries) {
      this.entries = JSON.parse(JSON.stringify(this.captureSnapshotEntries));
      this.captureSnapshotEntries = null;
      this.setGrowthOverride(null, true);
      this.rebuildSpreadVisuals();
    }

    this.setOpen(true, true);

    if (pose === "front") {
      this.setWriteFreeze(null);
      this.setTurnFreeze(null);
      this.setCameraPreset("front", true);
    } else if (pose === "side") {
      this.setWriteFreeze(null);
      this.setTurnFreeze(null);
      this.setCameraPreset("side", true);
    } else if (pose === "turn_25") {
      this.setWriteFreeze(null);
      this.setCameraPreset("front", true);
      this.setTurnFreeze(0.25);
    } else if (pose === "turn_50") {
      this.setWriteFreeze(null);
      this.setCameraPreset("front", true);
      this.setTurnFreeze(0.5);
    } else if (pose === "turn_75") {
      this.setWriteFreeze(null);
      this.setCameraPreset("front", true);
      this.setTurnFreeze(0.75);
    } else if (pose === "write_25" || pose === "write_50") {
      this.setTurnFreeze(null);
      const freezeT = pose === "write_25" ? 0.25 : 0.5;
      await this.startPenWriting("21:30 주간 일정 점검", {
        side: "right",
        freezeProgress: freezeT,
        closeupCamera: true,
        startX: 86,
        baselineY: 1268,
        fontSizePx: 62,
        persistAsHandwritten: true,
      });
    } else if (pose === "sticker_50" || pose === "sticker_100") {
      this.setWriteFreeze(null);
      this.setTurnFreeze(null);
      const prog = pose === "sticker_50" ? 0.5 : 1.0;
      this.attachSticker("right", "check_seal", 872, 608, {
        rotationDeg: -3,
        linkedCellId: "capture_demo_sticker",
        freezeProgress: prog,
        closeupCamera: true,
      });
    } else if (pose === "sticker_turn_50") {
      this.setWriteFreeze(null);
      this.attachSticker("left", "check_seal", 395, 502, {
        rotationDeg: -3,
        linkedCellId: "turn_demo_a",
        freezeProgress: 1.0,
        targetPageNumber: 30,
      });
      this.attachSticker("left", "done_tab", 425, 738, {
        rotationDeg: 2,
        linkedCellId: "turn_demo_b",
        freezeProgress: 1.0,
        targetPageNumber: 30,
      });
      this.setTurnFreeze(0.5);
      this.camAnim = null;
      this.camera.position.set(0.44, 2.65, 1.78);
      this.controls.target.set(-0.14, 0.36, -0.04);
      this.controls.update();
      this.syncStickersToCurrentSheets();
    } else if (pose === "farm_empty") {
      this.setWriteFreeze(null);
      this.setTurnFreeze(null);
      this.applyFarmSpreadDensityDemo("empty");
      this.setGrowthOverride(0.08, true);
      this.setCameraPreset("front", true);
    } else if (pose === "farm_mid") {
      this.setWriteFreeze(null);
      this.setTurnFreeze(null);
      this.applyFarmSpreadDensityDemo("mid");
      this.setGrowthOverride(0.50, true);
      this.setCameraPreset("front", true);
    } else if (pose === "farm_full") {
      this.setWriteFreeze(null);
      this.setTurnFreeze(null);
      this.applyFarmSpreadDensityDemo("full");
      this.setGrowthOverride(0.96, true);
      this.setCameraPreset("front", true);
    } else if (pose === "farm_detail") {
      this.setWriteFreeze(null);
      this.setTurnFreeze(null);
      this.setGrowthOverride(0.96, true);
      this.isMacroFarmDetailView = true;
      this.camAnim = null;

      // Oblique 3/4 backlit DSLR macro shot positioned in the open service aisle (z = -1.23)
      // focusing directly onto `heroPlantAnchor` on the front lip of `rear_primary`:
      // Frames the grounded root crown in wet coco-peat, micro-drip arrow stake, overhanging
      // crimson & coral-blush dimpled strawberries on the white gutter lip, 5-petal white blossom,
      // and backlit SSS serrated trifoliate leaves with creamy optical bokeh receding down the bed!
      const hero = this.smartFarm.heroPlantAnchor;
      this.camera.position.set(-1.80, hero.y + 0.36, -0.96);
      this.controls.target.set(hero.x + 0.10, hero.y + 0.08, hero.z + 0.06);
      this.controls.update();
    }

    this.syncDofToCamera();
    this.dofRenderer.render(this.scene, this.camera);
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
  }

  public captureDataUrl(): string {
    this.syncDofToCamera();
    this.dofRenderer.render(this.scene, this.camera);
    return this.renderer.domElement.toDataURL("image/png");
  }

  public getMetrics() {
    return {
      fps: Math.round(this.currentFps * 10) / 10,
      spreadIndex: this.spreadIndex,
      isOpen: this.isOpen,
      sheetCount: TOTAL_SHEETS,
      isWriting: this.isWriting,
      writeProgress: Math.round(this.writeProgress * 1000) / 1000,
      activeStickerCount: this.stickerInstances.size,
    };
  }

  public isReady(): boolean {
    return this.ready && Boolean(this.loadedFont);
  }

  private bindEvents(): void {
    window.addEventListener("resize", this.handleResize);
    const dom = this.renderer.domElement;
    dom.addEventListener("pointerdown", this.handlePointerDown);
    dom.addEventListener("pointermove", this.handlePointerMove);
    dom.addEventListener("pointerup", this.handlePointerUp);
  }

  private handleResize = (): void => {
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.dofRenderer.setSize(w, h);
    this.emitEditingOverlay(true);
  };

  private raycastPageUV(
    clientX: number,
    clientY: number,
  ): {
    side: "left" | "right";
    pageNumber: number;
    designX: number;
    designY: number;
  } | null {
    if (!this.isOpen || this.isTurning || this.frozenTurnProgress !== null) {
      return null;
    }
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(ndc, this.camera);

    const rightHits = this.raycaster.intersectObject(this.rightSheet.frontMesh, false);
    if (rightHits.length > 0 && rightHits[0].uv) {
      return {
        side: "right",
        pageNumber: 2 * this.spreadIndex + 1,
        designX: rightHits[0].uv.x * DESIGN_PAGE_WIDTH,
        designY: (1 - rightHits[0].uv.y) * DESIGN_PAGE_HEIGHT,
      };
    }

    const leftHits = this.raycaster.intersectObject(this.leftSheet.backMesh, false);
    if (leftHits.length > 0 && leftHits[0].uv) {
      return {
        side: "left",
        pageNumber: 2 * this.spreadIndex,
        designX: leftHits[0].uv.x * DESIGN_PAGE_WIDTH,
        designY: (1 - leftHits[0].uv.y) * DESIGN_PAGE_HEIGHT,
      };
    }
    return null;
  }

  private setHoveredCell(next: { side: "left" | "right"; cellId: string } | null): void {
    const prev = this.hoveredCell;
    if (prev?.side === next?.side && prev?.cellId === next?.cellId) return;
    this.hoveredCell = next;

    if (prev) {
      const prevPage =
        prev.side === "right" ? 2 * this.spreadIndex + 1 : 2 * this.spreadIndex;
      this.paintSlot(prev.side === "right" ? "rightFront" : "leftBack", prevPage);
    }
    if (next && next.side !== prev?.side) {
      const nextPage =
        next.side === "right" ? 2 * this.spreadIndex + 1 : 2 * this.spreadIndex;
      this.paintSlot(next.side === "right" ? "rightFront" : "leftBack", nextPage);
    }
  }

  private handlePointerMove = (ev: PointerEvent): void => {
    const dom = this.renderer.domElement;
    if (ev.buttons !== 0) {
      dom.style.cursor = "grabbing";
      return;
    }

    const pageHit = this.raycastPageUV(ev.clientX, ev.clientY);
    if (!pageHit) {
      this.setHoveredCell(null);
      dom.style.cursor = "grab";
      return;
    }

    const { side, pageNumber, designX, designY } = pageHit;
    // Outer margin strip (50px = ~7mm outer fore-edge) turns page!
    const isTurnCorner =
      (side === "right" && designX > DESIGN_PAGE_WIDTH - 52) ||
      (side === "left" && designX < 52);

    if (isTurnCorner) {
      this.setHoveredCell(null);
      dom.style.cursor = "pointer";
      return;
    }

    const cells = getPageCells(this.entries[pageNumber], pageNumber);
    const cellHit = hitTestPageCell(cells, designX, designY);
    if (!cellHit) {
      this.setHoveredCell(null);
      dom.style.cursor = "grab";
      return;
    }

    if (cellHit.type === "checkbox") {
      this.setHoveredCell(null);
      dom.style.cursor = "pointer";
    } else {
      this.setHoveredCell({ side, cellId: cellHit.cell.id });
      dom.style.cursor = "text";
    }
  };

  private handlePointerDown = (ev: PointerEvent): void => {
    this.pointerDownPos = { x: ev.clientX, y: ev.clientY };
  };

  private handlePointerUp = (ev: PointerEvent): void => {
    const dist = Math.hypot(
      ev.clientX - this.pointerDownPos.x,
      ev.clientY - this.pointerDownPos.y,
    );
    if (dist > 6) return;

    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((ev.clientX - rect.left) / rect.width) * 2 - 1,
      -((ev.clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(ndc, this.camera);

    if (!this.isOpen) {
      const hits = this.raycaster.intersectObject(this.frontCoverPivot, true);
      if (hits.length > 0) this.setOpen(true);
      return;
    }

    const tabHits = this.raycaster.intersectObjects(
      this.tabMeshes.map((t) => t.mesh),
      false,
    );
    if (tabHits.length > 0) {
      const sp = tabHits[0].object.userData.bookmarkSpread;
      if (typeof sp === "number") {
        this.goToSpread(sp);
        return;
      }
    }

    const pageHit = this.raycastPageUV(ev.clientX, ev.clientY);
    if (!pageHit) {
      this.closeCellEditor();
      return;
    }

    const { side, pageNumber, designX, designY } = pageHit;
    if (side === "right" && designX > DESIGN_PAGE_WIDTH - 52) {
      this.turnNext();
      return;
    }
    if (side === "left" && designX < 52) {
      this.turnPrev();
      return;
    }

    const cells = getPageCells(this.entries[pageNumber], pageNumber);
    const cellHit = hitTestPageCell(cells, designX, designY);
    if (!cellHit) {
      this.closeCellEditor();
      return;
    }

    if (cellHit.type === "checkbox") {
      this.closeCellEditor();
      this.callbacks.onCellCheckboxToggle?.(pageNumber, cellHit.cell);
      return;
    }

    this.openCellEditor(side, cellHit.cell.id);
  };

  private animate = (now: number): void => {
    this.rafId = requestAnimationFrame(this.animate);

    this.frameTimes.push(now);
    while (this.frameTimes.length > 46) this.frameTimes.shift();
    if (this.frameTimes.length >= 10) {
      const elapsed =
        this.frameTimes[this.frameTimes.length - 1] - this.frameTimes[0];
      if (elapsed > 0) {
        this.currentFps = ((this.frameTimes.length - 1) * 1000) / elapsed;
      }
    }

    if (this.camAnim) {
      const t = clamp01((now - this.camAnim.startTime) / this.camAnim.durationMs);
      const e = easeInOutCubic(t);
      this.camera.position.lerpVectors(this.camAnim.startPos, this.camAnim.endPos, e);
      this.controls.target.lerpVectors(
        this.camAnim.startTarget,
        this.camAnim.endTarget,
        e,
      );
      if (t >= 1) this.camAnim = null;
    }

    if (Math.abs(this.coverCloseProgress - this.targetCoverClose) > 0.0005) {
      const step = 0.032;
      if (this.coverCloseProgress < this.targetCoverClose) {
        this.coverCloseProgress = Math.min(
          this.targetCoverClose,
          this.coverCloseProgress + step,
        );
      } else {
        this.coverCloseProgress = Math.max(
          this.targetCoverClose,
          this.coverCloseProgress - step,
        );
      }
      this.applyCoverPose();
    }

    if (this.isTurning) {
      const durationMs = layoutConfig.animation.pageTurnDurationSec * 1000;
      const rawT = clamp01((now - this.turnStartTime) / durationMs);
      const easedT = easeInOutCubic(rawT);
      this.turnProgress = this.turnDirection === "next" ? easedT : 1 - easedT;

      const leftSheetsUnder =
        this.turnDirection === "next" ? this.spreadIndex : this.spreadIndex - 1;
      const { leftTopY, rightTopY, spineY } = this.getStackCounts(leftSheetsUnder);

      deformDualSheet(
        this.turnSheet,
        this.turnProgress,
        rightTopY + RAW_HALF_THICK * 2,
        leftTopY + RAW_HALF_THICK * 2,
        spineY + 0.0012,
      );
      this.syncStickersToCurrentSheets();

      if (rawT >= 1) {
        this.isTurning = false;
        this.turnSheet.group.visible = false;
        if (this.pendingTargetSpread !== null) {
          this.spreadIndex = this.pendingTargetSpread;
          this.pendingTargetSpread = null;
        } else {
          this.spreadIndex += this.turnDirection === "next" ? 1 : -1;
        }
        this.rebuildSpreadVisuals();
        this.callbacks.onSpreadChange?.(this.spreadIndex);
      }
    }

    if (this.isWriting && this.activePlan) {
      const rawFrac = clamp01((now - this.writeStartTime) / this.writeDurationMs);
      const rawT =
        this.writeStartProgress + (1 - this.writeStartProgress) * rawFrac;
      this.syncPenAndInkToProgress(rawT);
      this.callbacks.onWritingStateChange?.(rawFrac < 1, rawT);

      if (this.followCloseupWhileWriting && !this.camAnim) {
        const desiredTargetX = this.tmpPos.x - 0.01;
        this.controls.target.x += (desiredTargetX - this.controls.target.x) * 0.06;
        this.camera.position.x +=
          (desiredTargetX - 0.52 - this.camera.position.x) * 0.06;
      }

      if (rawFrac >= 1) {
        if (this.editingCell) {
          // Keep ink visible at t=1.0 and keep 3D pen hovering ready for the next Jamo keystroke!
          this.isWriting = false;
          this.writeProgress = 1.0;
          this.callbacks.onWritingStateChange?.(false, 1);
        } else {
          const finishedPlan = this.activePlan;
          const shouldPersistHandwritten = this.commitAsHandwrittenRecord;
          this.isWriting = false;
          this.writeStartProgress = 0;
          this.activePlan = null;
          this.activeTargetCellId = undefined;
          this.pen3d.setVisible(false);

          if (shouldPersistHandwritten) {
            const startSeg = finishedPlan.segments[0]?.points[0] ?? {
              x: 86,
              y: 1268,
            };
            this.callbacks.onHandwrittenCommit?.(finishedPlan.pageNumber, {
              id: finishedPlan.id,
              text: finishedPlan.text,
              startX: startSeg.x,
              baselineY: finishedPlan.bounds.maxY,
              fontSizePx: finishedPlan.fontSizePx,
            });
          } else {
            this.rebuildSpreadVisuals();
          }
          this.callbacks.onWritingStateChange?.(false, 1);
        }
      }
    } else if (this.editingCell && this.frozenWriteProgress === null) {
      // Smoothly lift & hover the 3D fountain pen ~1.8mm above the active caret between keystrokes
      this.liveHoverCurrentCanvas.x +=
        (this.liveHoverTargetCanvas.x - this.liveHoverCurrentCanvas.x) * 0.24;
      this.liveHoverCurrentCanvas.y +=
        (this.liveHoverTargetCanvas.y - this.liveHoverCurrentCanvas.y) * 0.24;
      this.liveHoverCurrentLift +=
        (0.018 - this.liveHoverCurrentLift) * 0.22;
      this.updateLivePenHoverPose(this.editingCell.side);
    }

    // Animate 3D Sticker Peel -> Wave Uncurl -> Flatten (0.43s)
    let anyStickerAnimating = false;
    for (const inst of this.stickerInstances.values()) {
      if (inst.isAnimatingAttach) {
        anyStickerAnimating = true;
        const rawT = clamp01(
          (now - inst.attachStartTime) / inst.attachDurationMs,
        );
        inst.attachProgress = rawT;
        if (rawT >= 1) {
          inst.isAnimatingAttach = false;
          inst.attachProgress = 1.0;
        }
      }
    }
    if (anyStickerAnimating) {
      this.syncStickersToCurrentSheets();
    }

    const dtSec =
      this.lastAnimTime > 0
        ? Math.min(0.08, Math.max(0.001, (now - this.lastAnimTime) * 0.001))
        : 1 / 60;
    this.lastAnimTime = now;

    // Smoothly damp Smart-Farm crop growth (`currentGrowth`) toward `pageFillRatio` (or debug override)
    const desiredGrowth =
      this.forcedGrowthOverride !== null
        ? this.forcedGrowthOverride
        : this.targetSpreadFillRatio;
    const growthLerp = 1 - Math.exp(-dtSec * 3.4);
    this.currentGrowth += (desiredGrowth - this.currentGrowth) * growthLerp;
    this.smartFarm.updateGrowth(this.currentGrowth, now * 0.001);

    this.controls.update();
    if (this.editingCell) {
      this.emitEditingOverlay(false);
    }
    this.syncDofToCamera();
    this.dofRenderer.render(this.scene, this.camera);
  };

  public dispose(): void {
    cancelAnimationFrame(this.rafId);
    window.removeEventListener("resize", this.handleResize);
    const dom = this.renderer.domElement;
    dom.removeEventListener("pointerdown", this.handlePointerDown);
    dom.removeEventListener("pointermove", this.handlePointerMove);
    dom.removeEventListener("pointerup", this.handlePointerUp);
    this.controls.dispose();
    this.pen3d.dispose();
    this.smartFarm.dispose();
    this.dofRenderer.dispose();
    this.stickerInstances.forEach((s) => s.dispose());
    this.stickerInstances.clear();
    this.textures.forEach((t) => t.dispose());
    this.envTexture?.dispose();
    this.paperPbr.normalMap.dispose();
    this.paperPbr.roughnessMap.dispose();
    this.paperPbr.bumpMap.dispose();
    this.renderer.dispose();
    dom.remove();
  }
}
