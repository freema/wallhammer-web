#include <header>
in vec3 a_pos;
in vec3 a_normal;
in vec4 a_paint;
uniform float u_clock;
uniform vec3 u_hub;
uniform vec2 u_axis;
uniform int u_mirror;
out vec3 v_world;
out vec3 v_normal;
flat out vec4 v_paint;

vec3 spin(vec3 p) {
  vec3 right = vec3(u_axis.x, 0., -u_axis.y);
  vec3 axis = vec3(u_axis.y, 0., u_axis.x);
  float a = u_clock * 0.36 + 0.43;
  vec2 q = mat2(cos(a),sin(a),-sin(a),cos(a)) * vec2(dot(right,p),p.y);
  return right * q.x + vec3(0.,q.y,0.) + dot(axis,p) * axis;
}

void main() {
  vec3 p = a_pos;
  vec3 n = a_normal;
  int kind = int(a_paint.a);
  if (kind == 6) {
    p = spin(p - u_hub) + u_hub;
    n = spin(n);
  } else if (kind == 7) {
    float a = u_clock * 0.14;
    p.xz = mat2(cos(a),sin(a),-sin(a),cos(a)) * p.xz;
    p.y += 1.6*sin(a*3.+p.z*0.1) + 0.34*sin(u_clock*1.9+p.x);
  } else if (kind == 8) {
    p.y += 0.105*sin(u_clock*1.43+p.x*0.24+p.z*0.2);
  } else if (kind == 9) {
    p.z += 0.11*abs(p.x)*sin(u_clock*3.+p.x);
  }
  v_world = p;
  v_normal = n;
  v_paint = a_paint;
  if (u_mirror == 1) p.y = -p.y;
  gl_Position = u_viewProj * vec4(p,1.);
}
