// The light the cards throw on what is behind them, with the fine noise that keeps a dark gradient from banding.

struct Glow {
  a: vec4f, // x, y in the canvas's 0..1, radius, strength
  aColor: vec4f,
  b: vec4f,
  bColor: vec4f,
  c: vec4f,
  cColor: vec4f,
  aspect: f32,
  pad0: f32,
  pad1: f32,
  pad2: f32,
};
@group(0) @binding(0) var<uniform> glow: Glow;

fn blob(uv: vec2f, spot: vec4f, color: vec4f) -> vec4f {
  let delta = (uv - spot.xy) * vec2f(glow.aspect, 1.0);
  let fall = exp(-dot(delta, delta) / (spot.z * spot.z)) * spot.w;
  return vec4f(color.rgb * fall, fall);
}

@fragment fn fs_main(@builtin(position) clip: vec4f, @location(0) uv: vec2f) -> @location(0) vec4f {
  var total = blob(uv, glow.a, glow.aColor) + blob(uv, glow.b, glow.bColor) + blob(uv, glow.c, glow.cColor);
  let noise = fract(52.9829189 * fract(dot(clip.xy, vec2f(0.06711056, 0.00583715)))) - 0.5;
  total += vec4f(noise / 255.0) * 2.0 * step(0.002, total.a);
  return vec4f(max(total.rgb, vec3f(0.0)), clamp(total.a, 0.0, 1.0));
}
