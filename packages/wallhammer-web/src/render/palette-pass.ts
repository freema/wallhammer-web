// The finished picture in a given list of colours with an ordered dither: a `PresentPass` over `paletteDither` of core.
// One full-screen draw with no texture or target of its own, so a context loss needs nothing here. Its cost is
// pixels × colours; it is meant for a picture drawn at few pixels and scaled up (`bindPixelSize` of platform).

import type { RGB } from '../base/math.ts';
import { PALETTE_DITHER_GLSL, hexColor, paletteDitherColors } from '../core/index.ts';
import { FULLSCREEN_VS, GRADE_GLSL, GRADE_UNIFORMS_GLSL } from '../gpu/index.ts';
import type { Device, PresentPass, Program } from '../gpu/index.ts';

export interface PalettePassOptions {
  /** The colours of the picture, 1 to 64: `#rrggbb` or three numbers 0–1, display values (sRGB). */
  colors: readonly (RGB | string)[];
  /**
   * How readily two colours are mixed by the dither, 0–1: 0 shows the nearest colour alone, low values dither thin seams
   * between flat areas, 1 mixes any two whose mean is nearest. Default 0.5.
   */
  dither?: number;
}

/** The copy to the canvas (`u_src`, one texel per pixel) mapped to the list, after the grade when `graded`. */
function paletteFs(graded: boolean): string {
  return /* glsl */ `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D u_src;
${graded ? GRADE_UNIFORMS_GLSL : ''}${PALETTE_DITHER_GLSL}out vec4 o_color;
void main() {
  vec3 c = texelFetch(u_src, ivec2(gl_FragCoord.xy), 0).rgb${graded ? ' * u_gradeLift.w' : ''};
${graded ? GRADE_GLSL : ''}  o_color = vec4(paletteDither(clamp(c, 0.0, 1.0), gl_FragCoord.xy), 1.0);
}`;
}

/**
 * Shows the picture in a list of colours: `createEngine({ renderer: { present: (device) => new PalettePass(device, {
 * colors }) } })`. Change it with `set` and ask for a frame.
 */
export class PalettePass implements PresentPass {
  private readonly device: Device;
  private plain: Program | null = null;
  private graded: Program | null = null;
  private table: Float32Array;
  private strength: number;

  constructor(device: Device, o: PalettePassOptions) {
    this.device = device;
    this.table = tableOf(o.colors);
    this.strength = strengthOf(o.dither ?? 0.5);
  }

  /** Colours in the list. */
  get count(): number {
    return this.table.length / 4;
  }

  /** How readily two colours are mixed (`PalettePassOptions.dither`). */
  get dither(): number {
    return this.strength;
  }

  /** Changes the list or the dither; what is left out keeps its value. The next frame shows it. */
  set(o: Partial<PalettePassOptions>): void {
    // Both are checked before either is taken.
    const table = o.colors ? tableOf(o.colors) : this.table;
    this.strength = o.dither === undefined ? this.strength : strengthOf(o.dither);
    this.table = table;
  }

  /** `PresentPass`: the program, with the grade or without. */
  program(graded: boolean): Program {
    if (graded) return (this.graded ??= this.device.program('present (palette, graded)', FULLSCREEN_VS, paletteFs(true)));
    return (this.plain ??= this.device.program('present (palette)', FULLSCREEN_VS, paletteFs(false)));
  }

  /** `PresentPass`: the list and the dither. */
  bind(program: Program): void {
    program.vec4v('u_paletteColors', this.table);
    program.int('u_paletteCount', this.count);
    program.float('u_paletteDither', this.strength);
  }

  /** `PresentPass`: nothing was bound. */
  done(): void {}

  /** Deletes the programs. A pass shown again afterwards makes them anew. */
  dispose(): void {
    if (this.plain) this.device.deleteProgram(this.plain);
    if (this.graded) this.device.deleteProgram(this.graded);
    this.plain = null;
    this.graded = null;
  }
}

const tableOf = (colors: readonly (RGB | string)[]): Float32Array => paletteDitherColors(colors.map((c) => (typeof c === 'string' ? hexColor(c) : c)));

function strengthOf(dither: number): number {
  if (!(dither >= 0 && dither <= 1)) throw new Error(`PalettePass: dither must be within 0–1, not ${dither}`);
  return dither;
}
