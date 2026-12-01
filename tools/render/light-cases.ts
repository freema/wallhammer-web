// Cases of check:render for the clouds' light in a pass of one's own (`CLOUD_VOLUME_LIGHT_GLSL`,
// `CloudVolumeLayer.lightUniforms()`, `cloudVolumeLightUniforms` of runtime) and the decoding of the scene's depth
// alone (`SCENE_DEPTH_GLSL` of env). The GLSL is compiled by the `shaders` compose service and on the GPU, not here;
// these cases hold the text and the numbers it relies on.

import type { Result } from './result.ts';
import { fail, pass } from './result.ts';
import { runVolume } from './cloud-grid-cases.ts';

const SRC = new URL(process.env.RENDER_SRC ?? '../../packages/wallhammer-web/src/', import.meta.url);
const at = (p: string): Promise<Record<string, any>> => import(new URL(p, SRC).href) as Promise<Record<string, any>>;

/** The published light is the text the volume's march lights its clouds with, and declares what the docs name. */
async function lightText(): Promise<Result> {
  const runtime = await at('runtime/index.ts');
  const text: unknown = runtime.CLOUD_VOLUME_LIGHT_GLSL;
  if (typeof text !== 'string') return fail('no CLOUD_VOLUME_LIGHT_GLSL in runtime');
  const r = await runVolume(320, 180, 0.5, true);
  const march = r.sources.find((s) => s.label === 'cloud volume march');
  if (!march) return fail('no march program');
  const problems: string[] = [];
  // The resolved program keeps the snippet's lines in order (includes are expanded before it, not inside it).
  const lines = text.split('\n').filter((l) => l.trim() !== '');
  let from = 0;
  for (const l of lines) {
    const k = march.fs.indexOf(l, from);
    if (k < 0) {
      problems.push(`the march does not have the line "${l.trim()}"`);
      break;
    }
    from = k + l.length;
  }
  for (const sig of ['void cvLightAt(vec3 rel, vec3 world)', 'vec3 cvPhases(vec3 dir)', 'vec3 cvSampleLight(float tau, float d, float h, vec3 weather, vec3 ph, float cosT)', 'uniform vec4 u_cvLook;', 'uniform vec4 u_cvLit;', 'uniform vec4 u_cvShade;']) {
    if (!text.includes(sig)) problems.push(`no "${sig}"`);
  }
  // It reads no texture and no uniform of the volume's march besides its own three.
  const uniforms = [...text.matchAll(/uniform\s+\w+\s+(\w+)\s*;/g)].map((m) => m[1]);
  if (uniforms.join(',') !== 'u_cvLook,u_cvLit,u_cvShade') problems.push(`uniforms ${uniforms.join(', ')}`);
  for (const u of ['u_cvRef', 'u_cvSlab', 'u_cvShape', 'u_cvWeather', 'u_cvScale', 'sampler']) if (text.includes(u)) problems.push(`it reads ${u}`);
  if (problems.length) return fail(problems.join('; '));
  return pass(`CLOUD_VOLUME_LIGHT_GLSL: ${lines.length} lines, all in the march's program in order; cvLightAt, cvPhases, cvSampleLight; uniforms u_cvLook, u_cvLit, u_cvShade only`);
}

