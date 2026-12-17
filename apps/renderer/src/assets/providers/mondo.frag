#version 300 es
precision highp float;
uniform float timeS,angle,lift,shift;
uniform vec2 U4;
out vec4 color;
float sat(float v){return clamp(v,0.,1.);}
float cue(float a,float b){return smoothstep(a,b,timeS);}
float gauss(float v){return exp2(-1.442695*v*v);}
float hash2(vec2 p) {
 vec3 p3=fract(vec3(p.xyx)*vec3(.1031,.103,.0973));
 p3+=dot(p3,p3.yzx+33.33);
 return fract((p3.x+p3.y)*p3.z);
}
float greyAir(float h,float sky,float sun){
 float b=mix(0.5568431,0.4874392,sat(h/.14));
 b=mix(b,0.3840784,sat((h-.14)/.16));
 b=mix(b,0.2737082,sat((h-.30)/.18));
 b=mix(b,0.1949373,sat((h-.48)/.18));
 b=mix(b,sky,sat((h-.66)/.34));
 float c=mix(0.3924110,0.6499239,sat(h/.025));
 c=mix(c,0.6457843,sat((h-.02)/.05));
 c=mix(c,0.6191490,sat((h-.07)/.06));
 c=mix(c,0.5891208,sat((h-.13)/.07));
 c=mix(c,0.5657875,sat((h-.20)/.09));
 c=mix(c,0.4983545,sat((h-.29)/.11));
 c=mix(c,0.4154667,sat((h-.40)/.12));
 c=mix(c,0.3098518,sat((h-.52)/.12));
 c=mix(c,0.2106596,sat((h-.64)/.14));
 c=mix(c,sky,sat((h-.78)/.22));
 return mix(b,c*(1.+.5*exp(-h/.06)),sun);
}
float salita(float t){
 float f=sat((t-28.80)/1.45);
 return f*f*f*(10.+f*(6.*f-15.));
}
vec3 orbita(vec2 p,vec2 size,float t,float sun,float prism){
 float day=sat((t-30.25)/3.4);
 float limb=U4.y>U4.x?mix(.724,.54,salita(t)):mix(.87,.675,salita(t));
 limb+=lift-day*.007;
 float theta=radians(-90.-1.5*day);
 float D=1.078;
 float fl=648.;
 float alpha=asin(1./D);
 float gamma=alpha+atan((limb-.5)*size.y/fl);
 vec3 ro=D*vec3(0.,cos(theta),sin(theta));
 vec3 center=-ro/D;
 vec3 tangent=vec3(0.,sin(theta),-cos(theta));
 vec3 fw=center*cos(gamma)+tangent*sin(gamma);
 vec3 up=-center*sin(gamma)+tangent*cos(gamma);
 vec2 q=p-size*.5;
 vec3 rd=normalize(fw*fl+vec3(q.x,0.,0.)-up*q.y);
 float eps=acos(clamp(dot(rd,center),-1.,1.))-alpha;
 float d=eps*fl;
 float hue=fract(q.x/(size.x*.9)+.33+(timeS-16.75)*.015);
 vec3 spec=vec3(.55)+.45*cos(6.28318531*(vec3(hue)+vec3(0.,.33,.67)));
 float b=dot(ro,rd);
 float disc=b*b-(D*D-1.);
 vec3 col;
 if(disc>0.&&b<0.){
   vec3 norm=ro+rd*(-b-sqrt(disc));
   float lit=dot(norm,normalize(vec3(-.466,.828,.31)));
   float tone=lit>-.12?.084:.06+.045*sun;
   col=vec3(tone+.09*exp(d/(.17*size.y)));
   col+=spec*exp(d/(.045*size.y))*(.05+.07*prism+.10*sun)*.25;
 }else{
   float h=max(eps,0.)*sqrt(D*D-1.)/.1;
   float sky=20./255.*(1.-.18*sat(1.-p.y/size.y));
   float disp=(.035+.06*prism+.03*sun)*.9;
   float g=greyAir(h,sky,sun);
   col=mix(vec3(g),vec3(greyAir(h*(1.+disp),sky,sun),g,greyAir(h*(1.-disp),sky,sun)),.75-.3*sun);
 }
 float sp=(2.4*prism+.9*sun)*.9;
 vec3 rim=exp(-abs(vec3(d+sp,d,d-sp))/(1.2+2.2*sun));
 col+=rim*mix(.28,.75,sun)*(1.+.6*prism)*.85;
 float spill=exp(-max(d,0.)/(.04*size.y))*smoothstep(-1.,1.,d)*gauss(q.x/(size.x*.34));
 return col+spec*spill*(.07+.10*prism+.16*sun)*.9;
}
vec3 mondo(vec2 pixel){
 bool ritratto=U4.y>U4.x;
 vec2 size=U4*(ritratto?775.:960.)/U4.x;
 vec2 p=pixel*size/U4.xy;
 vec2 center=size*vec2(.5+shift,.55);
 p=mat2(cos(angle),sin(angle),-sin(angle),cos(angle))*(p-center)+size*vec2(.5,.55);
 float sun=cue(28.90,30.205);
 float prism=.5*salita(timeS);
 float grain=hash2(pixel+vec2(fract(timeS*7.)*61.));
 vec3 col=vec3(0.);
 int count=timeS>28.8&&timeS<30.27?12:3;
 for(int i=0;i<12;i++){
   if(i>=count)break;
   vec2 sub=fract(vec2(.7548777,.5698403)*float(i)+vec2(.31,.67))-.5;
   float shutter=(float(i)+grain)/float(count);
   col+=orbita(p+sub,size,timeS-.02*shutter,sun,prism);
 }
 vec2 cv=(p/size-.5)*(ritratto?vec2(1.,1.6):vec2(1.6,1.));
 float vignette=1.-.22*smoothstep(.45,1.15,length(cv));
 return 255.*clamp(col*vignette/float(count)+(grain-.5)*.028,0.,1.);
}

void main(){
 vec2 q=vec2(gl_FragCoord.x,U4.y-gl_FragCoord.y);
 color=vec4(mondo(q)/255.,1.);
}