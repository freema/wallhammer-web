// The runtime mediator (Wallhammer Zero `eng_runtime`): one object that owns the init order, the frame and the
// shutdown. No container and no plugins: what the engine is made of is spelled out below, in order.
//
// Init:     simulation → environment → canvas and device → frame block from slots → renderer → environment link
//           → view size → input → frame loop
// A frame:  input hooks (they queue commands) → whole fixed ticks of the simulation → environment clocks
//           → extraction hooks (interpolated transforms into layer data) → environment frame → render
// Dispose:  the same in reverse.
//
// `HeadlessEngine` is the same object without canvas and GPU: it steps the simulation and the environment clocks,
// for tests and tools in plain Node. The simulation never reads anything the image side owns.

import { WorldRegistry } from './world-registry.ts';
import type { Disposer } from '../base/dispose.ts';
import type { RGB } from '../base/math.ts';
import type { View } from '../base/view.ts';
import type { EnvSlot } from '../base/env-slot.ts';
import { FrameLoop, bindOrbitInput, observeCanvasSize, syncCanvasSize, watchContextLoss } from '../platform/index.ts';
import type { Canvas, CanvasSizeTarget, LoopClock, OrbitControl, OrbitInputOptions } from '../platform/index.ts';
import { hexColor } from '../core/index.ts';
import type { Palette } from '../core/index.ts';
import { Device, createContext } from '../gpu/index.ts';
import type { DisplayGrade, PresentPass, ProgramFault } from '../gpu/index.ts';
import { Renderer } from '../render/index.ts';
import type { BloomOptions, Layer, RendererOptions, SceneBounds } from '../render/index.ts';
import { Environment, assembleFrameBlock, atmosphereSlot, cloudShadowSlot, skySlot } from '../env/index.ts';
import type { AtmosphereParams, EnvFrameBlock, EnvironmentConfig, SkyParams } from '../env/index.ts';
import { Simulation } from '../sim/index.ts';
import type { SimData, SimulationOptions, System } from '../sim/index.ts';
import { EnvironmentLink } from './environment-link.ts';
import { PrecipitationLayer, precipitationNeedsDepth } from './precipitation.ts';
import type { PrecipitationOptions } from './precipitation.ts';
import { SkyLayer } from './sky.ts';
import { AtmosphereLayer } from './atmosphere.ts';
import { CloudShadowLayer } from './cloud-shadows.ts';
import type { CloudShadowOptions } from './cloud-shadows.ts';
import { CloudVolumeLayer } from './cloud-volume.ts';
import type { CloudVolumeOptions } from './cloud-volume.ts';

export interface HeadlessEngineOptions {
  /** Simulation settings, or a simulation built beforehand. */
  sim?: SimulationOptions | Simulation;
  /** Environment settings, or an environment built beforehand. */
  environment?: EnvironmentConfig | Environment;
}

/** A view the engine can size to the canvas: any rig. */
export type EngineView = View & CanvasSizeTarget;

/**
 * Where `Engine.add` puts a layer in the drawing order. The stages draw in this order, each in the order its layers
 * were added, and the precipitation layer (`EngineOptions.precipitation`) draws between `clouds` and `overlay`:
 * - `'sky'`: first, behind everything: the engine's sky or atmosphere and its cloud-shadow layer, then backdrops.
 * - `'world'` (default): the scene: opaque layers first, then those that blend below the clouds (water).
 * - `'clouds'`: the engine's cloud volume, then layers seen through it or drawn over it (far air shells).
 * - `'overlay'`: last, after the precipitation: what lies on the lens or the screen (a waterline across the view).
 */
export type LayerStage = 'sky' | 'world' | 'clouds' | 'overlay';

/** Options of `Engine.add`. */
export interface AddLayerOptions {
  /** The stage; default `'world'`, or the stage of `before`. */
  stage?: LayerStage;
  /** Draw the layer just before this one (a layer of the renderer), in the stage of `before`. */
  before?: Layer;
}

/** The stages in drawing order; the precipitation has its own, between the clouds and the overlay. */
const STAGE_INDEX: Readonly<Record<LayerStage, number>> = { sky: 0, world: 1, clouds: 2, overlay: 4 };
const PRECIPITATION_STAGE = 3;

