// The camera of a frame moved onto the grid of drawn pixels (`#snap=1`), an experiment against edges that crawl: the
// pivot is shifted along the view plane, by half a drawn pixel at most, so that from one picture to the next what
// stands at its distance moves by whole pixels. The step is counted from the last picture, not from the world's
// origin: under a camera that turns, a far origin would throw the grid about in every frame. Only things at the pivot's
// distance gain from it; under perspective nearer and farther ones move by other amounts, and a turn moves everything.
// The rig itself keeps its smooth values: `hold` changes them for the picture, `release` puts them back.

import type { FollowRig } from 'wallhammer-web/camera';
import type { Vec3 } from 'wallhammer-web/base';

export class PixelSnap {
  /** What the last `hold` moved the pivot by, metres: what goes with the camera is drawn shifted by the same. */
  readonly shift: Vec3 = [0, 0, 0];
  private readonly pivot: Vec3 = [0, 0, 0];
  private readonly last: Vec3 = [NaN, NaN, NaN];
  private yaw = 0;
  private held = false;
  private readonly rig: FollowRig;
  private readonly yawStepDeg: number;

  /** `yawStepDeg`: the heading turns in steps of this many degrees; 0 leaves it smooth. */
  constructor(rig: FollowRig, yawStepDeg: number) {
    this.rig = rig;
    this.yawStepDeg = yawStepDeg;
  }

  hold(): void {
    this.release();
    const { rig, pivot, shift, last } = this;
    this.held = true;
    this.yaw = rig.yawDeg;
    for (let i = 0; i < 3; i++) pivot[i] = rig.pivot[i]!;
    if (this.yawStepDeg > 0) rig.yawDeg = Math.round(rig.yawDeg / this.yawStepDeg) * this.yawStepDeg;
    if (Number.isNaN(last[0])) for (let i = 0; i < 3; i++) last[i] = pivot[i]!;
    const { right, up } = rig.axes();
    const px = rig.metresPerPixel;
    const off = (axis: Vec3): number => {
      const d = axis[0] * (pivot[0] - last[0]) + axis[1] * (pivot[1] - last[1]) + axis[2] * (pivot[2] - last[2]);
      return Math.round(d / px) * px - d;
    };
    const [dr, du] = [off(right), off(up)];
    for (let i = 0; i < 3; i++) {
      shift[i] = right[i]! * dr + up[i]! * du;
      rig.pivot[i] = last[i] = pivot[i]! + shift[i]!;
    }
  }

  release(): void {
    if (!this.held) return;
    this.held = false;
    this.rig.yawDeg = this.yaw;
    for (let i = 0; i < 3; i++) this.rig.pivot[i] = this.pivot[i]!;
  }

  /** The world was moved along z (the course begins again): the last picture's place goes with it. */
  moved(z: number): void {
    this.last[2] += z;
  }
}
