// One card of the Wallet: a thin slab seen through a real camera. The face is drawn by canvas (cardFace.ts);
// everything that makes it look like an object is here: edge, light, refraction.

struct Card {
  viewProjection: mat4x4f,
  model: mat4x4f,
  eye: vec3f,
  time: f32,
  light: vec3f,
  opacity: f32,
  tint: vec3f,
  finish: f32, // 0 solid, 1 glass, 2 metal, 3 the slab's far side
  half: vec2f,
  radius: f32,
  seed: f32,
  viewport: vec2f,
  dim: f32,
  shadow: f32,
};

@group(0) @binding(0) var<uniform> card: Card;
@group(0) @binding(1) var face: texture_2d<f32>;
@group(0) @binding(2) var back: texture_2d<f32>;
@group(0) @binding(3) var behind: texture_2d<f32>;
@group(0) @binding(4) var samp: sampler;

struct Out {
  @builtin(position) clip: vec4f,
  @location(0) local: vec2f,
  @location(1) world: vec3f,
};

const MARGIN = 64.0; // room around the slab for its shadow and a clean edge

@vertex fn vs_main(@builtin(vertex_index) index: u32) -> Out {
  var corners = array<vec2f, 6>(vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(-1.0, 1.0), vec2f(-1.0, 1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0));
  let local = corners[index] * (card.half + vec2f(MARGIN));
  let world = card.model * vec4f(local, 0.0, 1.0);
  var out: Out;
  out.clip = card.viewProjection * world;
  out.local = local;
  out.world = world.xyz;
  return out;
}

fn rounded(p: vec2f, size: vec2f, r: f32) -> f32 {
  let q = abs(p) - size + vec2f(r);
  return length(max(q, vec2f(0.0))) + min(max(q.x, q.y), 0.0) - r;
}
fn hash(p: vec2f) -> vec2f {
  let q = vec2f(dot(p, vec2f(127.1, 311.7)), dot(p, vec2f(269.5, 183.3)));
  return fract(sin(q) * 43758.5453);
}
fn grain(p: vec2f) -> f32 {
  return fract(52.9829189 * fract(dot(p, vec2f(0.06711056, 0.00583715))));
}
/** A soft photo studio: what a surface mirrors. A window high on one side, a strip on the other. */
fn studio(d: vec3f) -> f32 {
  let ceiling = smoothstep(-0.2, 0.9, d.y) * 0.34;
  let window = smoothstep(0.62, 0.97, dot(d, normalize(vec3f(0.55, 0.62, 0.56))));
  let strip = smoothstep(0.82, 0.99, dot(d, normalize(vec3f(-0.8, -0.1, 0.59))));
  return 0.03 + ceiling + window * 1.1 + strip * 0.45;
}
/** Soft value noise. */
fn wobble(p: vec2f) -> f32 {
  let cell = floor(p);
  let part = fract(p);
  let u = part * part * (3.0 - 2.0 * part);
  let a = hash(cell).x;
  let b = hash(cell + vec2f(1.0, 0.0)).x;
  let c = hash(cell + vec2f(0.0, 1.0)).x;
  let d = hash(cell + vec2f(1.0, 1.0)).x;
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}
/** Foil pressed into long soft folds: a height, with each card's own pattern. */
fn folds(uv: vec2f, seed: f32) -> f32 {
  let q = uv * vec2f(3.4, 2.2) + vec2f(seed * 23.0, seed * 41.0);
  let warp = vec2f(wobble(q * 0.9 + 3.1), wobble(q * 0.9 + 7.7));
  let ridge = 1.0 - abs(2.0 * wobble(q + warp * 1.7) - 1.0);
  let fine = 1.0 - abs(2.0 * wobble(q * 2.3 + warp * 2.4) - 1.0);
  return ridge * ridge * 0.72 + fine * 0.14;
}
fn foilTilt(uv: vec2f, seed: f32) -> vec2f {
  let e = 0.006;
  let h = folds(uv, seed);
  return vec2f(h - folds(uv + vec2f(e, 0.0), seed), h - folds(uv + vec2f(0.0, e), seed)) / e * 0.075;
}
/** What is behind, frosted, with the colours parting a little as light does through an edge. */
fn through(uv: vec2f, bend: vec2f, spread: f32) -> vec4f {
  var total = vec4f(0.0);
  for (var i = 0; i < 12; i += 1) {
    let a = f32(i) * 2.399963;
    let r = sqrt((f32(i) + 0.5) / 12.0) * spread;
    let offset = vec2f(cos(a), sin(a)) * r;
    let red = textureSampleLevel(behind, samp, uv + bend * 1.06 + offset, 0.0);
    let middle = textureSampleLevel(behind, samp, uv + bend + offset, 0.0);
    let blue = textureSampleLevel(behind, samp, uv + bend * 0.94 + offset, 0.0);
    total += vec4f(red.r, middle.g, blue.b, middle.a);
  }
  return total / 12.0;
}

struct Front { @builtin(front_facing) facing: bool };

