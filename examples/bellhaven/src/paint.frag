#include <header>
#include <noise>
#include <shadow>
#include <toon>
in vec3 v_world;
in vec3 v_normal;
flat in vec4 v_paint;
uniform vec3 u_eye;
uniform float u_steps;
uniform float u_dusk;
uniform int u_mirror;
out vec4 o_color;

float cut(float threshold, float x) {
  float w = max(0.001, fwidth(x) * 0.55);
  return smoothstep(threshold-w,threshold+w,x);
}

void main() {
  if (v_world.y < 0.) discard;
  int kind = int(v_paint.a);
  vec3 base = v_paint.rgb;
  vec3 n = normalize(v_normal);
  if (gl_FrontFacing == (u_mirror == 1)) n = -n;
  float dist = distance(v_world,u_eye);
  float sun = dot(n,u_sunDir.xyz);
  if (kind == 10) {
    vec3 hill = mix(base,vec3(0.74,0.82,0.86),0.17+0.27*smoothstep(-0.15,0.64,sun));
    hill = mix(vec3(0.46,0.73,0.79),hill,0.47+0.53*smoothstep(0.,19.,v_world.y));
    hill = mix(hill,vec3(0.74,0.85,0.95),0.74*smoothstep(125.,380.,dist));
    o_color = vec4(mix(hill,hill*vec3(1.,0.66,0.77)+vec3(0.02,0.,0.02),u_dusk),1.);
    return;
  }
  if (u_mirror == 1) {
    // Movement in the water breaks up the reflected image. Only the broad tones survive it.
    o_color = vec4(base * mix(0.42,0.78,step(0.1,sun)) * mix(vec3(1.),vec3(1.,0.74,0.78),u_dusk),1.);
    return;
  }
  if (kind == 7) {
    o_color = vec4(base,1.);
    return;
  }
  vec2 st = v_world.xz + v_world.y * vec2(0.47,1.51);
  float fleck = vnoise(st*3.2,17u);
  float tint = vnoise(st*0.72,31u);
  // Tones stay in world space when the lens moves.
  base *= 0.964 + 0.042*step(0.49,tint) + 0.028*step(0.51,fleck);
  if (kind == 1) {
    float dab = vnoise3(v_world * vec3(3.2,5.6,3.2),41u);
    sun += 0.55*(tint-0.5) + 0.53*(dab-0.5);
    base += vec3(0.13,0.092,0.026)*smoothstep(0.61,0.69,dab);
    base += vec3(0.15,0.08,-0.01)*step(0.61,fleck)*step(0.25,n.y);
    base *= 0.93+0.12*n.y;
  } else if (kind == 2) {
    float meadow = vnoise(st*vec2(0.21,0.38),28u);
    base = mix(vec3(0.45,0.69,0.28),vec3(0.78,0.86,0.32),0.34+0.42*cut(0.52,meadow)+0.21*step(0.67,fleck));
  } else if (kind == 3 || kind == 4) {
    // Offset every other course. Widen the mortar by a fraction of a pixel and fade subpixel courses.
    bool roof = kind == 3;
    vec2 grid = vec2(abs(n.z)>abs(n.x) ? v_world.x : v_world.z,v_world.y);
    if (n.y > 0.94) grid = v_world.xz;
    grid *= roof ? vec2(2.45,4.1) : vec2(0.72,1.63);
    vec2 fw = fwidth(grid);
    grid.x += 0.5*mod(floor(grid.y),2.);
    vec2 line = min(fract(grid),1.-fract(grid));
    vec2 edge = 1.-smoothstep(vec2(0.),0.042+fw*0.36,line);
    float ink = (1.-smoothstep(0.22,0.8,max(fw.x,fw.y)))*max(edge.x,edge.y);
    base *= 0.92+0.16*vnoise(floor(grid),27u)-0.15*ink;
  }
  float visibility = sunVisibility(v_world,n,1.4);
  float light = toonLight(sun,visibility,3,0.,u_steps);
  vec3 shade = mix(vec3(0.60,0.65,0.78),vec3(0.42,0.40,0.61),u_dusk);
  vec3 warm = mix(vec3(1.055,1.025,0.95),vec3(1.13,0.74,0.46),u_dusk);
  vec3 c = base*mix(shade,warm,light);
  c += (1.-light)*vec3(0.028,0.021,0.05);
  if (kind == 5) {
    float panes = 0.6+0.4*step(0.42,vnoise(floor(v_world.xz/3.),19u));
    c = mix(base,vec3(1.,0.78,0.32),u_dusk*panes);
  }
  if (kind == 8 && v_world.y > 1.3) c = mix(c,base*warm,0.62);
  vec3 mist = mix(vec3(0.72,0.86,0.99),vec3(0.96,0.61,0.53),u_dusk);
  c = mix(c,mist,0.23*smoothstep(36.,195.,dist - max(length(u_eye)-120.,0.)));
  o_color = vec4(c,1.);
}
