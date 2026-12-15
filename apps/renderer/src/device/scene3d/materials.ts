import * as THREE from "three/webgpu";
import { dot, exp, float, Fn, length, max, min, mix, mx_noise_float, normalize, normalLocal, normalWorld, output, positionLocal, positionWorld, smoothstep, step, texture, toneMapping, uniform, uniformArray, uv, vec2, vec3, vec4 } from "three/tsl";
import type { DisplayId, MaterialKey, Occluders, Seam } from "./bodies";
import { FINISH, type Finish } from "./studio";

/**
 * What the bodies are made of, as physical materials: brushed metal that stretches its highlights
 * along the brushing, glass with a clear coat and edges that take the lamps, lenses in layers
 * under their own cover glass, and the screen, which is the simulator's picture giving light.
 *
 * Every lit material rolls its own highlights off (the renderer itself maps nothing), so that the
 * screen's picture reaches the page with the simulator's exact colours.
 */

/** A node of the shading graph, of whatever type: three's own typings are narrower than what its nodes accept. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Node = any;

export interface ScreenUniforms {
  /** Panel uv to frame uv (touch.ts `frameMatrix`). */
  readonly frame: { value: THREE.Matrix3 };
  /** 1 when this display shows the stream, 0 when it is dark. */
  readonly lit: { value: number };
}

export interface StageMaterials {
  readonly byKey: ReadonlyMap<MaterialKey, THREE.Material>;
  /** One material per display: each has its own picture mapping. */
  screen(display: DisplayId): { material: THREE.Material; uniforms: ScreenUniforms };
  /** The light the lit screen throws on what is near it. */
  readonly spill: {
    readonly center: { value: THREE.Vector3 };
    readonly normal: { value: THREE.Vector3 };
    readonly area: { value: number };
    readonly power: { value: number };
    /** The colour at a point of the world with a normal: for the floor's own material. */
    at(position: Node, normal: Node): Node;
  };
  readonly exposure: { value: number };
  /** The body's strips that are not metal, and what stands on its back: read by the materials where they are. */
  setSeams(seams: readonly Seam[]): void;
  setOccluders(occluders: Occluders | null): void;
  /** Another body's finish, on the same materials. */
  setFinish(finish: Finish): void;
  /**
   * The room the metal reflects. The metal holds it itself: three scales by a material's own `envMapIntensity` (the
   * finish's gain) only an environment the material holds, and the scene's one by the scene's intensity alone.
   */
  setEnvironment(room: THREE.Texture): void;
  /** What is written on the keys: a picture of the legends over the rectangle of the keyboard it covers (x and z, centimetres), or none. */
  setLegends(picture: THREE.Texture | null, x0: number, z0: number, width: number, depth: number): void;
  dispose(): void;
}

/** How many strips and how many rounds a body may name. */
const SEAMS = 14;
const ROUNDS = 6;