@fragment fn fs_main(in: Out, front: Front) -> @location(0) vec4f {
  let d = rounded(in.local, card.half, card.radius);
  let pixel = max(fwidth(d), 0.0001);
  // Taken before anything can return: what is printed needs them, and only a whole quad has them.
  let printUv = in.local / card.half * vec2f(0.5, -0.5) + vec2f(0.5);
  let printDx = dpdx(printUv);
  let printDy = dpdy(printUv);
  let inside = smoothstep(pixel, -pixel, d);

  // The shadow falls below and behind; it leaves with the card as it turns away.
  let drop = rounded(in.local + vec2f(0.0, 16.0), card.half - vec2f(10.0), card.radius);
  let shade = exp(-pow(max(drop, 0.0) / 26.0, 2.0)) * 0.42 * card.shadow * (1.0 - inside);
  if (card.finish > 2.5) {
    // The far side of the slab: only its lit edge shows, past the near side.
    let lit = 0.22 + 0.5 * smoothstep(-card.half.y, card.half.y, in.local.y);
    let edge = mix(card.tint * 0.5, vec3f(lit), 0.55);
    let a = inside * card.opacity;
    return vec4f(edge * a, a);
  }
  if (inside <= 0.001 && shade <= 0.001) {
    return vec4f(0.0, 0.0, 0.0, shade * card.opacity);
  }

  let uv = in.local / card.half;
  // A bevel: the surface is flat, then rolls away over the last few pixels.
  let e = 0.75;
  let slope = vec2f(rounded(in.local + vec2f(e, 0.0), card.half, card.radius) - rounded(in.local - vec2f(e, 0.0), card.half, card.radius), rounded(in.local + vec2f(0.0, e), card.half, card.radius) - rounded(in.local - vec2f(0.0, e), card.half, card.radius)) / (2.0 * e);
  let bevel = pow(clamp(1.0 + d / 5.0, 0.0, 1.0), 2.0);
  var localNormal = vec3f(slope * bevel * 0.9, 1.0);

  let tilted = card.finish > 1.5;
  if (tilted) {
    // On the back the foil gives way to a plain surface, where the small print has to be read.
    if (front.facing) {
      localNormal = vec3f(localNormal.xy + foilTilt(uv * 0.5 + 0.5, card.seed), 1.0);
    }
  }
  let world = card.model * vec4f(normalize(localNormal), 0.0);
  var N = normalize(world.xyz);
  let V = normalize(card.eye - in.world);
  if (!front.facing) {
    N = -N;
  }
  let L = normalize(card.light - in.world);
  let H = normalize(L + V);
  let facing = max(dot(N, V), 0.0);
  let fresnel = pow(1.0 - facing, 4.0);
  let mirrored = studio(reflect(-V, N));
  let spec = pow(max(dot(N, H), 0.0), 90.0);
  let diffuse = max(dot(N, L), 0.0);

  var color: vec3f;
  var alpha = 1.0;
  if (card.finish < 0.5) {
    // Lacquer: its colour, lit from above, with a broad soft reflection that moves as it turns.
    let height = 0.5 + 0.5 * uv.y;
    color = card.tint * (0.74 + 0.3 * diffuse + 0.12 * height);
    color += vec3f(1.0) * mirrored * 0.085 + card.tint * mirrored * 0.2;
  } else if (card.finish < 1.5) {
    // Glass: what is behind it, bent by the thickness at its edge.
    let screen = in.clip.xy / card.viewport;
    let bend = N.xy * vec2f(1.0, -1.0) * (0.012 + bevel * 0.05);
    let seen = through(screen, bend, 0.022);
    color = seen.rgb + vec3f(0.055 + 0.05 * (0.5 + 0.5 * uv.y)) + card.tint * 0.03;
    color += vec3f(1.0) * mirrored * 0.07;
    alpha = max(seen.a, 0.62);
    // The bright lip a slab of glass has, strongest where it faces the light.
    let lip = smoothstep(-2.6, -1.2, d) * (1.0 - smoothstep(-1.2, 0.0, d) * 0.2);
    color += vec3f(0.5 + 0.5 * max(dot(normalize(vec2f(0.4, 1.0)), normalize(in.local + vec2f(0.001))), 0.0)) * lip * 0.55;
  } else {
    // Foil: nearly no colour of its own, only the room in its facets.
    color = mix(card.tint * 0.14 + vec3f(0.03), vec3f(0.62), clamp(pow(mirrored, 1.35) * 0.62, 0.0, 1.0));
  }
  color += vec3f(1.0) * (spec * 0.32 + fresnel * 0.16);
  color += vec3f(1.0) * bevel * bevel * (0.1 + mirrored * 0.28);
  color += (grain(in.clip.xy) - 0.5) * 0.012;

  // What is printed on it: the side facing the camera, the right way round from either side.
  var ink: vec4f;
  if (front.facing) {
    ink = textureSampleGrad(face, samp, printUv, printDx, printDy);
  } else {
    ink = textureSampleGrad(back, samp, vec2f(1.0 - printUv.x, printUv.y), -printDx, printDy);
  }
  // A card that cannot work yet is duller, and what it says stays readable.
  let printed = ink.rgb * (0.92 + 0.12 * diffuse) * mix(card.dim, 1.0, 0.7);
  color = color * card.dim;
  color = color * (1.0 - ink.a) + printed;
  alpha = max(alpha, ink.a);

  let a = inside * alpha;
  let total = a + shade * (1.0 - a);
  return vec4f(color * a, total) * card.opacity;
}
