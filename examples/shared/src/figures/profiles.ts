// Movement profiles: how a figure carries its weight. Each pairs one of the engine's walker presets
// (`WALKER_PRESETS`: speeds and rates, a run-up, braking, a turn that widens with speed) with the gait's stride and
// lean (`GaitOptions`). A page builds its walker and its figure's gait from one profile and may switch between them
// (`Walker.retune` and a new gait).
//
//   default   `human`: brisk, with steps of the figure's own length and a moderate lean
//   heavy     `humanHeavy`: a loaded body, long slow steps and a deep lean
//   light     `humanLight`: quick, short steps and little lean

import { WALKER_PRESETS } from 'wallhammer-web/world';
import type { WalkerTuning } from 'wallhammer-web/world';

export interface MoveProfile {
  readonly name: string;
  /** The walker's numbers (over the page's own setup). */
  readonly walker: Readonly<WalkerTuning>;
  /** The gait's numbers: `GaitOptions.strideScale` and `GaitOptions.lean`. */
  readonly gait: { readonly strideScale: number; readonly lean: number };
}

export const MOVE_PROFILES: Readonly<Record<'default' | 'heavy' | 'light', MoveProfile>> = {
  default: {
    name: 'default',
    walker: WALKER_PRESETS.human,
    gait: { strideScale: 1, lean: 0.8 },
  },
  heavy: {
    name: 'heavy',
    walker: WALKER_PRESETS.humanHeavy,
    gait: { strideScale: 1.12, lean: 1.2 },
  },
  light: {
    name: 'light',
    walker: WALKER_PRESETS.humanLight,
    gait: { strideScale: 0.9, lean: 0.6 },
  },
};

/** The profile names in the order a key cycles them. */
export const MOVE_PROFILE_NAMES = ['default', 'heavy', 'light'] as const;
export type MoveProfileName = (typeof MOVE_PROFILE_NAMES)[number];

/** The profile of a name (a hash parameter), or the default one. */
export function moveProfile(name: string | null | undefined): MoveProfile {
  return (MOVE_PROFILES as Record<string, MoveProfile>)[name ?? ''] ?? MOVE_PROFILES.default;
}

/** The profile after `name` in `MOVE_PROFILE_NAMES`. */
export function nextMoveProfile(name: string): MoveProfile {
  const i = MOVE_PROFILE_NAMES.indexOf(name as MoveProfileName);
  return MOVE_PROFILES[MOVE_PROFILE_NAMES[(i + 1) % MOVE_PROFILE_NAMES.length]!];
}
