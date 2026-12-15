import * as THREE from "three/webgpu";
import { DEVICE_FINISHES, DEVICE_FINISH_NAMES, type DeviceFinish } from "../deviceView";
import { themeIsDark, themeLuminance, type StageTheme } from "./theme";

/**
 * The studio the body stands in, built here and nowhere else: a dome in the page's own colour and
 * a set of softboxes round it, drawn once into an environment the materials reflect. No picture
 * from outside. What the active style of Cadrega gives (its ground, light or dark, its accent)
 * decides the dome and the strength of the lamps, so the same body reads as standing in that room.
 */

interface Lamp {
  readonly position: readonly [number, number, number];
  readonly size: readonly [number, number];
  readonly power: number;
  readonly tint?: readonly [number, number, number];
}

/**
 * The lamps, in a room some twenty units across with the body at its middle and the person at +z.
 *
 * Nothing bright stands straight behind the person: a screen seen face-on reflects only the dark of the room. The
 * tall strips are placed for the band: a body turned a quarter shows the flat of its band to the wall between two
 * strips (its darker, brushed core) while the polished round behind it runs the back strip as one thin line along
 * its whole length, and the round beside the glass runs the front one. As the body turns the lines travel, and at
 * a grazing angle the back strip crosses the glass.
 */
function lamps(theme: StageTheme): Lamp[] {
  const dark = themeIsDark(theme);
  const k = dark ? 1 : 1.25;
  return [
    // The key: a large softbox up and to the left, in front.
    { position: [-7.5, 6.5, 6], size: [8, 6], power: 5 * k },
    // Two tall strips well behind, left and right: the line along the band's back round.
    { position: [-6.8, 0.5, -7.6], size: [3.2, 17], power: 8 * k },
    { position: [6.8, 0.5, -7.6], size: [3.2, 17], power: 7.4 * k },
    // Two broad, dim panels at the sides: what the brushed flat of the band gives back at a quarter turn, a soft
    // tone that fades along it, never the white of a lamp.
    { position: [-10, 1, -3.2], size: [5.5, 15], power: 2.1 * k },
    { position: [10, 1, -3.2], size: [5.5, 15], power: 2.3 * k },
    // Two tall strips beside the person, dimmer: the line along the round beside the glass.
    { position: [-9.6, 0, 4.2], size: [1.8, 15], power: 2.8 * k },
    { position: [9.6, 0, 4.2], size: [1.8, 15], power: 3.2 * k },
    // A long strip overhead and one below the horizon in front: the same lines along the top and the bottom edges.
    { position: [0, 10, 1.5], size: [13, 2.4], power: 4.4 * k },
    { position: [0, -8.5, 5], size: [12, 1.6], power: 1.2 * k },
    // Behind and above: the edge light on the top of the body.
    { position: [0, 6.5, -8.5], size: [13, 2.4], power: 5 * k },
    // The style's own colour, small and low behind, washed with white: a hint on a polished edge, never a coloured face.
    { position: [2.5, -4.5, -8.5], size: [4, 1.8], power: 1.1, tint: [(theme.accent[0] + 1.6) / 2.6, (theme.accent[1] + 1.6) / 2.6, (theme.accent[2] + 1.6) / 2.6] },
  ];
}

