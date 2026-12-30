# Rolling example

A sphere on a table, 12 × 20 m: `RollingBody` over a `CollisionWorld` ([guide](../../packages/wallhammer-web/docs/rolling.md)).
Press anywhere, pull back and let go; the sphere sets off the other way, faster for a longer pull. It takes a launch only
at rest. A second finger takes the pull back.

- **The table.** One height function (`src/table.ts`) with a ridge and a bowl made of polynomials; rails, one of them
  turned, two posts and a wall with a gap as solids; a patch with a surface tag of its own that slows the sphere. The
  patch is drawn with an upright edge, while the sphere goes down into it over 25 cm.
- **The sliding box.** Moved before every step with `setBox` and `setSolidVelocity`, from the step count.
- **The look.** `toonMaterial` in three steps, `InkPass` for the outlines, a `BlobShadowLayer` disc under the sphere. The
  bounds of the scene are tight, since the thresholds of the outlines are shares of the depth range.
- **The view.** `SteppedOrthoRig.fitPoints` shows the whole table and turns it a quarter in a wide canvas.
- **The fingerprint.** On load the page makes a fixed run without drawing (`src/fixed-run.ts`) and shows its hash, also in
  the console as `rolling fingerprint: <hash>`. `pnpm check:walk` makes the same run in Node (`rolling-fingerprint`); the
  two must be equal.

It imports only `wallhammer-web`, without the content modules.

## Run

```sh
docker compose up -d     # from the repository root: one service serves every example
```

Then open <http://localhost:5281/rolling/>.

| Hash | Meaning |
| --- | --- |
| `launch=2,-6` | A launch at the start, m/s along x and z. |
| `steps=90` | Takes so many fixed steps at once and holds there, for a picture. |
| `fingerprint=0` | Leaves the fixed run out. |

`__wh.launch(vx, vz, steps?)`, `__wh.step(n)`, `__wh.hold(on)`, `__wh.putDown(x, z)` and `__wh.state()` do the same from
a script.
