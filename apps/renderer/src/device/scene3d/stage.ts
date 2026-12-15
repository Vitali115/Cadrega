import * as THREE from "three/webgpu";
import { float, max, positionWorld, smoothstep, texture, uniform, uv, vec3, vec4 } from "three/tsl";
import type { ScreenConfig } from "../deviceInputProtocol";
import { buildBody, sameAspect, type Body, type BodyId, type DisplayId, type PieceId } from "./bodies";
import type { MeshData } from "./loft";
import { createMaterials, type StageMaterials } from "./materials";
import { foldYaw, Hinge, Orbit, Spring, type HingeStop } from "./motion";
import { createRenderLoop, type RenderLoop, type RenderLoopOptions } from "./scheduler";
import { buildEnvironment, finishFor, type FinishId } from "./studio";
import { DEFAULT_THEME, sameTheme, themeIsDark, type StageTheme } from "./theme";
import { activeDisplay, frameMatrix, panelToPicture, pickPanel, pictureMap, PLAIN_MAP, shownPicture, turnRadians, viewRay, type PanelHit, type PictureMap, type PlacedPanel } from "./touch";

/**
 * The 3D stage of the Dispositivo tab: one body, the simulator's live picture as its screen, the
 * studio round it, on a canvas of the page. three.js's WebGPU renderer, which takes WebGL 2 by
 * itself where WebGPU is missing; the scene below is the same on both.
 *
 * It draws only when told there is a reason (scheduler.ts) and owns every GPU thing it makes:
 * `dispose()` leaves none.
 */

export type StageScreen = ScreenConfig & { readonly screenId?: number; readonly hingeAngle?: number };

/** What the person left: kept by the view across a tab's parking, given back to a new stage. */
export interface StagePose {
  readonly yaw: number;
  readonly pitch: number;
  readonly zoom: number;
  readonly hinge: number;
}

export interface StageOptions {
  readonly canvas: HTMLCanvasElement;
  /** The canvas the stream's frames are drawn on (the session's own, the 2D view's too). */
  readonly source: HTMLCanvasElement | OffscreenCanvas;
  readonly body: BodyId;
  readonly theme?: StageTheme;
  readonly pose?: StagePose | null;
  /** The finish; none is the one every body opens with. */
  readonly finish?: FinishId | null;
  /** The WebGL 2 backend even where WebGPU exists (the proof draws both). */
  readonly forceWebGL?: boolean;
  readonly reducedMotion?: () => boolean;
  /** Tests give their own frames. */
  readonly loop?: Pick<RenderLoopOptions, "request" | "cancel" | "now">;
}

/** Where a pointer is on the lit screen: `x`, `y` on the picture the person sees (0..1, upright). */
export interface ScreenPoint {
  readonly x: number;
  readonly y: number;
  readonly hit: PanelHit;
}

export interface DeviceStage {
  readonly backend: "webgpu" | "webgl2";
  readonly loop: RenderLoop;
  readonly orbit: Orbit;
  readonly hinge: Hinge;
  readonly bodyId: BodyId;
  setBody(id: BodyId): void;
  /** The screen's config and the frames' size, as the session knows them. */
  setPicture(screen: StageScreen | null, frame: { width: number; height: number } | null): void;
  /** A new frame is on the source canvas. */
  frameArrived(): void;
  setTheme(theme: StageTheme): void;
  /** Another finish, or null for the one every body opens with. */
  setFinish(finish: FinishId | null): void;
  resize(width: number, height: number, pixelRatio: number): void;
  /** The point of the lit screen under a point of the view (0..1 from its top-left), or null. `held` continues a drag past the screen's edge. */
  screenPoint(x: number, y: number, held?: PanelHit | null): ScreenPoint | null;
  /** Whether any part of the body is under a point of the view. */
  overBody(x: number, y: number): boolean;
  /** Something moved by hand: draw. */
  touch(): void;
  setHinge(stop: HingeStop): void;
  pose(): StagePose;
  /** For the proof page and the tests: where things are. Not for the view. */
  readonly inspect: {
    readonly camera: THREE.PerspectiveCamera;
    /** For the proof pages that measure what a frame costs. */
    readonly renderer: THREE.WebGPURenderer;
    piece(id: PieceId): THREE.Object3D | null;
    readonly turn: number;
    /** Everything at rest where it is going, and one frame drawn now. */
    settle(): void;
  };
  dispose(): void;
}

