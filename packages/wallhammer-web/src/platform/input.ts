// Control of a stepped view (typically a camera rig) by mouse, touch and keyboard. Only events and the view, no on-screen elements:
// the app draws its own buttons and panels and calls the same view methods.

import type { Disposer } from '../base/dispose.ts';

/** What the controls drive: a view with stepped zoom and rotation that can be panned by screen pixels. */
export interface ViewControl {
  /** Physical pixels per CSS pixel. */
  readonly dpr: number;
  readonly zoom: number;
  readonly rotation: number;
  panPixels(dx: number, dy: number): void;
  /** With `px`, `py` (physical pixels from the canvas's top-left corner) a view may keep what is under them in place. */
  setZoom(level: number, px?: number, py?: number): void;
  setRotation(step: number): void;
  /** Zooms by a factor (above 1 closer) around a point in physical pixels. Needed for `zoom: 'smooth'`. */
  zoomAt?(factor: number, px?: number, py?: number): void;
  /** Turns in a glide, for `turn: 'glide'`. */
  turnBy?(steps: number): void;
  /** Takes the speed of a flick, physical pixels per second, for `fling`. */
  fling?(vx: number, vy: number): void;
  /** Stops what moves the view by itself; called when a drag or a pinch begins. */
  hold?(): void;
}

/** A place of a pointer on the canvas. */
export interface PointerPlace {
  /** Physical pixels from the canvas's top-left corner, as `screenRay` takes them. */
  px: number;
  py: number;
  /** The same in CSS pixels, as the page's elements count. */
  x: number;
  y: number;
  /** The event it was read from. */
  event: PointerEvent;
}

/** One press offered to a `PointerTool`. */
export interface ToolGesture {
  /** Who has it: the tool, the camera, or nobody any more. */
  readonly holder: 'tool' | 'camera' | 'none';
  /** The camera has it: the tool takes it over (a long press, say); the tool's `move` and `end` follow. */
  claim(): void;
  /** The tool has it: the camera takes it over and pans from here. No `end` or `cancel` follows. */
  release(): void;
}

/**
 * Something that draws or drags on the canvas and shares the pointer with the camera. It is offered every press of one
 * finger, of a pen or of the mouse's primary button; two fingers and the other buttons are always the camera's.
 */
export interface PointerTool {
  /** A press. Return true to take it; otherwise the camera has it (and `gesture.claim()` can still take it later). */
  start(at: PointerPlace, gesture: ToolGesture): boolean;
  move?(at: PointerPlace, gesture: ToolGesture): void;
  /** The press ended. `tap`: it was short and stayed in place. */
  end?(at: PointerPlace, tap: boolean): void;
  /** The press was taken away: a second finger came down, or the browser took the pointer. Undo what was begun. */
  cancel?(): void;
}

/** Kind of view change: smooth movement (drag), or a jump (rotation, zoom, arrow step, reset). */
export type ViewChangeKind = 'pan' | 'step';

export interface CameraInputOptions {
  /**
   * Called after every view change. During 'pan' it fires often, so it is enough to request another frame; an app that
   * draws all the time leaves it out.
   */
  onChange?: (kind: ViewChangeKind) => void;
  /** Key 0: return to the default view. The app sets the view, `onChange` is called afterwards. */
  onHome?: () => void;
  /** Class the canvas gets for the duration of a drag (for the cursor). */
  draggingClass?: string;
  /** Arrow-key pan step in CSS pixels. */
  keyPanPx?: number;
  /** How many wheel units make one zoom level. Fine touchpad movements are accumulated. */
  wheelStep?: number;
  /** Where key listeners are attached, the default is the window. Null: none, for an app with keys of its own. */
  keyTarget?: Window | HTMLElement | null;
  /** A press that does not start a drag (e.g. Alt+click, which the app uses for something else). */
  ignorePointer?: (e: PointerEvent) => boolean;
  /**
   * What the wheel and `+`/`−` do. `'step'` (default): one level of the zoom table around the view centre.
   * `'step-at-pointer'`: one level around the pointer. `'smooth'`: any scale, around the pointer (`view.zoomAt`), and a
   * trackpad's pinch too.
   */
  zoom?: 'step' | 'step-at-pointer' | 'smooth';
  /** `zoom: 'smooth'`: factor per 100 wheel units and per press of `+`/`−`. Default 1.2. */
  zoomFactor?: number;
  /**
   * Two fingers pan and pinch; the ground between them stays there. Without `zoom: 'smooth'` a pinch steps the level.
   * The canvas gets the style `touch-action: none`. Default false: every finger drags.
   */
  twoFingers?: boolean;
  /** A short press that stayed in place: a finger, a pen or the primary button. A drag then starts only beyond `tapSlopPx`. */
  onTap?: (at: PointerPlace) => void;
  /** Longest tap in milliseconds. Default 300. */
  tapMs?: number;
  /** How far a press may wander and still be a tap, CSS pixels. Default 10 for a finger, 4 for a mouse or a pen. */
  tapSlopPx?: number;
  /** Shares the pointer with the camera. The secondary button then drags the view (its context menu stays closed). */
  tool?: PointerTool;
  /** The view runs out after a flick (`view.fling`). Default false. */
  fling?: boolean;
  /** Q and E: `'jump'` (default, `setRotation`) or `'glide'` (`view.turnBy`). */
  turn?: 'jump' | 'glide';
}

