import assert from 'node:assert/strict';
import { TEXTURE_UNITS } from '../../packages/wallhammer-web/src/base/texture-units.ts';
import { DEFAULT_DISPLAY_GRADE, Device } from '../../packages/wallhammer-web/src/gpu/device.ts';
import { Program, forgetContextExtensions } from '../../packages/wallhammer-web/src/gpu/gl.ts';
import { constant, fakeGl, OFF_RUNS, traceRuns } from '../post/gl-trace.ts';
import { pass, type Result } from './result.ts';

function context() {
  const log: string[] = [];
  const state = { width: 8, height: 8, lost: false, extensions: new Set<string>() };
  const gl = fakeGl(log, state);
  const calls = (name: string) => log.filter(line => line.startsWith(name + '('));
  return { gl, state, log, calls };
}

function sharedStages(): Result {
  const { gl, calls } = context();
  const first = new Program(gl, 'first', 'v', 'f', {}, true);
  const second = new Program(gl, 'second', 'v', 'f2', {}, true);
  assert.notEqual(first.handle, second.handle);
  assert.equal(calls('compileShader').length, 3);
  first.settle();
  assert.equal(calls('deleteShader').length, 1);
  second.settle();
  assert.equal(new Set(calls('deleteShader')).size, 3);
  assert.notEqual(first.loc('colour'), second.loc('colour'));
  forgetContextExtensions(gl);
  first.restore();
  second.restore();
  assert.equal(calls('compileShader').length, 6);
  first.settle();
  second.settle();
  assert.equal(new Set(calls('deleteShader')).size, 6);
  return pass('overlapping links share stages, retain independent uniforms and relink after restoration');
}

function failedStage(): Result {
  const { gl, calls } = context();
  let valid = false;
  const failing = new Proxy(gl, { get(target,key) {
    if (key === 'getProgramParameter') return () => valid;
    if (key === 'getUniformLocation') return () => null;
    return Reflect.get(target,key);
  } });
  const bad = new Program(failing, 'broken', 'v', 'bad', {}, true);
  const good = new Program(failing, 'good', 'v', 'good', {}, true);
  assert.throws(() => bad.settle(), /broken failed to link/);
  assert.equal(calls('deleteShader').length, 1);
  valid = true;
  good.set('absent', { float: 1 });
  assert.equal(calls('deleteShader').length, 3);
  assert.equal(calls('uniform1f').length, 0);
  return pass('a failed link releases only its own stages; absent uniforms issue no driver call');
}

function atlasUpload(): Result {
  const { gl, state, calls } = context();
  const device = new Device(gl);
  device.retainUploads = true;
  const bytes = new Uint8Array(4 * 3 * 4);
  const texture = device.createTexture({ data: bytes, width: 4, height: 3, format: 'rgba8' });
  device.updateRgba8Region(texture,bytes,4,1,1,2,2);
  const uploads = calls('texSubImage2D');
  assert.equal(uploads.length, 1);
  assert.match(uploads[0]!, /,0,1,1,2,2,.*?,20\)$/);
  assert.deepEqual(calls('pixelStorei').slice(-2), [4,0].map(n => `pixelStorei(${constant('UNPACK_ROW_LENGTH')},${n})`));
  assert.throws(() => device.updateRgba8Region(texture,bytes,4,3,2,2,1),RangeError);
  assert.throws(() => device.updateRgba8Region(texture,new Uint8Array(bytes),4,0,0,1,1),TypeError);
  state.lost = true;
  bytes[20] = 77;
  device.updateRgba8Region(texture,bytes,4,1,1,1,1);
  assert.equal(calls('texSubImage2D').length, 1);
  state.lost = false;
  device.contextRestored();
  device.updateRgba8Region(texture,bytes,4,1,1,1,1);
  assert.equal(calls('texSubImage2D').length, 2);
  device.deleteTexture(texture);
  assert.throws(() => device.updateRgba8Region(texture,bytes,4,0,0,1,1),TypeError);
  return pass('row stride, bounds, pixel-store state and the retained atlas survive restoration');
}

function interruptedUpload(): Result {
  const { gl, calls } = context();
  const failing = new Proxy(gl, { get(target, key) {
    if (key === 'texSubImage2D') return () => { throw new Error('upload interrupted'); };
    return Reflect.get(target, key);
  } });
  const device = new Device(failing);
  const bytes = new Uint8Array(16);
  const texture = device.createTexture({ data: bytes, width: 2, height: 2, format: 'rgba8' });
  device.texture(TEXTURE_UNITS.spare, texture);
  const binding = calls('bindTexture').at(-1);
  const other = (TEXTURE_UNITS.spare + 1) % 8;
  device.texture(other, null);
  const active = calls('activeTexture').at(-1);
  const atlas = device.createTexture({ data: bytes, width: 2, height: 2, format: 'rgba8' });
  assert.throws(() => device.updateRgba8Region(atlas, bytes, 2, 0, 0, 1, 1), /interrupted/);
  assert.equal(calls('bindTexture').at(-1), binding);
  assert.equal(calls('activeTexture').at(-1), active);
  assert.equal(calls('pixelStorei').at(-1), `pixelStorei(${constant('UNPACK_ROW_LENGTH')},0)`);
  return pass('interrupted uploads restore the bound texture, active unit and row length');
}

function gradedPresent(): Result {
  const { gl, calls } = context();
  const device = new Device(gl);
  device.shareShaderStages = true;
  const before = calls('linkProgram').length;
  device.grade = DEFAULT_DISPLAY_GRADE;
  assert.equal(calls('linkProgram').length, before);
  device.setReadableDepth(true);
  device.grade = DEFAULT_DISPLAY_GRADE;
  assert.equal(calls('linkProgram').length, before + 1);
  device.grade = null;
  device.grade = DEFAULT_DISPLAY_GRADE;
  assert.equal(calls('linkProgram').length, before + 1);
  return pass('a selected offscreen grade queues one link and reuses it across settings changes');
}

async function sharedTrace(): Promise<Result> {
  const root = new URL('../../packages/wallhammer-web/src/', import.meta.url);
  const plain = await traceRuns(root);
  const shared = await traceRuns(root, OFF_RUNS.map(run => ({ ...run, shareShaderStages: true })));
  const draws = (log: string[]) => log.filter(line => line.startsWith('draw'));
  const count = (log: string[]) => log.filter(line => line.startsWith('compileShader(')).length;
  assert.deepEqual(draws(shared), draws(plain));
  assert.ok(count(shared) < count(plain));
  return pass(`${draws(plain).length} matching draw calls, ${count(plain)} vs ${count(shared)} shader compilations`);
}

export const GPU_CASES: [string, () => Result | Promise<Result>][] = [
  ['gpu-shared-trace', sharedTrace],
  ['gpu-shared-stages', sharedStages], ['gpu-failed-stage', failedStage],
  ['gpu-atlas-upload', atlasUpload], ['gpu-atlas-interrupted', interruptedUpload], ['gpu-graded-present', gradedPresent],
];
