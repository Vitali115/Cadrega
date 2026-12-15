/*
 * Il cubo disegnato per davvero, sulla GPU: un raymarcher di distanze firmate.
 * Ogni pixel lancia un raggio dalla camera e trova il corpo; poi lo si colora
 * secondo il disegno scelto (uniforme 0.w):
 *
 * 0 visiera  il corpo morbido con una visiera chiara incassata nella faccia;
 * 1 flat     facce a tinta piena come il disegno degli elenchi, spigoli esatti,
 *            nessun lucido, il riflesso a fumetto sugli occhi;
 * 2 morbido  il corpo nel suo colore, occhi lucidi direttamente sopra;
 * 3 vetro    un guscio di vetro smerigliato con dentro un nucleo luminoso;
 * 4 blocchi  il cubo fatto di 3×3×3 cubetti smussati;
 * 5 mascotte il corpo morbido dritto su due piedini, con le guance.
 *
 * Il corpo morbido ha un materiale regolabile (uniformi 36–38): ruvidità, vernice,
 * contorno, velluto, luce che avvolge, velo di colore, pastello, luce dall'alto,
 * lucido degli occhi e un'ombra a terra.
 *
 * La penna ha il pennino a goccia (materiale 6) e lascia una riga d'inchiostro
 * in rilievo, morbida (7); «cerca» manda onde quadrate (8); «legge» volta la
 * pagina sulla faccia; «ragiona» ha un raggio di luce che gli gira attorno (9,
 * con le misure di ray.ts); «cerca» manda onde quadrate (8 e 12) che ruotano
 * appena allargandosi, con una luce che corre lungo il bordo, e a ogni onda il
 * corpo dà un colpo di luce. Tutto nel colore dell'agente, più scuro o più chiaro.
 *
 * Le pose arrivano dal motore; gli uniformi sono 72 vec4, nell'ordine di `pack.ts`.
 * Le aggiunte di Cadrega al disegno originale sono segnate «Cadrega:».
 */
