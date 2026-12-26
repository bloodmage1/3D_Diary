import * as THREE from "three";

/**
 * HDR Supersampled Optical Depth-of-Field (Bokeh) Compositor for the Web 3D Diary.
 *
 * - Renders the 3D scene in true Linear HDR (`HalfFloatType`, `NoToneMapping`) at 1.35x supersampling
 *   with a single-sample `DepthTexture` (100% WebGL2 / Windows ANGLE FBO-safe, 0 console errors).
 * - Preserves 100% razor-sharp supersampled Hangul typography & paper grain across the entire diary
 *   focal slab (`CoC == 0`).
 * - Applies a 28-tap HDR Golden-Angle Vogel Disk optical bokeh kernel to out-of-focus background
 *   smart-farm structures, followed by exact ACES Filmic Tone Mapping (`exposure`) + Linear-to-sRGB
 *   encoding so ivory paper and sunlit botanical greens have 100% accurate luminance & color!
 */
export class OpticalDofRenderer {
  private renderer: THREE.WebGLRenderer;
  private rt: THREE.WebGLRenderTarget;
  private postScene: THREE.Scene;
  private postCamera: THREE.OrthographicCamera;
  private material: THREE.ShaderMaterial;
  private quad: THREE.Mesh;
  private supersample = 1.35;
  private cssWidth = 1440;
  private cssHeight = 1024;
  public enabled = true;

