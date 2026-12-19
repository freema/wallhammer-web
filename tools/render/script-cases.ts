// Cases of check:render for the script interface of a page (`exposeScriptApi` of tools): a whole engine on the fake
// WebGL context of tools/post, its interface put on the global object and driven as a picture tool or an agent drives
// it: the version, readiness, views of an orbit and of a free rig through their own state, presets, clocks, weather,
// the members present only where they apply, the page's commands, `help()`, the shader check and taking it off again.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { ENGINE_VERSION } from '../../packages/wallhammer-web/src/base/version.ts';
import { FreeRig, PerspectiveOrbitRig } from '../../packages/wallhammer-web/src/camera/index.ts';
import { definePalette } from '../../packages/wallhammer-web/src/core/index.ts';
import { createEngine } from '../../packages/wallhammer-web/src/runtime/index.ts';
import { exposeScriptApi } from '../../packages/wallhammer-web/src/tools/index.ts';
import { fakeCanvas, installPageStandIns } from '../post/gl-trace.ts';
import { pass, type Result } from './result.ts';

const PACKAGE = new URL('../../packages/wallhammer-web/package.json', import.meta.url);

function engineOnFakeContext() {
  installPageStandIns();
  const canvas = fakeCanvas([], { width: 64, height: 48, lost: false, extensions: new Set() });
  const view = new PerspectiveOrbitRig({}, { state: { yawDeg: 30, pitchDeg: 20, distance: 50 } });
  return createEngine({
    canvas,
    view,
    palette: definePalette({ a: '#808080' }),
    background: [0.1, 0.1, 0.1],
    environment: { mode: 'day', site: { latitudeDeg: 50, longitudeDeg: 0, dayOfYear: 200, utcOffsetHours: 0 }, hour: 13 },
  });
}