const noChange = (): void => {};

/**
 * Attaches the controls: drag pans, wheel and +/− step the zoom, Q/E rotate by a quarter turn,
 * arrows pan, 0 resets to home. Returns a function that detaches the controls again.
 *
 * Fingers, taps, zoom around the pointer and a tool that shares it are asked for one by one (`twoFingers`, `onTap`,
 * `zoom`, `tool`, `fling`, `turn`); without them the controls are as above.
 */
export function bindCameraInput(canvas: HTMLCanvasElement, view: ViewControl, options: CameraInputOptions): Disposer {
  const { onChange = noChange, onHome, keyPanPx = 80, wheelStep = 80 } = options;
  const keyTarget = options.keyTarget === undefined ? window : options.keyTarget;
  const abort = new AbortController();
  const signal = abort.signal;
  const zoom = options.zoom ?? 'step';
  const zoomFactor = options.zoomFactor ?? 1.2;
  if (zoom === 'smooth' && !view.zoomAt) throw new Error("bindCameraInput: zoom 'smooth' needs a view with zoomAt");
  if (options.turn === 'glide' && !view.turnBy) throw new Error("bindCameraInput: turn 'glide' needs a view with turnBy");
  if (options.fling && !view.fling) throw new Error('bindCameraInput: fling needs a view with fling');
  const gestures = options.twoFingers || options.onTap || options.tool || options.fling;
  if (gestures) bindGestures(canvas, view, options, signal);
  else bindDrag(canvas, view, options, signal);

  let wheelAcc = 0;
  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      if (zoom === 'smooth') {
        // Lines and pages (some mice in some browsers) as pixels. A trackpad's pinch comes as a wheel with Ctrl and
        // small steps, a hundredth of the scale each; a notched wheel turned with Ctrl held is kept from leaping.
        const delta = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1);
        const factor = e.ctrlKey ? Math.exp(-Math.max(-25, Math.min(25, delta)) / 100) : Math.pow(zoomFactor, -delta / 100);
        const at = placeOn(canvas, view.dpr, e.clientX, e.clientY);
        view.zoomAt!(factor, at[0], at[1]);
        onChange('pan');
        return;
      }
      wheelAcc += e.deltaY;
      if (Math.abs(wheelAcc) >= wheelStep) {
        if (zoom === 'step-at-pointer') {
          const at = placeOn(canvas, view.dpr, e.clientX, e.clientY);
          view.setZoom(view.zoom - Math.sign(wheelAcc), at[0], at[1]);
        } else view.setZoom(view.zoom - Math.sign(wheelAcc));
        wheelAcc = 0;
        onChange('step');
      }
    },
    { passive: false, signal },
  );

  keyTarget?.addEventListener(
    'keydown',
    (ev) => {
      const e = ev as KeyboardEvent;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      // Typing into fields and adjusting sliders with arrows does not move the view.
      const t = e.target;
      if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement) return;
      const pan = keyPanPx * view.dpr;
      const step = (by: number): void => (zoom === 'smooth' ? view.zoomAt!(by > 0 ? zoomFactor : 1 / zoomFactor) : view.setZoom(view.zoom + by));
      const turn = (by: number): void => (options.turn === 'glide' ? view.turnBy!(by) : view.setRotation(view.rotation + by));
      if (e.key === '+' || e.key === '=') step(1);
      else if (e.key === '-' || e.key === '_') step(-1);
      else if (e.key === 'q' || e.key === 'Q') turn(1);
      else if (e.key === 'e' || e.key === 'E') turn(-1);
      else if (e.key === '0' && onHome) onHome();
      else if (e.key === 'ArrowLeft') view.panPixels(pan, 0);
      else if (e.key === 'ArrowRight') view.panPixels(-pan, 0);
      else if (e.key === 'ArrowUp') view.panPixels(0, pan);
      else if (e.key === 'ArrowDown') view.panPixels(0, -pan);
      else return;
      e.preventDefault();
      onChange('step');
    },
    { signal },
  );

  return () => abort.abort();
}