/** The room as a scene: only what gives light. The caller disposes what `dispose` releases. */
function buildRoom(theme: StageTheme) {
  const scene = new THREE.Scene();
  const disposables: { dispose(): void }[] = [];
  const dark = themeIsDark(theme);
  const ground = new THREE.Color().setRGB(theme.ground[0], theme.ground[1], theme.ground[2], THREE.SRGBColorSpace);
  // The dome: a studio's own walls, tinted by the page's colour. Light enough in a dark style for polished metal to have
  // something to show (a black room gives it nothing), held a little under the page in a light one.
  const luminance = themeLuminance(theme);
  const wall = (grey: number) => new THREE.Color(grey, grey, grey).lerp(ground, dark ? 0.22 : 0.35);
  const zenith = wall(dark ? 0.42 : 0.92 + luminance * 0.06),
    horizon = wall(dark ? 0.26 : 0.78),
    floor = wall(dark ? 0.07 : 0.42);
  const sphere = new THREE.SphereGeometry(40, 32, 20);
  const colors = new Float32Array(sphere.attributes.position!.count * 3);
  const position = sphere.attributes.position!;
  const c = new THREE.Color();
  for (let i = 0; i < position.count; i++) {
    const y = position.getY(i) / 40;
    if (y >= 0) c.copy(horizon).lerp(zenith, Math.pow(y, 0.7));
    else c.copy(horizon).lerp(floor, Math.pow(-y, 0.45));
    colors.set([c.r, c.g, c.b], i * 3);
  }
  sphere.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  const domeMaterial = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide });
  scene.add(new THREE.Mesh(sphere, domeMaterial));
  disposables.push(sphere, domeMaterial);
  // A softbox is brightest at its middle and falls off to its edge: what it leaves on glass and metal is a gradient, not a tile.
  const plane = new THREE.PlaneGeometry(1, 1, 10, 10);
  {
    const at = plane.attributes.position!;
    const falloff = new Float32Array(at.count * 3);
    for (let i = 0; i < at.count; i++) {
      const d = Math.min(1, Math.hypot(at.getX(i), at.getY(i)) * 2);
      const v = 0.18 + 0.82 * Math.pow(1 - d * d, 1.6);
      falloff.set([v, v, v], i * 3);
    }
    plane.setAttribute("color", new THREE.BufferAttribute(falloff, 3));
  }
  disposables.push(plane);
  for (const lamp of lamps(theme)) {
    const tint = lamp.tint ? new THREE.Color().setRGB(lamp.tint[0], lamp.tint[1], lamp.tint[2], THREE.SRGBColorSpace) : new THREE.Color(1, 0.985, 0.965);
    const material = new THREE.MeshBasicMaterial({ color: tint.multiplyScalar(lamp.power), side: THREE.DoubleSide, vertexColors: true });
    const mesh = new THREE.Mesh(plane, material);
    mesh.position.set(lamp.position[0], lamp.position[1], lamp.position[2]);
    mesh.scale.set(lamp.size[0], lamp.size[1], 1);
    mesh.lookAt(0, 0, 0);
    scene.add(mesh);
    disposables.push(material);
  }
  return { scene, dispose: () => disposables.forEach((d) => d.dispose()) };
}

/** The room drawn into an environment for `renderer` (which must be initialised). The caller disposes the target. */
export function buildEnvironment(renderer: THREE.WebGPURenderer, theme: StageTheme): THREE.RenderTarget {
  const room = buildRoom(theme);
  const generator = new THREE.PMREMGenerator(renderer);
  try {
    return generator.fromScene(room.scene, 0.035, 0.1, 100);
  } finally {
    generator.dispose();
    room.dispose();
  }
}

/** A body's finish: its metal (colour, how its flat is brushed and its rounds polished), the glass of its back, the keyboard's metal, keys and cover. */
export interface Finish {
  /** The band's metal, and the tone of the flat of the back where it differs (anodised darker on the reference's telephones). */
  readonly metal: number;
  readonly body: number;
  /** The roughness of the band's flat at its smoothest, and how much the brushing adds. */
  readonly polish: number;
  readonly brushing: number;
  /** How far its highlights stretch across the brushing (0 none). */
  readonly stretch: number;
  /** The roughness of the rounds between the band's flat and the faces: polished, they catch the lamps as thin lines. */
  readonly edge: number;
  /** The brushed flat's tone against the polished rounds' (1 the same): anodised and brushed, it is the darker of the two. */
  readonly core: number;
  /** How much of the room its metal gives back: a polished body in a dark room is lifted, as a studio lifts it with cards. */
  readonly gain: number;
  /** How much of the room an etched glass back gives back (1 in a dark room; less in a light one, where it would go grey). */
  readonly room: number;
  readonly back: number;
  readonly deck: number;
  readonly cover: number;
}