export interface EngineOptions<V extends EngineView> extends HeadlessEngineOptions {
  canvas: Canvas;
  view: V;
  /** The project's palette (`definePalette`); its row `sky` is the default `background`. */
  palette: Pick<Palette<string>, 'data' | 'keys' | 'color'>;
  /**
   * The background in full daylight: a colour, a `#rrggbb` hex or the name of a palette row. Default: the palette's row
   * `sky` (without one `createEngine` throws). The environment link sets the renderer's background from it at the
   * start of every frame, darkened at night (`EnvironmentLink.background`); change it with `Engine.setBackground`.
   */
  background?: RGB | string;
  /**
   * The extent of the scene (`renderer.bounds`), which the shadow map is fitted to. Leave it out when a streamed world
   * gives it (`StreamedWorld` sets it every frame) or the page sets `renderer.bounds` later; without bounds the
   * renderer draws only the background (and warns once in the console).
   */
  bounds?: SceneBounds;
  /** Environment slots of content and app; they shape the Frame block, so they are fixed at creation. */
  slots?: readonly EnvSlot<any, any>[];
  /** Renderer settings besides palette and frame slots (among them the depth mode, `depth`). */
  renderer?: Omit<RendererOptions, 'palette' | 'frameSlots'>;
  /**
   * Drag orbits and the wheel zooms (the view must be an orbit rig). `true`, or the options of `bindOrbitInput`
   * (`wheelFactor`, `draggingClass`; `onChange` runs after the engine has asked for a frame).
   */
  orbitControls?: boolean | Partial<OrbitInputOptions>;
  /**
   * The longest step of real time one loop frame feeds into the simulation and the clocks, in seconds (`FrameLoop`
   * `maxStepS`): after a slow frame or a return to the tab nothing jumps further. Default 0.1.
   */
  maxStepS?: number;
  /**
   * Adds the rain and snow layer (`PrecipitationLayer`, `Engine.precipitation`); it stays the last layer drawn. `true`
   * or the options: drops and flakes in the world round the eye, with splashes, rings and specks where they land. The
   * landing marks read the scene's depth, so in the standard depth mode the engine then draws the frame offscreen
   * (`RendererOptions.readableDepth`).
   */
  precipitation?: boolean | PrecipitationOptions;
  /**
   * Adds the sky (perspective views only): the sky slot in the Frame block and the sky layer, drawn first. `true` or
   * the sky's params. Materials get the haze on distant geometry by calling `aerialPerspective` from `<sky>`. Not
   * together with `atmosphere` (`createEngine` throws).
   */
  sky?: boolean | Partial<SkyParams>;
  /**
   * The sky's clouds read their noise from a texture of 256 KB instead of computing it in every pixel (default off):
   * for phones, whose graphics cards are slow at integer hashes. The clouds have other shapes than the ground's cloud
   * shadows then, so leave it off where both are seen together.
   */
  skyTile?: boolean;
  /**
   * Adds air as a shell around a sphere (perspective views only; default off): the atmosphere slot in the Frame block
   * and the atmosphere layer, drawn first. `true` for the default air, or its params (for a sphere of another size
   * spread `atmosphereFor(radiusM, heightM)` into them). The sphere is the renderer's `radialUp` sphere; without it
   * the ground is the plane `groundY`. Materials get the air in front of them by calling `atmosphereApply` and their
   * light from `atmosphereLight`, both from `<atmosphere>`. In the place of `sky`: both together throw.
   */
  atmosphere?: boolean | Partial<AtmosphereParams>;
  /**
   * A grade of the finished picture (`DisplayGrade`: exposure, lift, gain, gamma, saturation, contrast), applied when
   * the frame is shown. The engine keeps the object as `device.grade`: change its values at any time. In the standard
   * depth mode it makes the main target an offscreen one, as `RendererOptions.readableDepth` does. Default: none.
   */
  grade?: DisplayGrade;
  /** Reuse shader stages across pending program links on this device. Default off. */
  shareShaderStages?: boolean;
  /**
   * Cloud shadows from a texture (default off): the slot `cloudShadowSlot` in the Frame block and the layer that draws
   * the texture (`Engine.cloudShadows`). `cloudLight` then reads one texel where the texture reaches (a square of 24
   * cloud sizes around the eye) instead of computing the cloud pattern, and puts the shadow of a point above or below
   * the base surface along the light instead of straight down. Materials stay as they are. `true` or the options.
   */
  cloudShadows?: boolean | CloudShadowOptions;
  /**
   * Volumetric clouds (perspective views only; default off): the layer `CloudVolumeLayer` (`Engine.cloudVolume`), first
   * in the stage `'clouds'` of `add`: after every layer of the world, before the precipitation. With `sky` the sky
   * draws no flat cloud deck of its own. `true` or the options (the engine passes its atmosphere).
   */
  cloudVolume?: boolean | CloudVolumeOptions;
  /**
   * Upper limit of the canvas's pixels per CSS pixel. Default: none, the device's own pixel ratio. Below it the image
   * is drawn at fewer pixels and the browser scales it up to the canvas's CSS size; the view's `dpr` is the ratio in
   * effect. The samples per pixel are the renderer's option `samples`.
   */
  maxPixelRatio?: number;
  /** On a canvas resize, render at once instead of at the next browser frame (no stretched frame in between). */
  renderOnResize?: boolean;
  /** Called after every loop frame, e.g. for a status line. */
  onFrame?: () => void;
  /**
   * Survive a loss of the graphics context (default off). The device then keeps what every upload was made from
   * (`Device.retainUploads`: references to the uploaded arrays stay alive with their GPU objects) and, when the
   * browser hands a fresh context back, makes every program, buffer, mesh and texture again in place and draws a
   * frame. Nothing above the device has to take part.
   */
  contextRecovery?: boolean;
}

