// Flicker of the shadows in the small scene examples/minimal-3d/shadow-steady.html, measured on the host's GPU (the
// dev container serves the examples at :5281). This tool opens the page for each setting, has it draw each phase
// frame by frame, counts the pixels that change and change back in the next frame, prints the numbers, takes a
// picture and, with --check, judges them.
//
//   node tools/shot/shadow-flicker.mjs                     every setting below, every phase
//   node tools/shot/shadow-flicker.mjs --check             the pass/fail run (the kinds full, static and blob)
//   options: --phases floor,still   --frames 150   --sun 0.125 (degrees a second)   --settings 'kind=full,kind=full&fade=0,shadows=single&step=0'   --out internal/shadow-flicker
//            --url http://127.0.0.1:5281/minimal-3d/shadow-steady.html   (CHROME_PATH: another Chrome)
//            --sheet 24   also saves, for the phase still, a sheet of that many frames in a row for each crop of
//            --crops '0,150,320,200;540,60,200,200' (x, y, width, height in the picture; default: tree shadows on
//            the left, the walking figure): the crops, and under them what changed from each frame to the next,
//            sixteen times as bright. A shadow that hops shows as one bright tile among dark ones.
//
// Per phase: blink (the share of the picture that changes and changes back in the next frame), the median share
// that changes from frame to frame and the jump (how far the frame that changed most stands out over that median: a
// shadow that steps with its light), move (the mean change of a pixel's brightness from frame to frame in levels of
// 255, with no threshold: its median, and how far the frame that moved most stands out over it), the frames that
// drew static casters into the map, the frames with an area in a light fade, the shadow pass's triangles and the
// time of a frame.
// The light fade (`fade` in a setting; the kinds full and static have it unless `fade=0`) blends a swinging light
// away too, so the planted fault is played with the fade off (`&fade=0` added to the setting): what it tests is this
// measurement, not the engine.
// Phases: floor (the sun rests, the camera stands: what the moving box alone changes), still (the sun moves), turn
// (the camera turns in place), walk (it walks), turnfloor and walkfloor (the same with the sun at rest), fault (the
// planted fault: the light swings ±0.15° in alternate frames). --check passes when, for each of its settings,
// standing under the moving sun flickers no more than `MAX_OVER_FLOOR` points of the picture over the floor on
// average with at most `MAX_BIG` more frames over 1 %, no frame jumps by more than `MAX_JUMP` points over the
// floor's, and the planted fault fails the same bounds (or the measurement is blind).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const HERE = path.dirname(fileURLToPath(import.meta.url));
function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}
const check = process.argv.includes('--check');
const URL_ = arg('url', 'http://127.0.0.1:5281/minimal-3d/shadow-steady.html');
const OUT = path.resolve(arg('out', path.join(HERE, '../../internal/shadow-flicker')));
const FRAMES = Number(arg('frames', '150'));
const SUN = arg('sun', '0.125');
const SHEET = Number(arg('sheet', '0'));
const CROPS = arg('crops', '0,150,320,200;540,60,200,200')
  .split(';')
  .map((c) => c.split(',').map(Number));
const SETTINGS = arg('settings', check ? 'kind=full,kind=static,kind=blob' : 'kind=full,kind=full&fade=0,kind=static,kind=static&fade=0,kind=blob,kind=off,shadows=cascades&step=0.1,shadows=cascades&step=0,shadows=single&step=0.1,shadows=single&step=0')
  .split(',')
  .map((s) => `${s}&sun=${SUN}`);
const PHASES = arg('phases', check ? 'floor,still,fault' : 'floor,still,turnfloor,turn,walkfloor,walk,fault').split(',');
const MAX_OVER_FLOOR = 0.05;
const MAX_BIG = 4;
/**
 * The most the jump of standing under the moving sun may be over the floor's, points of the picture. Measured
 * 2026-12-20 at a sun 16° high moving 0.125°/s: the kind full 1.05 (0 over a floor with the movers in view), static
 * 2.0, a map that follows the light in every frame 0.85 to 1.1, a map that steps by 0.1° 3.0. With the light fade
 * (`lightFadeS` 0.25, the kinds' default) the same day: full 1.34 against a floor of 1.65, static 0.10 against 0.10;
 * with the fade off (`fade=0`) full 1.62, static 1.98; at 0.5°/s full 1.22 and static 0.10 with the fade, 4.35 and
 * 4.07 without.
 */