/** The plain pointer part of `bindCameraInput`: whatever is pressed drags the view. */
function bindDrag(canvas: HTMLCanvasElement, view: ViewControl, options: CameraInputOptions, signal: AbortSignal): void {
  const { onChange = noChange, draggingClass = 'dragging' } = options;
  let dragging = false;
  let lastX = 0;
  let lastY = 0;
  canvas.addEventListener(
    'pointerdown',
    (e) => {
      if (options.ignorePointer?.(e)) return;
      dragging = true;
      lastX = e.clientX;
      lastY = e.clientY;
      canvas.setPointerCapture(e.pointerId);
      canvas.classList.add(draggingClass);
    },
    { signal },
  );
  canvas.addEventListener(
    'pointermove',
    (e) => {
      if (!dragging) return;
      view.panPixels((e.clientX - lastX) * view.dpr, (e.clientY - lastY) * view.dpr);
      lastX = e.clientX;
      lastY = e.clientY;
      onChange('pan');
    },
    { signal },
  );
  const stop = (): void => {
    dragging = false;
    canvas.classList.remove(draggingClass);
  };
  canvas.addEventListener('pointerup', stop, { signal });
  canvas.addEventListener('pointercancel', stop, { signal });
}

/** A point of the page as physical pixels from the canvas's top-left corner. */
function placeOn(canvas: HTMLCanvasElement, dpr: number, clientX: number, clientY: number): [number, number] {
  const box = canvas.getBoundingClientRect();
  return [(clientX - box.left) * dpr, (clientY - box.top) * dpr];
}

/** A pointer that is down on the canvas. */
interface Held {
  id: number;
  /** Where it is, CSS pixels of the page, and where it went down. */
  x: number;
  y: number;
  fromX: number;
  fromY: number;
  since: number;
  /** When it came to where it is. */
  t: number;
}

/** A pinch without smooth zoom steps the level when the fingers' distance has changed by this factor. */
const PINCH_STEP = 1.35;
/** The speed of a flick is taken over the last moves of this many milliseconds; slower ones do not run out. */
const FLICK_MS = 80;
const FLICK_MIN = 120;

/**
 * The pointer part of `bindCameraInput` with fingers told apart. One press at a time belongs to `one`: undecided (it may
 * still be a tap), the tool's or the camera's. A second finger ends that and the camera pans and zooms by the two.
 */