export class HeadlessEngine {
  readonly archetypes = new WorldRegistry();
  readonly sim: Simulation;
  readonly env: Environment;
  // Replaced, never changed in place, so a hook removed while the hooks run does not make the loop skip another.
  private inputs: readonly (() => void)[] = [];
  private extractors: readonly ((alpha: number) => void)[] = [];
  /** Conditions that keep the frame loop running (see `animateWhile`). */
  private keepAlive: readonly (() => boolean)[] = [];
  protected disposed = false;
  /**
   * Real seconds of the frame being made (0 on a frame after a rest, and in an image drawn without a frame of time:
   * `Engine.renderNow`, `settle`); read it in the input and extraction hooks.
   */
  frameSeconds = 0;

  constructor(o: HeadlessEngineOptions = {}) {
    this.sim = o.sim instanceof Simulation ? o.sim : new Simulation(o.sim);
    this.env = o.environment instanceof Environment ? o.environment : new Environment(o.environment);
  }

  /**
   * Runs at the start of every frame; turn input into commands here (`command`). Returns a function that removes the
   * hook (from the next frame on).
   */
  onInput(fn: () => void): Disposer {
    this.inputs = [...this.inputs, fn];
    return once(() => (this.inputs = without(this.inputs, fn)));
  }

  /**
   * Runs after the ticks of every frame, before rendering: read interpolated transforms (`alpha`) into layer data.
   * Returns a function that removes the hook (from the next frame on).
   */
  onExtract(fn: (alpha: number) => void): Disposer {
    this.extractors = [...this.extractors, fn];
    return once(() => (this.extractors = without(this.extractors, fn)));
  }

  /**
   * Keeps the frame loop drawing every frame while `fn` returns true (something the simulation and the environment
   * clocks do not own moves: a walking body, a following view), also while the simulation is paused. When it turns
   * true call `invalidate` once so the loop wakes up. Returns a function that removes the condition.
   */
  animateWhile(fn: () => boolean): Disposer {
    this.keepAlive = [...this.keepAlive, fn];
    return once(() => (this.keepAlive = without(this.keepAlive, fn)));
  }

  /** Whether a condition of `animateWhile` holds now. */
  protected keptAlive(): boolean {
    for (const fn of this.keepAlive) if (fn()) return true;
    return false;
  }

  /**
   * Registers a simulation system after the ones already registered (`Simulation.addSystem`). Returns a function that
   * removes it (`Simulation.removeSystem`; not during a tick: called there it throws and can be called again after
   * the tick). Systems define the simulation: a seek back replays past ticks with the systems registered now.
   */
  system(name: string, run: System): Disposer {
    this.sim.addSystem(name, run);
    return once(() => void this.sim.removeSystem(name, run));
  }

  /** Queues a command for the next tick. */
  command(kind: string, data: SimData = {}): void {
    this.sim.command(kind, data);
  }

  /** Input, ticks and clocks of one frame of `realSeconds`; returns whether anything moved. */
  protected advance(realSeconds: number): boolean {
    this.frameSeconds = realSeconds;
    for (const fn of this.inputs) fn();
    const ticks = this.sim.advance(realSeconds);
    let moved = ticks > 0 || (this.sim.animating && realSeconds > 0);
    for (const c of this.env.clocks) moved = c.advance(realSeconds) || moved;
    return moved;
  }

  /** Runs the extraction hooks with the simulation's current alpha. */
  extract(): void {
    const alpha = this.sim.alpha;
    for (const fn of this.extractors) fn(alpha);
  }

  /**
   * One whole frame of `seconds` without waiting for the browser: the input hooks, the simulation's ticks, the
   * environment clocks and the extraction hooks (headless: no image). Returns the ticks run.
   */
  step(seconds: number): number {
    const before = this.sim.tick;
    this.advance(seconds);
    this.extract();
    return this.sim.tick - before;
  }