export function createMaterials(screenTexture: THREE.Texture, finish: Finish = FINISH): StageMaterials {
  const exposure = uniform(1);
  const made: THREE.Material[] = [];
  /** Highlights rolled off, colours kept as they are (the node gives back a colour with an alpha: only its colour is used). */
  const rolled = (color: Node): Node => toneMapping(THREE.NeutralToneMapping, exposure, color).rgb;
  /** A lit material's output with its highlights rolled off; alpha as it is. */
  const mapped = <M extends THREE.NodeMaterial>(material: M): M => {
    material.outputNode = vec4(rolled(output.rgb), output.a);
    made.push(material);
    return material;
  };

  // The lit screen as a lamp: its mean colour (the picture's smallest mip) from where it is, towards where it looks.
  const spillCenter = uniform(new THREE.Vector3()),
    spillNormal = uniform(new THREE.Vector3(0, 0, 1)),
    spillArea = uniform(1),
    spillPower = uniform(0);
  const mean = texture(screenTexture, vec2(0.5, 0.5)).level(float(16)).rgb;
  const spillAt = Fn(([position, normal]: [Node, Node]) => {
    const toLamp = spillCenter.sub(position);
    const distance2 = dot(toLamp, toLamp);
    const direction = normalize(toLamp);
    const onSurface = max(dot(normal, direction), 0);
    const fromLamp = max(dot(spillNormal, direction.negate()), 0);
    return mean
      .mul(spillPower)
      .mul(spillArea)
      .mul(onSurface)
      .mul(fromLamp)
      .div(distance2.mul(Math.PI).add(spillArea));
  }) as (position: Node, normal: Node) => Node;
  /** What the screen's light adds to a surface of this colour. */
  const lit = (material: THREE.MeshPhysicalNodeMaterial, albedo: number) => {
    const tone = new THREE.Color(albedo);
    material.emissiveNode = vec3(tone.r, tone.g, tone.b).mul(spillAt(positionWorld, normalWorld));
    return material;
  };

  // Brushing: long along the outline (uv.x, centimetres), fine across it.
  const streaks = mx_noise_float(vec3(uv().x.mul(1.4), uv().y.mul(260), 0)).mul(0.5).add(0.5);
  const grain = mx_noise_float(vec3(uv().x.mul(90), uv().y.mul(90), 3)).mul(0.5).add(0.5);

  // The body's metal, in three zones read from where its surface looks (the piece's own z is its thickness):
  // the band's flat, brushed along its length and the darker for it; the rounds between the flat and the two faces,
  // polished, which catch the lamps as thin lines as the body turns; the flat of the back, blasted fine.
  const facing = normalLocal.z.abs();
  const flatness = smoothstep(0.8, 0.97, facing);
  const side = float(1).sub(smoothstep(0.1, 0.3, facing));
  const rounds = float(1).sub(flatness).sub(side).clamp(0, 1);
  const blast = mx_noise_float(positionLocal.mul(46)).mul(0.5).add(0.5);
  const metal = uniform(new THREE.Color(finish.metal)),
    polish = uniform(finish.polish),
    brushing = uniform(finish.brushing),
    stretch = uniform(finish.stretch),
    edge = uniform(finish.edge),
    core = uniform(finish.core),
    bodyTone = uniform(new THREE.Color(finish.body)),
    room = uniform(finish.room),
    deckTone = uniform(new THREE.Color(finish.deck)),
    backTone = uniform(new THREE.Color(finish.back));
  // The strips that are not metal (the antennas' lines, a window in the edge): boxes in the piece's own space.
  const seamCenters = uniformArray(Array.from({ length: SEAMS }, () => new THREE.Vector3(0, 0, 1e6)), "vec3");
  const seamHalves = uniformArray(Array.from({ length: SEAMS }, () => new THREE.Vector3()), "vec3");
  let seam: Node = float(0);
  for (let i = 0; i < SEAMS; i++) {
    const from: Node = (positionLocal as Node).sub(seamCenters.element(i) as Node).abs().sub(seamHalves.element(i) as Node);
    seam = max(seam, float(1).sub(smoothstep(-0.003, 0.003, max(from.x, max(from.y, from.z)))));
  }
  // What stands on the back shades what is round it: the plateau's foot on the flat of the back, the cameras on the plateau.
  const footBox = uniform(new THREE.Vector4()),
    footRadius = uniform(0),
    footOn = uniform(0);
  const roundsOn = uniformArray(Array.from({ length: ROUNDS }, () => new THREE.Vector3(0, 0, -1)), "vec3");
  const onBack = step(normalLocal.z, -0.5);
  const within = positionLocal.xy.sub(footBox.xy).abs().sub(footBox.zw.sub(footRadius));
  const fromFoot = length(max(within, 0)).add(min(max(within.x, within.y), 0)).sub(footRadius);
  let shade: Node = footOn.mul(step(0, fromFoot)).mul(exp(max(fromFoot, 0).div(-0.2))).mul(0.5);
  for (let i = 0; i < ROUNDS; i++) {
    const round: Node = roundsOn.element(i);
    const away = length(positionLocal.xy.sub(round.xy)).sub(round.z);
    shade = max(shade, step(0, round.z).mul(step(0, away)).mul(exp(max(away, 0).div(-0.09))).mul(0.6));
  }
  const occlusion = float(1).sub(shade.mul(onBack));
  // A strip is the band's: where the surface turns to the flat of the back it stops.
  seam = seam.mul(float(1).sub(flatness));

  const frame = mapped(new THREE.MeshPhysicalNodeMaterial({ color: 0xffffff, metalness: 1, roughness: 0.3 }));
  const tone = mix(metal.mul(mix(float(1), core, side)).mul(rounds.mul(0.1).add(1)), bodyTone, flatness);
  // The strips are a pale resin a little of the body's own colour.
  frame.colorNode = mix(tone, mix(tone, vec3(0.8, 0.8, 0.81), 0.3), seam).mul(occlusion.mul(0.5).add(0.5));
  frame.metalnessNode = float(1).sub(seam.mul(0.9));
  // A polished body stays polished on its flats; a brushed one is blasted fine there.
  frame.roughnessNode = mix(
    side
      .mul(polish.add(streaks.mul(brushing)))
      .add(rounds.mul(edge))
      .add(flatness.mul(polish.mul(1.5).add(0.04).add(blast.mul(brushing.mul(0.55))))),
    float(0.5),
    seam,
  );
  frame.aoNode = occlusion;
  // Brushed along the band. The stretch is given along the outline: three bends what the room gives back towards
  // the eye when it is given across it (the flat then shows only the dark behind the person).
  frame.anisotropyNode = vec2(side.mul(stretch), 0);
  frame.clearcoat = 0.1;
  frame.clearcoatRoughness = 0.3;

  const frontGlass = mapped(new THREE.MeshPhysicalNodeMaterial({ color: 0x040405, metalness: 0, roughness: 0.05 }));
  frontGlass.clearcoat = 1;
  frontGlass.clearcoatRoughness = 0.02;
  frontGlass.ior = 1.52;

  // Satin glass: soft from afar, a fine sparkle near.
  const backGlass = mapped(new THREE.MeshPhysicalNodeMaterial({ color: 0xffffff, metalness: 0, roughness: 0.3 }));
  backGlass.colorNode = backTone;
  backGlass.colorNode = backTone.mul(occlusion.mul(0.6).add(0.4));
  // Etched glass gives back a veil of the room; a light room would lift it towards grey: «room» holds it back.
  backGlass.specularIntensityNode = room;
  // Matte: etched glass, soft where the plateau beside it is polished.
  backGlass.roughnessNode = float(0.5).add(grain.mul(0.08));
  backGlass.clearcoat = 0.18;
  backGlass.clearcoatRoughness = 0.4;
  backGlass.aoNode = occlusion;
  backGlass.sheenNode = room.mul(0.3);
  backGlass.sheenRoughness = 0.45;
  backGlass.sheenColor = new THREE.Color(0xffffff);

  // The Duo's camera bar: black glass.
  const plateau = mapped(new THREE.MeshPhysicalNodeMaterial({ color: 0x0c0c0e, metalness: 0, roughness: 0.14 }));
  plateau.clearcoat = 1;
  plateau.clearcoatRoughness = 0.06;
  plateau.aoNode = occlusion;
  // The telephones' plateau: the body's own tone, polished where the back beside it is blasted.
  const podium = mapped(new THREE.MeshPhysicalNodeMaterial({ color: 0xffffff, metalness: 1, roughness: 0.2 }));
  podium.colorNode = bodyTone.mul(1.08).mul(occlusion.mul(0.6).add(0.4));
  podium.roughnessNode = float(0.16).add(blast.mul(0.04));
  podium.clearcoat = 0.5;
  podium.clearcoatRoughness = 0.08;
  podium.aoNode = occlusion;

  const lensRing = mapped(new THREE.MeshPhysicalNodeMaterial({ color: 0xffffff, metalness: 1, roughness: 0.16 }));
  lensRing.colorNode = metal.mul(1.12);
  lensRing.anisotropy = 0.55;
  lensRing.clearcoat = 0.3;
  lensRing.clearcoatRoughness = 0.1;

  const lensBaffle = mapped(new THREE.MeshPhysicalNodeMaterial({ color: 0x101013, metalness: 0.9, roughness: 0.26 }));

  // The element's coating: a thin film, violet and green as it turns.
  const lensElement = mapped(new THREE.MeshPhysicalNodeMaterial({ color: 0x05060a, metalness: 0, roughness: 0.04 }));
  lensElement.clearcoat = 1;
  lensElement.clearcoatRoughness = 0.02;
  lensElement.iridescence = 1;
  lensElement.iridescenceIOR = 1.7;
  lensElement.iridescenceThicknessRange = [320, 620];
  lensElement.specularIntensity = 1;

  // The cover glass over a lens: nothing of its own, only what it reflects, laid over what is under it.
  // Coated: it gives back a third of what bare glass does, so what is under it keeps its depth.
  const lensGlass = new THREE.MeshPhysicalNodeMaterial({ color: 0x000000, metalness: 0, roughness: 0.03 });
  lensGlass.specularIntensity = 0.32;
  lensGlass.transparent = true;
  lensGlass.depthWrite = false;
  lensGlass.blending = THREE.AdditiveBlending;
  lensGlass.outputNode = vec4(rolled(output.rgb), 1);
  made.push(lensGlass);

  const sensorGlass = mapped(new THREE.MeshPhysicalNodeMaterial({ color: 0x06070b, metalness: 0, roughness: 0.04 }));
  sensorGlass.clearcoat = 1;
  sensorGlass.clearcoatRoughness = 0.03;

  // The flash under its lens: rings from the middle out.
  const flash = mapped(new THREE.MeshPhysicalNodeMaterial({ color: 0xd9d4c4, metalness: 0, roughness: 0.3 }));
  flash.emissive = new THREE.Color(0x6a6450);
  flash.clearcoat = 1;
  flash.clearcoatRoughness = 0.08;

  const hole = new THREE.MeshBasicNodeMaterial({ color: 0x020202 });
  made.push(hole);

  const island = mapped(new THREE.MeshPhysicalNodeMaterial({ color: 0x000000, metalness: 0, roughness: 0.06 }));
  island.specularIntensity = 0.16;

  const screenOff = mapped(new THREE.MeshPhysicalNodeMaterial({ color: 0x020203, metalness: 0, roughness: 0.06 }));
  screenOff.clearcoat = 1;
  screenOff.clearcoatRoughness = 0.02;

  const keycap = lit(mapped(new THREE.MeshPhysicalNodeMaterial({ color: 0x17181a, metalness: 0, roughness: 0.62 })), 0x55575c);
  // The legends: a picture drawn by the stage, read by where a key's top is in the keyboard's own space.
  const blank = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1);
  blank.needsUpdate = true;
  const legendPicture = texture(blank);
  const legendBox = uniform(new THREE.Vector4(0, 0, 1, 1));
  const legendAt = vec2(positionLocal.x.sub(legendBox.x).div(legendBox.z), positionLocal.z.sub(legendBox.y).div(legendBox.w));
  const written = legendPicture.sample(legendAt).a.mul(smoothstep(0.5, 0.9, normalLocal.y));
  keycap.colorNode = mix(vec3(0.0075, 0.008, 0.0093), vec3(0.62, 0.63, 0.65), written);
  const deck = lit(mapped(new THREE.MeshPhysicalNodeMaterial({ color: 0xffffff, metalness: 1, roughness: 0.42 })), 0x8d8f93);
  deck.colorNode = deckTone;
  deck.roughnessNode = float(0.36).add(blast.mul(0.1));
  const trackpad = lit(mapped(new THREE.MeshPhysicalNodeMaterial({ color: 0xffffff, metalness: 0.35, roughness: 0.3 })), 0x8d8f93);
  trackpad.colorNode = deckTone.mul(0.9);
  trackpad.clearcoat = 0.4;
  trackpad.clearcoatRoughness = 0.35;
  const cover = mapped(new THREE.MeshPhysicalNodeMaterial({ color: finish.cover, metalness: 0, roughness: 0.82 }));
  cover.sheen = 0.5;
  cover.sheenRoughness = 0.6;
  cover.sheenColor = new THREE.Color(0x9aa0aa);
  // The folding telephone's band at its hinge is the band's own metal: the same material, so the antennas' lines cross it too.
  const hinge = frame;

  // The lit screen shows faintly in the glass round it.
  frontGlass.emissiveNode = mean.mul(spillPower).mul(0.012);
  // Cadrega's mark where the reference has its logo: polished metal of the body's own tone, as their logo is under the glass;
  // on a pale glass back, the glass's own tone, etched, under a gloss.
  const mark = mapped(new THREE.MeshPhysicalNodeMaterial({ color: 0xffffff, metalness: 1, roughness: 0.14 }));
  mark.colorNode = mix(bodyTone, metal, 0.18).mul(1.35);
  mark.clearcoat = 0.4;
  mark.clearcoatRoughness = 0.05;
  const markSoft = mapped(new THREE.MeshPhysicalNodeMaterial({ color: 0xffffff, metalness: 0, roughness: 0.92 }));
  // Polished where the glass round it is etched, a shade darker: it reads by its gloss as the light moves.
  markSoft.colorNode = backTone.mul(0.86);
  markSoft.roughnessNode = float(0.22);
  markSoft.clearcoat = 1;
  markSoft.clearcoatRoughness = 0.02;
  for (const material of [frame, lensRing, hinge, podium, mark]) material.envMapIntensity = finish.gain;
  const byKey = new Map<MaterialKey, THREE.Material>([
    ["frame", frame],
    ["frontGlass", frontGlass],
    ["backGlass", backGlass],
    ["plateau", plateau],
    ["podium", podium],
    ["mark", mark],
    ["markSoft", markSoft],
    ["lensRing", lensRing],
    ["lensBaffle", lensBaffle],
    ["lensElement", lensElement],
    ["lensGlass", lensGlass],
    ["sensorGlass", sensorGlass],
    ["flash", flash],
    ["hole", hole],
    ["island", island],
    ["screenOff", screenOff],
    ["keycap", keycap],
    ["deck", deck],
    ["trackpad", trackpad],
    ["cover", cover],
    ["hinge", hinge],
  ]);

  const screens = new Map<DisplayId, { material: THREE.Material; uniforms: ScreenUniforms }>();
  const screen = (display: DisplayId) => {
    const known = screens.get(display);
    if (known) return known;
    const frameMatrix = uniform(new THREE.Matrix3());
    const isLit = uniform(0);
    // The glass over the picture: black of its own, with the faint reflection a coated screen keeps.
    const material = new THREE.MeshPhysicalNodeMaterial({ color: 0x000000, metalness: 0, roughness: 0.06 });
    // Lit, its coating keeps half of what glass reflects; dark, it is plain glass over a panel that is not quite black.
    material.specularIntensityNode = mix(float(1), float(0.12), isLit);
    // The glass over it: almost nothing face on, more as it is seen along its surface, where the lamps cross it. Lit, its
    // coating gives back a sixth of what bare glass does: the lamp shows as a veil over the picture, which stays readable.
    material.clearcoatNode = mix(float(1), float(0.16), isLit);
    material.clearcoatRoughness = 0.03;
    material.colorNode = mix(vec3(0.003, 0.0035, 0.006), vec3(0, 0, 0), isLit);
    const at = frameMatrix.mul(vec3(uv(), 1)).xy;
    const inside = step(0, at.x).mul(step(at.x, 1)).mul(step(0, at.y)).mul(step(at.y, 1));
    const picture = texture(screenTexture, at).rgb.mul(inside).mul(isLit);
    // The picture is added after the roll-off: its colours are the simulator's own.
    material.outputNode = vec4(rolled(output.rgb).add(picture), 1);
    made.push(material);
    const entry = { material, uniforms: { frame: frameMatrix, lit: isLit } };
    screens.set(display, entry);
    return entry;
  };

  return {
    byKey,
    screen,
    spill: { center: spillCenter, normal: spillNormal, area: spillArea, power: spillPower, at: spillAt },
    exposure,
    setLegends(picture, x0, z0, width, depth) {
      legendPicture.value = picture ?? blank;
      legendBox.value.set(x0, z0, width || 1, depth || 1);
    },
    setEnvironment(texture) {
      for (const material of [frame, lensRing, hinge, podium, mark]) material.envMap = texture;
    },
    setSeams(seams) {
      for (let i = 0; i < SEAMS; i++) {
        const seam = seams[i];
        (seamCenters.array[i] as THREE.Vector3).set(seam?.center[0] ?? 0, seam?.center[1] ?? 0, seam ? seam.center[2] : 1e6);
        (seamHalves.array[i] as THREE.Vector3).set(seam?.half[0] ?? 0, seam?.half[1] ?? 0, seam?.half[2] ?? 0);
      }
    },
    setOccluders(occluders) {
      const foot = occluders?.foot;
      footOn.value = foot ? 1 : 0;
      if (foot) {
        footBox.value.set(foot.center[0], foot.center[1], foot.half[0], foot.half[1]);
        footRadius.value = foot.radius;
      }
      for (let i = 0; i < ROUNDS; i++) {
        const round = occluders?.rounds[i];
        (roundsOn.array[i] as THREE.Vector3).set(round?.center[0] ?? 0, round?.center[1] ?? 0, round ? round.radius : -1);
      }
    },
    setFinish(next) {
      for (const material of [frame, lensRing, hinge, podium, mark]) material.envMapIntensity = next.gain;
      room.value = next.room;
      metal.value.set(next.metal);
      polish.value = next.polish;
      brushing.value = next.brushing;
      stretch.value = next.stretch;
      edge.value = next.edge;
      core.value = next.core;
      bodyTone.value.set(next.body);
      deckTone.value.set(next.deck);
      backTone.value.set(next.back);
      (cover as THREE.MeshPhysicalNodeMaterial).color.set(next.cover);
    },
    dispose() {
      for (const material of made) material.dispose();
      blank.dispose();
      screens.clear();
    },
  };
}
