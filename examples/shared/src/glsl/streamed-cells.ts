// GLSL that the examples with streamed cells share, text for text: each constant is a piece without a trailing line
// break, put on a line of its own in a shader's template (`${LEVEL_TINT_GLSL}`). What a piece needs before it is in
// its comment. The pages differ in everything around these pieces, so each keeps its own programs.

/** The tint of a cell by its quadtree level, for the level view of a page (`mix(colour, levelTint(u_cellLevel), share)`). */
export const LEVEL_TINT_GLSL = /* glsl */ `vec3 levelTint(float level) {
  float k = mod(level, 6.0);
  return k < 1.0 ? vec3(1.0, 0.45, 0.4) : k < 2.0 ? vec3(1.0, 0.8, 0.35) : k < 3.0 ? vec3(0.5, 0.95, 0.45)
       : k < 4.0 ? vec3(0.4, 0.85, 1.0) : k < 5.0 ? vec3(0.6, 0.55, 1.0) : vec3(1.0, 0.5, 0.95);
}`;

/**
 * Position for patterns fixed to the world: under radial up relative to the centre of the sphere, so a pattern does
 * not move with the render origin. Needs the header.
 */
export const PATTERN_POS_GLSL = /* glsl */ `vec3 patternPos(vec3 worldPos) {
#ifdef WH_LOCAL_UP
  return worldPos - u_upCenter.xyz;
#else
  return worldPos;
#endif
}`;

/** The vertex inputs of an instanced object standing on a sphere's cell: its mesh and the instance's base, shape and colour. */
export const SPHERE_OBJECT_INPUTS_GLSL = /* glsl */ `in vec3 a_pos;
in vec3 a_normal;
in vec4 i_base;   // xyz base point (cell-local), w reach radius
in vec4 i_shape;  // x height, y turn about up, z width, w depth (0 = width)
in vec4 i_color;  // rgb colour, w variant
in float i_coarseShift; // metres along up to the base point on the coarser level`;

/**
 * Where such an object stands and how it is turned: `objectBase()` and `objectAxes(base)`. Needs the header (`localUp`,
 * `localFrame`), `SPHERE_PATCH_GLSL` of gen-core, `u_cellOffset` and `SPHERE_OBJECT_INPUTS_GLSL` before it.
 */
export const SPHERE_OBJECT_FRAME_GLSL = /* glsl */ `// Base point at the current blend between levels.
vec3 objectBase() {
  vec3 base = i_base.xyz + u_cellOffset;
  return base + localUp(base) * (i_coarseShift * spherePatchMorph(base));
}
// Axes of the object in the world: the local frame of the base, turned about its up.
mat3 objectAxes(vec3 base) {
  float c = cos(i_shape.y), s = sin(i_shape.y);
  return localFrame(base) * mat3(c, 0.0, -s, 0.0, 1.0, 0.0, s, 0.0, c);
}`;

/**
 * The outputs and `main` of such an object's vertex shader. Needs `<atmosphere>`, `SPHERE_OBJECT_FRAME_GLSL` and the
 * page's own `vec3 objectScale()` before it.
 */
export const SPHERE_OBJECT_VS_BODY_GLSL = /* glsl */ `out vec3 v_world;
out vec3 v_normal;
out vec3 v_color;
out float v_up;
out float v_variant;
out vec3 v_air;
out vec3 v_airThrough;
void main() {
  vec3 base = objectBase();
  mat3 axes = objectAxes(base);
  vec3 scale = objectScale();
  v_world = base + axes * (a_pos * scale);
  v_air = atmosphereAir(v_world, v_airThrough);
  // An object shrunk to nothing has no shape to take a normal from.
  v_normal = axes * normalize(a_normal / max(scale, vec3(1e-6)));
  v_color = i_color.rgb;
  v_up = a_pos.y;
  v_variant = i_color.w;
  gl_Position = u_viewProj * vec4(v_world, 1.0);
}`;