  /** Pauses the animation clock (`env.time`) and sets it to `seconds`: wind, clouds, rain and snow hold still there. */
  setTime(seconds: number): void {
    this.env.time.pause();
    this.env.time.set(seconds);
  }

  /**
   * Pauses the day clock (`env.day`) and sets the hour of the day (0–24; wraps). The day clock starts paused at
   * `EnvironmentConfig.hour`; `env.day.play()` runs it at `hoursPerSecond`.
   */
  setTimeOfDay(hour: number): void {
    this.env.day.pause();
    this.env.day.set(hour);
  }

  /** Releases what the engine owns; the object is unusable afterwards. */
  dispose(): void {
    this.disposed = true;
    this.inputs = [];
    this.extractors = [];
    this.keepAlive = [];
  }
}

/**
 * `fn` that runs at most once (a remover called twice does nothing the second time). A call in which `fn` throws does
 * not count: the remover can be called again.
 */
function once(fn: () => void): Disposer {
  let done = false;
  return () => {
    if (done) return;
    fn();
    done = true;
  };
}

/** `list` without the first occurrence of `item`. */
function without<T>(list: readonly T[], item: T): readonly T[] {
  const i = list.indexOf(item);
  return i < 0 ? list : [...list.slice(0, i), ...list.slice(i + 1)];
}

/** Something that streams its content in, as `StreamedWorld`: `idle` when its picture is complete. */
export interface SettleWorld {
  readonly idle: boolean;
}

/** What `Engine.settle` and `Engine.isSettled` wait for besides the programs still compiling. */
export interface SettleOptions {
  /** Streamed worlds whose pictures must be complete (`StreamedWorld.idle`); a function for a list that changes. */
  worlds?: readonly SettleWorld[] | (() => readonly SettleWorld[]);
  /** A condition of the caller's own that must hold as well (content built elsewhere, a fade held at a time). */
  until?: () => boolean;
  /** `settle` only: longest wait in milliseconds; default 60 000. */
  timeoutMs?: number;
}

export class Engine<V extends EngineView = EngineView> extends HeadlessEngine {
  readonly canvas: Canvas;
  readonly device: Device;
  readonly block: EnvFrameBlock;
  readonly renderer: Renderer;
  readonly link: EnvironmentLink;
  private _view: V;
  readonly loop: FrameLoop;
  private readonly undo: (() => void)[] = [];
  /** The rain and snow layer (`EngineOptions.precipitation`), null without it. */
  readonly precipitation: PrecipitationLayer | null;
  /** The sky layer (and through it the sky slot), or null without `sky`. */
  readonly sky: SkyLayer | null;
  /** The atmosphere layer (and through it the atmosphere slot), or null without `atmosphere`. */
  readonly atmosphere: AtmosphereLayer | null;
  /** The layer that draws the cloud shadow texture (and through it its slot), or null without `cloudShadows`. */
  readonly cloudShadows: CloudShadowLayer | null;
  /** The volumetric clouds, or null without `cloudVolume`. */
  readonly cloudVolume: CloudVolumeLayer | null;
  /** The stage of every layer `add` placed (an index of `STAGE_INDEX`, or the precipitation's). */
  private readonly stageOf = new WeakMap<Layer, number>();
  private _maxPixelRatio: number | undefined;
  /** Watches the canvas size again with the current cap (`setMaxPixelRatio`). */
  private rewatchSize: () => void = () => {};
  /** The palette the background names a row of (`setBackground`). */
  private readonly palette: Pick<Palette<string>, 'keys' | 'color'>;