function bindGestures(canvas: HTMLCanvasElement, view: ViewControl, options: CameraInputOptions, signal: AbortSignal): void {
  const { onChange = noChange, onTap, tool, draggingClass = 'dragging', tapMs = 300 } = options;
  const held = new Map<number, Held>();
  /** The single press: whose it is, and whether it may still be a tap. */
  let holder: 'tool' | 'camera' | 'none' = 'none';
  let still = false;
  let primary = false;
  let panning = false;
  let pinchAcc = 0;
  let gesture: ToolGesture | null = null;
  /** The last moves of a pan: time and place. */
  let trail: { t: number; x: number; y: number }[] = [];

  const place = (e: PointerEvent): PointerPlace => {
    const [px, py] = placeOn(canvas, view.dpr, e.clientX, e.clientY);
    return { px, py, x: px / view.dpr, y: py / view.dpr, event: e };
  };
  const setPanning = (on: boolean): void => {
    if (on === panning) return;
    panning = on;
    canvas.classList.toggle(draggingClass, on);
  };
  const first = (): Held => held.values().next().value!;
  const startPan = (): void => {
    view.hold?.();
    setPanning(true);
    trail = [];
  };
  const drop = (): void => {
    holder = 'none';
    still = false;
    gesture = null;
  };

  if (options.twoFingers) {
    const before = canvas.style.touchAction;
    canvas.style.touchAction = 'none';
    signal.addEventListener('abort', () => (canvas.style.touchAction = before));
  }
  if (tool) canvas.addEventListener('contextmenu', (e) => e.preventDefault(), { signal });

  canvas.addEventListener(
    'pointerdown',
    (e) => {
      if (options.ignorePointer?.(e)) return;
      // Two fingers are enough; without `twoFingers` one is.
      if (held.size >= (options.twoFingers ? 2 : 1)) return;
      canvas.setPointerCapture(e.pointerId);
      held.set(e.pointerId, { id: e.pointerId, x: e.clientX, y: e.clientY, fromX: e.clientX, fromY: e.clientY, since: e.timeStamp, t: e.timeStamp });
      if (held.size === 2) {
        const wasTool = holder === 'tool';
        drop();
        if (wasTool) tool?.cancel?.();
        pinchAcc = 0;
        startPan();
        return;
      }
      // A finger on a view that runs out stops it; a flight or following goes on until the press becomes a drag.
      if (options.fling) view.fling!(0, 0);
      primary = e.button === 0;
      still = true;
      holder = 'camera';
      if (tool && primary) {
        const g: ToolGesture = {
          get holder() {
            return gesture === g ? holder : 'none';
          },
          claim() {
            if (gesture !== g || holder !== 'camera') return;
            holder = 'tool';
            setPanning(false);
          },
          release() {
            if (gesture !== g || holder !== 'tool') return;
            holder = 'camera';
            still = false;
            startPan();
          },
        };
        gesture = g;
        const took = tool.start(place(e), g);
        if (took) holder = 'tool';
      }
    },
    { signal },
  );

  canvas.addEventListener(
    'pointermove',
    (e) => {
      const p = held.get(e.pointerId);
      if (!p) return;
      const dx = e.clientX - p.x;
      const dy = e.clientY - p.y;
      if (held.size === 2) {
        if (dx === 0 && dy === 0) return;
        const [a, b] = [...held.values()] as [Held, Held];
        const other = a === p ? b : a;
        const was = Math.hypot(p.x - other.x, p.y - other.y);
        p.x = e.clientX;
        p.y = e.clientY;
        // The point between the fingers moves by half of what one finger does; around it the picture is scaled.
        view.panPixels((dx / 2) * view.dpr, (dy / 2) * view.dpr);
        const factor = Math.max(1, Math.hypot(p.x - other.x, p.y - other.y)) / Math.max(1, was);
        const [mx, my] = placeOn(canvas, view.dpr, (p.x + other.x) / 2, (p.y + other.y) / 2);
        if (options.zoom === 'smooth') view.zoomAt!(factor, mx, my);
        else {
          pinchAcc += Math.log(factor);
          if (Math.abs(pinchAcc) >= Math.log(PINCH_STEP)) {
            view.setZoom(view.zoom + Math.sign(pinchAcc), mx, my);
            pinchAcc = 0;
            onChange('step');
            return;
          }
        }
        onChange('pan');
        return;
      }
      if (still) {
        const slop = options.tapSlopPx ?? (e.pointerType === 'touch' ? 10 : 4);
        if (Math.hypot(e.clientX - p.fromX, e.clientY - p.fromY) > slop) still = false;
        // Without taps or a tool nothing has to be told apart: the drag starts with the first move.
        if (!onTap && !tool) still = false;
      }
      if (holder === 'tool') {
        p.x = e.clientX;
        p.y = e.clientY;
        tool!.move?.(place(e), gesture!);
        return;
      }
      if (still) {
        // The camera waits; the drag then starts from where it was told from a tap, without a leap.
        p.x = e.clientX;
        p.y = e.clientY;
        p.t = e.timeStamp;
        return;
      }
      if (!panning) startPan();
      // From where the finger was: a slow page hands over a whole flick in a move or two.
      if (trail.length === 0) trail.push({ t: p.t, x: p.x, y: p.y });
      p.x = e.clientX;
      p.y = e.clientY;
      p.t = e.timeStamp;
      if (dx === 0 && dy === 0) return;
      view.panPixels(dx * view.dpr, dy * view.dpr);
      trail.push({ t: e.timeStamp, x: e.clientX, y: e.clientY });
      while (trail.length > 2 && e.timeStamp - trail[0]!.t > FLICK_MS) trail.shift();
      onChange('pan');
    },
    { signal },
  );

  const up = (e: PointerEvent, cancelled: boolean): void => {
    const p = held.get(e.pointerId);
    if (!p) return;
    held.delete(e.pointerId);
    if (held.size === 1) {
      // One finger of two stayed: it goes on panning and is neither a tap nor the tool's.
      drop();
      holder = 'camera';
      primary = false;
      trail = [];
      const rest = first();
      rest.fromX = rest.x;
      rest.fromY = rest.y;
      rest.t = e.timeStamp;
      return;
    }
    const was = holder;
    const tap = still && !cancelled && e.timeStamp - p.since <= tapMs;
    drop();
    setPanning(false);
    if (was === 'tool') {
      if (cancelled) tool?.cancel?.();
      else tool?.end?.(place(e), tap);
      return;
    }
    if (cancelled) return;
    if (tap && primary) {
      onTap?.(place(e));
      return;
    }
    const from = trail[0];
    const last = trail[trail.length - 1];
    if (options.fling && from && last && last.t > from.t && e.timeStamp - last.t < FLICK_MS) {
      const k = 1000 / (last.t - from.t);
      const vx = (last.x - from.x) * k;
      const vy = (last.y - from.y) * k;
      if (Math.hypot(vx, vy) > FLICK_MIN) {
        view.fling!(vx * view.dpr, vy * view.dpr);
        onChange('pan');
      }
    }
  };
  canvas.addEventListener('pointerup', (e) => up(e, false), { signal });
  canvas.addEventListener('pointercancel', (e) => up(e, true), { signal });
}

