// Bloom: light past white spreads into a soft glow round it. A pass after the scene, owned by the renderer
// (`RendererOptions.bloom`). The main target is drawn in half floats (`Device.setSceneFormat('rgba16f')`), so what a
// material writes above 1 is kept; at the end of the frame its samples are resolved, the part above the threshold is
// taken into a chain of smaller images (bloom-plan.ts) and the copy to the canvas adds the glow before the grade and
// the clamp to 0–1 (a `PresentPass` of gpu).
//
// Without a half-float main target (no `EXT_color_buffer_float` / `EXT_color_buffer_half_float`, a driver that will not
// complete the target, also after a context loss in a context that lacks them) the pass does nothing and the frame is
// copied as without bloom. What the first context allowed is kept: a renderer made without half floats does not glow
// after a restore into a context that has them (its `emission` include was fixed when it was made).
//
// A pass of the project's own (`RendererOptions.present`) comes after this one: the composite then goes into a target
// of the device's and that pass draws it to the canvas (`Device.present(pass, after)`); see docs/rendering.md.

import type { View } from '../base/view.ts';
import type { ColorTarget, Device, GpuTimer, PresentPass, Program, SceneFormat, Texture } from '../gpu/index.ts';
import { FULLSCREEN_VS } from '../gpu/index.ts';
import type { UniformValue } from '../base/material.ts';
import { BLOOM_DOWN_FS, BLOOM_PREFILTER_FS, BLOOM_UP_FS, bloomCompositeFs } from './bloom-glsl.ts';
import { bloomBytes, bloomLevels, resolveBloom } from './bloom-plan.ts';
import type { BloomOptions, BloomSettings, LevelSize } from './bloom-plan.ts';

/**
 * What bloom did in the last frame and what it holds now (`BloomPass.stats`). `active` is work: whether the last frame
 * ran the chain. `levels`, `first` and `bytes` are memory: the chain allocated now. The two differ with strength 0 (the
 * chain of the current size is kept, nothing runs) and after a data frame; a chain that no longer fits (another size,
 * an `RGBA8` main target, a restore, `dispose`) is deleted and no longer counted.
 */
export interface BloomStats {
  /** True when the last frame added a glow (a half-float main target, `strength` above 0, the colour mode). */
  active: boolean;
  /** Colour format of the main target. */
  format: SceneFormat;
  /** The settings in effect. */
  settings: BloomSettings;
  /** Levels of the chain allocated now and the size of the first, `"w×h"` (0 and empty while none is). */
  levels: number;
  first: string;
  /** Bytes of the chain's targets allocated now. */
  bytes: number;
  /** Graphics-card time of the pass in ms (with `measure` and `EXT_disjoint_timer_query_webgl2`), or null. */
  gpuMs: number | null;
}

type U = Record<string, UniformValue>;

/** The chain's targets and the uniforms of every fill, made again when the size changes. */
interface Chain {
  width: number;
  height: number;
  /** Format of the targets, the main target's when the chain was made. */
  format: SceneFormat;
  sizes: LevelSize[];
  down: ColorTarget[];
  up: ColorTarget[];
  downU: U[];
  upU: U[];
}

/** The chain's targets are made again by the pass after a restore (its listener drops them), not by the device. */
const NOT_RESTORED = { restore: false } as const;

/** True when every target of the list has its texture (a restore that could not make one leaves it empty). */
function whole(targets: readonly ColorTarget[]): boolean {
  for (const t of targets) if (!t.textures[0]) return false;
  return true;
}

export class BloomPass implements PresentPass {
  private settings: BloomSettings;
  /** True when the main target holds floats: bloom can work (fixed when the renderer was made, see `active`). */
  readonly halfFloat: boolean;
  private readonly prefilter: Program;
  private readonly down: Program;
  private readonly up: Program;
  private composite: Program | null = null;
  private compositeGraded: Program | null = null;
  private chain: Chain | null = null;
  /** The first level of the last frame's chain, for `bind`. */
  private glow: Texture | null = null;
  private readonly mix: { vec3: [number, number, number] } = { vec3: [0, 0, 0] };
  private readonly glowTexel: { vec2: [number, number] } = { vec2: [0, 0] };
  private readonly cut: { vec3: [number, number, number] } = { vec3: [0, 0, 0] };
  private timer: GpuTimer | null = null;
  private lastActive = false;
  private disposed = false;
  private readonly unlisten: () => void;
  /**
   * Measures the pass on the graphics card (`BloomStats.gpuMs`) where the browser has timer queries. Off by default;
   * leave it off while a tool times whole frames.
   */
  measure = false;