export type FinishId = DeviceFinish | "bordeaux";

/**
 * The finishes: the same materials with other numbers. The first four are the person's choice in the tab, «Ossidiana»
 * the one every body opens with. «bordeaux» is the reference telephone's own colour, read from its materials
 * as numbers (its band and body 0.089 0.041 0.048 and its matte glass 0.046 0.018 0.023, linear; our band a
 * shade lighter for its brushing) and shown by the proof beside it; the reference's folding telephone is our «Argento» (0.89 0.85 0.78
 * polished, white glass) and its tablet our «Titanio scuro» on a dark keyboard.
 */
export const FINISHES: Readonly<Record<FinishId, Finish>> = {
  // Ours, and no maker's: a deep blue-black whose flat is darker than its polished rounds, so every bevel, band line,
  // lens ring and antenna line stands out of it.
  ossidiana: { metal: 0x707782, body: 0x1b1d22, polish: 0.3, brushing: 0.1, stretch: 0.65, edge: 0.06, core: 0.5, gain: 1.3, room: 1, back: 0x131418, deck: 0x26282d, cover: 0x232529 },
  titanioScuro: { metal: 0x7c7b80, body: 0x4b4b50, polish: 0.3, brushing: 0.11, stretch: 0.7, edge: 0.1, core: 0.88, gain: 1.15, room: 1, back: 0x2c2c31, deck: 0x3a3b40, cover: 0x393939 },
  titanioNaturale: { metal: 0xb3aea6, body: 0xaaa59d, polish: 0.3, brushing: 0.12, stretch: 0.7, edge: 0.1, core: 0.9, gain: 1, room: 1, back: 0x9a958d, deck: 0xb0b1b3, cover: 0x55575c },
  sabbia: { metal: 0xb8a88f, body: 0xb8a88f, polish: 0.28, brushing: 0.13, stretch: 0.74, edge: 0.1, core: 0.88, gain: 1, room: 1, back: 0x8a7f6d, deck: 0xb4b6b9, cover: 0x4a4d53 },
  argento: { metal: 0xece8e0, body: 0xece8e0, polish: 0.045, brushing: 0.012, stretch: 0.1, edge: 0.04, core: 1, gain: 1.3, room: 1, back: 0xf1f0ec, deck: 0xc4c6c9, cover: 0x5a5c61 },
  bordeaux: { metal: 0x6e4c52, body: 0x54393e, polish: 0.3, brushing: 0.12, stretch: 0.7, edge: 0.1, core: 0.88, gain: 1.1, room: 1, back: 0x3d252a, deck: 0x3a3b40, cover: 0x393939 },
};
/** What the tab offers, in its order, with the words it shows. */
export const FINISH_CHOICES: readonly { readonly id: FinishId; readonly name: string }[] = DEVICE_FINISHES.map((id) => ({
  id,
  get name() {
    return DEVICE_FINISH_NAMES[id];
  },
}));
export const DEFAULT_FINISH: FinishId = "ossidiana";
export const FINISH: Finish = FINISHES[DEFAULT_FINISH];
/** In a light room metal gives back less of it: more, and a band is washed out against a light page. */
const LIGHT_ROOM_GAIN = 0.6;
/** And an etched glass back gives back less of it still: a light room would wash it towards grey. */
const LIGHT_ROOM_BACK = 0.25;
/** A finish in the room of a style; none wanted is the one every body opens with. */
export function finishFor(theme?: StageTheme, wanted?: FinishId | null): Finish {
  const finish = FINISHES[wanted ?? DEFAULT_FINISH] ?? FINISH;
  return theme && !themeIsDark(theme) ? { ...finish, gain: finish.gain * LIGHT_ROOM_GAIN, room: LIGHT_ROOM_BACK } : finish;
}