const FOV = 26;
const DEG = Math.PI / 180;

function geometryOf(mesh: MeshData): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(mesh.positions, 3));
  geometry.setAttribute("normal", new THREE.BufferAttribute(mesh.normals, 3));
  geometry.setAttribute("tangent", new THREE.BufferAttribute(mesh.tangents, 4));
  geometry.setAttribute("uv", new THREE.BufferAttribute(mesh.uvs, 2));
  geometry.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

export async function createDeviceStage(options: StageOptions): Promise<DeviceStage> {
  const renderer = new THREE.WebGPURenderer({ canvas: options.canvas, antialias: true, alpha: true, powerPreference: "low-power", forceWebGL: options.forceWebGL === true });
  await renderer.init();
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.setClearColor(0x000000, 0);
  const backend: "webgpu" | "webgl2" = (renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend === true ? "webgpu" : "webgl2";
  let disposed = false;

  // The stream's canvas as the screen's texture: uploaded from the GPU's own copy when a frame arrives.
  const screenTexture = new THREE.CanvasTexture(options.source as HTMLCanvasElement);
  screenTexture.colorSpace = THREE.SRGBColorSpace;
  screenTexture.flipY = false;
  screenTexture.generateMipmaps = true;
  screenTexture.minFilter = THREE.LinearMipmapLinearFilter;
  screenTexture.magFilter = THREE.LinearFilter;
  screenTexture.anisotropy = Math.min(8, renderer.getMaxAnisotropy());
  let theme = options.theme ?? DEFAULT_THEME;
  let wantedFinish: FinishId | null = options.finish ?? null;
  const materials: StageMaterials = createMaterials(screenTexture, finishFor(theme, wantedFinish));

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(FOV, 1, 1, 400);
  let environment = buildEnvironment(renderer, theme);
  scene.environment = environment.texture;
  materials.setEnvironment(environment.texture);

  // A lamp of its own, for the shadows the body's parts throw on one another: a plateau on a back, a camera on its plateau, a key in its well.
  renderer.shadowMap.enabled = true;
  const key = new THREE.DirectionalLight(0xfff6ea, 2.1);
  key.position.set(-16, 26, 30);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.camera.near = 5;
  key.shadow.camera.far = 90;
  key.shadow.bias = -0.0006;
  key.shadow.normalBias = 0.012;
  key.shadow.radius = 3;
  scene.add(key);
  // What is not metal (a white back, a keyboard's cover) takes the room's own light too.
  const fill = new THREE.HemisphereLight(0xffffff, 0x77787d, 0.6);
  scene.add(fill);

  // ── the body's pieces ──────────────────────────────────────────────────────
  const turntable = new THREE.Group();
  const roll = new THREE.Group();
  const fold = new THREE.Group();
  const pivot = new THREE.Group();
  const rig = new THREE.Group();
  const holder = new THREE.Group();
  scene.add(turntable);
  let bodyId: BodyId = options.body;
  let body: Body = buildBody(bodyId);
  let aspect = 0;
  const pieces = new Map<PieceId, THREE.Group>();
  const meshes: THREE.Mesh[] = [];
  let geometries: THREE.BufferGeometry[] = [];

  const orbit = new Orbit();
  const hinge = new Hinge(options.pose?.hinge ?? 180);
  const turn = new Spring(0, { frequency: 2.1, damping: 0.72, restDistance: 0.02, restSpeed: 0.2 });
  const dock = new Spring(0, { frequency: 2.2, damping: 0.8, restDistance: 1e-3, restSpeed: 1e-2 });
  const distance = new Spring(60, { frequency: 2.4, damping: 1, restDistance: 1e-3, restSpeed: 1e-2 });
  const glow = new Spring(0, { frequency: 2.2, damping: 1, restDistance: 2e-3, restSpeed: 2e-2 });
  if (options.pose) {
    orbit.yaw = options.pose.yaw;
    orbit.pitch = options.pose.pitch;
    orbit.zoomBy(options.pose.zoom);
    orbit.settle();
  }
  let firstPose = true;

  let screen: StageScreen | null = null;
  let frame: { width: number; height: number } | null = null;
  let hasFrame = false;
  let uploaded = { width: 0, height: 0 };
  let lit: DisplayId = body.displays[0]!.id;
  const maps = new Map<DisplayId, PictureMap>();
  let viewport = { width: 0, height: 0, ratio: 1 };

  // What is written on a keyboard's keys: drawn here once per body, as light on nothing, and read by the keys' material.
  let legendPicture: THREE.CanvasTexture | null = null;
  const writeLegends = () => {
    legendPicture?.dispose();
    legendPicture = null;
    const legends = body.legends;
    if (!legends?.length || typeof document === "undefined") {
      materials.setLegends(null, 0, 0, 1, 1);
      return;
    }
    const xs = legends.map((l) => l.x),
      zs = legends.map((l) => l.z);
    const margin = 1.2;
    const x0 = Math.min(...xs) - margin,
      z0 = Math.min(...zs) - margin;
    const width = Math.max(...xs) + margin - x0,
      depth = Math.max(...zs) + margin - z0;
    const scale = 2048 / width;
    const canvas = document.createElement("canvas");
    canvas.width = 2048;
    canvas.height = Math.ceil(depth * scale);
    const g = canvas.getContext("2d");
    if (!g) return;
    g.fillStyle = "#fff";
    g.textAlign = "center";
    g.textBaseline = "middle";
    for (const legend of legends) {
      // A word is written smaller than a letter; a half key's sign smaller still.
      const tall = legend.size * scale * (legend.text.length > 1 ? 0.24 : 0.36);
      g.font = `500 ${tall}px -apple-system, "SF Pro Text", "Helvetica Neue", system-ui, sans-serif`;
      g.fillText(legend.text, (legend.x - x0) * scale, (legend.z - z0) * scale);
    }
    legendPicture = new THREE.CanvasTexture(canvas);
    legendPicture.flipY = false;
    legendPicture.anisotropy = Math.min(8, renderer.getMaxAnisotropy());
    materials.setLegends(legendPicture, x0, z0, width, depth);
  };

  const install = () => {
    // What the body's materials read of it: its strips that are not metal, what stands on its back.
    materials.setSeams(body.seams ?? []);
    materials.setOccluders(body.occluders ?? null);
    writeLegends();
    for (const geometry of geometries) geometry.dispose();
    geometries = [];
    meshes.length = 0;
    pieces.clear();
    for (const group of [turntable, roll, fold, pivot, rig, holder]) group.clear();
    for (const group of [roll, fold, pivot, rig, holder]) {
      group.position.set(0, 0, 0);
      group.rotation.set(0, 0, 0);
    }
    const piece = (id: PieceId) => {
      let group = pieces.get(id);
      if (!group) {
        group = new THREE.Group();
        pieces.set(id, group);
      }
      return group;
    };
    for (const part of body.parts) {
      const geometry = geometryOf(part.mesh);
      geometries.push(geometry);
      const material = part.display ? materials.screen(part.display).material : materials.byKey.get(part.material)!;
      const mesh = new THREE.Mesh(geometry, material);
      mesh.userData.display = part.display ?? null;
      // The cover glass of a lens is drawn after what lies under it, and throws no shadow on it.
      if (part.material === "lensGlass") mesh.renderOrder = 2;
      else {
        mesh.castShadow = !part.display;
        mesh.receiveShadow = !part.display;
      }
      piece(part.piece).add(mesh);
      meshes.push(mesh);
    }
    if (body.id === "duo") {
      turntable.add(roll);
      roll.add(fold);
      fold.add(pivot);
      pivot.add(piece("left"), piece("right"), piece("spine"));
    } else if (body.id === "tablet") {
      turntable.add(rig);
      rig.add(piece("keyboard"), holder);
      holder.add(roll);
      roll.add(piece("body"));
    } else {
      turntable.add(roll);
      roll.add(piece("body"));
    }
  };

  // ── the floor: the soft shadow where the body meets it, and the screen's light on it ──
  const SHADOW_SIZE = 512;
  const shadowTarget = new THREE.RenderTarget(SHADOW_SIZE, SHADOW_SIZE, { depthBuffer: true });
  shadowTarget.texture.generateMipmaps = true;
  shadowTarget.texture.minFilter = THREE.LinearMipmapLinearFilter;
  shadowTarget.texture.magFilter = THREE.LinearFilter;
  const shadowCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 60);
  shadowCamera.up.set(0, 0, 1);
  const floorY = uniform(0);
  const shadowReach = uniform(9);
  // Seen from below: the nearer a surface is to the floor, the darker what it leaves.
  const shadowMaterial = new THREE.MeshBasicNodeMaterial();
  shadowMaterial.colorNode = vec3(float(1).sub(smoothstep(0, shadowReach, positionWorld.y.sub(floorY))));
  shadowMaterial.side = THREE.DoubleSide;
  const shadowStrength = uniform(0.5);
  const floorGeometry = new THREE.PlaneGeometry(1, 1);
  floorGeometry.rotateX(-Math.PI / 2);
  const floorMaterial = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false });
  floorMaterial.premultipliedAlpha = true;
  {
    // The plane's uv runs with x and against z; the shadow camera looks up with z as its up.
    const at = uv();
    const tight = texture(shadowTarget.texture, at).blur(float(0.34)).r,
      wide = texture(shadowTarget.texture, at).blur(float(0.62)).r;
    const shade = max(tight.mul(tight), wide.mul(0.85));
    const centre = at.sub(0.5).length().mul(2);
    const fade = float(1).sub(smoothstep(0.55, 1, centre));
    const alpha = shade.mul(shadowStrength).mul(fade);
    const up = vec3(0, 1, 0);
    const spill = materials.spill.at(positionWorld, up);
    floorMaterial.outputNode = vec4(spill.mul(0.42).mul(fade), alpha);
  }
  const floor = new THREE.Mesh(floorGeometry, floorMaterial);
  floor.renderOrder = -1;
  scene.add(floor);

  const piecesBox = new THREE.Box3(),
    corner = new THREE.Vector3();
  const lowest = () => {
    let y = Infinity;
    piecesBox.makeEmpty();
    for (const mesh of meshes) {
      if (!mesh.parent?.visible) continue;
      const b = mesh.geometry.boundingBox;
      if (!b) continue;
      for (let i = 0; i < 8; i++) {
        corner.set(i & 1 ? b.max.x : b.min.x, i & 2 ? b.max.y : b.min.y, i & 4 ? b.max.z : b.min.z).applyMatrix4(mesh.matrixWorld);
        y = Math.min(y, corner.y);
        piecesBox.expandByPoint(corner);
      }
    }
    return Number.isFinite(y) ? y : 0;
  };

  // ── pose ───────────────────────────────────────────────────────────────────
  const extent = () => {
    // Half the width and the height of what is shown, upright, before the person turns it.
    const [w, h] = body.size;
    if (body.id === "duo") {
      const open = Math.sin((Math.min(180, Math.max(0, hinge.angle)) * DEG) / 2);
      return { halfWidth: (w / 2) * (0.5 + 0.5 * open), halfHeight: h / 2, depth: 2 };
    }
    if (body.id === "tablet" && body.dock) {
      const d = dock.value;
      const lone = sideways(w / 2, h / 2);
      const docked = { halfWidth: h / 2 + 0.4, halfHeight: (body.dock.center[1] + Math.cos(body.dock.recline) * (w / 2)) / 2 + 2.2, depth: body.dock.deckDepth * 0.6 };
      return { halfWidth: lone.halfWidth + (docked.halfWidth - lone.halfWidth) * d, halfHeight: lone.halfHeight + (docked.halfHeight - lone.halfHeight) * d, depth: 2 + (docked.depth - 2) * d };
    }
    return { ...sideways(w / 2, h / 2), depth: 1 };
  };
  const sideways = (halfWidth: number, halfHeight: number) => {
    const a = Math.abs(Math.sin(turn.value * DEG)),
      b = Math.abs(Math.cos(turn.value * DEG));
    return { halfWidth: halfWidth * b + halfHeight * a, halfHeight: halfHeight * b + halfWidth * a };
  };
  const fitDistance = () => {
    if (!viewport.width || !viewport.height) return distance.target;
    const { halfWidth, halfHeight, depth } = extent();
    const tan = Math.tan((FOV * DEG) / 2);
    const margin = 1.2;
    return Math.max((halfHeight * margin) / tan, (halfWidth * margin) / (tan * camera.aspect)) + depth;
  };

  const placed = (): PlacedPanel[] => body.panels.map((panel) => ({ panel, world: pieces.get(panel.piece)!.matrixWorld.elements }));
  const center = new THREE.Vector3(),
    normal = new THREE.Vector3(),
    edgeU = new THREE.Vector3(),
    edgeV = new THREE.Vector3();

  const applyPose = () => {
    turntable.rotation.set(orbit.pitch, orbit.yaw, 0, "XYZ");
    roll.rotation.z = turnRadians(0) - turn.value * DEG;
    if (body.id === "duo") {
      const half = ((180 - hinge.angle) * DEG) / 2;
      // A hair short of shut: the two halves of the screen never share a plane.
      const lean = Math.min(half, Math.PI / 2 - 0.004);
      pieces.get("left")!.rotation.y = lean;
      pieces.get("right")!.rotation.y = -lean;
      const hw = body.size[0] / 2,
        t = body.hinge!.halfThickness;
      // What is shown turns about its own middle, and the lit side comes round to the person.
      pivot.position.set(0, 0, -(Math.sin(lean) * hw * 0.5 - Math.cos(lean) * t * 0.5));
      fold.rotation.y = foldYaw(hinge.angle);
    } else if (body.id === "tablet" && body.dock) {
      const d = dock.value;
      const keyboard = pieces.get("keyboard")!;
      const dockSpec = body.dock;
      // The middle of the tablet on its keyboard, in the keyboard's own space.
      const top = dockSpec.center[1] + Math.cos(dockSpec.recline) * (body.size[0] / 2);
      const middle = new THREE.Vector3(0, top / 2, dockSpec.deckDepth * 0.36);
      keyboard.visible = d > 0.02;
      keyboard.position.set(-middle.x, -middle.y - (1 - d) * 9, -middle.z + (1 - d) * 5);
      holder.position.set(0, (dockSpec.center[1] - middle.y) * d, (dockSpec.center[2] - middle.z) * d);
      holder.rotation.x = -dockSpec.recline * d;
      // Seen a little from above when it stands on the desk.
      rig.rotation.x = 0.2 * d;
    }
    turntable.updateMatrixWorld(true);
    // The floor under the lowest point, wide enough for the shadow's soft edge.
    const y = lowest() - 0.02;
    floorY.value = y;
    piecesBox.getCenter(center);
    const span = Math.max(piecesBox.max.x - piecesBox.min.x, piecesBox.max.z - piecesBox.min.z, 8) * 1.9;
    // The lamp's own shadows are drawn for where the body is now.
    const reachOut = Math.max(piecesBox.max.x - piecesBox.min.x, piecesBox.max.y - piecesBox.min.y, piecesBox.max.z - piecesBox.min.z) * 0.62 + 1;
    const shadowBox = key.shadow.camera;
    if (Math.abs(shadowBox.right - reachOut) > 0.05) {
      shadowBox.left = -reachOut;
      shadowBox.right = reachOut;
      shadowBox.top = reachOut;
      shadowBox.bottom = -reachOut;
      shadowBox.updateProjectionMatrix();
    }
    floor.position.set(center.x, y, center.z);
    floor.scale.set(span, 1, span);
    shadowCamera.left = -span / 2;
    shadowCamera.right = span / 2;
    shadowCamera.top = span / 2;
    shadowCamera.bottom = -span / 2;
    shadowCamera.position.set(center.x, y - 0.01, center.z);
    shadowCamera.lookAt(center.x, y + 1, center.z);
    shadowCamera.updateProjectionMatrix();
    shadowCamera.updateMatrixWorld(true);
    shadowReach.value = Math.max(5, span * 0.3);
    // The lit display as a lamp.
    let count = 0;
    center.set(0, 0, 0);
    normal.set(0, 0, 0);
    for (const panel of body.panels) {
      if (panel.display !== lit) continue;
      const world = pieces.get(panel.piece)!.matrixWorld;
      edgeU.set(panel.u[0], panel.u[1], panel.u[2]).transformDirection(world);
      edgeV.set(panel.v[0], panel.v[1], panel.v[2]).transformDirection(world);
      normal.add(edgeV.clone().cross(edgeU));
      center.add(new THREE.Vector3(panel.origin[0] + (panel.u[0] + panel.v[0]) / 2, panel.origin[1] + (panel.u[1] + panel.v[1]) / 2, panel.origin[2] + (panel.u[2] + panel.v[2]) / 2).applyMatrix4(world));
      count++;
    }
    if (count) {
      materials.spill.center.value.copy(center.multiplyScalar(1 / count));
      materials.spill.normal.value.copy(normal.normalize());
    }
    const spec = body.displays.find((d) => d.id === lit);
    materials.spill.area.value = spec ? spec.width * spec.height : 1;
    materials.spill.power.value = glow.value * 1.15;
    camera.position.set(0, 0, distance.value / orbit.zoom);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld(true);
  };

  const applyPicture = () => {
    lit = activeDisplay(body.displays, screen, frame, hinge.angle);
    for (const spec of body.displays) {
      const map = spec.id === lit ? pictureMap(spec, screen, frame) : PLAIN_MAP;
      maps.set(spec.id, map);
      const { uniforms } = materials.screen(spec.id);
      uniforms.frame.value.fromArray(frameMatrix(map));
      uniforms.lit.value = spec.id === lit && hasFrame ? glow.value : 0;
    }
    const map = maps.get(lit) ?? PLAIN_MAP;
    // The body turns the shortest way to where the picture stands upright.
    const wanted = map.turn;
    const delta = ((((wanted - turn.target) % 360) + 540) % 360) - 180;
    turn.target += delta;
    if (body.id === "tablet") dock.target = Math.abs(Math.round(turn.target / 90)) % 2 === 1 ? 1 : 0;
    distance.target = fitDistance();
  };

  const rebuild = (id: BodyId) => {
    const shown = shownPicture(screen, frame);
    const wanted = shown && id !== "duo" ? Math.max(shown.width, shown.height) / Math.min(shown.width, shown.height) : 0;
    if (id === bodyId && pieces.size && (id === "duo" || sameAspect(wanted, aspect))) return;
    bodyId = id;
    aspect = wanted;
    body = buildBody(id, wanted || undefined);
    install();
    applyPicture();
    if (firstPose || reduced()) settle();
  };

  const reduced = () => options.reducedMotion?.() ?? false;
  const settle = () => {
    turn.snap();
    dock.snap();
    distance.snap(fitDistance());
    glow.snap();
    hinge.snap();
    orbit.settle();
  };

  // ── the loop ───────────────────────────────────────────────────────────────
  let shadowStale = true;
  const loop = createRenderLoop({
    ...options.loop,
    frame(seconds) {
      if (disposed || !viewport.width || !viewport.height) return false;
      let moving = false;
      if (reduced()) settle();
      else {
        moving = orbit.step(seconds) || moving;
        moving = turn.step(seconds) || moving;
        moving = dock.step(seconds) || moving;
        if (body.id === "duo") {
          const before = hinge.angle;
          moving = hinge.step(seconds) || moving;
          if (before !== hinge.angle) applyPicture();
        }
        distance.target = fitDistance();
        moving = distance.step(seconds) || moving;
        moving = glow.step(seconds) || moving;
      }
      const litUniform = materials.screen(lit).uniforms.lit;
      litUniform.value = hasFrame ? glow.value : 0;
      applyPose();
      if (shadowStale || moving || orbit.held || hinge.grabbed) {
        floor.visible = false;
        scene.overrideMaterial = shadowMaterial;
        renderer.setRenderTarget(shadowTarget);
        renderer.render(scene, shadowCamera);
        renderer.setRenderTarget(null);
        scene.overrideMaterial = null;
        floor.visible = true;
        shadowStale = false;
      }
      renderer.render(scene, camera);
      firstPose = false;
      return moving;
    },
  });

  const applyTheme = () => {
    shadowStrength.value = themeIsDark(theme) ? 0.72 : 0.46;
    materials.exposure.value = themeIsDark(theme) ? 1 : 1.04;
    materials.setFinish(finishFor(theme, wantedFinish));
  };

  install();
  applyTheme();
  applyPicture();
  settle();

  const raycaster = new THREE.Raycaster();
  const rayFrom = (x: number, y: number) => {
    turntable.updateMatrixWorld(true);
    const ray = viewRay(x, y, camera.projectionMatrixInverse.elements, camera.matrixWorld.elements);
    raycaster.ray.origin.set(ray.origin[0], ray.origin[1], ray.origin[2]);
    raycaster.ray.direction.set(ray.direction[0], ray.direction[1], ray.direction[2]);
    return ray;
  };

  return {
    backend,
    loop,
    orbit,
    hinge,
    get bodyId() {
      return bodyId;
    },
    setBody(id) {
      if (disposed) return;
      rebuild(id);
      shadowStale = true;
      loop.invalidate();
    },
    setPicture(nextScreen, nextFrame) {
      if (disposed) return;
      screen = nextScreen;
      frame = nextFrame;
      // The simulator says where its fold is: the body follows it.
      if (body.id === "duo" && nextScreen?.hingeAngle !== undefined && !hinge.grabbed) {
        const stop: HingeStop = nextScreen.hingeAngle <= 20 ? 0 : nextScreen.hingeAngle >= 160 ? 180 : 90;
        if (stop !== hinge.target) hinge.goTo(stop);
      }
      rebuild(bodyId);
      applyPicture();
      if (firstPose) settle();
      shadowStale = true;
      loop.invalidate();
    },
    frameArrived() {
      if (disposed) return;
      if (!hasFrame) {
        hasFrame = true;
        glow.target = 1;
      }
      // Frames of another size (the simulator turned, the Duo's other display): the texture on the GPU is made again for them.
      const { width, height } = options.source;
      if (width !== uploaded.width || height !== uploaded.height) {
        if (uploaded.width) screenTexture.dispose();
        uploaded = { width, height };
      }
      screenTexture.needsUpdate = true;
      loop.invalidate();
    },
    setFinish(next) {
      if (disposed || next === wantedFinish) return;
      wantedFinish = next;
      materials.setFinish(finishFor(theme, wantedFinish));
      loop.invalidate();
    },
    setTheme(next) {
      if (disposed || sameTheme(theme, next)) return;
      theme = next;
      const previous = environment;
      environment = buildEnvironment(renderer, theme);
      scene.environment = environment.texture;
      materials.setEnvironment(environment.texture);
      previous.dispose();
      applyTheme();
      loop.invalidate();
    },
    resize(width, height, pixelRatio) {
      if (disposed || !(width > 0) || !(height > 0)) return;
      const ratio = Math.min(2, Math.max(1, pixelRatio || 1));
      if (viewport.width === width && viewport.height === height && viewport.ratio === ratio) return;
      const first = !viewport.width;
      viewport = { width, height, ratio };
      renderer.setPixelRatio(ratio);
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      distance.target = fitDistance();
      // A resized view is framed at once: a spring here would lag the window's own edge.
      distance.snap();
      if (first) settle();
      shadowStale = true;
      loop.invalidate();
    },
    screenPoint(x, y, held = null) {
      if (disposed || !hasFrame) return null;
      const ray = rayFrom(x, y);
      const map = maps.get(lit) ?? PLAIN_MAP;
      if (held) {
        const hit = pickPanel(ray, placed(), { held });
        if (!hit) return null;
        const at = panelToPicture(map, hit.x, hit.y);
        return { x: Math.min(1, Math.max(0, at.x)), y: Math.min(1, Math.max(0, at.y)), hit };
      }
      // What the pointer is really on: a screen behind another part is not touched.
      const first = raycaster.intersectObjects(meshes, false).find((entry) => entry.object.parent?.visible !== false);
      if (!first || first.object.userData.display !== lit) return null;
      const hit = pickPanel(ray, placed(), { display: lit });
      if (!hit) return null;
      const at = panelToPicture(map, hit.x, hit.y);
      return at.inside ? { x: at.x, y: at.y, hit } : null;
    },
    overBody(x, y) {
      if (disposed) return false;
      rayFrom(x, y);
      return raycaster.intersectObjects(meshes, false).some((entry) => entry.object.parent?.visible !== false);
    },
    touch() {
      if (!disposed) loop.invalidate();
    },
    setHinge(stop) {
      if (disposed || body.id !== "duo") return;
      hinge.goTo(stop);
      loop.invalidate();
    },
    pose: () => ({ yaw: orbit.yaw, pitch: orbit.pitch, zoom: orbit.zoom, hinge: hinge.target }),
    inspect: {
      camera,
      renderer,
      piece: (id) => pieces.get(id) ?? null,
      get turn() {
        return turn.value;
      },
      settle() {
        settle();
        applyPicture();
        distance.snap(fitDistance());
        applyPose();
        shadowStale = true;
      },
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      loop.dispose();
      for (const geometry of geometries) geometry.dispose();
      geometries = [];
      floorGeometry.dispose();
      floorMaterial.dispose();
      shadowMaterial.dispose();
      shadowTarget.dispose();
      materials.dispose();
      legendPicture?.dispose();
      screenTexture.dispose();
      scene.environment = null;
      environment.dispose();
      key.dispose();
      fill.dispose();
      renderer.dispose();
    },
  };
}
