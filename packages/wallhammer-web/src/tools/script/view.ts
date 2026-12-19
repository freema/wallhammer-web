// The views of the script interface: which rig the engine draws through, its state as plain fields (`getView`) and a
// view put back through the rig's own `setState` (`setView`). The fields are the rigs' own state names, so a view a
// script read is a view it can set.

import { DEG } from '../../base/math.ts';
import type { Vec3 } from '../../base/math.ts';
import type { View } from '../../base/view.ts';
import { ChartFollowView, FollowRig, FreeRig, PerspectiveOrbitRig } from '../../camera/index.ts';
import type { FollowState, FreeState, OrbitState } from '../../camera/index.ts';
import type { ScriptKind, ScriptView } from './types.ts';

/** The rig behind a view: a following view on a sphere is its rig in chart coordinates. */
type Rig = PerspectiveOrbitRig | FreeRig | FollowRig;

function rigOf(view: View): Rig | null {
  if (view instanceof PerspectiveOrbitRig || view instanceof FreeRig || view instanceof FollowRig) return view;
  if (view instanceof ChartFollowView) return view.rig;
  return null;
}

/** The kind of camera a view is. */
export function viewKind(view: View): ScriptKind {
  const rig = rigOf(view);
  if (rig instanceof PerspectiveOrbitRig) return 'orbit';
  if (rig instanceof FreeRig) return 'free';
  if (rig instanceof FollowRig) return 'follow';
  return 'other';
}

/** Whether `setView` can put a view of this kind (one of the rigs). */
export const hasRig = (view: View): boolean => rigOf(view) !== null;

/** The rig's state as the fields of a `ScriptView`; empty for a view of the page's own. */
export function rigFields(view: View): ScriptView {
  const rig = rigOf(view);
  if (rig instanceof PerspectiveOrbitRig) return { ...rig.state() };
  if (rig instanceof FreeRig) return { ...rig.state(), rollDeg: rig.rollRad / DEG };
  if (rig instanceof FollowRig) return { ...rig.state() };
  return {};
}

function num(view: ScriptView, key: string): number | undefined {
  const v = view[key];
  if (v === undefined) return undefined;
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`setView: ${key} must be a finite number, not ${JSON.stringify(v)}`);
  return v;
}

function vec(view: ScriptView, key: string): Vec3 | undefined {
  const v = view[key];
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || v.length !== 3 || !v.every((x) => typeof x === 'number' && Number.isFinite(x))) {
    throw new Error(`setView: ${key} must be [x, y, z] in finite numbers, not ${JSON.stringify(v)}`);
  }
  return [v[0], v[1], v[2]];
}

/**
 * Puts the rig's fields of `view` onto the rig behind the engine's view, through its `setState` (an orbit clamps its
 * pitch and distance to its setup). Fields left out keep their values; fields of another kind of rig are ignored.
 */
export function applyRigFields(target: View, view: ScriptView): void {
  const rig = rigOf(target);
  if (rig instanceof PerspectiveOrbitRig) {
    const s: Partial<OrbitState> = {};
    const t = vec(view, 'target');
    if (t) s.target = t;
    const yaw = num(view, 'yawDeg');
    if (yaw !== undefined) s.yawDeg = yaw;
    const pitch = num(view, 'pitchDeg');
    if (pitch !== undefined) s.pitchDeg = pitch;
    const d = num(view, 'distance');
    if (d !== undefined) s.distance = d;
    rig.setState(s);
  } else if (rig instanceof FreeRig) {
    const s: Partial<FreeState> = {};
    const p = vec(view, 'position');
    if (p) s.position = p;
    const yaw = num(view, 'yawDeg');
    if (yaw !== undefined) s.yawDeg = yaw;
    const pitch = num(view, 'pitchDeg');
    if (pitch !== undefined) s.pitchDeg = pitch;
    rig.setState(s);
    const roll = num(view, 'rollDeg');
    if (roll !== undefined) rig.rollRad = roll * DEG;
  } else if (rig instanceof FollowRig) {
    const s: Partial<FollowState> = {};
    const t = vec(view, 'target');
    if (t) s.target = t;
    const pivot = vec(view, 'pivot');
    if (pivot) s.pivot = pivot;
    const yaw = num(view, 'yawDeg');
    if (yaw !== undefined) s.yawDeg = yaw;
    const pitch = num(view, 'pitchDeg');
    if (pitch !== undefined) s.pitchDeg = pitch;
    const d = num(view, 'distance');
    if (d !== undefined) s.distance = d;
    const boom = num(view, 'boom');
    if (boom !== undefined) s.boom = boom;
    rig.setState(s);
  }
}
