// The cold start's splash (splash.m draws it, splash.rs says when): the four blocks of the mark
// traced as hairlines with a bright pen tip, filled from the bottom with a line of light on the
// level; then, while the app still loads, the standing mark relaxes to a calm silver and the
// four blocks hand a pulse of light on, one after the other («Staffetta»). The exit: the mark
// goes to white from its far ends inwards, gathering where the blocks meet («Carica»), and an
// iris with a prismatic rim opens from that point onto the app.
//
// Every light lives inside the mark's silhouette: outside it, until the iris opens, the window
// is the app's own ground and nothing else (no glow, no beam, no spectrum, no dither).
//
// A line-for-line port of the prototype «Avvio · luce nel marchio» (its `shadeNew`, with
// «Luce: Staffetta» and «Lampo: Carica», lmode 3 and fmode 2): the same functions, constants and
// order. Three changes: the ground is the app's own (its theme's main ground, `Uniforms.ground`)
// where the prototype's was a fixed grey, so the window opens on its own colour; the build
// (tracing, filling, the settle, «built») runs on `tb`, the story time made 1.15 times faster, as
// the prototype's own does, so the mark stands at 0.91 s and the iris may open from 0.96 s
// (splash.rs `EXIT_MIN`); and under Reduce Motion (`still`) the mark stands bright and no pulse
// runs through it. The «Carica» radius takes k·√k for the prototype's pow(k, 1.5): the same
// curve, with no pow of 0 for fast math to turn into a NaN.
//
// Coordinates: points (the prototype's CSS pixels) from the window's centre, y down, as
// [[position]] gives them (pixels from the top left) divided by the backing scale. The output is
// premultiplied (the layer is not opaque): where the iris has opened it is clear and the app
// below shows.
#include <metal_stdlib>
using namespace metal;

constant float PI = 3.14159265;
constant float TAU = 6.28318531;
// The build's pace against the prototype's (the header says why).
constant float K = 1.15;

struct Uniforms {
    float2 res;    // the drawable, in pixels
    float time;    // story seconds since the window showed
    float ex;      // exit, 0 to 1
    float dpr;     // pixels per point
    float still;   // 1 under Reduce Motion: the mark standing, no pulse
    float2 pad;
    float4 ground; // the app's own ground (its theme's `main`, as GPUI writes it): what the mark stands on
};

struct VOut {
    float4 pos [[position]];
};

vertex VOut splash_vs(uint vid [[vertex_id]]) {
    VOut out;
    out.pos = float4(vid == 2 ? 3.0 : -1.0, vid == 0 ? -3.0 : 1.0, 0.0, 1.0);
    return out;
}

static float sat(float x) { return clamp(x, 0.0, 1.0); }
static float eOut(float x) { float y = 1.0 - sat(x); return 1.0 - y * y * y; }
static float eIO(float x) { float y = sat(x); return y * y * (3.0 - 2.0 * y); }
static float3 soft3(float3 x) {
    float3 k = max(x - float3(0.8), float3(0.0));
    return min(x, float3(0.8)) + 0.2 * (float3(1.0) - exp(-k / 0.2));
}
// The mark's four blocks: centre and half size, in the logo's units (82 × 64, centred).
static float4 bdat(int i) {
    if (i == 0) { return float4(-31.0, 0.0, 10.0, 32.0); }
    if (i == 1) { return float4(-10.5, 16.0, 10.5, 16.0); }
    if (i == 2) { return float4(10.0, -16.0, 10.0, 16.0); }
    return float4(30.5, 16.0, 10.5, 16.0);
}
static float sdb(float2 p, float2 h) {
    float2 d = abs(p) - h;
    return length(max(d, float2(0.0))) + min(max(d.x, d.y), 0.0);
}
static float contFill(float t, int i) { return eOut(sat((t - 0.42 - float(i) * 0.07) / 0.42)); }
// The fill risen so far, box-filtered and summed per block: no seam where two blocks meet. The
// level starts a filter's width below the block and ends as far above it, so the first frame is
// the ground to the last pixel.
static float contCov(float2 q, float aa, float t) {
    float c = 0.0;
    for (int i = 0; i < 4; i++) {
        float4 b = bdat(i);
        float2 l = q - b.xy;
        float2 e = abs(l) - b.zw;
        float inside = sat(0.5 - e.x / (2.0 * aa)) * sat(0.5 - e.y / (2.0 * aa));
        float lvl = b.w + 2.0 * aa - contFill(t, i) * (2.0 * b.w + 4.0 * aa);
        c += inside * smoothstep(lvl - aa, lvl + aa, l.y);
    }
    return min(c, 1.0);
}
static float topHi(float2 q, float aa, float S) {
    float h = 0.0;
    for (int i = 0; i < 4; i++) {
        float4 b = bdat(i);
        float2 l = q - b.xy;
        float inside = 1.0 - smoothstep(-aa, aa, sdb(l, b.zw));
        h = max(h, inside * exp(-max(l.y + b.w, 0.0) * S / 1.0));
    }
    return h;
}