/** The binder: the uniforms of the volume's own frame, and the same without a volume. */
async function lightUniforms(): Promise<Result> {
  const runtime = await at('runtime/index.ts');
  if (typeof runtime.cloudVolumeLightUniforms !== 'function') return fail('no cloudVolumeLightUniforms in runtime');
  const problems: string[] = [];
  const gains: string[] = [];
  const style = { edge: 1.4, selfShadow: 0.8, even: 0.2, lit: [1.1, 1.0, 0.9] as const, shade: [0.9, 1.0, 1.2] as const };
  for (const cover of [0, 0.5, 0.85]) {
    for (const st of [null, style]) {
      const r = await runVolume(320, 180, 0.5, true, undefined, (engine) => {
        engine.env.weather.cloudCover = cover;
        if (st) engine.cloudVolume.style = { ...st };
        engine.after = () => ({ light: engine.cloudVolume.lightUniforms(), style: engine.cloudVolume.style, cover: engine.link?.frame?.cloudCover });
      });
      const after = r.after as { light: Record<string, any>; style: any; cover: number | undefined } | undefined;
      if (!after || !r.march) {
        problems.push(`cover ${cover}: no frame`);
        continue;
      }
      const m = r.march.uniforms as Record<string, any>;
      const L = after.light;
      const tag = `cover ${cover}${st ? ', a style' : ''}`;
      if (!st) gains.push(`${cover}: ${Number(L.u_cvLook.vec4[1]).toFixed(3)}`);
      // The march's gain and ambient gain (u_cvLook.yz) and the style are those of lightUniforms.
      if (L.u_cvLook.vec4[1] !== m.u_cvLook.vec4[1] || L.u_cvLook.vec4[2] !== m.u_cvLook.vec4[2]) problems.push(`${tag}: lightUniforms' gain ${L.u_cvLook.vec4} against the march's ${m.u_cvLook.vec4}`);
      for (const u of ['u_cvLit', 'u_cvShade']) if (JSON.stringify(L[u]) !== JSON.stringify(m[u])) problems.push(`${tag}: ${u} ${JSON.stringify(L[u])} against the march's ${JSON.stringify(m[u])}`);
      // Without a volume: the same numbers from the style and the frame's cover.
      const frameCover = after.cover ?? cover;
      const pure = runtime.cloudVolumeLightUniforms(after.style, frameCover);
      if (JSON.stringify(pure) !== JSON.stringify(L)) problems.push(`${tag}: cloudVolumeLightUniforms ${JSON.stringify(pure)} ≠ lightUniforms ${JSON.stringify(L)}`);
    }
  }
  const d = runtime.cloudVolumeLightUniforms();
  if (JSON.stringify(d.u_cvLit) !== JSON.stringify({ vec4: [0, 0, 0, 0] }) || JSON.stringify(d.u_cvShade) !== JSON.stringify({ vec4: [0, 0, 0, 0] }) || d.u_cvLook.vec4[1] !== 1) problems.push(`defaults ${JSON.stringify(d)}`);
  if (new Set(gains.map((g) => g.split(': ')[1])).size < 2) problems.push(`the gain does not follow the cover (${gains.join(', ')})`);
  if (problems.length) return fail(problems.slice(0, 5).join('; '));
  return pass(`lightUniforms() carries the march's own gain and style (gain by cover ${gains.join(', ')}; the default and another style); cloudVolumeLightUniforms(style, cover) gives the same numbers without a volume; its defaults change nothing (gain 1 at no cover)`);
}

/** The depth decoding alone is the cloud model's own, renamed. */
async function sceneDepth(): Promise<Result> {
  const env = await at('env/index.ts');
  const text: unknown = env.SCENE_DEPTH_GLSL;
  if (typeof text !== 'string') return fail('no SCENE_DEPTH_GLSL in env');
  const body = (src: string, name: string): string | null => {
    const k = src.indexOf(`float ${name}(float depth, vec4 map) {`);
    if (k < 0) return null;
    const end = src.indexOf('\n}\n', k);
    return src.slice(src.indexOf('{', k), end + 2);
  };
  const a = body(text, 'sceneDepthDistance');
  const b = body(env.CLOUD_VOLUME_GLSL, 'cloudVolumeDepthDistance');
  if (!a || !b) return fail(`function not found (standalone ${a ? 'yes' : 'no'}, in the model ${b ? 'yes' : 'no'})`);
  if (a !== b) return fail(`the bodies differ:\n${a}\n---\n${b}`);
  if (/uniform|#include|u_/.test(text)) return fail('SCENE_DEPTH_GLSL needs more than itself');
  return pass('sceneDepthDistance(depth, map) has the body of cloudVolumeDepthDistance in CLOUD_VOLUME_GLSL (its CPU twin pinned by the golden recipe "env cloud volume history"), and needs no uniform or include');
}

export const LIGHT_CASES: [string, () => Promise<Result>][] = [
  ['light-glsl-text', lightText],
  ['light-uniforms', lightUniforms],
  ['light-scene-depth', sceneDepth],
];