const MAX_JUMP = 2.2;
const CHROME =
  process.env.CHROME_PATH ??
  ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find((p) => fs.existsSync(p));
if (!CHROME) {
  console.error('Chrome not found. Set CHROME_PATH.');
  process.exit(2);
}
fs.mkdirSync(OUT, { recursive: true });

/** Whether a phase is within the bounds of --check, against the floor of its setting. */
const steady = (r, floor) => r.blinkPct <= floor.blinkPct + MAX_OVER_FLOOR && r.bigBlinks <= floor.bigBlinks + MAX_BIG && r.jumpPct <= floor.jumpPct + MAX_JUMP;

/**
 * Runs in the page: plays `frames` frames of a phase and compares the pictures. A pixel flickers when its brightness
 * moved by more than 8 of 255 from one frame to the next and back in the one after.
 */
function measure(phase, frames, sheet, crops) {
  const T = 8;
  const steady = window.__steady;
  const canvas = document.querySelector('canvas');
  const probe = (window.__probe ??= document.createElement('canvas'));
  const ctx = probe.getContext('2d', { willReadFrequently: true });
  // The drawing buffer is still whole in the task that drew it.
  const luma = () => {
    probe.width = canvas.width;
    probe.height = canvas.height;
    ctx.drawImage(canvas, 0, 0);
    const d = ctx.getImageData(0, 0, probe.width, probe.height).data;
    const out = new Uint8Array(d.length / 4);
    for (let i = 0; i < out.length; i++) out[i] = (d[i * 4] * 54 + d[i * 4 + 1] * 183 + d[i * 4 + 2] * 19) >> 8;
    return out;
  };
  steady.hold(true);
  // A run-in, so the first frame of the phase (which draws everything) is not counted, and a light fade that the
  // change of the phase started (the sun went back to its first place) is over.
  for (let i = 0; i < 40; i++) steady.frame(phase, 0);
  for (let i = 0; i < 4; i++) steady.frame(phase, i);
  let a = luma();
  steady.frame(phase, 4);
  let b = luma();
  const r = { phase, frames, blinkPct: 0, maxBlinkPct: 0, bigBlinks: 0, changedPct: 0, medianChangedPct: 0, jumpPct: 0, jumpFrames: 0, moveMedian: 0, moveJump: 0, mapDraws: 0, fadeFrames: 0, shadowTriangles: 0, dynamicShadowTriangles: 0, cpuMs: 0, frameMs: 0 };
  const series = [];
  const moves = [];
  // The sheets: per crop a canvas of `sheet` tiles with the crop of each frame, and under them what changed since
  // the frame before, sixteen times as bright; and the mean change of each tile, levels of 255.
  const COLS = 8;
  const TILE = 240;
  const sheets = sheet > 0 && phase === 'still' ? crops.map(([x, y, w, h]) => {
    const th = Math.round((TILE * h) / w);
    const rows = Math.ceil(sheet / COLS);
    const c = document.createElement('canvas');
    c.width = COLS * TILE;
    c.height = rows * th * 2;
    const g = c.getContext('2d');
    g.fillStyle = '#000';
    g.fillRect(0, 0, c.width, c.height);
    return { x, y, w, h, th, rows, c, g, moved: [] };
  }) : [];
  let worst = -1;
  let worstPair = null;
  for (let i = 0; i < frames; i++) {
    steady.frame(phase, 5 + i);
    const s = steady.stats();
    // Frames in which more than the dynamic casters went into the map.
    if (s.shadowTriangles > s.dynamicShadowTriangles) r.mapDraws++;
    if (s.shadowFades > 0) r.fadeFrames++;
    r.shadowTriangles += s.shadowTriangles / frames;
    r.dynamicShadowTriangles += s.dynamicShadowTriangles / frames;
    r.cpuMs += s.cpuMs / frames;
    const c = luma();
    let blink = 0;
    let changed = 0;
    let moved = 0;
    for (let p = 0; p < c.length; p++) {
      const d1 = b[p] - a[p];
      const d2 = c[p] - b[p];
      moved += d2 < 0 ? -d2 : d2;
      if (d2 > T || d2 < -T) changed++;
      if ((d1 > T && d2 < -T) || (d1 < -T && d2 > T)) blink++;
    }
    const pct = (blink / c.length) * 100;
    r.blinkPct += pct / frames;
    r.maxBlinkPct = Math.max(r.maxBlinkPct, pct);
    if (pct > 1) r.bigBlinks++;
    r.changedPct += ((changed / c.length) * 100) / frames;
    series.push((changed / c.length) * 100);
    moves.push(moved / c.length);
    if (i < sheet) {
      for (const sh of sheets) {
        const tx = (i % COLS) * TILE;
        const row = Math.floor(i / COLS);
        sh.g.drawImage(canvas, sh.x, sh.y, sh.w, sh.h, tx, row * sh.th, TILE, sh.th);
        const img = ctx.createImageData(sh.w, sh.h);
        let sum = 0;
        for (let yy = 0; yy < sh.h; yy++) {
          for (let xx = 0; xx < sh.w; xx++) {
            const p = (sh.y + yy) * probe.width + sh.x + xx;
            const d = Math.abs(c[p] - b[p]);
            sum += d;
            const q = (yy * sh.w + xx) * 4;
            img.data[q] = img.data[q + 1] = img.data[q + 2] = Math.min(255, d * 16);
            img.data[q + 3] = 255;
          }
        }
        sh.moved.push(sum / (sh.w * sh.h));
        const part = document.createElement('canvas');
        part.width = sh.w;
        part.height = sh.h;
        part.getContext('2d').putImageData(img, 0, 0);
        sh.g.drawImage(part, 0, 0, sh.w, sh.h, tx, (sh.rows + row) * sh.th, TILE, sh.th);
      }
    }
    // The frame that changed most, kept as a picture of what changed (the difference, eight times as bright).
    if (changed > worst) {
      worst = changed;
      worstPair = [b, c];
    }
    a = b;
    b = c;
  }
  // The jump: how far the frame that changed most stands out over the usual frame of the phase. A shadow that steps
  // with its light changes the picture in one frame and not in those between; one that glides changes it evenly.
  const sorted = [...series].sort((x, y) => x - y);
  r.medianChangedPct = sorted[sorted.length >> 1];
  r.jumpPct = sorted[sorted.length - 1] - r.medianChangedPct;
  r.jumpFrames = series.filter((x) => x > r.medianChangedPct + 0.1).length;
  const sortedMoves = [...moves].sort((x, y) => x - y);
  r.moveMedian = sortedMoves[sortedMoves.length >> 1];
  r.moveJump = sortedMoves[sortedMoves.length - 1] - r.moveMedian;
  if (sheets.length) r.sheets = sheets.map((sh) => ({ crop: [sh.x, sh.y, sh.w, sh.h], moved: sh.moved, picture: sh.c.toDataURL('image/png') }));
  if (worstPair && phase === 'still') {
    const img = ctx.createImageData(probe.width, probe.height);
    for (let p = 0; p < worstPair[0].length; p++) {
      const v = Math.min(255, Math.abs(worstPair[1][p] - worstPair[0][p]) * 8);
      img.data[p * 4] = img.data[p * 4 + 1] = img.data[p * 4 + 2] = v;
      img.data[p * 4 + 3] = 255;
    }
    const out = document.createElement('canvas');
    out.width = probe.width;
    out.height = probe.height;
    out.getContext('2d').putImageData(img, 0, 0);
    r.jumpPicture = out.toDataURL('image/png');
  }
  // The time of a frame: the same frames again without reading them back, the GPU's work awaited once at the end.
  const t0 = performance.now();
  for (let i = 0; i < frames; i++) steady.frame(phase, 5 + i);
  ctx.drawImage(canvas, 0, 0);
  ctx.getImageData(0, 0, 1, 1);
  r.frameMs = (performance.now() - t0) / frames;
  steady.hold(false);
  return r;
}

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  // Headless Chrome otherwise renders in software. These switches enable the real GPU via ANGLE.
  args: ['--window-size=1000,760', '--hide-scrollbars', '--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=metal', '--enable-unsafe-swiftshader'],
});
const all = [];
const failures = [];
try {
  for (const setting of SETTINGS) {
    const page = await browser.newPage();
    await page.setViewport({ width: 1000, height: 760, deviceScaleFactor: 1 });
    const problems = [];
    page.on('console', (m) => {
      if (m.type() === 'error') problems.push(`[error] ${m.text()}`);
    });
    page.on('pageerror', (e) => problems.push(`[exception] ${e.message}`));
    await page.goto(`${URL_}?${setting}`, { waitUntil: 'load', timeout: 60000 });
    // On first load Vite pre-bundles dependencies and reloads the page itself. Hence a few attempts.
    for (let attempt = 0; ; attempt++) {
      try {
        await page.waitForFunction(() => window.__steady?.ready === true, { timeout: 30000 });
        break;
      } catch (e) {
        if (attempt >= 3 || !String(e).includes('context')) throw e;
        await new Promise((r) => setTimeout(r, 1500));
      }
    }
    const renderer = await page.evaluate(() => {
      const gl = document.createElement('canvas').getContext('webgl2');
      const ext = gl?.getExtension('WEBGL_debug_renderer_info');
      return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'unknown';
    });
    const byPhase = {};
    const name = setting.replace(/[^a-z0-9.]+/gi, '-');
    // The planted fault last, on the page with the light fade off (see the head of this file).
    const phases = [...PHASES.filter((p) => p !== 'fault'), ...PHASES.filter((p) => p === 'fault')];
    for (const phase of phases) {
      if (phase === 'fault' && !/(^|&)fade=/.test(setting)) {
        await page.goto(`${URL_}?${setting}&fade=0`, { waitUntil: 'load', timeout: 60000 });
        await page.waitForFunction(() => window.__steady?.ready === true, { timeout: 30000 });
      }
      const r = await page.evaluate(measure, phase, FRAMES, SHEET, CROPS);
      for (const [k, sh] of (r.sheets ?? []).entries()) {
        fs.writeFileSync(path.join(OUT, `${name}-sheet-${k}.png`), Buffer.from(sh.picture.split(',')[1], 'base64'));
        delete sh.picture;
        console.log(`${setting.padEnd(34)} sheet ${k} (crop ${sh.crop.join(',')}): change per frame, levels: ${sh.moved.map((m) => m.toFixed(2)).join(' ')}`);
      }
      if (r.jumpPicture) {
        fs.writeFileSync(path.join(OUT, `${name}-jump.png`), Buffer.from(r.jumpPicture.split(',')[1], 'base64'));
        delete r.jumpPicture;
      }
      byPhase[phase] = r;
      all.push({ setting, renderer, ...r });
      console.log(
        `${setting.padEnd(34)} ${phase.padEnd(9)} blink ${r.blinkPct.toFixed(3)} % (worst ${r.maxBlinkPct.toFixed(2)}, ${r.bigBlinks} over 1 %)  changed median ${r.medianChangedPct.toFixed(2)} % jump +${r.jumpPct.toFixed(2)} (${r.jumpFrames} frames)  move ${r.moveMedian.toFixed(3)} +${r.moveJump.toFixed(3)}  map ${r.mapDraws}/${r.frames}  fade ${r.fadeFrames}/${r.frames}  shadow tris ${Math.round(r.shadowTriangles)} (dyn ${Math.round(r.dynamicShadowTriangles)})  ${r.frameMs.toFixed(2)} ms`,
      );
      if (phase === 'still') await page.screenshot({ path: path.join(OUT, `${name}.png`), clip: { x: 0, y: 0, width: 960, height: 540 } });
    }
    if (problems.length) failures.push(`${setting}: the page reported ${problems.slice(0, 3).join(' | ')}`);
    if (check) {
      if (!steady(byPhase.still, byPhase.floor)) failures.push(`${setting}: standing under the moving sun is over the bounds (blink ${byPhase.still.blinkPct.toFixed(3)} % against a floor of ${byPhase.floor.blinkPct.toFixed(3)} %, ${byPhase.still.bigBlinks} frames over 1 %, a jump of ${byPhase.still.jumpPct.toFixed(2)} points against ${byPhase.floor.jumpPct.toFixed(2)})`);
      // Without a shadow map there is nothing for the swinging light to move: the fault is judged where a map is drawn.
      if (byPhase.fault.shadowTriangles > 0 && steady(byPhase.fault, byPhase.floor)) failures.push(`${setting}: the planted fault passes (blink ${byPhase.fault.blinkPct.toFixed(3)} %): the measurement is blind`);
    }
    await page.close();
  }
} finally {
  await browser.close();
}
fs.writeFileSync(path.join(OUT, check ? 'check.json' : 'results.json'), JSON.stringify(all, null, 1));
console.log(`numbers and pictures: ${OUT}`);
if (failures.length) {
  for (const f of failures) console.log(`FAIL ${f}`);
  process.exit(1);
}
if (check) console.log('shadow flicker: passed (the planted fault fails the same bounds)');
