import * as THREE from "three";
import layoutConfig from "../../layout.json";

export interface Pen3DAssembly {
  /** Root group whose local origin (0,0,0) is STRICTLY the exact nib contact tip */
  root: THREE.Group;
  /** Micro contact shadow decal hugging the curved paper surface directly beneath the nib */
  contactDecal: THREE.Mesh;
  /** Updates world position, 45-55 deg tilt relative to curved paper normal, and pen-up lift */
  updatePose: (
    worldX: number,
    surfaceY: number,
    worldZ: number,
    surfaceNormal: THREE.Vector3,
    penUpLiftUnit: number,
    strokeDirXZ?: THREE.Vector2,
  ) => void;
  setVisible: (visible: boolean) => void;
  dispose: () => void;
}

function createGripKnurlNormalMap(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const img = ctx.createImageData(size, size);

  for (let y = 0; y < size; y++) {
    // Horizontal lathe micro-grooves on matte grip section
    const groove = Math.cos((y / size) * Math.PI * 44);
    const ny = Math.round((groove * 0.35 + 0.5) * 255);
    for (let x = 0; x < size; x++) {
      const p4 = (y * size + x) * 4;
      img.data[p4] = 128;
      img.data[p4 + 1] = ny;
      img.data[p4 + 2] = 240;
      img.data[p4 + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(2, 4);
  return tex;
}

function createNibContactTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;

  ctx.clearRect(0, 0, size, size);

  // 1) Crisp, tapered pen-nib cone contact shadow cast toward bottom-right (+X, +Z) from exact center (nib apex)
  ctx.save();
  ctx.translate(size * 0.5, size * 0.5);
  ctx.rotate(Math.PI * 0.14);
  const streakGrad = ctx.createLinearGradient(0, 0, 54, 0);
  streakGrad.addColorStop(0, "rgba(12, 10, 8, 0.72)");
  streakGrad.addColorStop(0.28, "rgba(18, 15, 12, 0.42)");
  streakGrad.addColorStop(0.65, "rgba(24, 20, 16, 0.16)");
  streakGrad.addColorStop(1, "rgba(24, 20, 16, 0.0)");
  ctx.fillStyle = streakGrad;
  ctx.beginPath();
  ctx.moveTo(0, -1.6);
  ctx.lineTo(54, -11);
  ctx.lineTo(54, 11);
  ctx.lineTo(0, 1.6);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  // 2) Pinpoint dark contact ambient occlusion right under nib tip (0,0,0) so nib NEVER looks floating
  const coreGrad = ctx.createRadialGradient(
    size * 0.5,
    size * 0.5,
    0.2,
    size * 0.5,
    size * 0.5,
    11,
  );
  coreGrad.addColorStop(0, "rgba(8, 6, 5, 0.95)");
  coreGrad.addColorStop(0.32, "rgba(14, 11, 9, 0.64)");
  coreGrad.addColorStop(0.68, "rgba(22, 18, 14, 0.18)");
  coreGrad.addColorStop(1, "rgba(22, 18, 14, 0.0)");
  ctx.fillStyle = coreGrad;
  ctx.beginPath();
  ctx.arc(size * 0.5, size * 0.5, 11, 0, Math.PI * 2);
  ctx.fill();

  return new THREE.CanvasTexture(canvas);
}

/**
 * Builds a sleek 14.0 cm (1.40 unit) minimalist precision metallic-nib pen.
 * - Local origin (0, 0, 0) is STRICTLY the exact nib contact apex.
 * - Distinct high-metalness polished steel/platinum nib & champagne-brass collar vs matte micro-grooved grip & satin barrel.
 */
export function createPen3D(envMap?: THREE.Texture | null): Pen3DAssembly {
  const root = new THREE.Group();
  const totalLen = layoutConfig.pen.lengthUnit; // 1.40 (14.0 cm)

  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];

  const gripNormalMap = createGripKnurlNormalMap();

  // 1) Precision Stepped Metallic Nib & Tip (y: 0.000 -> 0.115)
  // Slender technical/fountain nib silhouette with zero protruding geometry near apex
  const nibProfile: THREE.Vector2[] = [
    new THREE.Vector2(0.00008, 0.0), // Exact contact apex at local (0, 0, 0)!
    new THREE.Vector2(0.0018, 0.0035), // Wet iridium micro-tip (0.36mm diameter)
    new THREE.Vector2(0.0032, 0.018), // Fine precision steel needle/nib neck
    new THREE.Vector2(0.0085, 0.042), // Polished tapered nib shoulder
    new THREE.Vector2(0.0155, 0.078),
    new THREE.Vector2(0.0225, 0.115), // Sleek 4.5mm collar junction
  ];
  const nibGeo = new THREE.LatheGeometry(nibProfile, 32);
  geometries.push(nibGeo);

  const nibMat = new THREE.MeshStandardMaterial({
    color: "#EFEAE0",
    metalness: 0.92,
    roughness: 0.18,
    envMap: envMap ?? null,
    envMapIntensity: 1.35,
  });
  materials.push(nibMat);

  const nibMesh = new THREE.Mesh(nibGeo, nibMat);
  nibMesh.castShadow = true;
  root.add(nibMesh);

  // Dark ink-wet iridium micro-point right at y = 0.000..0.011 so nib-to-ink junction is razor-clear
  const tipCapGeo = new THREE.CylinderGeometry(0.0028, 0.00045, 0.011, 18);
  tipCapGeo.translate(0, 0.0055, 0);
  geometries.push(tipCapGeo);
  const tipInkMat = new THREE.MeshStandardMaterial({
    color: "#141A24",
    metalness: 0.45,
    roughness: 0.24,
    envMap: envMap ?? null,
    envMapIntensity: 0.7,
  });
  materials.push(tipInkMat);
  const tipCapMesh = new THREE.Mesh(tipCapGeo, tipInkMat);
  root.add(tipCapMesh);

  // 2) Brushed Warm Champagne-Gold / Titanium Collar Ring (y: 0.115 -> 0.134)
  const trimMat = new THREE.MeshStandardMaterial({
    color: "#D4C2A4",
    metalness: 0.88,
    roughness: 0.25,
    envMap: envMap ?? null,
    envMapIntensity: 1.2,
  });
  materials.push(trimMat);

  const collarGeo = new THREE.CylinderGeometry(0.0305, 0.023, 0.019, 32);
  collarGeo.translate(0, 0.1245, 0);
  geometries.push(collarGeo);
  const collarMesh = new THREE.Mesh(collarGeo, trimMat);
  collarMesh.castShadow = true;
  root.add(collarMesh);

  // 3) Matte Micro-Grooved Charcoal Grip Section (y: 0.134 -> 0.380) — Zero gloss contrast against shiny metallic nib!
  const gripProfile: THREE.Vector2[] = [
    new THREE.Vector2(0.0305, 0.134),
    new THREE.Vector2(0.0365, 0.185),
    new THREE.Vector2(0.0385, 0.285),
    new THREE.Vector2(0.0415, 0.38),
  ];
  const gripGeo = new THREE.LatheGeometry(gripProfile, 32);
  geometries.push(gripGeo);

  const gripMat = new THREE.MeshStandardMaterial({
    color: "#22252A",
    normalMap: gripNormalMap,
    normalScale: new THREE.Vector2(0.38, 0.38),
    metalness: 0.04,
    roughness: 0.88,
    envMap: envMap ?? null,
    envMapIntensity: 0.18,
  });
  materials.push(gripMat);

  const gripMesh = new THREE.Mesh(gripGeo, gripMat);
  gripMesh.castShadow = true;
  gripMesh.receiveShadow = true;
  root.add(gripMesh);

  // Center metallic trim ring (y: 0.380 -> 0.394)
  const midRingGeo = new THREE.CylinderGeometry(0.0428, 0.0418, 0.014, 32);
  midRingGeo.translate(0, 0.387, 0);
  geometries.push(midRingGeo);
  const midRingMesh = new THREE.Mesh(midRingGeo, trimMat);
  midRingMesh.castShadow = true;
  root.add(midRingMesh);

  // 4) Sleek Architectural Slate-Graphite Satin Barrel (y: 0.394 -> 1.345, ~8.5mm slim diameter)
  const barrelEnd = totalLen - 0.055; // 1.345
  const barrelProfile: THREE.Vector2[] = [
    new THREE.Vector2(0.0428, 0.394),
    new THREE.Vector2(0.0435, 0.68),
    new THREE.Vector2(0.0422, 1.08),
    new THREE.Vector2(0.0398, barrelEnd),
  ];
  const barrelGeo = new THREE.LatheGeometry(barrelProfile, 32);
  geometries.push(barrelGeo);

  const barrelMat = new THREE.MeshStandardMaterial({
    color: "#323840",
    metalness: 0.24,
    roughness: 0.52,
    envMap: envMap ?? null,
    envMapIntensity: 0.45,
  });
  materials.push(barrelMat);

  const barrelMesh = new THREE.Mesh(barrelGeo, barrelMat);
  barrelMesh.castShadow = true;
  barrelMesh.receiveShadow = true;
  root.add(barrelMesh);

  // Minimalist pocket clip
  const clipGeo = new THREE.BoxGeometry(0.0095, 0.34, 0.01);
  clipGeo.translate(0, totalLen - 0.25, 0.045);
  geometries.push(clipGeo);
  const clipMesh = new THREE.Mesh(clipGeo, trimMat);
  clipMesh.castShadow = true;
  root.add(clipMesh);

  // Top Finial Cap reaching exact y = 1.400 (14.0 cm)
  const finialProfile: THREE.Vector2[] = [
    new THREE.Vector2(0.0398, barrelEnd),
    new THREE.Vector2(0.039, totalLen - 0.012),
    new THREE.Vector2(0.032, totalLen - 0.003),
    new THREE.Vector2(0.0, totalLen),
  ];
  const finialGeo = new THREE.LatheGeometry(finialProfile, 24);
  geometries.push(finialGeo);
  const finialMesh = new THREE.Mesh(finialGeo, trimMat);
  finialMesh.castShadow = true;
  root.add(finialMesh);

  // 5) Surface-Conforming Micro Nib Contact Shadow Decal
  const contactTex = createNibContactTexture();
  const decalGeo = new THREE.PlaneGeometry(0.09, 0.09);
  decalGeo.rotateX(-Math.PI / 2);
  geometries.push(decalGeo);

  const decalMat = new THREE.MeshBasicMaterial({
    map: contactTex,
    transparent: true,
    depthWrite: false,
    opacity: 0.94,
  });
  materials.push(decalMat);

  const contactDecal = new THREE.Mesh(decalGeo, decalMat);
  contactDecal.renderOrder = 6;

  const upVec = new THREE.Vector3(0, 1, 0);
  const handDir = new THREE.Vector3(
    layoutConfig.pen.handAzimuthLean[0],
    0,
    layoutConfig.pen.handAzimuthLean[2],
  ).normalize();
  const tangentLean = new THREE.Vector3();
  const penAxis = new THREE.Vector3();
  const sideAxis = new THREE.Vector3();
  const nibFrontAxis = new THREE.Vector3();
  const rotMatrix = new THREE.Matrix4();
  const decalQuat = new THREE.Quaternion();

  const baseTiltRad = THREE.MathUtils.degToRad(layoutConfig.pen.tiltDegFromNormal); // 50.0 deg

  const updatePose = (
    worldX: number,
    surfaceY: number,
    worldZ: number,
    surfaceNormal: THREE.Vector3,
    penUpLiftUnit: number,
    strokeDirXZ?: THREE.Vector2,
  ) => {
    const N = surfaceNormal;

    let tiltRad = baseTiltRad;
    if (strokeDirXZ && strokeDirXZ.lengthSq() > 1e-6) {
      tiltRad += strokeDirXZ.y * 0.025;
    }

    tangentLean.copy(handDir).addScaledVector(N, -handDir.dot(N));
    if (tangentLean.lengthSq() < 1e-6) {
      tangentLean.set(0.76, 0, 0.65);
    }
    tangentLean.normalize();

    penAxis
      .copy(N)
      .multiplyScalar(Math.cos(tiltRad))
      .addScaledVector(tangentLean, Math.sin(tiltRad))
      .normalize();

    // Right-handed orthonormal basis (det = +1): X = sideAxis, Y = penAxis (exact 50 deg from N!), Z = side x pen
    sideAxis.crossVectors(upVec, penAxis);
    if (sideAxis.lengthSq() < 1e-6) {
      sideAxis.set(1, 0, 0);
    }
    sideAxis.normalize();
    nibFrontAxis.crossVectors(sideAxis, penAxis).normalize();

    rotMatrix.makeBasis(sideAxis, penAxis, nibFrontAxis);
    root.quaternion.setFromRotationMatrix(rotMatrix);

    const lift = Math.max(0, penUpLiftUnit);
    root.position.set(
      worldX + N.x * lift,
      surfaceY + N.y * lift,
      worldZ + N.z * lift,
    );

    const lightShiftFactor = lift * 0.85;
    contactDecal.position.set(
      worldX + lightShiftFactor * 0.82,
      surfaceY + 0.00045,
      worldZ + lightShiftFactor * 0.36,
    );
    decalQuat.setFromUnitVectors(upVec, N);
    contactDecal.quaternion.copy(decalQuat);

    const scaleSpread = 1 + lift * 9.5;
    contactDecal.scale.set(scaleSpread, 1, scaleSpread);
    decalMat.opacity = Math.max(0.2, 0.95 - lift * 13.5);
  };

  const setVisible = (visible: boolean) => {
    root.visible = visible;
    contactDecal.visible = visible;
  };

  const dispose = () => {
    geometries.forEach((g) => g.dispose());
    materials.forEach((m) => m.dispose());
    gripNormalMap.dispose();
    contactTex.dispose();
  };

  return { root, contactDecal, updatePose, setVisible, dispose };
}