  private readonly device: Device;

  constructor(device: Device, options: BloomOptions = {}) {
    this.device = device;
    this.settings = resolveBloom(options);
    this.halfFloat = device.sceneFormat !== 'rgba8';
    this.prefilter = device.program('bloom prefilter', FULLSCREEN_VS, BLOOM_PREFILTER_FS);
    this.down = device.program('bloom down', FULLSCREEN_VS, BLOOM_DOWN_FS);
    this.up = device.program('bloom up', FULLSCREEN_VS, BLOOM_UP_FS);
    // A restore leaves the chain's targets empty (they are not made again by the device): the whole chain is made
    // again at the next frame that uses it, or not at all.
    this.unlisten = device.onRestored(() => this.dropChain());
  }

  /** The settings in effect. */
  get options(): Readonly<BloomSettings> {
    return this.settings;
  }

  /**
   * Changes settings; fields left out keep their value. Returns true when something changed (the frame must be drawn
   * again: `Engine.setBloom` does that). A new `radius` or `resolution` remakes the chain at the next frame.
   */
  set(o: BloomOptions): boolean {
    const next = resolveBloom(o, this.settings);
    const s = this.settings;
    const changed = next.strength !== s.strength || next.threshold !== s.threshold || next.knee !== s.knee || next.radius !== s.radius || next.resolution !== s.resolution;
    if (next.radius !== s.radius || next.resolution !== s.resolution) this.dropChain();
    this.settings = next;
    return changed;
  }

  /**
   * Ends the frame: runs the chain over the resolved main target and shows the picture with the glow, or, where bloom
   * cannot work or adds nothing, shows it as `Device.present` does. `after`: a pass that draws the finished picture
   * to the canvas (`Renderer.presentPass`), with the glow and without.
   */
  present(view: View, after?: PresentPass): void {
    const device = this.device;
    const s = this.settings;
    this.lastActive = false;
    const c = this.chain;
    // A chain that no longer fits (another size, an `RGBA8` main target) is not kept for later.
    if (c && (c.width !== view.width || c.height !== view.height || c.format !== device.sceneFormat)) this.dropChain();
    if (this.disposed || s.strength <= 0 || !this.halfFloat || device.sceneFormat === 'rgba8') {
      device.present(after);
      return;
    }
    const scene = device.resolveScene(true);
    if (!scene) {
      device.present(after);
      return;
    }
    const chain = this.chainFor(view.width, view.height);
    if (!chain) {
      device.present(after);
      return;
    }
    if (this.measure) {
      this.timer ??= device.gpuTimer();
      this.timer?.begin();
    }
    this.cut.vec3[0] = s.threshold;
    this.cut.vec3[1] = s.knee;
    this.cut.vec3[2] = s.knee > 0 ? 1 / (2 * s.knee) : 0;
    // Down: the picture → the first level (with the threshold) → each next level.
    device.texture(0, scene);
    device.fill(chain.down[0]!, this.prefilter, chain.downU[0]!);
    for (let i = 1; i < chain.down.length; i++) {
      device.texture(0, chain.down[i - 1]!.textures[0]!);
      device.fill(chain.down[i]!, this.down, chain.downU[i]!);
    }
    // Up: each level plus the tent of the one below it, from the last to the first.
    for (let i = chain.up.length - 1; i >= 0; i--) {
      const low = i === chain.up.length - 1 ? chain.down[i + 1]! : chain.up[i + 1]!;
      device.texture(0, low.textures[0]!);
      device.texture(1, chain.down[i]!.textures[0]!);
      device.fill(chain.up[i]!, this.up, chain.upU[i]!);
    }
    device.texture(1, null);
    this.glow = (chain.up.length > 0 ? chain.up[0]! : chain.down[0]!).textures[0]!;
    const n = chain.sizes.length;
    this.mix.vec3[0] = s.strength / n;
    this.mix.vec3[1] = 1 / chain.width;
    this.mix.vec3[2] = 1 / chain.height;
    this.glowTexel.vec2[0] = 1 / chain.sizes[0]!.width;
    this.glowTexel.vec2[1] = 1 / chain.sizes[0]!.height;
    this.lastActive = true;
    device.present(this, after);
    if (this.measure) this.timer?.end();
  }