// ---- The mark's silhouette is the only place light may be.
static float blockCov(float2 q, float aa, int i) {
    float4 b = bdat(i);
    float2 l = abs(q - b.xy) - b.zw;
    return sat(0.5 - l.x / (2.0 * aa)) * sat(0.5 - l.y / (2.0 * aa));
}
static float markCov(float2 q, float aa) {
    float c = 0.0;
    for (int i = 0; i < 4; i++) { c += blockCov(q, aa, i); }
    return min(c, 1.0);
}
// The hairlines and the pen's tip, drawn inside the edge: the outline and the fill share one
// silhouette. Block 1's box grows left by the inset, so its left line lies on block 0's right
// line and the edge they share is one hairline, not two.
static float2 penLines(float2 q, float t, float S) {
    float line = 0.0;
    float glint = 0.0;
    float ins = 0.75 / S;
    for (int i = 0; i < 4; i++) {
        float4 b = bdat(i);
        if (i == 1) { b = float4(b.x - ins, b.y, b.z + ins, b.w); }
        float2 l = q - b.xy;
        float sd = (sdb(l, b.zw) + ins) * S;
        float dp = eIO(sat((t - 0.04 - float(i) * 0.07) / 0.5));
        float ang = fract((atan2(l.y, l.x) - atan2(b.w, b.z) + PI) / TAU);
        float drawn = (1.0 - smoothstep(dp - 0.006, dp + 0.002, ang)) * step(0.001, dp);
        float stroke = 1.0 - smoothstep(0.3, 0.9, abs(sd));
        line = max(line, stroke * drawn);
        glint += stroke * drawn * exp(-max(dp - ang, 0.0) * 50.0) * step(dp, 0.995);
        // The tip's glow: round, about the point the pen is at, on the inset line.
        float th = dp * TAU + atan2(b.w, b.z) - PI;
        float2 dir = float2(cos(th), sin(th));
        float2 hb = b.zw - float2(ins);
        float2 tip = dir * min(hb.x / max(abs(dir.x), 0.0001), hb.y / max(abs(dir.y), 0.0001));
        glint += exp(-length(l - tip) * S / 2.6) * step(0.001, dp) * step(dp, 0.995) * 0.4;
    }
    return float2(line, glint);
}
// The line of light on each block's rising level.
static float levelLight(float2 q, float aa, float t, float S) {
    float g = 0.0;
    for (int i = 0; i < 4; i++) {
        float4 b = bdat(i);
        float2 l = q - b.xy;
        float fp = contFill(t, i);
        float lvl = b.w - fp * 2.0 * b.w;
        g += blockCov(q, aa, i) * exp(-abs(l.y - lvl) * S / 0.9) * step(0.001, fp) * (1.0 - fp) * 1.1;
    }
    return g;
}