  constructor(o: EngineOptions<V>) {
    super(o);
    // Checked before anything is made that would have to be released.
    if (o.orbitControls && !('orbitPixels' in o.view)) throw new Error('Engine: orbitControls needs an orbit view');
    if (o.sky && o.atmosphere) throw new Error('Engine: sky and atmosphere exclude each other (the atmosphere is the sky of a sphere); give one');
    if (o.maxStepS !== undefined && !(o.maxStepS > 0 && Number.isFinite(o.maxStepS))) throw new Error(`Engine: maxStepS must be a positive number of seconds, not ${o.maxStepS}`);
    const background = backgroundColor(o.background, o.palette);
    this.palette = o.palette;
    this.canvas = o.canvas;
    this._view = o.view;
    // The depth mode is the renderer's option; the context has to know it, as a canvas for the reversed or the
    // logarithmic mode is created without its own depth buffer.
    // Precipitation with landing marks reads the depth, which a canvas in the standard mode cannot give.
    const precipitation = o.precipitation === true ? {} : o.precipitation ? o.precipitation : null;
    const readableDepth = (o.renderer?.readableDepth ?? false) || (precipitation !== null && precipitationNeedsDepth(precipitation, o.view)) || o.grade !== undefined;
    // Bloom and a present pass draw offscreen too: the canvas is then made without antialiasing and depth.
    const plainCanvas = readableDepth || (o.renderer?.bloom !== undefined && o.renderer.bloom !== false) || o.renderer?.present !== undefined;
    this.device = new Device(createContext(o.canvas, o.renderer?.depth ?? 'standard', o.renderer?.samples, plainCanvas));
    this.device.shareShaderStages = o.shareShaderStages ?? false;
    this._maxPixelRatio = o.maxPixelRatio;
    // From here on things are made that outlive a constructor that throws (listeners on the canvas, observers, objects
    // on the graphics card): a failure takes them away again before it is passed on.
    try {
      if (o.contextRecovery) {
        // Before the first upload: the device keeps only what is uploaded from now on.
        this.device.retainUploads = true;
        this.undo.push(
          watchContextLoss(o.canvas, {
            restored: () => {
              this.device.contextRestored();
              this.loop.invalidate();
            },
          }),
        );
      }
      const sky = o.sky ? skySlot(o.sky === true ? {} : o.sky) : null;
      const air = o.atmosphere ? atmosphereSlot(o.atmosphere === true ? {} : o.atmosphere) : null;
      const shade = o.cloudShadows ? cloudShadowSlot() : null;
      const engineSlots = [...(sky ? [sky] : []), ...(air ? [air] : []), ...(shade ? [shade] : [])];
      this.block = assembleFrameBlock(engineSlots.length > 0 ? [...(o.slots ?? []), ...engineSlots] : (o.slots ?? []));
      this.renderer = new Renderer(this.device, { ...o.renderer, ...(readableDepth ? { readableDepth } : {}), palette: o.palette.data(), frameSlots: this.block });
      // With stage sharing, queue graded presentation alongside the other offscreen programs.
      if (o.grade) this.device.grade = o.grade;
      if (o.bounds) this.renderer.bounds = o.bounds;
      this.link = new EnvironmentLink(this.renderer, this.env, { background, block: this.block });
      this.sky = sky ? new SkyLayer(this.renderer, sky, { clouds: !o.cloudVolume, tile: o.skyTile }) : null;
      if (this.sky) this.place(this.sky, STAGE_INDEX.sky);
      this.atmosphere = air ? new AtmosphereLayer(this.renderer, air) : null;
      if (this.atmosphere) this.place(this.atmosphere, STAGE_INDEX.sky);
      this.cloudShadows = shade ? new CloudShadowLayer(this.renderer, this.link, shade, o.cloudShadows === true ? {} : (o.cloudShadows as CloudShadowOptions)) : null;
      if (this.cloudShadows) this.place(this.cloudShadows, STAGE_INDEX.sky);
      const volume = o.cloudVolume === true ? {} : o.cloudVolume ? o.cloudVolume : null;
      this.cloudVolume = volume ? new CloudVolumeLayer(this.renderer, this.link, { atmosphere: this.atmosphere, ...volume }) : null;
      if (this.cloudVolume) this.place(this.cloudVolume, STAGE_INDEX.clouds);
      // The shadows on the ground from the volume's clouds.
      if (this.cloudShadows && this.cloudVolume) this.cloudShadows.source = this.cloudVolume;
      this.precipitation = precipitation ? new PrecipitationLayer(this.renderer, this.link, precipitation) : null;
      if (this.precipitation) this.place(this.precipitation, PRECIPITATION_STAGE);
      // Under a gap of the volumetric clouds the eye stays dry.
      if (this.precipitation && this.cloudVolume) this.precipitation.source = this.cloudVolume;

      // The loop drives one clock: this engine's frame. It is animating while the simulation or an environment clock
      // runs or a condition of `animateWhile` holds; in the last case every frame counts as moved, so the loop draws it
      // although no tick ran and no clock moved (a paused simulation under a walking body).
      const engine = this;
      // A frame of the loop advances the clock, then draws (`advance` sets `frameSeconds`); an image drawn without that
      // (`renderNow`, a resize) passes no time, so its extraction hooks see none.
      let advanced = false;
      const frameClock: LoopClock = {
        get animating(): boolean {
          if (engine.sim.animating) return true;
          for (const c of engine.env.clocks) if (c.animating) return true;
          return engine.keptAlive();
        },
        advance: (dt) => {
          advanced = true;
          return this.advance(dt) || this.keptAlive();
        },
        onChange: (listener) => {
          this.undo.push(this.sim.onChange(listener));
          for (const c of this.env.clocks) this.undo.push(c.onChange(listener));
          // A weather set through `env.setWeather` draws a frame like a clock that was set.
          this.undo.push(this.env.onWeatherChange(listener));
        },
      };
      // A light fade of the shadows changes the picture until it ends, also when nothing else moves.
      this.undo.push(this.animateWhile(() => this.renderer.shadowFading));
      this.loop = new FrameLoop({
        render: () => {
          if (!advanced) this.frameSeconds = 0;
          advanced = false;
          this.extract();
          this.renderer.render(this.view);
        },
        clocks: [frameClock],
        ...(o.onFrame ? { onFrame: o.onFrame } : {}),
        ...(o.maxStepS !== undefined ? { maxStepS: o.maxStepS } : {}),
      });

      // The canvas size goes to whichever view is current (`setView`), not only to the first one.
      const sizeTarget: CanvasSizeTarget = {
        get width(): number {
          return engine._view.width;
        },
        set width(w: number) {
          engine._view.width = w;
        },
        get height(): number {
          return engine._view.height;
        },
        set height(h: number) {
          engine._view.height = h;
        },
        get dpr(): number {
          return engine._view.dpr;
        },
        set dpr(d: number) {
          engine._view.dpr = d;
        },
      };
      const watchSize = (): Disposer => observeCanvasSize(o.canvas, sizeTarget, () => (o.renderOnResize ? this.loop.renderNow() : this.loop.invalidate()), this._maxPixelRatio);
      let unwatchSize = watchSize();
      this.rewatchSize = () => {
        unwatchSize();
        unwatchSize = watchSize();
      };
      this.undo.push(() => unwatchSize());
      if (o.orbitControls) {
        const orbitOptions = o.orbitControls === true ? {} : o.orbitControls;
        const onChange = orbitOptions.onChange;
        // The controls act only while the view they were made for is the current one (see `setView`).
        const orbit = o.view as unknown as OrbitControl;
        const gated: OrbitControl = {
          get dpr(): number {
            return orbit.dpr;
          },
          orbitPixels: (dx, dy) => {
            if ((engine._view as unknown) === orbit) orbit.orbitPixels(dx, dy);
          },
          zoomBy: (f) => {
            if ((engine._view as unknown) === orbit) orbit.zoomBy(f);
          },
        };
        this.undo.push(
          bindOrbitInput(o.canvas, gated, {
            ...orbitOptions,
            onChange: () => {
              this.loop.invalidate();
              onChange?.();
            },
          }),
        );
      }
    } catch (e) {
      while (this.undo.length > 0) this.undo.pop()!();
      this.device.dispose();
      throw e;
    }
  }

