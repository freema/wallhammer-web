// What `help()` says of the built-in members of the script interface, in the order it lists them.

/** A built-in member: its arguments as a script writes them and one line on what it does. */
export interface BuiltInMember {
  args: string;
  description: string;
}

export const BUILT_IN_MEMBERS: Readonly<Record<string, BuiltInMember>> = {
  contract: { args: '', description: 'The version of this interface\'s contract (a number); a tool can tell what it may call.' },
  version: { args: '', description: 'The version of the engine the page runs on.' },
  kind: { args: '', description: "The camera the engine draws through now: 'orbit', 'free', 'follow' or 'other'." },
  ready: { args: '', description: 'A promise: resolves after the first frame drawn once the page is ready. Await it first.' },
  settled: { args: 'timeoutMs = 60000', description: 'Renders frames until isSettled(); resolves true, or false when the time ran out. Await it before a picture.' },
  isSettled: { args: '', description: 'True when no shader program compiles, every streamed world is idle and the page has nothing pending.' },
  presets: { args: '', description: 'The named views of the page (setView takes one or its name).' },
  setView: { args: 'view | presetName', description: "Puts the camera at a view (getView's fields; fields left out keep their values) or at a named preset, and draws the frame." },
  getView: { args: '', description: "The current view: the rig's own fields (orbit: target, yawDeg, pitchDeg, distance; free: position, yawDeg, pitchDeg, rollDeg; follow: target, pivot, yawDeg, pitchDeg, distance, boom) and the page's." },
  setTime: { args: 'seconds', description: 'Pauses the animation clock at the given seconds and draws the frame.' },
  setTimeOfDay: { args: 'hour', description: 'Pauses the hour of the day at the given hour (0 to 24) and draws the frame.' },
  setTick: { args: 'tick', description: "Pauses the simulation, seeks it to the given tick (replaying from a checkpoint when going back) and draws the frame." },
  setWeather: { args: 'name | fields', description: 'Sets a named weather (over the default weather) or the given fields over the current weather, and draws the frame.' },
  stats: { args: '', description: "The last frame's numbers (triangles, draw calls, shadows, cpuMs), the graphics device (renderer), GPU memory, programs compiling, the simulation's tick and state hash where it has one, and the page's own fields." },
  measureFrame: { args: 'frames = 30', description: 'Milliseconds of one frame of the current view with the graphics work finished, averaged over the frames. Blocks.' },
  benchmark: { args: 'frames = 30', description: 'The same as measureFrame.' },
  profile: { args: 'frames = 20', description: 'The cost of the frame and of every layer on this graphics card (medians, spreads, per pass). Blocks.' },
  profileText: { args: 'frames = 20', description: 'profile() as a table of text.' },
  shaders: { args: '', description: 'Checks every shader program made so far without throwing: [{ label, stage, log, lines }] for each that failed, [] when all compile and link.' },
  hash: { args: '', description: 'The URL hash (without #) that opens the page in its current state.' },
  marks: { args: '', description: 'The marks of the page, notes pinned to points of the scene: list(), add(note), update(id, patch), goto(id), snapshot() and more.' },
  help: { args: '', description: 'This list: every member with its arguments and what it does.' },
  dispose: { args: '', description: "Takes the interface off the page's global object." },
};