async function scriptApi(): Promise<Result> {
  const engine = engineOnFakeContext();
  const g = globalThis as Record<string, unknown>;
  const api = exposeScriptApi(engine, {
    name: '__whCheck',
    presets: [{ name: 'low', yawDeg: 10, pitchDeg: 12, distance: 30 }],
    weathers: { rain: { cloudCover: 0.9, precipitation: 1 } },
    stats: () => ({ seed: 7 }),
    commands: { twice: { run: (x: number) => 2 * x, description: 'Doubles a number.', args: 'x' } },
  });
  assert.equal(g.__whCheck, api);
  const version = (JSON.parse(fs.readFileSync(PACKAGE, 'utf8')) as { version: string }).version;
  assert.equal(api.version, version);
  assert.equal(ENGINE_VERSION, version);
  assert.equal(api.contract, 1);
  assert.equal(api.kind, 'orbit');

  // Ready at the first frame drawn after the call; settled at once without streamed worlds.
  let ready = false;
  void api.ready.then(() => (ready = true));
  await Promise.resolve();
  engine.renderNow();
  await api.ready;
  assert.ok(ready);
  assert.equal(await api.settled(1000), true);
  assert.equal(api.isSettled(), true);

  // Views: a preset by name, then fields of the rig's own state; fields left out keep their values.
  api.setView!('low');
  assert.deepEqual(api.getView!(), { target: [0, 0, 0], yawDeg: 10, pitchDeg: 12, distance: 30 });
  api.setView!({ target: [1, 2, 3], distance: 40 });
  assert.deepEqual(api.getView!(), { target: [1, 2, 3], yawDeg: 10, pitchDeg: 12, distance: 40 });
  assert.throws(() => api.setView!('nowhere'), /no preset "nowhere"; the presets are low/);
  assert.throws(() => api.setView!({ target: [1, 2] as unknown as [number, number, number] }), /target must be \[x, y, z\]/);
  const free = new FreeRig();
  engine.setView(free as unknown as PerspectiveOrbitRig);
  assert.equal(api.kind, 'free');
  api.setView!({ position: [5, 6, 7], yawDeg: 90, pitchDeg: 10, rollDeg: 0 });
  const fv = api.getView!();
  assert.deepEqual(fv.position, [5, 6, 7]);
  assert.ok(Math.abs(fv.yawDeg! - 90) < 1e-9 && Math.abs(fv.pitchDeg! - 10) < 1e-9);

  // Clocks and weather, each drawn at once.
  api.setTime(12.5);
  assert.equal(engine.env.time.time, 12.5);
  api.setTimeOfDay!(5);
  assert.equal(engine.env.day.time, 5);
  assert.equal(engine.env.day.animating, false);
  api.setWeather!('rain');
  assert.equal(engine.env.weather.precipitation, 1);
  api.setWeather!({ fog: 0.3 });
  assert.equal(engine.env.weather.fog, 0.3);
  assert.equal(engine.env.weather.precipitation, 1);
  assert.throws(() => api.setWeather!('sun'), /no weather "sun"; the weathers are rain/);

  // Members present only where they apply, the page's own command, the numbers, the shader check.
  assert.equal('setTick' in api, false);
  assert.equal('marks' in api, false);
  assert.equal(api.twice(21), 42);
  const help = api.help();
  const names = help.map((m) => m.name);
  for (const n of ['version', 'ready', 'settled', 'setView', 'setTimeOfDay', 'setWeather', 'shaders', 'help', 'twice']) assert.ok(names.includes(n), `help lists ${n}`);
  assert.ok(!names.includes('setTick'), 'help does not list setTick without a simulation');
  assert.deepEqual(help.find((m) => m.name === 'twice'), { name: 'twice', args: 'x', description: 'Doubles a number.', from: 'page' });
  assert.match(help.find((m) => m.name === 'setWeather')!.description, /Weathers: rain\./);
  const stats = api.stats();
  assert.equal(stats.renderer, 'trace');
  assert.equal(stats.seed, 7);
  assert.equal(typeof stats.memory.textures, 'number');
  assert.deepEqual(api.shaders(), []);
  assert.throws(() => exposeScriptApi(engine, { install: false, commands: { help: { run: () => 0, description: 'no' } } }), /may not replace the member help/);

  // Presence is decided when the interface is made: a simulation with a system gives `setTick` (paused or not),
  // `simulation: false` takes it away, `timeOfDay: false` takes `setTimeOfDay` away.
  engine.sim.addSystem('count', () => {});
  engine.sim.pause();
  const withSim = exposeScriptApi(engine, { install: false });
  assert.equal(typeof withSim.setTick, 'function');
  withSim.setTick!(5);
  assert.equal(engine.sim.tick, 5);
  assert.equal(withSim.stats().tick, 5);
  assert.equal(typeof withSim.stats().state, 'string');
  const without = exposeScriptApi(engine, { install: false, simulation: false, timeOfDay: false });
  assert.equal('setTick' in without, false);
  assert.equal('setTimeOfDay' in without, false);
  assert.ok(!without.help().some((m) => m.name === 'setTick' || m.name === 'setTimeOfDay'));
  // A command of a built-in's name replaces it and is listed as the page's.
  const own = exposeScriptApi(engine, { install: false, commands: { setTime: { run: (s: number) => s * 2, description: 'Own time.', args: 'seconds' } } });
  assert.equal(own.setTime(3), 6);
  assert.equal(own.help().find((m) => m.name === 'setTime')?.from, 'page');
  for (const a of [withSim, without, own]) a.dispose();

  api.dispose();
  assert.equal('__whCheck' in g, false);
  engine.dispose();
  return pass(`${help.length} members listed; version ${api.version}; views of an orbit and a free rig, presets, clocks, weather and a command round-trip; setTick and setTimeOfDay present only where they apply; taken off the global again`);
}

export const SCRIPT_CASES: [string, () => Promise<Result>][] = [['script-api', scriptApi]];