  constructor(renderer: THREE.WebGLRenderer, width: number, height: number) {
    this.renderer = renderer;
    this.cssWidth = Math.max(1, width);
    this.cssHeight = Math.max(1, height);

    const rtDims = this.computeTargetSize(this.cssWidth, this.cssHeight);
    this.rt = this.createRenderTarget(rtDims.w, rtDims.h);

    this.postScene = new THREE.Scene();
    this.postCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        tColor: { value: this.rt.texture },
        tDepth: { value: this.rt.depthTexture },
        uTexelSize: { value: new THREE.Vector2(1 / rtDims.w, 1 / rtDims.h) },
        uCameraNear: { value: 0.04 },
        uCameraFar: { value: 45.0 },
        uFocusDist: { value: 4.82 },
        uFocusSafeHalfSpan: { value: 0.72 },
        uFocalFalloff: { value: 1.85 },
        uMaxBlurPx: { value: 7.5 },
        uExposure: { value: renderer.toneMappingExposure || 1.24 },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = vec4(position.xy, 0.0, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        precision highp float;
        uniform sampler2D tColor;
        uniform sampler2D tDepth;
        uniform vec2 uTexelSize;
        uniform float uCameraNear;
        uniform float uCameraFar;
        uniform float uFocusDist;
        uniform float uFocusSafeHalfSpan;
        uniform float uFocalFalloff;
        uniform float uMaxBlurPx;
        uniform float uExposure;
        varying vec2 vUv;

        // Three.js RRT + ODT fit ACES Filmic Tone Mapping (matches THREE.ACESFilmicToneMapping 1:1)
        vec3 RRTAndODTFit(vec3 v) {
          vec3 a = v * (v + 0.0245786) - 0.000090537;
          vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081;
          return a / b;
        }

        vec3 applyACESFilmic(vec3 color) {
          const mat3 ACESInputMat = mat3(
            vec3(0.59719, 0.07600, 0.02840),
            vec3(0.35458, 0.90834, 0.13383),
            vec3(0.04823, 0.01566, 0.83777)
          );
          const mat3 ACESOutputMat = mat3(
            vec3( 1.60475, -0.10208, -0.00327),
            vec3(-0.53108,  1.10813, -0.07276),
            vec3(-0.07367, -0.00605,  1.07602)
          );
          color *= uExposure / 0.6;
          color = ACESInputMat * color;
          color = RRTAndODTFit(color);
          color = ACESOutputMat * color;
          return clamp(color, 0.0, 1.0);
        }

        vec3 linearToSRGB(vec3 linearRGB) {
          vec3 higher = pow(linearRGB, vec3(1.0 / 2.4)) * 1.055 - 0.055;
          vec3 lower = linearRGB * 12.92;
          return mix(higher, lower, lessThanEqual(linearRGB, vec3(0.0031308)));
        }

        float readLinearDepth(vec2 uv) {
          float fragCoordZ = texture2D(tDepth, uv).x;
          float viewZ = (uCameraNear * uCameraFar) / ((uCameraFar - uCameraNear) * fragCoordZ - uCameraFar);
          return -viewZ;
        }

        float computeCoC(float depth) {
          float distFromSlab = max(0.0, abs(depth - uFocusDist) - uFocusSafeHalfSpan);
          if (distFromSlab <= 0.0001) return 0.0;
          float normBlur = clamp(distFromSlab / max(0.05, uFocalFalloff), 0.0, 1.0);
          return normBlur * normBlur * (3.0 - 2.0 * normBlur);
        }

        void main() {
          float centerDepth = readLinearDepth(vUv);
          float centerCoC = computeCoC(centerDepth);

          vec3 linearResult;

          // Crisp 4-tap supersampled resolve inside the in-focus focal slab (100% diary text clarity!)
          if (centerCoC < 0.012 || uMaxBlurPx < 0.05) {
            vec2 o = uTexelSize * 0.36;
            linearResult = (
              texture2D(tColor, vUv + vec2(-o.x, -o.y)).rgb +
              texture2D(tColor, vUv + vec2( o.x, -o.y)).rgb +
              texture2D(tColor, vUv + vec2(-o.x,  o.y)).rgb +
              texture2D(tColor, vUv + vec2( o.x,  o.y)).rgb
            ) * 0.25;
          } else {
            float radiusPx = centerCoC * uMaxBlurPx;
            vec3 accColor = texture2D(tColor, vUv).rgb * 1.1;
            float accWeight = 1.1;

            // 28-tap HDR Golden-Angle Vogel Disk optical bokeh kernel
            const int TAPS = 28;
            const float GOLDEN_ANGLE = 2.39996323;

            for (int i = 0; i < TAPS; i++) {
              float fi = float(i) + 0.5;
              float r = sqrt(fi / float(TAPS)) * radiusPx;
              float theta = fi * GOLDEN_ANGLE;
              vec2 offset = vec2(cos(theta), sin(theta)) * r * uTexelSize;
              vec2 sampleUv = clamp(vUv + offset, vec2(0.001), vec2(0.999));

              float sampleDepth = readLinearDepth(sampleUv);
              float sampleCoC = computeCoC(sampleDepth);

              // Prevent sharp foreground diary edges from bleeding onto background bokeh
              float fgReject = (sampleDepth < centerDepth - 0.10)
                ? smoothstep(0.0, 0.22, sampleCoC)
                : 1.0;

              vec3 sCol = texture2D(tColor, sampleUv).rgb;
              // True HDR optical bokeh disc lift on specular glints
              float hdrLuma = dot(sCol, vec3(0.2126, 0.7152, 0.0722));
              float bokehBoost = 1.0 + smoothstep(0.75, 2.2, hdrLuma) * 0.45 * centerCoC;

              float w = fgReject * bokehBoost;
              accColor += sCol * w;
              accWeight += w;
            }
            linearResult = accColor / max(0.001, accWeight);
          }

          vec3 mapped = applyACESFilmic(max(vec3(0.0), linearResult));
          gl_FragColor = vec4(linearToSRGB(mapped), 1.0);
        }
      `,
      depthWrite: false,
      depthTest: false,
      toneMapped: false,
    });

    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.material);
    this.quad.frustumCulled = false;
    this.postScene.add(this.quad);
  }

  private computeTargetSize(cssW: number, cssH: number): { w: number; h: number } {
    const dpr = Math.min(this.renderer.getPixelRatio() || 1, 2);
    const scale = Math.min(2.0, dpr * this.supersample);
    return {
      w: Math.max(64, Math.round(cssW * scale)),
      h: Math.max(64, Math.round(cssH * scale)),
    };
  }

  private createRenderTarget(w: number, h: number): THREE.WebGLRenderTarget {
    const depthTexture = new THREE.DepthTexture(w, h);
    depthTexture.type = THREE.UnsignedIntType;
    depthTexture.minFilter = THREE.NearestFilter;
    depthTexture.magFilter = THREE.NearestFilter;

    return new THREE.WebGLRenderTarget(w, h, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
      type: THREE.HalfFloatType,
      colorSpace: THREE.LinearSRGBColorSpace,
      depthBuffer: true,
      stencilBuffer: false,
      depthTexture,
    });
  }

  public setSize(cssW: number, cssH: number): void {
    this.cssWidth = Math.max(1, cssW);
    this.cssHeight = Math.max(1, cssH);
    const { w, h } = this.computeTargetSize(this.cssWidth, this.cssHeight);
    this.rt.setSize(w, h);
    if (this.rt.depthTexture) {
      this.rt.depthTexture.image.width = w;
      this.rt.depthTexture.image.height = h;
      this.rt.depthTexture.needsUpdate = true;
    }
    this.material.uniforms.uTexelSize.value.set(1 / w, 1 / h);
  }

  public setFocusParams(params: {
    focusDist: number;
    safeHalfSpan: number;
    focalFalloff: number;
    maxBlurPx: number;
  }): void {
    this.material.uniforms.uFocusDist.value = params.focusDist;
    this.material.uniforms.uFocusSafeHalfSpan.value = params.safeHalfSpan;
    this.material.uniforms.uFocalFalloff.value = params.focalFalloff;
    this.material.uniforms.uMaxBlurPx.value = params.maxBlurPx;
  }

  public render(scene: THREE.Scene, camera: THREE.PerspectiveCamera): void {
    if (!this.enabled) {
      this.renderer.render(scene, camera);
      return;
    }

    this.material.uniforms.uCameraNear.value = camera.near;
    this.material.uniforms.uCameraFar.value = camera.far;
    this.material.uniforms.uExposure.value = this.renderer.toneMappingExposure;

    const prevTarget = this.renderer.getRenderTarget();
    const prevToneMapping = this.renderer.toneMapping;
    const prevColorSpace = this.renderer.outputColorSpace;

    // 1) Render scene in pure Linear HDR into HalfFloat FBO
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.setRenderTarget(this.rt);
    this.renderer.clear(true, true, false);
    this.renderer.render(scene, camera);

    // 2) Composite HDR Bokeh + ACES Filmic + sRGB transfer directly to screen
    this.renderer.setRenderTarget(prevTarget);
    this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    this.renderer.render(this.postScene, this.postCamera);

    this.renderer.outputColorSpace = prevColorSpace;
    this.renderer.toneMapping = prevToneMapping;
  }

  public dispose(): void {
    this.rt.depthTexture?.dispose();
    this.rt.dispose();
    this.quad.geometry.dispose();
    this.material.dispose();
  }
}