/** What orbit controls drive: a view turned by dragging and zoomed by a factor. */
export interface OrbitControl {
  readonly dpr: number;
  orbitPixels(dx: number, dy: number): void;
  zoomBy(factor: number): void;
}

export interface OrbitInputOptions {
  /** Called after every view change. */
  onChange: () => void;
  /** Distance factor per 100 wheel units; default 1.15. */
  wheelFactor?: number;
  /** CSS class the canvas carries while a drag lasts; default `dragging`. */
  draggingClass?: string;
}

/** Attaches orbit controls: drag turns and tilts, the wheel zooms. Returns a function that detaches them. */
export function bindOrbitInput(canvas: HTMLCanvasElement, view: OrbitControl, options: OrbitInputOptions): Disposer {
  const { onChange, wheelFactor = 1.15, draggingClass = 'dragging' } = options;
  const abort = new AbortController();
  const signal = abort.signal;
  let dragging = false;
  let lastX = 0;
  let lastY = 0;
  canvas.addEventListener(
    'pointerdown',
    (e) => {
      dragging = true;
      lastX = e.clientX;
      lastY = e.clientY;
      canvas.setPointerCapture(e.pointerId);
      canvas.classList.add(draggingClass);
    },
    { signal },
  );
  canvas.addEventListener(
    'pointermove',
    (e) => {
      if (!dragging) return;
      view.orbitPixels((e.clientX - lastX) * view.dpr, (e.clientY - lastY) * view.dpr);
      lastX = e.clientX;
      lastY = e.clientY;
      onChange();
    },
    { signal },
  );
  const stop = (): void => {
    dragging = false;
    canvas.classList.remove(draggingClass);
  };
  canvas.addEventListener('pointerup', stop, { signal });
  canvas.addEventListener('pointercancel', stop, { signal });
  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      view.zoomBy(Math.pow(wheelFactor, e.deltaY / 100));
      onChange();
    },
    { passive: false, signal },
  );
  return () => abort.abort();
}