  /** The cap of the canvas's pixel ratio (`EngineOptions.maxPixelRatio`, `setMaxPixelRatio`), undefined for none. */
  get maxPixelRatio(): number | undefined {
    return this._maxPixelRatio;
  }

  /**
   * Changes the cap of the canvas's pixel ratio while running (undefined: no cap) and draws at the new size from the
   * next frame on. For a quality setting, or fed by a `PixelBudget`. Returns whether the cap changed.
   */
  setMaxPixelRatio(ratio: number | undefined): boolean {
    if (ratio !== undefined && !(ratio > 0)) throw new Error('setMaxPixelRatio: the ratio must be a positive number');
    if (ratio === this._maxPixelRatio) return false;
    this._maxPixelRatio = ratio;
    this.rewatchSize();
    this.loop.invalidate();
    return true;
  }

  /** The view the renderer draws through. */
  get view(): V {
    return this._view;
  }

  /**
   * Draws through another view from the next frame on (for example a following view while a body walks, and the
   * orbit view again afterwards). The new view takes the canvas size at once. `orbitControls` act only while the
   * view they were made for is the current one; other controls are the caller's to switch (`WalkInput.enabled`).
   * An engine made without a type argument (`Engine<EngineView>`) takes any view.
   */
  setView(view: V): void {
    if (view === this._view) return;
    view.width = this._view.width;
    view.height = this._view.height;
    view.dpr = this._view.dpr;
    this._view = view;
    this.loop.invalidate();
  }

