// The façades of `buildTowerMesh`, drawn in the fragment shader: bays and storeys that fit the wall, panes set back
// behind the wall, rooms seen through the glass, lights that people switch on by room and by floor. Every pattern is
// integrated over the pixel, and what is smaller than a pixel turns into its mean, so a far skyline does not flicker.

import { TOWER_DIM, TOWER_WALL } from './tower-mesh.ts';

const f = (v: number): string => v.toFixed(3);
const four = (v: readonly number[]): string => `float[4](${v.map(f).join(', ')})`;

/**
 * Needs `<noise>`. `facade(uv, size, code, wall, toEye, share)` takes the vertex data of the wall (`a_wall.xy`,
 * `a_wall.zw`, `a_code`, the colour), the unit vector to the eye in the wall's frame (along the wall, up, out of it)
 * and the share of rooms with a light on. It returns a `Facade`: the surface colour, how much of the pixel is glass,
 * the glass's normal in the wall's frame (every pane hangs a little differently), the occlusion and the light the
 * rooms give. Reflections, light and air are the caller's. Uses derivatives: call it outside branches that differ
 * between neighbouring pixels.
 */
export const FACADE_GLSL = /* glsl */ `
struct Facade { vec3 base; float glass; vec3 normal; float ao; vec3 glow; };
// Share of the pixel (w cells wide) inside the band a–b of a pattern that repeats every 1.
float facadeBand(float x, float a, float b, float w) {
  vec2 p = vec2(x - 0.5 * w, x + 0.5 * w);
  vec2 i = floor(p) * (b - a) + clamp(fract(p) - a, 0.0, b - a);
  return clamp((i.y - i.x) / w, 0.0, 1.0);
}
vec3 facadeTone(float h) {
  return h < 0.5 ? mix(vec3(1.0, 0.62, 0.3), vec3(1.0, 0.76, 0.48), h * 2.0) : h < 0.8 ? vec3(1.0, 0.88, 0.7) : vec3(0.7, 0.86, 1.0);
}
// A box of a room behind the point p of its front (metres, from its lower left corner), seen along d (into it: z < 0).
vec3 facadeRoom(vec2 p, vec3 box, vec3 d, float h) {
  vec3 t = vec3((d.x > 0.0 ? box.x - p.x : -p.x) / (abs(d.x) < 1e-4 ? 1e-4 : d.x), (d.y > 0.0 ? box.y - p.y : -p.y) / (abs(d.y) < 1e-4 ? 1e-4 : d.y), box.z / max(-d.z, 1e-3));
  float far = min(t.x, min(t.y, t.z));
  vec3 q = vec3(p, 0.0) + d * far;
  float c;
  if (far == t.y) c = d.y > 0.0 ? 0.75 + 1.5 * step(abs(fract(q.x / 1.8) - 0.5), 0.14) * step(abs(fract(q.z / 2.4) - 0.5), 0.36) : 0.3;
  else if (far == t.x) c = 0.6;
  else {
    // The far wall, with things standing in front of it.
    float thing = hash2(ivec2(floor(q.x / 0.9), int(h * 977.0)), 71u);
    c = 0.78 * (q.y < box.y * (0.16 + 0.42 * thing) ? 0.32 : 1.0);
  }
  return vec3(c * exp(-far * 0.07));
}
Facade facade(vec2 uv, vec2 size, uvec4 code, vec3 wall, vec3 toEye, float share) {
  Facade o;
  vec2 wide = max(fwidth(uv), vec2(1e-4));
  o.base = wall;
  o.glass = 0.0;
  o.normal = vec3(0.0, 0.0, 1.0);
  o.glow = vec3(0.0);
  o.ao = 1.0;
  int kind = int(code.x);
  uint house = code.y * 257u + 13u;
  float mood = hash1(house);
  vec3 tone = facadeTone(hash1(house + 1u));
  if (kind == ${TOWER_WALL.roof}) { o.base *= 0.7; return o; }
  // Rain leaves streaks, panels differ.
  float streak = vnoise(vec2(uv.x * 0.9, uv.y * 0.07 + float(code.z)), house) * (1.0 - smoothstep(0.4, 1.2, wide.x));
  o.base *= 0.86 + 0.24 * streak;
  if (kind == ${TOWER_WALL.plain}) return o;
  if (kind == ${TOWER_WALL.louvre}) {
    float slat = facadeBand(uv.y / 0.45, 0.0, 0.55, wide.y / 0.45);
    o.base *= 0.35 + 0.65 * slat;
    return o;
  }
  if (kind == ${TOWER_WALL.lantern}) {
    float cols = max(1.0, floor(size.x / 1.4));
    float rib = facadeBand(uv.x / size.x * cols, 0.12, 0.88, wide.x / size.x * cols);
    float up = uv.y / size.y;
    o.base *= 0.3;
    o.glow = tone * rib * (1.25 - 0.7 * up) * min(1.0, share * 3.0);
    return o;
  }
  float ground = (code.w & 1u) != 0u ? ${f(TOWER_DIM.ground)} : 0.0;
  float body = size.y - ground - ${f(TOWER_DIM.parapet)};
  float rows = max(1.0, floor(body / ${four(TOWER_DIM.storey)}[kind] + 0.5));
  float cols = max(1.0, floor(size.x / ${four(TOWER_DIM.bay)}[kind] + 0.5));
  bool shop = uv.y < ground;
  // The pane in its cell: left, right, foot, head; how deep it sits; bays of one room.
  vec4 pane = kind == 0 ? vec4(0.24, 0.76, 0.27, 0.8) : kind == 1 ? vec4(0.0, 1.0, 0.3, 0.86) : kind == 2 ? vec4(0.025, 0.975, 0.03, 0.97) : vec4(0.2, 0.8, 0.14, 0.98);
  float deep = kind == 0 ? 0.32 : kind == 1 ? 0.22 : kind == 2 ? 0.07 : 0.55;
  float join = kind == 0 ? 1.0 + floor(mood * 1.99) : kind == 1 ? 2.0 : 4.0;
  vec2 cell = vec2(size.x / cols, body / rows);
  if (shop) {
    cols = max(1.0, floor(size.x / 5.5 + 0.5));
    cell = vec2(size.x / cols, ground);
    pane = vec4(0.05, 0.95, 0.09, 0.76);
    deep = 0.45;
    join = 1.0;
  }
  vec2 g = vec2(uv.x, shop ? uv.y : uv.y - ground) / cell;
  vec2 px = wide / cell;
  float inside = shop ? 1.0 : step(g.y, rows);
  float open = facadeBand(g.x, pane.x, pane.y, px.x) * facadeBand(g.y, pane.z, pane.w, px.y) * inside;
  // The glass stands behind the wall: seen from the side, the edge of the opening hides a part of it.
  vec2 shift = toEye.xy / max(toEye.z, 0.12) * deep / cell;
  shift = clamp(shift, vec2(-0.45), vec2(0.45));
  vec2 s = g - shift;
  vec2 row = floor(s);
  float seen = facadeBand(s.x, pane.x, pane.y, px.x) * facadeBand(s.y, pane.z, pane.w, px.y);
  if (kind == 1 && !shop) seen *= facadeBand(s.x * 2.0, 0.035, 0.965, px.x * 2.0);
  float reveal = open * (1.0 - seen);
  float glass = open * seen;
  // Who is in: by floor, then by room; far away only the means are left.
  float roomX = floor((row.x + floor(hash2(ivec2(int(row.y), 5), house) * join)) / join);
  ivec2 room = ivec2(int(roomX) + int(code.z) * 61, int(row.y) + (shop ? 900 : 0));
  float habit = hash2(ivec2(int(row.y), int(code.w)), house + 3u);
  float keen = 0.35 + 1.3 * mood;
  float mean = clamp(share * keen * 0.62, 0.0, 0.95);
  float level = shop ? 0.85 * min(1.0, share * 2.5) : kind == 0 ? mean : habit < 0.1 ? min(1.0, share * 2.2) : habit < 0.42 ? mean * 0.22 : mean * 1.25;
  level = mix(level, mean, smoothstep(0.4, 1.1, px.y));
  float h = hash2(room, house + 7u);
  float crisp = 1.0 - smoothstep(0.3, 0.9, px.x / join);
  float lit = mix(level, step(h, level), crisp);
  float r = hash2(room, house + 11u);
  vec3 lamp = mix(tone, facadeTone(hash2(room, house + 12u)), kind == 0 ? 0.6 : 0.18) * mix(0.8, 0.5 + 0.75 * r, crisp);
  float detail = 1.0 - smoothstep(0.05, 0.22, px.x);
  vec3 seenRoom = vec3(0.62);
  if (detail > 0.0 && lit > 0.0) {
    float left = roomX * join - floor(hash2(ivec2(int(row.y), 5), house) * join);
    vec2 p = vec2((s.x - left) * cell.x, fract(s.y) * cell.y);
    seenRoom = mix(seenRoom, facadeRoom(p, vec3(join * cell.x, cell.y, shop ? 7.0 : 4.5), -toEye, r), detail);
  }
  if (!shop && kind < 2) {
    // Blinds, some of them down.
    float b = hash2(ivec2(int(row.x) + int(code.z) * 31, int(row.y)), house + 17u);
    float down = b < 0.4 ? pane.w - (pane.w - pane.z) * b * 2.2 : 2.0;
    seenRoom = mix(seenRoom, vec3(0.5), step(down, fract(s.y)) * crisp);
  }
  o.glow = lamp * seenRoom * lit * glass * (shop ? 1.25 : 1.0);
  // A lit pane throws light on the sides of its opening.
  o.glow += lamp * wall * lit * reveal * 0.5;
  vec3 dark = vec3(0.018, 0.022, 0.03);
  o.base = mix(o.base, wall * 0.42, reveal);
  o.base = mix(o.base, dark, glass);
  // Lines between the panels, and the bands of a floor in a glass wall.
  if (kind != 2 && !shop) o.base *= 1.0 - 0.3 * facadeBand(g.y, 0.0, 0.03, px.y) * (1.0 - open);
  if (kind == 2 && !shop) o.glow *= 1.0 - 0.85 * facadeBand(s.y, 0.0, 0.2, px.y);
  o.glass = glass;
  vec2 hang = vec2(hash2(ivec2(row) + 401, house), hash2(ivec2(row) + 807, house)) - 0.5;
  o.normal = normalize(vec3(hang * 0.035 * (1.0 - smoothstep(0.2, 0.8, px.x)), 1.0));
  o.ao = mix(1.0, 0.62, reveal) * mix(0.55, 1.0, smoothstep(0.0, 2.5, size.y - uv.y));
  return o;
}
`;