export const CADREGA_WGSL = /* wgsl */ `
struct Uniforms { v: array<vec4f, 72> }
/** Cadrega: quanto si vede la luce negli occhi del disegno «flat» (era un puntino bianco pieno, 1). */
const LUCE_OCCHI = 0.07;
@group(0) @binding(0) var<uniform> U: Uniforms;

struct VOut {
  @builtin(position) pos: vec4f,
  @location(0) ndc: vec2f,
}

@vertex
fn vs(@builtin(vertex_index) i: u32) -> VOut {
  var corners = array<vec2f, 3>(vec2f(-1.0, -3.0), vec2f(-1.0, 1.0), vec2f(3.0, 1.0));
  var o: VOut;
  o.pos = vec4f(corners[i], 0.0, 1.0);
  o.ndc = corners[i];
  return o;
}

const PI = 3.14159265;
/** La luce dei toni piatti: la stessa del disegno in SVG. */
const FLAT_LIGHT = vec3f(-0.41792, 0.79603, 0.43782);

fn design() -> i32 {
  return i32(U.v[0].w + 0.5);
}

fn sdRoundBox(p: vec3f, b: vec3f, r: f32) -> f32 {
  let q = abs(p) - b + vec3f(r);
  return length(max(q, vec3f(0.0))) + min(max(q.x, max(q.y, q.z)), 0.0) - r;
}

fn sdRoundRect(p: vec2f, b: vec2f, r: f32) -> f32 {
  let q = abs(p) - b + vec2f(r);
  return length(max(q, vec2f(0.0))) + min(max(q.x, q.y), 0.0) - r;
}

/** Distanza da un triangolo nel piano (Inigo Quilez). */
fn sdTri(p: vec2f, p0: vec2f, p1: vec2f, p2: vec2f) -> f32 {
  let e0 = p1 - p0;
  let e1 = p2 - p1;
  let e2 = p0 - p2;
  let v0 = p - p0;
  let v1 = p - p1;
  let v2 = p - p2;
  let pq0 = v0 - e0 * clamp(dot(v0, e0) / dot(e0, e0), 0.0, 1.0);
  let pq1 = v1 - e1 * clamp(dot(v1, e1) / dot(e1, e1), 0.0, 1.0);
  let pq2 = v2 - e2 * clamp(dot(v2, e2) / dot(e2, e2), 0.0, 1.0);
  let sg = sign(e0.x * e2.y - e0.y * e2.x);
  let d = min(min(vec2f(dot(pq0, pq0), sg * (v0.x * e0.y - v0.y * e0.x)), vec2f(dot(pq1, pq1), sg * (v1.x * e1.y - v1.y * e1.x))), vec2f(dot(pq2, pq2), sg * (v2.x * e2.y - v2.y * e2.x)));
  return -sqrt(d.x) * sign(d.y);
}

fn sdSeg(p: vec2f, a: vec2f, b: vec2f) -> f32 {
  let pa = p - a;
  let ba = b - a;
  let h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-6), 0.0, 1.0);
  return length(pa - ba * h);
}

/** Un cono con le estremità tonde, da a (raggio r1) a b (raggio r2). */
fn sdRoundCone(p: vec3f, a: vec3f, b: vec3f, r1: f32, r2: f32) -> f32 {
  let ba = b - a;
  let l2 = dot(ba, ba);
  let rr = r1 - r2;
  let a2 = l2 - rr * rr;
  let il2 = 1.0 / l2;
  let pa = p - a;
  let y = dot(pa, ba);
  let z = y - l2;
  let xv = pa * l2 - ba * y;
  let x2 = dot(xv, xv);
  let y2 = y * y * l2;
  let z2 = z * z * l2;
  let k = sign(rr) * rr * rr * x2;
  if (sign(z) * a2 * z2 > k) { return sqrt(x2 + z2) * il2 - r2; }
  if (sign(y) * a2 * y2 < k) { return sqrt(x2 + y2) * il2 - r1; }
  return (sqrt(x2 * a2 * il2) + y * rr) * il2 - r1;
}

fn smin(a: f32, b: f32, k: f32) -> f32 {
  let h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
  return mix(b, a, h) - k * h * (1.0 - h);
}

fn smax(a: f32, b: f32, k: f32) -> f32 {
  return -smin(-a, -b, k);
}

/** Una forma piana estrusa di mezzo spessore h, con gli spigoli arrotondati di rr. */
fn extrudeRound(d2: f32, z: f32, h: f32, rr: f32) -> f32 {
  let w = vec2f(d2 + rr, abs(z) - h + rr);
  return min(max(w.x, w.y), 0.0) + length(max(w, vec2f(0.0))) - rr;
}

/** Un occhio sul piano della faccia: due segmenti con la loro larghezza, schiacciati dalla palpebra. */
fn eye2D(uv: vec2f, a: vec4f, b: vec4f, c: vec4f, x0: vec4f, x1: vec4f, extra: f32, ws: vec2f) -> f32 {
  let k = max(b.w, 0.06);
  let q = vec2f(uv.x, (uv.y - c.x) / k + c.x);
  var d = min(sdSeg(q, a.xy, a.zw), sdSeg(q, a.zw, b.xy)) - 0.5 * b.z * c.y;
  // Cadrega: i segni dei volti hanno fino a due tratti in più, ciascuno col suo spessore (0 = quello del principale)
  if (extra > 0.5) { d = min(d, sdSeg(q, x0.xy, x0.zw) - 0.5 * select(b.z, ws.x, ws.x > 0.0) * c.y); }
  if (extra > 1.5) { d = min(d, sdSeg(q, x1.xy, x1.zw) - 0.5 * select(b.z, ws.y, ws.y > 0.0) * c.y); }
  // Cadrega: fino a due rettangoli per occhio (i blocchetti dei rettangoli, la finestra)
  // c.z dice quale occhio: 0 il sinistro (rettangoli in 52–55), 1 il destro (56–59)
  let base = select(56, 52, c.z < 0.5);
  for (var i = 0; i < 2; i++) {
    let rr = U.v[base + 2 * i];
    let pp = U.v[base + 2 * i + 1];
    if (pp.z > 0.5) {
      var dr = sdRoundRect(q - rr.xy, rr.zw, min(pp.x, min(rr.z, rr.w)));
      if (pp.y > 0.0) { dr = abs(dr + pp.y) - pp.y; }
      d = min(d, dr);
    }
  }
  return d * k;
}

/** Cadrega: la distanza dai due occhi sul piano della faccia, per il riflesso. */
fn eyesAt(xy: vec2f) -> f32 {
  let el = eye2D(xy, U.v[8], U.v[9], U.v[10], U.v[44], U.v[45], U.v[48].x, U.v[71].xy);
  let er = eye2D(xy, U.v[11], U.v[12], U.v[13], U.v[46], U.v[47], U.v[48].y, U.v[71].zw);
  return min(el, er);
}

/** 3×3×3 cubetti smussati con un filo di stacco tra l'uno e l'altro. */
fn sdVoxels(p: vec3f, hb: vec3f) -> f32 {
  let cell = hb * (2.0 / 3.0);
  let q = p - clamp(round(p / cell), vec3f(-1.0), vec3f(1.0)) * cell;
  return sdRoundBox(q, cell * 0.5 - vec3f(0.028), 0.1);
}

/** Dal mondo al corpo: via schiacciamento, salto e grandezza, poi la rotazione inversa. */
fn toBody(q: vec3f) -> vec3f {
  let xf = U.v[6];
  let k = U.v[7].x;
  let w = vec3f((q.x - xf.z) / xf.x, (q.y - xf.w) / xf.y, q.z / k);
  return vec3f(dot(U.v[2].xyz, w), dot(U.v[3].xyz, w), dot(U.v[4].xyz, w));
}

fn bodyScale() -> f32 {
  let xf = U.v[6];
  return min(min(abs(xf.x), abs(xf.y)), U.v[7].x);
}

/** Distanza e materiale nel corpo: 0 corpo, 1 visiera, 2 occhi, 4 vetro. */
fn mapBody(p: vec3f) -> vec2f {
  let shape = U.v[5];
  let hb = shape.xyz;
  let r = shape.w;
  let ds = design();
  var d = 0.0;
  var m = 0.0;
  let fz = hb.z;
  var faceZ = fz;
  if (ds == 4) {
    d = sdVoxels(p, hb) * 0.9;
    faceZ = fz - 0.03;
  } else {
    d = sdRoundBox(p, hb, r);
  }
  if (ds == 3) { m = 4.0; }
  if (ds == 0) {
    let vh = vec2f(hb.x - 0.36, hb.y - 0.38);
    let vr = min(0.3, min(vh.x, vh.y));
    let gap = 0.04;
    let depth = 0.075;
    let pocket = max(sdRoundRect(p.xy, vh + vec2f(gap), vr + gap), fz - depth - p.z);
    d = smax(d, -pocket, 0.035);
    let n = p.xy / vh;
    let dome = fz - 0.014 - 0.03 * dot(n, n);
    // il pannello sta nella tasca: sopra la cupola, sotto finisce dentro il corpo
    let panel = smax(sdRoundRect(p.xy, vh - vec2f(0.03), vr - 0.03) - 0.03, p.z - dome, 0.035);
    let visor = max(panel, fz - 0.35 - p.z);
    if (visor < d) { m = 1.0; }
    d = min(d, visor);
    faceZ = fz - 0.016;
  }
  let el = eye2D(p.xy, U.v[8], U.v[9], U.v[10], U.v[44], U.v[45], U.v[48].x, U.v[71].xy);
  let er = eye2D(p.xy, U.v[11], U.v[12], U.v[13], U.v[46], U.v[47], U.v[48].y, U.v[71].zw);
  // gli occhi schiacciati dalla palpebra hanno una distanza prudente: la si tiene vicina al corpo, se no l'alone ne disegna la scia
  // quando gli occhi spariscono (girandosi, ribaltandosi) sparisce anche il loro rilievo
  let size = max(U.v[10].y, U.v[13].y);
  var e = 1e5;
  if (size > 0.02) {
    e = max(extrudeRound(min(el, er), p.z - faceZ, 0.045 * size, 0.04 * size), sdRoundBox(p, hb + vec3f(0.06), r + 0.06));
  }
  if (e < d + 0.003) { m = 2.0; }
  d = smin(d, e, 0.014);
  // il pennino a goccia sotto la penna, che cresce mentre il corpo si stringe
  let nib = U.v[39].x;
  if (nib > 0.01) {
    let nd = sdRoundCone(p, vec3f(0.0, -hb.y + 0.06, 0.0), vec3f(0.0, -hb.y - 0.3 * nib, 0.0), 0.17 * nib, 0.035 * nib);
    if (nd < d) { m = 6.0; }
    d = smin(d, nd, 0.03);
  }
  return vec2f(d, m);
}

/** Il nucleo luminoso dentro il vetro: metà del corpo, con un battito lento. */
fn mapCore(q: vec3f) -> f32 {
  let shape = U.v[5];
  let beat = 0.5 + 0.018 * sin(U.v[0].z * 2.4);
  return sdRoundBox(toBody(q), shape.xyz * beat, shape.w * 0.85) * bodyScale();
}

/**
 * La scena nel mondo: il corpo, i blocchi (i puntini di «scrive», i tasselli:
 * materiale 3) e per la mascotte i piedini (materiale 5).
 */
fn mapScene(q: vec3f) -> vec2f {
  var res = vec2f(1e5, 0.0);
  let k = U.v[7].x;
  if (k > 0.01) {
    let b = mapBody(toBody(q));
    res = vec2f(b.x * bodyScale(), b.y);
    if (design() == 5) {
      for (var side = -1; side <= 1; side += 2) {
        let c = vec3f(U.v[7].w + f32(side) * 0.46 * k, U.v[7].z - 0.03 * k, 0.28 * k);
        let fd = sdRoundBox(q - c, vec3f(0.21, 0.12, 0.27) * k, 0.11 * k);
        if (fd < res.x) { res = vec2f(fd, 5.0); }
      }
    }
  }
  // la riga d'inchiostro: un tubetto morbido che ondeggia come una scrittura
  let ink = U.v[39];
  if (ink.y > 0.01 && ink.w > ink.z) {
    let line = U.v[40];
    let x = clamp(q.x, ink.z, ink.w);
    // una curva lenta, come una scrittura corsiva; l'attacco del tratto si assottiglia come un pennello
    let wave = 0.045 * sin(x * 5.5 + 0.6) + 0.016 * sin(x * 11.0);
    let taper = smoothstep(0.0, 0.18, x - ink.z);
    let td = (length(vec3f(q.x - x, q.y - (line.x + wave), q.z - line.z)) - line.y * 0.85 * ink.y * mix(0.35, 1.0, taper)) * 0.85;
    if (td < res.x) { res = vec2f(td, 7.0); }
  }
  // le onde quadrate di «cerca», sul piano della faccia, centrate sul cubo: ruotano appena
  // allargandosi, una luce corre lungo il bordo e lì il bordo s'ingrossa; svanendo si assottigliano
  let rings = U.v[41];
  if (rings.y > 0.01 || rings.w > 0.01) {
    let pr = ringLocal(q);
    for (var j = 0; j < 2; j++) {
      let a = select(rings.w, rings.y, j == 0);
      if (a < 0.01) { continue; }
      let s = select(rings.z, rings.x, j == 0);
      let fx = select(U.v[49].zw, U.v[49].xy, j == 0);
      let xy = rot2(pr.xy, -fx.x);
      let edge = abs(sdRoundRect(xy, U.v[5].xy * s, U.v[5].w * s));
      let rd = length(vec2f(edge, pr.z)) - 0.035 * a * (1.0 + 0.9 * ringLight(xy, fx.y));
      if (rd < res.x) { res = vec2f(rd, select(12.0, 8.0, j == 0)); }
    }
  }
  // il raggio di «ragiona»: un tubetto di luce su un'orbita inclinata, spesso alla testa, sottile in coda
  let ray = U.v[43];
  if (ray.y > 0.01) {
    let yd = raySdf(q, ray);
    if (yd < res.x) { res = vec2f(yd, 9.0); }
  }
  let info = U.v[19];
  let count = i32(info.x);
  for (var i = 0; i < count; i++) {
    let a = U.v[20 + 2 * i];
    let c = U.v[21 + 2 * i];
    let size = a.z * c.z;
    if (size < 0.002) { continue; }
    var w = q - vec3f(a.x, a.y, 0.0);
    let cs = cos(-a.w);
    let sn = sin(-a.w);
    w = vec3f(cs * w.x - sn * w.y, sn * w.x + cs * w.y, w.z);
    w = vec3f(w.x / (size * c.x), w.y / (size * c.y), w.z / size);
    let pu = vec3f(dot(U.v[16].xyz, w), dot(U.v[17].xyz, w), dot(U.v[18].xyz, w));
    let d = sdRoundBox(pu, vec3f(1.0), info.y) * size * min(c.x, c.y);
    if (d < res.x) { res = vec2f(d, 3.0); }
  }
  return res;
}

/** Il piano delle onde: quello della faccia, ruotato col corpo, passante per il suo centro. */
fn ringLocal(q: vec3f) -> vec3f {
  let w = q - vec3f(U.v[6].z, U.v[6].w, 0.0);
  return vec3f(dot(U.v[2].xyz, w), dot(U.v[3].xyz, w), dot(U.v[4].xyz, w));
}

fn rot2(p: vec2f, a: f32) -> vec2f {
  let c = cos(a);
  let s = sin(a);
  return vec2f(c * p.x - s * p.y, s * p.x + c * p.y);
}

/** La luce che corre lungo l'onda: piena alla testa, una scia dietro, quasi niente davanti. */
fn ringLight(xy: vec2f, head: f32) -> f32 {
  let b = head - atan2(xy.y, xy.x);
  let back = b - 6.2831853 * floor(b / 6.2831853);
  return max(exp(-back * 1.8), exp(-(6.2831853 - back) * 14.0));
}

/** L'orbita del raggio, come in ray.ts: raggio, inclinazione, rotazione nel piano, coda; e lo spessore alla testa. */
const RAY_ORBIT = vec4f(1.5, -0.95, 0.35, 2.9);
const RAY_THICK = 0.09;

/** Dal mondo al piano dell'orbita del raggio, centrato sul corpo. */
fn rayLocal(q: vec3f) -> vec3f {
  let w = q - vec3f(U.v[6].z, U.v[6].w, 0.0);
  let ct = cos(RAY_ORBIT.y);
  let st = sin(RAY_ORBIT.y);
  let t = vec3f(w.x, ct * w.y + st * w.z, -st * w.y + ct * w.z);
  let cr = cos(RAY_ORBIT.z);
  let sr = sin(RAY_ORBIT.z);
  return vec3f(cr * t.x + sr * t.y, -sr * t.x + cr * t.y, t.z);
}

/** Quanto un punto dell'orbita sta indietro rispetto alla testa, in radianti da 0 a 2π. */
fn rayBack(o: vec3f, headAngle: f32) -> f32 {
  let b = headAngle - atan2(o.y, o.x);
  return b - 6.2831853 * floor(b / 6.2831853);
}

/** Quanto della coda resta a quel punto del raggio: 1 alla testa, 0 dove finisce. */
fn rayTail(q: vec3f, ray: vec4f) -> f32 {
  return clamp(1.0 - rayBack(rayLocal(q), ray.x) / RAY_ORBIT.w, 0.0, 1.0);
}

fn raySdf(q: vec3f, ray: vec4f) -> f32 {
  let o = rayLocal(q);
  let tail = clamp(1.0 - rayBack(o, ray.x) / RAY_ORBIT.w, 0.0, 1.0);
  let d = length(vec2f(length(o.xy) - RAY_ORBIT.x, o.z)) - RAY_THICK * pow(tail, 0.8) * ray.y;
  let head = vec3f(RAY_ORBIT.x * cos(ray.x), RAY_ORBIT.x * sin(ray.x), 0.0);
  return min(select(1e5, d, tail > 0.0), length(o - head) - RAY_THICK * ray.y);
}

fn normalAt(p: vec3f) -> vec3f {
  let e = vec2f(1.0, -1.0) * 0.0006;
  return normalize(
    e.xyy * mapScene(p + e.xyy).x +
    e.yyx * mapScene(p + e.yyx).x +
    e.yxy * mapScene(p + e.yxy).x +
    e.xxx * mapScene(p + e.xxx).x);
}

fn coreNormal(p: vec3f) -> vec3f {
  let e = vec2f(1.0, -1.0) * 0.001;
  return normalize(
    e.xyy * mapCore(p + e.xyy) +
    e.yyx * mapCore(p + e.yyx) +
    e.yxy * mapCore(p + e.yxy) +
    e.xxx * mapCore(p + e.xxx));
}

fn softShadow(ro: vec3f, rd: vec3f) -> f32 {
  var res = 1.0;
  var t = 0.03;
  for (var i = 0; i < 40; i++) {
    let h = mapScene(ro + rd * t).x;
    res = min(res, 9.0 * h / t);
    t += clamp(h, 0.012, 0.25);
    if (res < 0.002 || t > 5.0) { break; }
  }
  return clamp(res, 0.0, 1.0);
}

fn occlusion(p: vec3f, n: vec3f) -> f32 {
  var occ = 0.0;
  var sca = 1.0;
  for (var i = 0; i < 5; i++) {
    let h = 0.012 + 0.07 * f32(i);
    let d = mapScene(p + n * h).x;
    occ += (h - d) * sca;
    sca *= 0.85;
  }
  return clamp(1.0 - 2.2 * occ, 0.0, 1.0);
}

fn ggx(n: vec3f, v: vec3f, l: vec3f, rough: f32, f0: f32) -> f32 {
  let h = normalize(l + v);
  let ndh = max(dot(n, h), 0.0);
  let ndl = max(dot(n, l), 0.0);
  let ndv = max(dot(n, v), 1e-3);
  let a = rough * rough;
  let a2 = a * a;
  let dd = ndh * ndh * (a2 - 1.0) + 1.0;
  let dist = a2 / (PI * dd * dd);
  let kk = a * 0.5;
  let vis = 1.0 / ((ndl * (1.0 - kk) + kk) * (ndv * (1.0 - kk) + kk));
  let f = f0 + (1.0 - f0) * pow(1.0 - max(dot(h, v), 0.0), 5.0);
  return dist * vis * f * ndl * 0.25;
}

/** Lo studio che si riflette sulle parti lucide: cielo, terra, un grande softbox e uno piccolo di lato. */
fn studio(r: vec3f, sky: vec3f, ground: vec3f) -> vec3f {
  var env = mix(ground * 0.5, sky, smoothstep(-0.35, 0.75, r.y));
  let box = normalize(vec3f(-0.45, 0.62, 0.64));
  env += vec3f(5.0) * smoothstep(0.93, 0.975, dot(r, box));
  let side = normalize(vec3f(0.75, 0.25, 0.6));
  env += vec3f(1.4) * smoothstep(0.96, 0.99, dot(r, side));
  return env;
}

/**
 * La curva lavora sulla luminanza e lascia stare la tinta: il colore
 * dell'agente resta saturo, solo i riflessi forti sbiancano.
 */
fn tone(x: vec3f) -> vec3f {
  let l = max(dot(x, vec3f(0.2126, 0.7152, 0.0722)), 1e-5);
  let lm = 1.0 - exp(-l * 1.35);
  let c = x * (lm / l);
  return clamp(mix(c, vec3f(lm), smoothstep(0.75, 2.4, l)), vec3f(0.0), vec3f(1.0));
}

/** Il tono piatto di una faccia, come nel disegno in SVG: schiarito o scurito, mai sbiadito. */
fn flatTone(ink: vec3f, shade: f32) -> vec3f {
  let s = sign(shade) * max(abs(shade) - 0.03, 0.0);
  let g = pow(ink, vec3f(1.0 / 2.2));
  var out = g;
  if (s >= 0.0) { out = mix(g, vec3f(1.0), min(0.4, s * 0.62)); }
  else { out = mix(g, vec3f(0.0), min(0.46, -s * 0.7)); }
  return out;
}

/**
 * Le facce piatte: si guarda a quale faccia appartiene il punto (l'asse più
 * forte della normale nel corpo) e se ne prende il tono; sugli spigoli tondi
 * i toni passano dall'uno all'altro in uno spazio stretto. In gamma.
 */
fn flatColor(nb: vec3f, c0: vec3f, c1: vec3f, c2: vec3f, ink: vec3f) -> vec3f {
  let w = pow(abs(nb), vec3f(16.0));
  let ws = w / max(w.x + w.y + w.z, 1e-6);
  let rest = U.v[0].x;
  let tx = flatTone(ink, dot(sign(nb.x) * c0, FLAT_LIGHT) - rest);
  let ty = flatTone(ink, dot(sign(nb.y) * c1, FLAT_LIGHT) - rest);
  let tz = flatTone(ink, dot(sign(nb.z) * c2, FLAT_LIGHT) - rest);
  return tx * ws.x + ty * ws.y + tz * ws.z;
}

@fragment
fn fs(vin: VOut) -> @location(0) vec4f {
  let cam = U.v[1];
  let ro = vec3f(cam.y, cam.z, cam.w);
  let aim = vec3f(cam.y + vin.ndc.x * cam.x, cam.z + vin.ndc.y * cam.x, 0.0);
  let rd = normalize(aim - ro);
  let ink = U.v[14].xyz;
  let ds = design();
  let rimCol = mix(ink, vec3f(0.85, 0.92, 1.0), 0.55);

  var t = max(cam.w - 4.5, 0.0);
  var hit = false;
  var mid = 0.0;
  var minD = 1e5;
  for (var i = 0; i < 128; i++) {
    let h = mapScene(ro + rd * t);
    minD = min(minD, h.x);
    if (h.x < 0.0006 * t) {
      hit = true;
      mid = h.y;
      break;
    }
    t += h.x;
    if (t > cam.w + 4.5) { break; }
  }

  if (!hit) {
    var halo = vec3f(0.0);
    var alpha = 0.0;
    if (U.v[7].y > 0.5 && ds != 1) {
      let g = exp(-max(minD, 0.0) * 7.0) * 0.45;
      halo = rimCol * g;
      alpha = g;
    }
    // l'ombra a terra: una macchia morbida sotto il corpo, più larga e chiara quando salta
    let floorShadow = U.v[38].y;
    if (floorShadow > 0.0 && rd.y < -1e-4) {
      let tf = (U.v[38].z - ro.y) / rd.y;
      if (tf > 0.0) {
        let f = ro + rd * tf;
        let lift = max(U.v[38].w, 0.0);
        let spread = 0.85 + lift * 0.9;
        let dd = vec2f((f.x - U.v[6].z) / (1.2 * spread), f.z / (0.8 * spread));
        let s = floorShadow * exp(-dot(dd, dd) * 2.2) / (1.0 + lift * 2.5) * U.v[7].x;
        alpha = alpha + s * (1.0 - alpha);
      }
    }
    return vec4f(halo, alpha);
  }

  let p = ro + rd * t;
  let n = normalAt(p);
  let v = -rd;
  let ndv = max(dot(n, v), 1e-3);

  // flat: tinte piene, il riflesso degli occhi è una macchia netta
  if (ds == 1) {
    var g = vec3f(0.0);
    if (mid == 2.0) {
      // il puntino di luce in alto a sinistra di ogni occhio, finché è aperto
      g = pow(U.v[15].xyz, vec3f(1.0 / 2.2));
      let uv = toBody(p).xy;
      for (var e = 0; e < 2; e++) {
        let a = U.v[8 + 3 * e];
        let b = U.v[9 + 3 * e];
        let c = U.v[10 + 3 * e];
        let w = b.z * c.y;
        let spot = a.xy + vec2f(-0.16 * w, -0.2 * w);
        let open = smoothstep(0.55, 0.8, b.w);
        // Cadrega: niente puntino netto (sembrava finto): un velo di luce largo e morbido, appena percettibile
        g = mix(g, vec3f(0.97), (1.0 - smoothstep(0.0, 0.42 * w, length(uv - spot))) * open * LUCE_OCCHI);
        // Cadrega: negli occhi a rettangolo lo stesso velo, in alto a sinistra del rettangolo
        let rr = U.v[52 + 4 * e];
        let pp = U.v[53 + 4 * e];
        if (pp.z > 0.5 && pp.y <= 0.0) {
          let m = min(rr.z, rr.w);
          let sp = rr.xy + vec2f(-rr.z + 0.62 * m, rr.w - 0.62 * m);
          g = mix(g, vec3f(0.95), (1.0 - smoothstep(0.0, 0.75 * m, length(uv - sp))) * open * LUCE_OCCHI);
        }
      }
    } else if (mid == 3.0) {
      let nb = vec3f(dot(U.v[16].xyz, n), dot(U.v[17].xyz, n), dot(U.v[18].xyz, n));
      g = flatColor(nb, U.v[16].xyz, U.v[17].xyz, U.v[18].xyz, ink);
    } else {
      let nb = vec3f(dot(U.v[2].xyz, n), dot(U.v[3].xyz, n), dot(U.v[4].xyz, n));
      g = flatColor(nb, U.v[2].xyz, U.v[3].xyz, U.v[4].xyz, ink);
    }
    return vec4f(g, 1.0);
  }

  let sky = vec3f(0.62, 0.66, 0.78);
  let ground = vec3f(0.1, 0.1, 0.14);
  let keyDir = normalize(vec3f(-0.55, 0.78, 0.62));
  let keyCol = vec3f(1.0, 0.96, 0.9) * 1.75;
  let fillDir = normalize(vec3f(0.85, 0.05, 0.5));
  let fillCol = vec3f(0.55, 0.66, 1.0) * 0.5;
  let fres = 0.04 + 0.96 * pow(1.0 - ndv, 5.0);

  // vetro: riflesso dello studio sul guscio, dentro il nucleo che brilla attraverso lo spessore
  if (mid == 4.0) {
    var rin = refract(rd, n, 1.0 / 1.15);
    if (dot(rin, rin) < 0.5) { rin = rd; }
    var tt = 0.01;
    var core = false;
    for (var j = 0; j < 64; j++) {
      let c = mapCore(p + rin * tt);
      if (c < 0.0008) {
        core = true;
        break;
      }
      tt += max(c, 0.006);
      if (tt > 3.5) { break; }
    }
    // smerigliato: il vetro non è trasparente, è un latte appena colorato che lascia passare la luce del nucleo
    let frost = mix(ink, vec3f(1.0), 0.5) * 0.5;
    var inner = frost * 0.7;
    if (core) {
      let pc = p + rin * tt;
      let nc = coreNormal(pc);
      let facing = max(dot(nc, -rin), 0.0);
      inner = mix(frost, ink * (1.4 + 0.8 * facing), exp(-tt * 0.9) * 0.85 + 0.15);
    }
    inner += frost * 0.45 * pow(1.0 - ndv, 1.5);
    var gcol = mix(inner, studio(reflect(rd, n), sky, ground), fres * 0.9);
    gcol += keyCol * ggx(n, v, keyDir, 0.07, 0.04);
    gcol += rimCol * pow(1.0 - ndv, 3.0) * 0.6;
    return vec4f(pow(tone(gcol), vec3f(1.0 / 2.2)), 1.0);
  }

  let m1 = U.v[36];
  let m2 = U.v[37];
  let soft = mid == 0.0 || mid == 3.0 || mid == 5.0;
  let paint = mix(ink, vec3f(1.0), m2.z);
  var albedo = paint;
  var rough = m1.x;
  var f0 = 0.035;
  var coat = 0.0;
  if (mid == 1.0) {
    albedo = vec3f(0.84, 0.86, 0.9);
    rough = 0.16;
    f0 = 0.04;
    coat = 1.0;
  } else if (mid == 2.0) {
    albedo = U.v[15].xyz;
    rough = U.v[38].x;
    f0 = 0.05;
    coat = 1.0;
  } else if (mid == 5.0) {
    albedo = paint * 0.78;
  } else if (mid == 6.0) {
    albedo = ink * 0.32;
    rough = 0.3;
  } else if (mid == 7.0) {
    albedo = ink * 0.7;
    rough = 0.35;
  } else if (mid == 9.0) {
    // il raggio brilla: chiaro alla testa, del colore dell'agente in coda
    let tail = rayTail(p, U.v[43]);
    let glow = mix(ink * 0.9, mix(ink, vec3f(1.0), 0.75), tail) * (0.9 + 0.9 * tail);
    return vec4f(pow(tone(glow), vec3f(1.0 / 2.2)), 1.0);
  } else if (mid == 8.0 || mid == 12.0) {
    // l'onda brilla del colore dell'agente schiarito; dove corre la luce, quasi bianca
    let fx = select(U.v[49].zw, U.v[49].xy, mid == 8.0);
    let lit = ringLight(rot2(ringLocal(p).xy, -fx.x), fx.y);
    let glow = mix(mix(ink, vec3f(1.0), 0.3) * 1.1, mix(ink, vec3f(1.0), 0.85) * 1.9, lit);
    return vec4f(pow(tone(glow), vec3f(1.0 / 2.2)), 1.0);
  }
  // luce dall'alto: il corpo schiarisce verso la cima
  if (soft && m2.w > 0.0) {
    let up = clamp((p.y - U.v[6].w) * 0.6 + 0.5, 0.0, 1.0);
    albedo *= mix(1.0 - 0.3 * m2.w, 1.0 + 0.15 * m2.w, up);
  }

  // le guance della mascotte: due macchie rosa sotto gli occhi
  if (ds == 5 && mid == 0.0) {
    let pb = toBody(p);
    let hb = U.v[5].xyz;
    if (pb.z > hb.z - 0.08) {
      let cheek = vec2f(abs(pb.x) - hb.x * 0.56, pb.y + 0.2);
      let blush = 1.0 - smoothstep(0.6, 1.0, length(cheek / vec2f(0.17, 0.1)));
      albedo = mix(albedo, vec3f(1.0, 0.42, 0.5), blush * 0.55);
    }
  }

  var sh = softShadow(p + n * 0.006, keyDir);
  var ao = occlusion(p, n);
  // Cadrega: sul corpo le ombre portate dagli occhi e l'occlusione attorno a loro restano appena accennate
  if (mid == 0.0) {
    sh = mix(sh, 1.0, 0.72);
    ao = mix(ao, 1.0, 0.65);
  }
  let wrap = clamp((dot(n, keyDir) + m2.x) / (1.0 + m2.x), 0.0, 1.0);
  let fillAmt = clamp(dot(n, fillDir) * 0.5 + 0.5, 0.0, 1.0);
  let amb = mix(ground, sky, n.y * 0.5 + 0.5) * 0.5 * ao;

  var col = albedo * (keyCol * wrap * mix(0.3, 1.0, sh) + fillCol * fillAmt + amb);
  col += keyCol * ggx(n, v, keyDir, rough, f0) * sh;
  col += fillCol * ggx(n, v, fillDir, max(rough, 0.25), f0) * 0.6;
  // Cadrega: sugli occhi il riflesso dello studio è più tenue, se no i bordi diventano una cornice grigia
  col += studio(reflect(rd, n), sky, ground) * coat * select(mix(0.07, 1.0, fres), mix(0.06, 0.26, fres), mid == 2.0) * mix(0.4, 1.0, ao);

  // «legge»: la pagina che volta passa come una fascia di luce sulla faccia davanti
  let sheen = U.v[42];
  if (sheen.y > 0.01 && mid == 0.0) {
    let pb = toBody(p);
    if (pb.z > U.v[5].z - 0.12) {
      let band = 1.0 - smoothstep(0.08, 0.15, abs(pb.x - (sheen.x + 0.38 * pb.y)));
      col += mix(paint, vec3f(1.0), 0.6) * band * sheen.y * 0.55;
    }
  }
  if (soft) {
    // la vernice, se c'è: un riflesso netto e lo studio sopra il colore
    col += keyCol * ggx(n, v, keyDir, 0.12, 0.04) * sh * m1.y;
    col += studio(reflect(rd, n), sky, ground) * m1.y * mix(0.04, 1.0, fres) * mix(0.4, 1.0, ao);
    // il morbido del corpo: un velo di colore sui bordi, la luce di contorno, il velluto verso la luce
    col += paint * pow(1.0 - ndv, 1.6) * m2.y * ao;
    // e quando manda un'onda, un colpo di luce sul contorno
    let flash = U.v[50].x;
    col += rimCol * pow(1.0 - ndv, 3.2) * m1.z * (1.0 + 1.6 * flash);
    col += mix(paint, vec3f(1.0), 0.5) * flash * 0.16;
    col += mix(paint, vec3f(1.0), 0.4) * pow(1.0 - ndv, 1.3) * m1.w * (0.4 + 0.6 * wrap) * 0.6;
  }

  // Cadrega: un filo di luce lungo il bordo alto a sinistra degli occhi, il riflesso del softbox; misurato, non un bagliore
  if (mid == 2.0) {
    let pb = toBody(p);
    if (pb.z > U.v[5].z - 0.02) {
      let a = 0.05;
      let inside = 1.0 - smoothstep(-0.014, 0.0, eyesAt(pb.xy));
      let edge = smoothstep(-0.008, 0.008, eyesAt(pb.xy + vec2f(-a, a)));
      col = mix(col, vec3f(1.5), inside * edge * 0.16);
    }
  }
  col = pow(tone(col), vec3f(1.0 / 2.2));
  return vec4f(col, 1.0);
}
`;
