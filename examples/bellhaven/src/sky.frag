#include <header>
#include <noise>
in vec2 v_screen;
uniform float u_clock;
uniform float u_dusk;
uniform vec2 u_lens;
out vec4 o_color;

// Overlapping crowns, with a second, displaced edge for light from the left.
// The bearing repeats eight times around the horizon.
float bank(vec2 p) {
  float d = length(p - vec2(-0.09,0.015)) - 0.145;
  d = min(d, length(p - vec2(0.01,0.074)) - 0.175);
  d = min(d, length(p - vec2(0.155,0.057)) - 0.124);
  d = min(d, length(p - vec2(0.26,0.008)) - 0.097);
  d = min(d, length(p - vec2(-0.22,0.05)) - 0.084);
  d = min(d, length(p - vec2(-0.315,0.022)) - 0.059);
  return min(d, length(p - vec2(0.35,-0.01)) - 0.047);
}

void main() {
  vec2 uv = v_screen * u_lens;
  vec3 ray = normalize(u_camForward.xyz + u_camRight.xyz * uv.x + u_camUp.xyz * uv.y);
  float y = ray.y;
  float h = smoothstep(-0.06,0.39,y);
  vec3 sky = mix(vec3(0.72,0.89,0.97),vec3(0.20,0.57,0.88),sqrt(h));
  sky = mix(sky,mix(vec3(1.,0.70,0.48),vec3(0.40,0.38,0.67),sqrt(h)),u_dusk);
  vec2 p = vec2(atan(ray.x,-ray.z)*1.27323954 - u_clock*0.003, y*1.35);
  float cell = floor(p.x-0.18);
  vec2 q = vec2(fract(p.x-0.18)-0.5,p.y*(1.15+0.29*cos(cell*2.35619)));
  float angle = p.x*0.78539816;
  vec3 arc = vec3(cos(angle)*1.27323954,p.y,sin(angle)*1.27323954);
  float textureA = vnoise3(arc*15.,19u) - 0.5;
  float textureB = vnoise3(arc*47.,75u) - 0.5;
  float flecks = vnoise3(arc*119.,24u) - 0.5;
  float billows = textureA*0.077+textureB*0.029+flecks*0.012;
  float shape = bank(q) + billows;
  float rim = bank(q-vec2(0.039,-0.046)) + billows;
  vec3 cumulus = mix(vec3(0.61,0.74,0.9),vec3(0.79,0.86,0.96),smoothstep(-0.095,-0.09,rim));
  cumulus = mix(cumulus,vec3(1.,0.975,0.87),smoothstep(-0.006,-0.002,rim));
  cumulus = mix(cumulus,cumulus*vec3(1.12,0.77,0.69),u_dusk);
  float strand = vnoise3(arc*vec3(6.5,118.,6.5),86u);
  float cloud = max(1.-smoothstep(-0.002,0.001,shape),0.85*smoothstep(0.87,0.92,strand));
  sky = mix(sky,cumulus,cloud*smoothstep(-0.005,0.032,y));
  vec3 horizon = mix(vec3(0.59,0.808,0.9),vec3(0.783,0.518,0.68),u_dusk);
  sky = mix(horizon,sky,smoothstep(-0.035,0.045,y));
  o_color = vec4(sky,1.);
}
