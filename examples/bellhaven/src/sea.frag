#include <header>
#include <noise>
#include <shadow>
in vec3 v_world;
uniform vec3 u_eye;
uniform float u_clock;
uniform float u_dusk;
out vec4 o_color;

void main() {
  vec2 p = v_world.xz;
  float d = distance(v_world,u_eye);
  float t = u_clock;
  vec2 q = vec2(dot(u_camRight.xz,p),dot(normalize(u_camForward.xz),p));
  float wave = vnoise(q*vec2(0.44,2.1)+vec2(0.18,-0.49)*t,38u);
  float swell = vnoise(p*vec2(0.17,0.36)+0.13*t,11u);
  float surf = wave*0.82+swell*0.42;
  float shore = min((length((p+vec2(0.,6.))/vec2(51.,34.))-1.)*39.,length(p-vec2(35.,14.))-9.8);
  shore = min(max(shore,min(p.y-20.8,26.-abs(p.x))),max(abs(p.x)-24.,p.y-24.));
  float margin = shore + (swell-0.5)*1.84 + 0.36*sin(t*1.6);
  vec3 water = mix(vec3(0.24,0.84,0.78),vec3(0.035,0.61,0.76),smoothstep(0.,16.,margin));
  water = mix(water,vec3(0.08,0.47,0.71),smoothstep(12.,60.,margin));
  water += vec3(0.04,0.064,0.05)*(step(0.75,surf)-step(surf,0.39));
  float vis = sunVisibility(v_world,vec3(0.,1.,0.),1.8);
  water *= mix(vec3(0.49,0.74,0.83),vec3(1.),smoothstep(0.25,0.7,vis));
  water = mix(water,vec3(0.59,0.808,0.9),smoothstep(105.,365.,d - max(length(u_eye)-120.,0.)));
  water = mix(water,water*vec3(0.87,0.53,0.70)+vec3(0.27,0.09,0.05),u_dusk);
  float glint = smoothstep(0.95,0.99,surf);
  float lip = 1.-smoothstep(0.09,0.21,abs(margin-0.68+wave*0.47));
  float foam = max(lip,(1.-smoothstep(0.24,1.12,margin))*step(0.51,surf));
  float white = max(glint,foam)*(1.-smoothstep(75.,164.,d));
  water = mix(water,mix(vec3(0.88,1.,0.95),vec3(1.,0.78,0.59),u_dusk),white);
  float opacity = mix(0.68+0.26*wave,1.,max(white,smoothstep(12.,42.,margin)));
  o_color = vec4(water,opacity);
}