  /**
   * Adds a layer to the renderer at the end of its stage (`LayerStage`; default `'world'`), or just before
   * `options.before` in that layer's stage. A layer already added is moved, the engine's own ones too:
   * - The sky behind the scene: `add(engine.sky, { before: water })` draws it only where nothing drawn before it has
   *   drawn (`SkyLayer.behindScene`), after the opaque layers instead of across the whole screen first; `before` is
   *   the first layer that blends or writes no depth (water, glass, particles); `{ stage: 'world' }` puts it after
   *   every layer of the world so far. The picture stays the same when every layer before it is opaque.
   *   `{ stage: 'sky' }` puts it back first.
   * - Water below the clouds: in `'world'` after the opaque layers. The clouds write no depth, so a layer drawn after
   *   them is laid over them even where they hide it; drawn before them it is covered from above as the ground is.
   * - The clouds earlier: `add(engine.cloudVolume, { before: layer })` draws them just before `layer` (the first that
   *   blends and should be seen through them); the layers of the world added later draw after them.
   * Throws when `before` is not a layer of the renderer, is in another stage than `options.stage`, or is the layer
   * itself, and for the precipitation layer, which keeps its place between the clouds and the overlay.
   */
  add(layer: Layer, options: AddLayerOptions = {}): void {
    if (layer === this.precipitation) throw new Error('Engine.add: the precipitation layer keeps its place between the clouds and the overlay');
    const before = options.before;
    const asked = options.stage === undefined ? undefined : STAGE_INDEX[options.stage];
    if (options.stage !== undefined && asked === undefined) throw new Error(`Engine.add: no stage '${options.stage}'; the stages are ${Object.keys(STAGE_INDEX).join(', ')}`);
    if (!before) {
      this.place(layer, asked ?? STAGE_INDEX.world);
      return;
    }
    if (before === layer) throw new Error('Engine.add: a layer cannot go before itself');
    if (!this.renderer.layers.includes(before)) throw new Error('Engine.add: `before` is not a layer of the renderer');
    const stage = this.stageOf.get(before) ?? asked ?? STAGE_INDEX.world;
    if (asked !== undefined && asked !== stage) throw new Error(`Engine.add: \`before\` is not in the stage '${options.stage}'`);
    this.renderer.remove(layer);
    this.stageOf.set(layer, stage);
    if (this.sky && layer === this.sky) this.sky.behindScene = stage !== STAGE_INDEX.sky;
    this.renderer.addBefore(layer, before);
  }

  /** Takes a layer out of the renderer (it stays the caller's to dispose). */
  remove(layer: Layer): void {
    this.renderer.remove(layer);
    this.stageOf.delete(layer);
  }

  /** Puts a layer at the end of a stage: just before the first layer of a later stage. */
  private place(layer: Layer, stage: number): void {
    const renderer = this.renderer;
    renderer.remove(layer);
    this.stageOf.set(layer, stage);
    if (this.sky && layer === this.sky) this.sky.behindScene = stage !== STAGE_INDEX.sky;
    const next = renderer.layers.find((l) => (this.stageOf.get(l) ?? -1) > stage);
    if (next) renderer.addBefore(layer, next);
    else renderer.add(layer);
  }

  /**
   * Sets the background in full daylight (`EngineOptions.background`: a colour, a `#rrggbb` hex or a palette row) and
   * asks for a frame. The environment link owns the renderer's `background` and sets it from this every frame.
   */
  setBackground(color: RGB | string): void {
    this.link.background = backgroundColor(color, this.palette);
    this.loop.invalidate();
  }

  /** Starts the frame loop: continuous while something moves, otherwise only on `invalidate`. */
  start(): void {
    this.loop.start();
  }

  stop(): void {
    this.loop.stop();
  }

  /** Asks for a frame at the browser's next tick. */
  invalidate(): void {
    this.loop.invalidate();
  }

  /**
   * Changes the settings of bloom (`Renderer.setBloom`; fields left out keep their value) and asks for a frame when
   * something changed; returns whether something did. Bloom itself is chosen when the engine is made
   * (`renderer.bloom`); without it nothing happens and the result is false.
   */
  setBloom(o: BloomOptions): boolean {
    const changed = this.renderer.setBloom(o);
    if (changed) this.loop.invalidate();
    return changed;
  }

  /**
   * Shows the frames through `pass` (a full-screen `PresentPass`, such as `PalettePass`), or as they are with null, and
   * asks for a frame when that changed something; returns whether it did (`Renderer.setPresentPass`). Where a pass will
   * be used, make the engine with one (`renderer.present`), so the canvas is made for it. The pass stays yours to
   * dispose.
   */
  setPresentPass(pass: PresentPass | null): boolean {
    const changed = this.renderer.setPresentPass(pass);
    if (changed) this.loop.invalidate();
    return changed;
  }

  /**
   * Renders right now with the current state (no ticks, no clock movement; the extraction hooks run with
   * `frameSeconds` 0). A frame asked for before it (`invalidate`, a clock or the weather that was set) is this one: no
   * second image follows.
   */
  renderNow(): void {
    syncCanvasSize(this.canvas, this.view, this.maxPixelRatio);
    this.loop.renderNow();
  }

