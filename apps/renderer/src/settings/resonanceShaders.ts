/**
 * The shaders of «Risonanza» (Settings › Orchestra, the hero of «Senza limiti»), word for word
 * those of the first Risonanza the owner chose (12 December 2026): pearls and rings of Max's
 * Costellazione, the field of grains they open into, the bloom, and the stage that composes them
 * with the round horizon and its light. resonanceEngine.ts draws with them.
 */
const HEAD = "#version 300 es\nprecision highp float;\n";

/** A pearl: a quad around its centre, stretched along its way. */
export const PEARL_VS =
  HEAD +
  `
layout(location=0) in vec2 aCorner;
layout(location=1) in vec4 iPos;    // centre in px, depth in units, opacity
layout(location=2) in vec4 iShape;  // radius in px, stretch along its way, how lit, glow
layout(location=3) in vec2 iAxis;
uniform vec2 uRes;
uniform float uPad;
out vec2 vLocal;
out vec2 vOff;
out vec4 vShape;
out vec2 vPx;
out float vDepth;
out float vAlpha;
void main() {
  vec2 loc = aCorner * (iShape.x * max(iShape.y, 1.) + uPad);
  vec2 off = iAxis * loc.x + vec2(-iAxis.y, iAxis.x) * loc.y;
  vec2 pos = iPos.xy + off;
  vLocal = loc; vOff = off; vShape = iShape; vPx = pos; vDepth = iPos.z; vAlpha = iPos.w;
  gl_Position = vec4(pos.x / uRes.x * 2. - 1., 1. - pos.y / uRes.y * 2., 0., 1.);
}`;
export const PEARL_FS =
  HEAD +
  `
in vec2 vLocal;
in vec2 vOff;
in vec4 vShape;
in vec2 vPx;
in float vDepth;
in float vAlpha;
uniform vec2 uCenter;
uniform float uShadowPx, uKk, uGlowPx, uGlowGain;
uniform vec3 uLit, uUnlit, uGlowCol;
out vec4 o;
void main() {
  float rho = length(vPx - uCenter);
  if (rho < uShadowPx && vDepth < sqrt(uShadowPx * uShadowPx - rho * rho) / uKk) discard;
  float r = vShape.x, st = vShape.y;
  float d = length(vec2(vLocal.x / st, vLocal.y * sqrt(st))) - r;
  float body = 1. - smoothstep(-.7, .7, d);
  vec3 un = uUnlit * (1. + .12 * clamp(-vOff.y / max(r, 1.), -1., 1.));
  float glow = vShape.z * vShape.w * uGlowGain * exp(-max(d, 0.) / uGlowPx) * (1. - body);
  o = vec4(mix(un, uLit, vShape.z) * body + uGlowCol * glow, body) * vAlpha;
}`;
/** A ring of the Costellazione: a line that crumbles into dots, or dotted from the start. */
export const RING_VS =
  HEAD +
  `
layout(location=0) in vec3 aV;  // angle, side, the way along it in units
uniform float uR, uRot, uScale, uK, uGeo;
uniform vec2 uRes, uCenter, uTilt;
out float vAcross;
out float vAlong;
out float vDepth;
out vec2 vPx;
void main() {
  float th = aV.x + uRot;
  float R = uR * uScale;
  vec2 tg = normalize(vec2(-sin(th), cos(th) * uTilt.x));
  vAcross = aV.y * (uGeo + 1.5);
  vec2 px = uCenter + vec2(R * cos(th), R * sin(th) * uTilt.x) * uK + vec2(-tg.y, tg.x) * vAcross;
  vAlong = aV.z * uScale * uK;
  vDepth = R * sin(th) * uTilt.y;
  vPx = px;
  gl_Position = vec4(px.x / uRes.x * 2. - 1., 1. - px.y / uRes.y * 2., 0., 1.);
}`;
export const RING_FS =
  HEAD +
  `
in float vAcross;
in float vAlong;
in float vDepth;
in vec2 vPx;
uniform float uDot, uPeriod, uRad, uHalf, uShadowPx, uKk;
uniform vec4 uCol;
uniform vec2 uCenter;
out vec4 o;
void main() {
  float rho = length(vPx - uCenter);
  if (rho < uShadowPx && vDepth < sqrt(uShadowPx * uShadowPx - rho * rho) / uKk) discard;
  float x = mod(vAlong, uPeriod) - .5 * uPeriod;
  float d = length(vec2(max(abs(x) - mix(.5 * uPeriod + 1., 0., uDot), 0.), vAcross)) - mix(uHalf, uRad, uDot);
  o = uCol * (1. - smoothstep(-.6, .6, d));
}`;
/** One triangle over the whole target. */
export const POST_VS =
  HEAD +
  `
out vec2 vUv;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUv = p;
  gl_Position = vec4(p * 2. - 1., 0., 1.);
}`;
const TAPS = `
vec3 taps(sampler2D tex, vec2 uv, vec2 hp) {
  vec3 c = texture(tex, uv).rgb * 4.;
  c += texture(tex, uv - hp).rgb + texture(tex, uv + hp).rgb;
  c += texture(tex, uv + vec2(hp.x, -hp.y)).rgb + texture(tex, uv - vec2(hp.x, -hp.y)).rgb;
  return c / 8.;
}`;
/** The light past a threshold, softly: what blooms. */
export const BRIGHT_FS =
  HEAD +
  `
in vec2 vUv;
uniform sampler2D uTex;
uniform vec2 uHp, uThr;
out vec4 o;` +
  TAPS +
  `
void main() {
  vec3 c = taps(uTex, vUv, uHp);
  float br = max(c.r, max(c.g, c.b));
  float soft = clamp(br - uThr.x + uThr.y, 0., 2. * uThr.y);
  soft = soft * soft / (4. * uThr.y + 1e-4);
  o = vec4(c * max(soft, br - uThr.x) / max(br, 1e-4), 1.);
}`;
export const DOWN_FS =
  HEAD +
  `
in vec2 vUv;
uniform sampler2D uTex;
uniform vec2 uHp;
out vec4 o;` +
  TAPS +
  `
void main() { o = vec4(taps(uTex, vUv, uHp), 1.); }`;
export const UP_FS =
  HEAD +
  `
in vec2 vUv;
uniform sampler2D uTex;
uniform vec2 uHp;
out vec4 o;
void main() {
  vec3 c = texture(uTex, vUv + vec2(-uHp.x * 2., 0.)).rgb + texture(uTex, vUv + vec2(uHp.x * 2., 0.)).rgb;
  c += texture(uTex, vUv + vec2(0., uHp.y * 2.)).rgb + texture(uTex, vUv + vec2(0., -uHp.y * 2.)).rgb;
  c += 2. * (texture(uTex, vUv + vec2(-uHp.x, uHp.y)).rgb + texture(uTex, vUv + uHp).rgb);
  c += 2. * (texture(uTex, vUv + vec2(uHp.x, -uHp.y)).rgb + texture(uTex, vUv - uHp).rgb);
  o = vec4(c / 12., 1.);
}`;
/** The grains. Positions in the orbital plane are x,z; y is height above it. */
export const FIELD_VS =
  HEAD +
  `
layout(location=0) in vec4 seed;
layout(location=1) in vec4 prop;
uniform vec2 res, center, tilt;
uniform float time, k, ratio, yaw, perspective, open, birth, flash, wave, sync;
uniform vec3 agents[3];
uniform vec2 gesture;
out vec3 light; out vec3 streak;
const float TAU=6.28318530718;
float sq(float a){return a*a;}
float bell(float a){return exp(-a*a);}
void main(){
  float type=prop.w, r=seed.x, a=seed.y, h=seed.z, size=prop.x, gain=prop.y, f=prop.z;
  float t=time, z=seed.w;
  vec3 ice=vec3(.62,.752,.98), white=vec3(.96,.982,1.);
  vec3 col=mix(ice,white,f);
  float pop=1.; vec2 tangent=vec2(0.);
  if(type<.5){
    // Lanes of the original four orbits, with a much fainter interstellar medium.
    float w=22./(r+9.);
    a+=t*w;
    float phase=a+2.95*log(r/48.)-.135*t;
    float arm=.5+.5*cos(3.*phase);
    float swell=sin(a*2.-t*.18+1.6*log(r/48.));
    float flex=sin(a*3.+t*.2+r*.05);
    r+=z*(swell*2.35+flex*1.6);
    h+=z*(swell*2.8+flex*.95)+(.032*r)*sin(a-t*.12+.042*r);
    gain*=(.32+.98*arm*arm+.28*cos(a*2.-t*.135))*(.91+.21*sin(a*8.+f*31.+t*1.4));
    gain*=1.+flash*.45*bell((r-24.)/15.)+(.87+1.6*sync)*bell((r-wave)/7.);
    pop=smoothstep(0.,.36,birth-.62*(r-16.)/140.);
    r*=mix(.68,1.,pop);
    a-=.48*(1.-pop);
    tangent=vec2(-sin(a+yaw),cos(a+yaw)*tilt.x)*(.83+f*.97);
    gain*=.76*(.52+.48*smoothstep(.0,.37,abs(tilt.x)))*(1.-.6*smoothstep(133.,160.,r));
  }else if(type<1.5){
    // Twisted meridians. A grain rising through the north cusp returns through the south.
    float u=fract(z+t*(.069+f*.015));
    float p=u*TAU;
    float q=.5-.5*cos(p);
    float stretch=sin(p);
    h=(14.+.252*r)*stretch*(1.15-.43*q)+h*sin(p);
    a+=.134*t+1.7*(u-.5)+.57*stretch+f*.08;
    float dr=(r-7.8)*.5*stretch;
    float dh=(14.+.252*r)*(cos(p)*(1.15-.43*q)-.215*stretch*stretch);
    float da=(.27+.57*cos(p))*(7.8+(r-7.8)*q);
    tangent=vec2(dr*cos(a+yaw)-da*sin(a+yaw),(dr*sin(a+yaw)+da*cos(a+yaw))*tilt.x-dh*tilt.y)*.055;
    gain*=.80;
    r=7.8+(r-7.8)*q+1.9*sin(a*2.+t*.21)*stretch;
    gain*=(.27+.73*sq(sin(a*1.5+t*.13)))*(.4+.6*abs(stretch));
    gain*=1.+flash*1.2*bell((r-15.)/20.);
    pop=smoothstep(0.,.64,birth-.33*q);
    h*=pop;
    r*=mix(.52,1.,pop);
  }else if(type<2.5){
    // Deep field
    a+=.012*t;
    gain*=.71+.28*sin(t*1.1+f*62.);
    pop=smoothstep(.15,.95,birth);
  }else if(type<3.5){
    // A packet follows its moving sender or recipient for the whole arc.
    vec3 agent=agents[int(seed.x)];
    float s=gesture.x, outwards=gesture.y;
    float u=z;
    float dist=s-u;
    float v=mix(1.-u,u,outwards);
    float bend=sin(v*3.14159265);
    float lift=mix(9.,max(25.,agent.x*.382),outwards);
    float width=(.052+2.6*pow(abs(f-.5)*2.,3.))*bend;
    a=agent.y+(1.-2.*outwards)*(1.-v)*(1.57-.56*v);
    r=9.+(agent.x-9.)*v+width*seed.y;
    h=agent.z*v+lift*bend*(seed.x==1.?-1.:1.)+width*seed.z;
    float head=bell(dist/.032), tail=bell((dist-.06)/.22)*smoothstep(-.012,.03,dist);
    gain*=(.046+2.24*head+.60*tail)*smoothstep(-.16,.06,s)*(1.-smoothstep(.945,1.15,s));
    col=mix(ice,vec3(1.,.945,.84),.21+.76*outwards);
    pop=smoothstep(.65,1.,birth);
  }else{
    // A new wave at each exchange
    a+=time*.21;
    r=wave+h;
    h=1.3*sin(3.*a-time*.58)+.03*r*sin(a-.12*t+.042*r);
    gain*=(1.-smoothstep(23.,151.,r))*(.23+.74*sync);
    pop=smoothstep(0.,.25,open);
  }
  a+=yaw;
  float x=r*cos(a), depth=r*sin(a);
  float y=depth*tilt.x-h*tilt.y;
  float d=depth*tilt.y+h*tilt.x;
  float zoom=1./(1.-perspective*d);
  vec2 pp=vec2(x,y)*zoom;
  float rr=length(pp);
  gain*=smoothstep(12.,18.,rr);
  gain*=mix(.45,1.25,smoothstep(-95.,90.,d));
  float point=size*ratio*zoom;
  float aspect=1.+min(4.5,length(tangent));
  streak=vec3(length(tangent)>.001?normalize(tangent):vec2(1.,0.),aspect);
  gl_PointSize=max(1.45,point)*aspect;
  gain/=pow(aspect,.87);
  light=col*(gain*pop*min(1.,sq(point/1.45)));
  vec2 pos=center+pp*k;
  gl_Position=vec4((2.*pos/res-1.)*vec2(1.,-1.),0.,1.);
}`;
export const FIELD_FS =
  HEAD +
  `
in vec3 light; in vec3 streak; out vec4 o;
void main(){
  vec2 st=gl_PointCoord*2.-1.;
  st=vec2(dot(st,streak.xy),dot(st,vec2(-streak.y,streak.x))*streak.z);
  float rr=dot(st,st);
  o=vec4(light*max(0.,exp(-rr*3.7)-.025),0.);
}`;
/** Atmospheric scattering, narrow rim, pearl and film response. */
export const COMPOSITE_FS =
  HEAD +
  `
in vec2 vUv;
uniform sampler2D uScene,uBloom;
uniform vec3 bg,ink;
uniform vec2 res,center;
uniform float core, k, ratio, bloom, open, flash, time, trace;
out vec4 o;
float gauss(float x){return exp(-x*x);}
float hash(vec2 p){
  vec3 q=fract(vec3(p.xyx)*.1031);
  q+=dot(q,q.yzx+33.33);
  return fract((q.x+q.y)*q.z);
}
vec3 curve(vec3 x){return mix(x, .73+.27*(1.-exp(-max(x-.73,vec3(0.))/.27)),step(.73,x));}
void main() {
  vec4 s=texture(uScene,vUv);
  vec2 p=vec2(gl_FragCoord.x,res.y-gl_FragCoord.y)-center;
  float rho=length(p);
  float r=rho/k;
  float a=atan(p.y,p.x);
  float d=r-core;
  float edge=smoothstep(.29,.55,abs(vUv.y-.5));
  vec3 tint=vec3(.59,.735,1.);
  vec3 ground=bg*(1.-.56*open*smoothstep(.07,.82,length(p)/res.y));
  vec3 light=s.rgb+texture(uBloom,vUv).rgb*bloom*(1.-s.a);
  light*=1.-edge*.74*open;
  vec3 col=ground*(1.-s.a)+curve(light);
  vec3 glow=tint*(.92+.52*flash);
  float phase=a*3.-.6*time;
  float ir=.72+.27*sin(phase)+.11*sin(7.*a+time);
  float shell=r-14.4-.14*sin(phase)-.065*sin(a*7.+time);
  float caustic=.6*pow(.5+.5*sin(a*6.+time*1.35+shell*.48+sin(a*14.-time)),3.)
                +.4*pow(.5+.5*cos(a*31.-time*.75+sin(phase)+shell*.82),3.);
  float rim=gauss(shell/max(.13,.73/k))*.64+gauss(shell/1.14)*.26;
  rim+=smoothstep(-.19,.47,shell)*exp(-abs(shell)*.38)*caustic*.99;
  float ray=gauss(p.y/(.40*k))*gauss(p.x/(k*49.));
  float shine=1.2*exp(-abs(d)/.68)+.15*exp(-abs(d)/4.)+.10*exp(-abs(d)/23.);
  col*=mix(1.,.04+.96*smoothstep(-.4,4.,shell),open);
  shine+=.13*gauss((shell-1.6)/2.55)+.13*caustic*gauss((shell-2.8)/6.7);
  ray+=.12*gauss(p.y/(.89*k))*gauss(p.x/(k*88.));
  vec3 corona=glow*(shine+rim*ir+ray*(.24+.52*flash));
  float progress=fract(a/6.2831853+.25+1.);
  float arc=(gauss(shell/max(.25,1.26/k))+.33*gauss(shell/1.1))
            *(1.-smoothstep(trace,trace+.012,progress))*smoothstep(.0,.01,trace);
  corona+=arc*vec3(1.,.943,.88)*1.12;
  col+=corona*open;
  col+=flash*open*vec3(.21,.19,.16)*gauss((r-12.)/11.);
  col+=ink*.075*(1.-open)*(1.-smoothstep(4.*ratio,5.*ratio,d*k));
  float body=1.-smoothstep(-.8,.8,d*k);
  vec3 sun=vec3(1.,1.,1.)-vec3(.16,.095,.033)*pow(min(1.,r/core),5.)*(1.-smoothstep(.15,.94,flash));
  col=mix(col,mix(ink,sun,open),body);
  col+=(hash(gl_FragCoord.xy)-.5)*.009*open;
  o=vec4(col,1.);
}`;