  /** Records a frame shown without the pass (the `data` mode), so `stats` describes the last frame. */
  skip(): void {
    this.lastActive = false;
  }

  /** `PresentPass`: the composite program, with the grade or without. */
  program(graded: boolean): Program {
    if (graded) return (this.compositeGraded ??= this.device.program('present (bloom, graded)', FULLSCREEN_VS, bloomCompositeFs(true)));
    return (this.composite ??= this.device.program('present (bloom)', FULLSCREEN_VS, bloomCompositeFs(false)));
  }

  /** `PresentPass`: the glow on unit 1 and the mix. */
  bind(program: Program): void {
    this.device.texture(1, this.glow);
    program.int('u_bloom', 1);
    program.set('u_bloomMix', this.mix);
    program.set('u_bloomTexel', this.glowTexel);
  }

  /** `PresentPass`: unit 1 empty again. */
  done(): void {
    this.device.texture(1, null);
  }

  /** What the last frame did. */
  stats(): BloomStats {
    const c = this.chain;
    return {
      active: this.lastActive,
      format: this.device.sceneFormat,
      settings: { ...this.settings },
      levels: c ? c.sizes.length : 0,
      first: c ? `${c.sizes[0]!.width}×${c.sizes[0]!.height}` : '',
      bytes: c ? bloomBytes(c.sizes, c.format === 'rg11b10f' ? 4 : 8) : 0,
      gpuMs: this.measure ? (this.timer?.ms ?? null) : null,
    };
  }

  /**
   * Deletes the chain's targets and the timer's queries (the programs stay with the device). `Engine.dispose` calls
   * it. Terminal: a renderer that keeps drawing with a disposed pass shows its frames as without bloom and makes no
   * chain again. Calling it twice does nothing more.
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.dropChain();
    this.timer?.dispose();
    this.timer = null;
    this.unlisten();
  }

  /** The chain for a drawing surface of this size, made when the size changed; null when a target cannot be made. */
  private chainFor(width: number, height: number): Chain | null {
    const c = this.chain;
    // A chain is used only whole: every target still has its texture.
    if (c && c.width === width && c.height === height && whole(c.down) && whole(c.up)) return c;
    this.dropChain();
    const s = this.settings;
    const sizes = bloomLevels(width, height, s);
    const device = this.device;
    const format = device.sceneFormat;
    const down: ColorTarget[] = [];
    const up: ColorTarget[] = [];
    const drop = (): null => {
      for (const t of [...down, ...up]) device.deleteColorTarget(t);
      return null;
    };
    for (const l of sizes) {
      const t = device.colorTarget(l.width, l.height, 1, format, NOT_RESTORED);
      if (!t) return drop();
      down.push(t);
    }
    for (let i = 0; i < sizes.length - 1; i++) {
      const t = device.colorTarget(sizes[i]!.width, sizes[i]!.height, 1, format, NOT_RESTORED);
      if (!t) return drop();
      up.push(t);
    }
    const downU: U[] = sizes.map((l, i) => {
      const src = i === 0 ? { width, height } : sizes[i - 1]!;
      const u: U = { u_src: { int: 0 }, u_srcTexel: { vec2: [1 / src.width, 1 / src.height] }, u_dstSize: { vec2: [l.width, l.height] } };
      if (i === 0) u.u_cut = this.cut;
      return u;
    });
    const upU: U[] = up.map((_, i) => {
      const low = sizes[i + 1]!;
      return { u_src: { int: 0 }, u_add: { int: 1 }, u_srcTexel: { vec2: [1 / low.width, 1 / low.height] }, u_dstSize: { vec2: [sizes[i]!.width, sizes[i]!.height] } };
    });
    this.chain = { width, height, format, sizes, down, up, downU, upU };
    return this.chain;
  }

  private dropChain(): void {
    const c = this.chain;
    if (!c) return;
    for (const t of [...c.down, ...c.up]) this.device.deleteColorTarget(t);
    this.chain = null;
    this.glow = null;
  }
}