  /**
   * One whole frame of `seconds` without waiting for the browser (`HeadlessEngine.step`: input hooks, ticks, clocks,
   * extraction), then the image. For a test, a tool or a scripted run that steps time by hand. Returns the ticks run.
   */
  override step(seconds: number): number {
    const ticks = super.step(seconds);
    this.renderer.render(this.view);
    return ticks;
  }

  /**
   * Checks every shader program made so far without throwing (`Device.checkPrograms`): the compile and link faults
   * with their logs and the source lines the logs name, also of programs no frame has drawn yet. Empty when all are
   * sound. A broken program still throws on its first use.
   */
  checkShaders(): ProgramFault[] {
    return this.device.checkPrograms();
  }

  /**
   * Whether the picture is complete now: no program is still compiling (`Device.compiling`), every world of
   * `options.worlds` is idle (`StreamedWorld.idle`) and `options.until` holds. Renders nothing.
   */
  isSettled(options: SettleOptions = {}): boolean {
    if (this.device.compiling() > 0) return false;
    const worlds = typeof options.worlds === 'function' ? options.worlds() : (options.worlds ?? []);
    for (const w of worlds) if (!w.idle) return false;
    return options.until?.() ?? true;
  }

  /**
   * Renders frames (`renderNow`: no ticks, no clock movement) until `isSettled(options)` holds, letting the page's
   * other work (workers' results, uploads) run between them, then one more frame so the picture shows the last
   * uploads. Resolves true, or false when `options.timeoutMs` (default 60 000) passed first. For a picture or a test
   * of a page whose content streams in or compiles in parallel; the frame loop goes on as before.
   */
  async settle(options: SettleOptions = {}): Promise<boolean> {
    const timeoutMs = options.timeoutMs ?? 60_000;
    const started = performance.now();
    for (;;) {
      this.renderNow();
      if (this.isSettled(options)) {
        this.renderNow();
        return true;
      }
      if (this.disposed || performance.now() - started >= timeoutMs) return false;
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  }

  /**
   * Stops the loop, detaches the observers and the input, takes every layer and every frame hook out of the renderer
   * and releases what the engine made itself: its own layers (sky, atmosphere, cloud shadows, cloud volume,
   * precipitation; each through its `dispose`, where it has one), bloom and the pass of `renderer.present`. Layers
   * added through `add` stay the caller's to dispose. The device stays: `engine.device.dispose()` afterwards deletes everything it made.
   */
  override dispose(): void {
    if (this.disposed) return;
    this.loop.stop();
    while (this.undo.length > 0) this.undo.pop()!();
    for (const layer of [...this.renderer.layers].reverse()) this.renderer.remove(layer);
    this.renderer.removeFrameHooks();
    // The engine's own layers in the reverse of the order they were made.
    const own: (Layer | null)[] = [this.precipitation, this.cloudVolume, this.cloudShadows, this.atmosphere, this.sky];
    for (const layer of own) layer?.dispose?.();
    this.renderer.disposePresentPass();
    this.renderer.bloom?.dispose();
    super.dispose();
  }
}

/** The daylight background of `EngineOptions.background`: a colour, a `#rrggbb` hex, a palette row, or the row `sky`. */
function backgroundColor(c: RGB | string | undefined, palette: Pick<Palette<string>, 'keys' | 'color'>): RGB {
  if (c !== undefined && typeof c !== 'string') return c;
  if (c !== undefined && c.startsWith('#')) return hexColor(c);
  const row = c ?? 'sky';
  if (!palette.keys.includes(row)) {
    throw new Error(c === undefined ? "Engine: no background given and the palette has no row 'sky'" : `Engine: background '${c}' is neither a #rrggbb colour nor a palette row (${palette.keys.join(', ')})`);
  }
  return palette.color(row);
}

/**
 * Creates the engine for a canvas: device, renderer, environment, view, simulation and the frame loop. The type of the
 * views is not taken from `options.view`: without a type argument the engine is an `Engine<EngineView>`, whose
 * `setView` takes any view. Give the type (`createEngine<PerspectiveOrbitRig | FollowRig>(…)`) to read `engine.view`
 * as one of those rigs; `setView` then takes only them.
 */
export function createEngine<V extends EngineView = EngineView>(options: EngineOptions<NoInfer<V>>): Engine<V> {
  return new Engine<V>(options);
}

/** Creates the same engine without canvas and GPU: simulation and environment only, stepped by `step`. */
export function createHeadlessEngine(options: HeadlessEngineOptions = {}): HeadlessEngine {
  return new HeadlessEngine(options);
}