fragment float4 splash_fs(VOut in [[stage_in]], constant Uniforms &u [[buffer(0)]]) {
    float2 fc = in.pos.xy;
    float dpr = u.dpr;
    float2 res = u.res / dpr;
    float2 p = fc / dpr - res * 0.5;
    float t = u.time;
    float tb = t * K;
    float ex = u.ex;
    bool still = u.still >= 0.5;
    float diag = length(res);
    float dist = length(p);
    float unit = clamp(min(res.x, res.y) / 400.0, 1.0, 1.8);
    float S = unit * (1.0 + 0.04 * eOut(ex));
    float2 q = p / S;
    // The silhouette's edge is filtered over one device pixel: the blocks' edges are as sharp
    // as the screen allows.
    float aa = 0.5 / (S * dpr);
    float r = length(q);
    float exitFade = 1.0 - smoothstep(0.0, 0.25, ex);

    float M = markCov(q, aa);
    float2 lines = penLines(q, tb, S);
    float grad = mix(1.0, 0.8, sat((q.y + 32.0) / 64.0));

    // The build: traced, filled from the bottom with a line of light on the level, settled.
    float cov = contCov(q, aa, tb);
    float edge = levelLight(q, aa, tb, S);
    float settle = smoothstep(0.95, 1.05, tb) * exp(-max(tb - 1.05, 0.0) * 4.0) * 0.3;
    float built = smoothstep(0.8, 1.2, tb);

    // «Staffetta»: once built, the standing mark relaxes to a calm silver, and the four blocks
    // hand the light on, one after the other, then rest. Under Reduce Motion the mark stands
    // bright and still.
    float tone = 0.925;
    float3 light = float3(0.0);
    if (!still) {
        float idle = smoothstep(1.0, 1.7, t);
        tone = mix(0.925, 0.66, idle);
        float pl = 0.0;
        for (int i = 0; i < 4; i++) {
            float x = t - 1.5 - float(i) * 0.2;
            float xc = x - floor(x / 1.9) * 1.9;
            float pulse = step(0.0, x) * smoothstep(0.0, 0.16, xc) * exp(-max(xc - 0.16, 0.0) / 0.55);
            pl += blockCov(q, aa, i) * pulse;
        }
        light = float3(min(pl, 1.0) * 0.45 * exitFade);
    }

    // «Carica»: the mark goes to white inside itself, from its far ends inwards, gathering on
    // the point where the blocks meet; the iris is born there next.
    float k = sat(ex / 0.16);
    float Rc = 60.0 - 74.0 * k * sqrt(k);
    float ign = smoothstep(Rc, Rc + 12.0, r) * step(0.0001, ex);
    // The mark leaves whole.
    float logoA = 1.0 - smoothstep(0.2, 0.5, ex);

    float hi = topHi(q, aa, S) * built;
    float3 standing = (float3(tone + settle) + light) * grad + float3(hi * 0.12);
    float3 fillC = soft3(mix(standing, float3(1.7), ign));

    // Exit: the iris, from the centre, with its prismatic rim.
    float covA = cov * logoA;
    float Rex = eOut(sat((ex - 0.15) / 0.85)) * diag * 0.62;
    float bgA = smoothstep(Rex - 120.0, Rex, dist);
    float rimOn = smoothstep(0.15, 0.25, ex) * (1.0 - smoothstep(0.6, 1.0, ex)) * 0.3;
    float3 rim = float3(exp(-abs(dist - Rex + 36.0) / 14.0), exp(-abs(dist - Rex + 40.0) / 14.0), exp(-abs(dist - Rex + 44.0) / 14.0)) * rimOn;
    float hair = lines.x * 0.55 * M * (1.0 - cov) * logoA;
    float pen = (lines.y * (1.0 - cov) + edge) * 0.9 * M * logoA;
    float3 lit = u.ground.rgb * bgA * (1.0 - covA) + covA * fillC + float3(0.85, 0.90, 1.0) * hair + float3(pen) + rim;
    float a = clamp(bgA * (1.0 - covA) + covA + max(rim.x, max(rim.y, rim.z)) + pen + hair, 0.0, 1.0);
    return float4(min(lit, float3(a)), a);
}
