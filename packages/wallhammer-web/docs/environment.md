# The environment

The environment is everything in the picture that does not belong to one object: the time of day, the sun and the moon, the sky, the weather, the wind, the clouds and their shadows, fog, the seasons and snow. [Rendering](rendering.md) has the renderer, the passes and the shadow map.

## What the environment is

| Part | Entry | What it does |
| --- | --- | --- |
| `Environment` | `wallhammer-web/env` | Holds the settings and two clocks. `frame(view)` computes one `FrameEnvironment`: light direction and colours, sky colours, wind, clouds, weather. It draws nothing. |
| `EnvironmentLink` | `wallhammer-web/runtime` | Every frame calls `env.frame(view)`, hands the light direction and the background to the renderer and writes every environment slot into the Frame block. |
| Environment slots (`EnvSlot`) | `wallhammer-web/base` | Turn the frame into what content needs: the sky, the atmosphere, a cloud cover by place, the season, snow, your own values. See [Environment slots](#environment-slots). |

The drawing layers are in `runtime`: `SkyLayer`, `AtmosphereLayer`, `PrecipitationLayer`, `CloudShellLayer`, `CloudVolumeLayer`, `CloudShadowLayer` and `CloudWeatherMap`. Everything else reaches the screen through materials that include `<lighting>` ([Shaders](#shaders)).

`createEngine` builds the environment, the link and the layers its options ask for (`sky`, `atmosphere`, `precipitation`, `cloudShadows`, `cloudVolume`). A cloud shell is yours to create and add. In a frame the engine runs the input hooks, the simulation ticks, the clocks, the extraction hooks, the environment frame, then the render ([The frame order](concepts.md#6-the-frame-order)).

<!-- check: wrap -->
```ts
import { PerspectiveOrbitRig, definePalette } from 'wallhammer-web';
import { createEngine } from 'wallhammer-web/runtime';
declare const canvas: HTMLCanvasElement;

const engine = createEngine({
  canvas,
  view: new PerspectiveOrbitRig(),
  palette: definePalette({ sky: '#8fb2c9' }), // the row `sky` is the background in full daylight
  environment: { mode: 'day', hour: 9.5, site: { latitudeDeg: 48, dayOfYear: 120 }, weather: { cloudCover: 0.4 } },
  sky: true,
  precipitation: true,
});
const f = engine.env.frame(engine.view); // the frame for any view, on demand
console.log(f.sunElevationDeg, f.cloudCover, engine.link.frame?.toSun); // link.frame: the last frame, null before it
```

The samples on this page are configuration fragments. Nothing is drawn until the renderer has scene bounds (`bounds`, a scene or a streamed world) and you call `engine.start()` or `engine.renderNow()`.

### The Frame block

Every program sees one uniform block, `Frame`. The environment's own members come from `ENV_CORE_SLOT`:

| Member | Lanes |
| --- | --- |
| `u_sunColor`, `u_ambient`, `u_skyFill`, `u_bounce` | rgb: direct sun, ambient light, sky light from above, bounce from below. Multiples of the surface colour. |
| `u_warmTint` | rgb multiplies the surface colour, w exposure |
| `u_time` | x animation time (s), y hour of day; zw free (`gen-arch` window light) |
| `u_wind` | xy direction the wind blows toward (x, z); zw free (`gen-vegetation` sway) |
| `u_gust` | x 2π / gust length, y gust speed (m/s) |
| `u_cloud` | xy cloud pattern offset (m), z darkening under a cloud, w 1 / cloud size |
| `u_cloudEdge` | xy noise thresholds of the cloud shadow's edge |
| `u_weather` | x snow cover, y wetness, z fog, w precipitation |
| `u_fogColor` | rgb fog colour (screen space), w precipitation kind (0 rain, 1 snow) |
| `u_snow` | rgb snow albedo, w cloud cover |
| `u_fogShape` | x floor of the fog layer, y 1 / max(1 m, 0.8 × its height), z day of year |

The full layout is in [The Frame block](rendering.md#the-frame-block); `assembleFrameBlock(slots).glsl` is the text.

## Time and light

### The clocks

| Clock | Unit | Default | Drives |
| --- | --- | --- | --- |
| `env.time` | seconds | 0, playing (`animate: false`: paused) | wind, gusts, cloud drift, fog wisps, rain and snow, and all that reads `u_time.x` (particles, rigs, point lights, your materials) |
| `env.day` | hour of day, wraps at 24 | `hour` 13, paused, `hoursPerSecond` 1 | the sun, and through it the light, the sky and what slots derive from the hour |

Both are `Clock`s of `wallhammer-web/core`:

| Member | Meaning |
| --- | --- |
| `play()`, `pause()`, `toggle()` | Run or hold the clock. |
| `set(t)`, `setRate(r)` | Jump to a time; change the rate (clock units per real second). |
| `step(delta)` | Advance by `delta` clock units, also when paused. |
| `advance(realSeconds)` | What the frame loop calls: advances a playing clock. |
| `time`, `rate`, `playing` | Read the state. |

- The loop draws continuously while a clock plays with a rate other than 0, while the simulation animates, or while an `engine.animateWhile` condition holds. A paused scene costs nothing between frames.
- `engine.setTime(seconds)` and `engine.setTimeOfDay(hour)` pause the clock and set it. `engine.step(seconds)` runs one whole frame of that length.
- `env.setDate(dayOfYear, utcOffsetHours?)` changes the date; `dayOfYear(month, day)` converts one (a year of 365 days). `env.sun()` returns the site's sun: `azimuthDeg` from north clockwise and `elevationDeg`.

### Light modes

| `mode` | The light | The hour |
| --- | --- | --- |
| `'studio'` (default) | Turns with the camera: 44° high, 80° to the left of the direction toward the viewer (`studio`, `DEFAULT_STUDIO`). | No effect. |
| `'day'` | The sun of `site` at `day.time`, coloured by its height; the moon at night. | Moves the sun. |
| `'fixed'` | One world direction with the colours of `fixed` ([A fixed light](#a-fixed-light)). | No effect. |

`setMode(mode)` switches; outside `'day'` it pauses the day clock. Weather, wind and clouds apply in every mode. In studio and fixed light the sky and the fog keep their day colours.

| Config | Fields | Defaults |
| --- | --- | --- |
| `studio` (`StudioLight`) | `sunElevationDeg`, `sunAzimuthFromViewDeg`, `sun`, `ambient`, `skyFill`, `bounce`, `warmTint` (RGB multiples of the surface colour), `exposure` | 44, 80, `DEFAULT_STUDIO`, exposure 1 |
| `fixed` (`FixedLight`) | `toLight`, the same colours, `exposure`, `backdrop` (multiple of the background) | `[-0.5, 0.7, 0.5]`, the studio colours, `[1, 1, 1]` |
| `site` (`SunSite`) | `latitudeDeg` (north positive), `longitudeDeg` (east positive), `dayOfYear` (1–366), `utcOffsetHours` | 50, 15, 172, 2 |
| `dayLight` (`DayLight`) | The colours of day mode: `sunHigh`, `sunLow`, `ambientDay`, `ambientNight`, `twilight`, `moon`, the sky colours and more | `DEFAULT_DAY` |

`environment.dayLight` is the configuration; at run time change `engine.env.dayLight`. `engine.env.day` is the clock.

### The light by the height of the sun

In day mode the light follows the sun's height `e` in degrees:

| Sun height | What changes |
| --- | --- |
| −6 to 6 | Night to day: ambient light, sky light, tint, horizon colour, fog colour, background. The zenith starts to brighten at −10. |
| −1.5 to 9 | The sun gains its strength. |
| 2 to 30 | The sun's colour goes from `sunLow` to `sunHigh`. |
| around 0 (± 6) | `twilight` is added to the ambient light, `skyTwilight` to the horizon. |
| 3 to 36 | `lowSunFill`: the sky light from above grows as the sun sinks. |
| 10 to 55 | `lowSunExposure`: the exposure rises a little as the sun sinks. |
| below −3.5 (full at −9) | The moon shines with the colour `moon`. |
| at or below −2.5 | The light direction, and with it the shadow map, swaps from the sun to the moon. |

- `minLightElevationDeg` (3) raises the sun's *lighting* direction so shadows do not grow endless. The moon uses its own elevation.
- At night the exposure is `exposureNight` (1.45).
- **The moon** has a fixed local azimuth and elevation (`moonAzimuthDeg` 135, `moonElevationDeg` 40), no path and no phase. With an observer its world direction follows the observer's up. The sky layer draws its disc; the atmosphere does not.
- **The stars** are part of the sky layer, in day mode only: they come out below a sun height of −4° and are full at −14°. Cloud cover and fog hide them.

### A world on a sphere

The site assumes one up, +y. For a sphere, in day mode, set `env.observer = { up, sunDir }` every frame from the eye's place. The sun then stands in the world direction `sunDir`, and all that follows its height is computed for an observer whose up is `up`. Studio and fixed light ignore the observer, and `env.sun()` still reports the site's sun.

`sphereSunDirection(dayOfYear, utcHour)` is the sun over a sphere that turns about +y. It takes universal time: give the site `utcOffsetHours: 0`, or subtract the offset from `env.day.time`.

<!-- check: wrap -->
```ts
import type { Vec3 } from 'wallhammer-web/base';
import { sphereSunDirection } from 'wallhammer-web/env';
import type { Engine } from 'wallhammer-web/runtime';
declare const engine: Engine; // environment: { mode: 'day', site: { utcOffsetHours: 0 } }
declare const upAtEye: () => Vec3; // unit up under the eye

// `early`: before the environment link computes the frame's light.
engine.renderer.onBeforeFrame(() => {
  engine.env.observer = { up: upAtEye(), sunDir: sphereSunDirection(engine.env.dayOfYear, engine.env.day.time) };
}, { early: true });
```

There is still one light direction for the whole frame. The night side goes dark through the up of each point: `lightOnAt` and `atmosphereLight` do that ([Local up](rendering.md#local-up)).

### A fixed light

`env.setFixedLight(toLight, light?)` switches to `mode: 'fixed'`. `toLight` points toward the light in world axes and need not be a unit vector. `light` may set `sun`, `ambient`, `skyFill`, `bounce`, `warmTint`, `exposure` and `backdrop`; what it leaves out keeps its value. Call it again at any time to move or recolour the light. A changed direction can redraw the shadow map; the kept single map compares the direction in steps of 0.0001.

<!-- check: wrap -->
```ts
import { Environment } from 'wallhammer-web/env';

const env = new Environment({ fixed: { exposure: 1.1 } });
env.setFixedLight([-0.4, 0.8, 0.3], { sun: [1.0, 0.95, 0.85], ambient: [0.3, 0.32, 0.38] });
env.setFixedLight([0.6, 0.5, -0.2]); // later: only the direction
```

## Sky and atmosphere

There are two skies. Give one of them: `createEngine` throws when both are asked for.

| | The sky (`sky`) | The atmosphere (`atmosphere`) |
| --- | --- | --- |
| Turn on | `sky: true` or `sky: { … }` | `atmosphere: true` or `atmosphere: { … }` |
| Draws | A gradient from horizon to zenith, the glow round the sun, sun and moon discs, stars, a cloud deck. | The light scattered in a shell of air, along each view ray: from the ground, in flight, from orbit. A sun disc and stars; no moon, no clouds of its own. |
| World | Up is +y. | A sphere (`radialUp`), or the plane `groundY` under air curved as on a sphere. |
| Weather | Cloud cover closes the deck, fog veils the horizon, fog and precipitation shorten the haze. | Only the cloud cover over the eye changes it (the overcast, below). |
| In materials | `aerialPerspective(display, worldPos)` | `atmosphereApply(…)` for the air, `atmosphereLight(…)` in the place of `lightOn` |
| Views | Perspective only. | Perspective only. |

Both draw first, as a full-screen layer; `engine.sky` and `engine.atmosphere` are `null` when not asked for. Without either, the renderer clears to the background (`EngineOptions.background`: a colour, a `#rrggbb` hex or a palette row; default the row `sky`), which the environment darkens at night. Change it with `engine.setBackground(c)`: the link overwrites `renderer.background` every frame.

### The sky

The sky's colours are the frame's `skyZenith`, `skyHorizon` and `sunGlow`. Change its settings through `engine.sky.slot.params` at any time (the layer fills `eye` itself):

| `SkyParams` | Default | Meaning |
| --- | --- | --- |
| `hazeDistanceM` | 1400 | Distance at which geometry has faded about two thirds into the sky (`1 − exp(−(d / hazeDistanceM)²)`). 0: no haze. |
| `fogHaze` | 0.8 | How much fog 1 shortens the haze distance. |
| `precipitationHaze` | 0.35 | How much precipitation 1 shortens it. |
| `cloudHeightM` | 1200 | Height of the cloud deck. |
| `cloudFadeHeights` | 70 | The deck sinks into the horizon haze at this many deck heights along the view ray. |

- The deck is a plane at `cloudHeightM` that reads the pattern of the cloud shadows at the place its shadow falls, so a cloud stands over its shadow. It closes into an even layer between cloud cover 0.45 and 0.78. With `cloudVolume` the sky draws no deck.
- `engine.add(engine.sky, { before: layer })` draws the sky only where the scene left gaps ([The sky](rendering.md#the-sky)).
- Without the sky slot `<sky>` resolves to stand-ins: `skyColorDir` returns the fog colour and `aerialPerspective` its input.

### The atmosphere

The atmosphere models real air (`AtmosphereMedium`, the Earth's by default) with tables computed once when the slot is made. `atmosphereFor(radiusM, heightM)` fits the same air to another sphere. [The atmosphere](rendering.md#the-atmosphere) has the params and the shader.

- `applyFog` is the weather's fog by height ([Fog](#fog)); `atmosphereApply` is the air between eye and surface, growing with distance. A material may call both: `atmosphereApply(applyFog(toDisplay(lit), v_world), v_world, v_air, v_airThrough)`.
- On a planet the fog layer is measured above the base sphere, and fog by height also covers the planet seen from orbit. Set `weather.fog` from the eye's place and fade it out with the eye's height.
- **Overcast.** The air's tables know nothing of clouds, so the slot carries how overcast the sky over the eye is: `atmosphereOvercast(cloudCover, eyeHeightM, cloudTopM)`, rising over cover 0.5–0.9 and fading out between `cloudTopM` (param, 4000 m) and twice that height. Under it `atmosphereLight` replaces the sky's light by a flat grey, 30 % of the sun and sky above the clouds, and `atmosphereApply` greys the air's light by up to 75 % and dims it by up to 60 %. Set `cloudTopM` to your clouds' top. A material that lights itself does not grey.

### A painted sky

For a picture with colours of its own, make the slot with a paint: `createEngine({ atmosphere: { paint } })` or `atmosphereSlot({ paint })`. Whether a slot has a paint is fixed when it is made (its shader code `WH_ATM_PAINT` and six Frame members). The values are read every frame.

| `AtmospherePaint` | Default | Meaning |
| --- | --- | --- |
| `amount` | 0 | Share of the painted colours, 0–1. Fade it out with the eye's height to keep the computed air from orbit. |
| `zenith`, `horizon` | `[0.11, 0.37, 0.82]`, `[0.65, 0.85, 0.95]` | Sky colours. `horizon` is also the air in front of far things. |
| `curve` | 0.5 | Exponent of the way from horizon to zenith; below 1 the horizon's colour stays in a narrow band. |
| `glow`, `glowAmount`, `glowTightness` | `[1, 0.95, 0.85]`, 0, 8 | Glow round the sun: colour, share at the sun, tightness (larger: narrower). |
| `sun` | `[1, 1, 1]` | Colour of the sun's disc. |
| `haze`, `hazePerM` | `[0.65, 0.85, 0.95]`, 0 | Haze colour and its extinction per metre at and below `hazeBaseM`. 0: none. |
| `hazeBaseM`, `hazeScaleM` | 0, 1000 | Height above the ground sphere of full density; height above it over which the haze thins to 1/e. |
| `hazeStartM` | 0 | Metres from the eye without haze. |

All colours are screen colours. Materials need no change: `atmosphereApply` applies the paint. A shader that draws the sky itself calls `atmospherePaintSky(dir, atmDisplay(light))` under `#ifdef WH_ATM_PAINT`. The light on surfaces stays the computed one; the params `sunLight`, `skyLightGain` and `nightLight` tint it.

<!-- check: wrap -->
```ts
import { DEFAULT_ATMOSPHERE_PAINT } from 'wallhammer-web/env';
import type { AtmospherePaint } from 'wallhammer-web/env';
import { createEngine } from 'wallhammer-web/runtime';
import type { EngineOptions, EngineView } from 'wallhammer-web/runtime';
declare const options: EngineOptions<EngineView>;

const paint: AtmospherePaint = { ...DEFAULT_ATMOSPHERE_PAINT, amount: 1 };
const engine = createEngine({ ...options, atmosphere: { paint } });
// Later: a dusk with a mist that starts 200 m up and thins with a scale height of 60 m.
Object.assign(paint, { zenith: [0.1, 0.16, 0.4], horizon: [0.95, 0.6, 0.45], haze: [0.9, 0.7, 0.7], hazePerM: 1 / 2000, hazeScaleM: 60, hazeBaseM: 200 });
engine.invalidate();
```

## Weather

`env.weather` (`WeatherState`) is five strengths and a kind. The engine does not simulate weather: you set it from a preset, from data or from your own rules.

| Field | Range | Default |
| --- | --- | --- |
| `cloudCover` | 0 clear, 0.5 partly cloudy, 1 overcast | 0 |
| `precipitation` | 0–1 | 0 |
| `precipitationKind` | `'rain'` or `'snow'` | `'rain'` |
| `snowCover` | 0–1, snow lying on the ground | 0 |
| `wetness` | 0–1 | 0 |
| `fog` | 0–1 | 0 |

| Call | Effect |
| --- | --- |
| `env.setWeather(name)` | The preset over `DEFAULT_WEATHER`. An unknown name throws with the list of names. |
| `env.setWeather(fields)` | The fields over the current weather. A number that is not finite or another kind throws. |
| `env.setWeather(name, { from: table })` | A name of your own `WeatherTable`. |
| `weatherPreset(name, from?)` | The whole weather of a name, as a new object. |
| `env.weather = state` | Direct replacement, for a weather computed every frame. Wakes nobody: the loop, the cloud shadow texture and the weather map follow at their own pace. |

- `setWeather` with a changed value draws a frame and redraws the cloud shadow texture and the cloud weather map in it. Setting the weather it already has does nothing.
- Values outside 0–1 are kept in `env.weather` and clamped when the frame is computed.
- `DEFAULT_WEATHER` and the presets are frozen: spread them. `EnvironmentConfig.weather` takes a preset: `weather: WEATHER_PRESETS.rain`.

| `WEATHER_PRESETS` | Over `DEFAULT_WEATHER` |
| --- | --- |
| `clear` | nothing |
| `clouds` | `cloudCover: 0.45` |
| `overcast` | `cloudCover: 0.9` |
| `rain` | `cloudCover: 0.8, precipitation: 0.7, wetness: 0.8, fog: 0.25` |
| `drizzle` | `cloudCover: 0.9, precipitation: 0.25, wetness: 0.8, fog: 0.2` |
| `snow` | `cloudCover: 0.7, precipitation: 0.6, precipitationKind: 'snow', snowCover: 0.8, fog: 0.2` |
| `fog` | `cloudCover: 0.3, fog: 0.7` |

<!-- check: wrap -->
```ts
import { weatherPreset } from 'wallhammer-web/env';
import type { Engine } from 'wallhammer-web/runtime';
declare const engine: Engine;

engine.env.setWeather('clouds');
engine.env.setWeather({ fog: 0.1 });

// A transition over a minute of animation time: your own rule, a pure function of the clock.
const from = { ...engine.env.weather };
const to = weatherPreset('rain');
const start = engine.env.time.time;
engine.onExtract(() => {
  const t = Math.min(1, (engine.env.time.time - start) / 60);
  engine.env.weather = { ...to, cloudCover: from.cloudCover + (to.cloudCover - from.cloudCover) * t }; // mix the other numbers the same way
});
```

What each value does:

| Value | Effect | Needs |
| --- | --- | --- |
| `cloudCover` | Cloud shadows drift over the scene, strongest round 0.55. From 0.55 to 1 the light turns overcast: the direct sun falls to a fifth, its light goes into ambient and sky light, the bounce goes. `applyFog` takes up to 28 % of the saturation (0.28 × cover²). The sky's deck closes over 0.45–0.78; at full cover the sun disc keeps 5 % and the moon and stars are gone. With the atmosphere: the overcast above. | Materials that call `sunVisibility` and `lightOn`, or `atmosphereLight` and `atmosphereApply`. |
| `precipitation`, `precipitationKind` | Rain or snow round the eye ([Rain and snow](#rain-and-snow)); shorter haze. | `precipitation: true` |
| `fog` | `applyFog` mixes toward the fog colour. The sky's horizon (85 %) and zenith (55 %) move toward it; the haze shortens; the sun disc and the stars fade. | Materials that call `applyFog`; `env.fogLayer`. |
| `wetness` | `u_weather.y`: materials decide (the terrain of `gen-ground` darkens and gets puddles). Rain's landing marks draw rings on wet ground. | Content. |
| `snowCover` | `u_weather.x` with the colour `u_snow.rgb`: materials decide (`snowOn` of `snowSlot`). Snow's landing marks thin out on it. | Content. |

**The ground follows only if you step it.** `weatherGround(weather, dtS, rates?)` returns the weather after `dtS` seconds:

| `WeatherGroundRates` | Default (per second) | Meaning |
| --- | --- | --- |
| `snowPerS` | 1/180 | Snow cover gained at snowfall 1. |
| `wetPerS` | 1/20 | Wetness gained at rain 1. |
| `dryPerS` | 1/240 | Wetness lost, times (1 − rain). |
| `rainMeltPerS` | 1/300 | Snow cover washed away at rain 1; it becomes wetness. |
| `thawPerS` | 0 | Snow cover lost, times (1 − snow); it becomes wetness. |

Step it with the animation or simulation clock in an extraction hook, which runs before the frame is packed:

<!-- check: wrap -->
```ts
import { weatherGround } from 'wallhammer-web/env';
import type { Engine } from 'wallhammer-web/runtime';
declare const engine: Engine;

let last = engine.env.time.time;
engine.onExtract(() => {
  const now = engine.env.time.time;
  if (now > last) engine.env.weather = weatherGround(engine.env.weather, now - last, { thawPerS: 1 / 600 });
  last = now; // a jump of the clock is one long step; cap it if you need to
});
```

**Determinism.** The weather is input. The cloud pattern, the drops and the landing marks are pure functions of the weather, the clocks and the place; nothing reads `Math.random` or the wall clock. A picture with volumetric clouds also depends on the frames before it (their history, the previous frame's depth, the refresh of the textures), so to reproduce one, repeat the camera and the sequence of frames.

### Rain and snow

`precipitation: true` adds the `PrecipitationLayer` (`engine.precipitation`), kept the last layer.

| `PrecipitationOptions` | Default | Meaning |
| --- | --- | --- |
| `density` | 1 | Multiplies the number of drops and flakes. |
| `impacts` | true | Landing marks. They read the scene's depth. Also `layer.impacts` at run time. |
| `look` | `'world'` | `'screen'`: a pattern over the image. An orthographic view always draws the pattern. |
| `loopS` | none | Seconds of animation time after which the world's drops repeat ([loops](#a-scene-that-plays-in-a-circle)). |

Nothing is drawn unless `precipitation × rainShare > 0.005`; `rainShare` is 1 without volumetric clouds.

| | Rain | Snow |
| --- | --- | --- |
| Fall speed | 8.5 m/s | 1.2 m/s |
| Drift with the wind | 35 % of its speed, at most 4 m/s | 60 %, at most 2.5 m/s; flakes sway |
| Life of a drop | 0.8 s | 4 s |
| Shape | A streak along its motion | A soft disc |
| Landing marks | Splashes; rings on wet ground | Specks; fewer on snow cover |

- **Drops of the world.** The world is split into cubic tiles: 8 m tiles to about 16 m from the eye, 24 m tiles with larger drops to about 60 m. The drops of a tile are hashed from its coordinates, so a drop is where it is whichever way the eye moves. At most 160 tiles per range are drawn, nearest first. Without `loopS` the pattern repeats only after 1,048,576 lives.
- **Fall.** Along the local down (toward the centre under radial up).
- **Occlusion.** Drops are depth tested: they end at the ground and vanish behind walls. They do not know a roof.
- **Landing marks.** One pass over the screen marks surfaces that face up within 30 m of the eye. The marks repeat over 2,048 m.
- **Light.** Rain takes the fog colour lifted a little, snow the lit snow colour, so both dim at night.
- **Depth.** In a perspective view with `impacts` and the look `'world'`, `createEngine` asks for readable depth (`RendererOptions.readableDepth`); the standard depth mode then draws offscreen ([Resolution and antialiasing](rendering.md#resolution-and-antialiasing)). `impacts: false` drops that request; other options can still ask for an offscreen target.
- **Limits.** Drops cast nothing. From high above, the rain is only round the eye.

## Clouds

| Piece | Turn on | World | What it gives |
| --- | --- | --- | --- |
| [Cloud pattern and its shadows](#cloud-shadows) | Always there with `cloudCover` and `clouds.darkness` above 0. | Flat, sphere | The share of the sun in `cloudLight` and `sunVisibility`. |
| Sky deck ([The sky](#the-sky)) | `sky: true` | Flat | The pattern as flat clouds over their shadows. |
| [Cloud cover by place](#cloud-cover-by-place) | `cloudFieldSlot(field)` in `slots` | Sphere (radial up) | A cover that differs by place, for shadows, shell, weather map and volume. |
| [Cloud shell](#the-cloud-shell) | `new CloudShellLayer(…)`; needs the cover by place and radial up | Sphere | Flat clouds over a sphere; as `cloudVolume.shell`, the volume's far clouds. |
| [Cloud shadow texture](#cloud-shadows-from-a-texture) | `cloudShadows: true` | Flat, sphere | One texture lookup in the place of the noise; with the volume, its shadows. 1 MiB. |
| [Cloud weather map](#the-cloud-weather-map) | Made by `cloudVolume` | Flat, sphere | Cover, deck share and precipitation by place. 1.5 MiB on a sphere. |
| [Volumetric clouds](#volumetric-clouds) | `cloudVolume: true` | Flat, sphere; perspective views | Clouds with a body, rain shafts, `rainShare`. |

**A flat scene with volumetric clouds:**

<!-- check: wrap -->
```ts
import { createEngine } from 'wallhammer-web/runtime';
import type { EngineOptions, EngineView } from 'wallhammer-web/runtime';
declare const options: EngineOptions<EngineView>; // canvas, view, palette

const engine = createEngine({
  ...options,
  environment: { mode: 'day', hour: 15, clouds: { sizeM: 2400 } },
  sky: true, // no flat deck: the volume draws the clouds
  cloudVolume: true,
  cloudShadows: true, // the shadows of the volume's clouds
  precipitation: true, // thinned by rainShare
});
engine.env.setWeather({ cloudCover: 0.8, precipitation: 0.7 }); // rain needs a strength of its own
```

**A planet** (radial up): the atmosphere, a cover by place, the volume near the eye and the shell as its far layer.

<!-- check: wrap -->
```ts
import { atmosphereFor, cloudFieldCover, cloudFieldSlot } from 'wallhammer-web/env';
import type { Layer } from 'wallhammer-web/render';
import { CloudShellLayer, createEngine } from 'wallhammer-web/runtime';
import type { EngineOptions, EngineView } from 'wallhammer-web/runtime';
declare const options: EngineOptions<EngineView>; // canvas, view, palette, renderer: { radialUp }
declare const water: Layer; // blends, below the clouds
declare const eyeUp: () => [number, number, number]; // unit up under the eye, in the field's frame

const RADIUS_M = 600_000;
const slot = cloudFieldSlot({ axis: [0, 1, 0], zonal: [0.6, 0.5, 0.3, 0.3, 0.4, 0.5, 0.5, 0.3], patchAmount: 0.4, patchSizeM: 45_000, patchWarp: 0.6, patchOffset: [0, 0, 0], darkness: 0.3 });
const engine = createEngine({ ...options, slots: [slot], atmosphere: atmosphereFor(RADIUS_M, 30_000), cloudShadows: true, cloudVolume: true, precipitation: true });
engine.add(water); // stage 'world': covered by the clouds from above
const shell = new CloudShellLayer(engine.renderer, engine.link);
shell.baseRadiusM = RADIUS_M;
engine.add(shell);
if (engine.cloudVolume) engine.cloudVolume.shell = shell;

engine.renderer.onBeforeFrame(() => {
  slot.params.patchOffset = [0, 0, 3 * engine.env.time.time]; // drift
  const centre = engine.renderer.upCenter(); // after the render origin moved
  if (centre) shell.center = [centre[0], centre[1], centre[2]];
  const sun = engine.link.frame?.toSun;
  if (sun) shell.light = [sun[0], sun[1], sun[2]];
  engine.env.weather = { ...engine.env.weather, cloudCover: cloudFieldCover(slot.params, eyeUp(), RADIUS_M) }; // the frame's light: the cover under the eye
}, { early: true });
```

The flat clouds share one pattern: three octaves of value noise of size `clouds.sizeM`, anchored in the world and drifting with the wind. The shadows, the sky's deck and the shell's own pattern read it, so they agree.

| `clouds` (`CloudConfig`) | Default | Meaning |
| --- | --- | --- |
| `darkness` | 0.3 | Share of the direct sun a cloud takes at a partly cloudy sky. 0: no cloud shadows. Keep it at 0.4 or below: the pattern multiplies it by up to 2.4 round cover 0.55, and a larger value gives a negative sun share. |
| `sizeM` | 320 | Size of the clouds. |
| `speedFactor` | 1.5 | How many times faster than the ground wind the clouds drift. |

`weather.cloudCover` says how many clouds there are. `cloudCoverTerms(cover, darkness)` returns the pattern's terms on the CPU (`lo`, `hi`, `darkness`, `overcast`, `sunShare`); `cloudFieldSun(cover, noise, darkness)` the share of the sun including the closing deck. A change of the wind moves the whole pattern at once, by the new wind times the elapsed time.

### Cloud shadows

`cloudLight(worldPos)` is the share of the direct sun a point keeps under the clouds. `sunVisibility(worldPos, n, offsetTexels)` multiplies it with the shadow map, so a material that takes its sun from `sunVisibility` gets cloud shadows without asking. The shadow map does not hold the clouds: moving clouds never redraw it.

The pattern costs three value-noise lookups per lit fragment where the darkness is positive and the cover is above 0.01 and below 0.78 (the closed deck), nothing elsewhere.

<!-- check: wrap -->
```ts
import type { Engine } from 'wallhammer-web/runtime';
declare const engine: Engine;

engine.env.setWeather({ cloudCover: 0.5 });
engine.env.clouds = { darkness: 0.35, sizeM: 600, speedFactor: 1.5 };
engine.env.wind = { fromDeg: 230, speedMps: 6 }; // the clouds drift toward the north-east
```

### Cloud cover by place

Under radial up ([Local up](rendering.md#local-up)) `cloudFieldSlot(field)` makes the cover vary by place:

| `CloudCoverField` | Meaning |
| --- | --- |
| `axis` | Unit axis in the frame the field is fixed in (the frame of radial up). |
| `zonal` | 8 covers by `abs(dot(up, axis))`: `zonal[0]` across the axis, `zonal[7]` along it, linear between. |
| `patchAmount` | 0–1: how far value-noise patches move the cover up and down. |
| `patchSizeM` | Size of the patches in metres. |
| `patchWarp` | 0 for none; one more lookup bends the patches, in patch sizes. |
| `patchOffset` | Metres the patches have drifted. You move it. |
| `darkness` | Darkness of the cloud shadows, as `clouds.darkness`. |
| `regions` | Optional local patches, see [Regions](#regions). |

- With the slot in the block (or the cloud shadow slot), the link registers generated variants of `<lighting>` and `<shadow>` (`lightingGlsl`, `shadowGlsl`); with neither, the plain `LIGHTING`.
- **Light.** The frame's light stays dimmed by the global `weather.cloudCover`, so the shader divides the local share by that dimming. `cloudLight` and `sunVisibility` can therefore exceed 1 under a clear patch of a mostly covered world, and `u_sunColor × cloudLight` is the right sun everywhere. A material whose light does not carry the dimming (`atmosphereLight`) multiplies `sunVisibility` by `u_cloudFieldLight.y`.
- **The frame.** Set `weather.cloudCover` to the cover under the eye, so the ambient light, the sky colours and the fog match the sky overhead. `cloudFieldCover(field, up, radiusM)` gives it on the CPU.
- **Cost** per lit fragment: two `vnoise3` lookups for the cover (three with `patchWarp`), plus the pattern as above.

#### Regions

`CloudCoverField.regions` lays local patches over the field: a low deck over a bay, a clear hole, a fog bank. At most `CLOUD_REGION_MAX` (4) are read; a later one lies over an earlier one.

| `CloudCoverRegion` | Meaning |
| --- | --- |
| `up` | Unit up of its middle, in the field's frame. |
| `radiusM`, `edgeM` | Radius of full weight (along the chord); width of the smoothstep edge beyond it (at least 1 m). |
| `cover` | 0–1, the cover inside, in place of the field's. |
| `deck`, `rain` | Optional, 0–1: deck share and precipitation of the weather map inside. Left out: by the rules. |
| `baseM`, `topM` | Optional: base and top of the cloud layer inside, metres above the ground. Left out: the volume's. |

- Regions are opt-in when the slot is made: pass `regions` (an empty list will do). The slot then adds the members `u_cloudRegion0A` … `u_cloudRegion3C` (orders 1250–1360). Change `slot.params.regions` from frame to frame.
- A region changes the local field: shadows, shell, weather map and volume. It does not change the frame's light; give `env.weather.cloudCover` the cover under the eye.
- A region with its own layer widens the span the volume marches.
- CPU twins: `cloudFieldCover`, `cloudFieldKind(field, up, radiusM, rules)`, `cloudFieldLayer(field, up, radiusM, layer)`, `cloudRegionWeight(region, up, radiusM)`. Ask them with the field that is displayed, `slot.params`.
- The weather map has about 0.6 km per texel on a sphere of 100 km: a region of a few texels comes out softer in the volume than in the shadows.

<!-- check: wrap -->
```ts
import { cloudFieldCover, cloudFieldSlot } from 'wallhammer-web/env';
import type { CloudCoverField, CloudCoverRegion } from 'wallhammer-web/env';
declare const field: CloudCoverField;
declare const bay: [number, number, number]; // unit up over the bay
declare const eyeUp: [number, number, number];

// A closed, dry deck from 300 to 1300 m, 9 km round the bay, fading out over 7 km.
const deck: CloudCoverRegion = { up: bay, radiusM: 9000, edgeM: 7000, cover: 1, deck: 1, rain: 0, baseM: 300, topM: 1300 };
const slot = cloudFieldSlot({ ...field, regions: [deck] });
const coverHere = cloudFieldCover(slot.params, eyeUp, 600_000); // with the deck
slot.params = { ...slot.params, regions: [] }; // later: take it away
```

### The cloud shell

`CloudShellLayer` draws clouds on a shell above a sphere. It throws without the cloud field slot, and its pattern is drawn only under radial up.

| Member | Default | Meaning |
| --- | --- | --- |
| `segments` (constructor option) | 48 | Quads along each edge of the cube sphere. The cover is carried from the vertices; raise it for small patches. |
| `center` | `[0, 0, 0]` | Centre of the base sphere in render space. Set it every frame from `renderer.upCenter()`. |
| `baseRadiusM` | 1 | Radius of the sphere the field lies on. |
| `heightM` | 3000 | Height of the shell above it. |
| `toField` | identity | 3 × 3, row-major: render directions to the field's frame. |
| `light` | `[0, 1, 0]` | Unit direction to the light in render space. Set it every frame. |
| `opacity` | 1 | 0 draws nothing. |
| `volume` | `null` | Set by `CloudVolumeLayer` while the shell is its `shell`. |

- **Own pattern.** One draw in the colour pass, both sides, depth tested, no depth writes. From above a cloud's top is lit by the sun of the place; from below the base shows the sun share and less sky light the higher the cover.
- **As the volume's far layer.** The shell draws the volume's own clouds from the same weather map and noise, with five samples per pixel and no samples toward the light. It draws the layer's top from above, its base from below and both with the eye inside (two draws). Far clouds therefore lose fine shape and self-shadowing.
- Add it before transparent layers that should be drawn over it.

### Cloud shadows from a texture

`cloudShadows: true` (or `{ extentM, size, interval }`) adds the slot `cloudShadowSlot()` and the layer `engine.cloudShadows`. It works on a flat world and under radial up. Materials do not change.

| Part | Default |
| --- | --- |
| Texture (`size`) | 512 × 512, RGBA8 (1 MiB), R the share of the sun. `layer.texture` is `null` until allocated. |
| Square (`extentM`) | 24 cloud sizes across the light (57.6 km for clouds of 2400 m), centred under the eye. |
| Redraw (`interval`) | Every 4 frames; at once when the eye has moved an eighth of the square, after `invalidate()` and after a context restore. |
| Between redraws | The lookup moves with the clouds' drift. |
| Edge | From 80 % to 96 % of the half edge the texture blends into the computed share, which also holds beyond. |

- The texture is used with a perspective view; another view falls back to the computed share.
- A texel is a line along the light; its value is the share where that line meets the base surface (the base sphere, or y = 0). A low sun stretches the square along the ground by 1 / sin(elevation).
- The square is snapped to a lattice fixed to the world, so shadows do not swim when the eye moves.
- `enabled = false` computes the share everywhere again. The picture can differ, most with a volume as the source.
- `source` (a `CloudShadowSource`) puts other clouds' shadows into the texture; `createEngine` sets the volumetric clouds there. The link fixes `u_cloudShadow` to texture unit `CLOUD_SHADOW_UNIT` (12).

### The cloud weather map

`CloudWeatherMap` holds the cloud weather by place. `CloudVolumeLayer` makes its own (`cloudVolume.weather`); `createEngine` adds none otherwise.

| Channel | What | From the cover by `rules` (`CloudWeatherRules`) |
| --- | --- | --- |
| R | Cover, 0–1. | The cover by place, or the frame's `weather.cloudCover`. |
| G | Deck share: 0 heaped clouds, 1 a flat, lower deck. | Rises over `deckCover` (0.6 to 0.95), less by `convection` times the precipitation. |
| B | Precipitation, 0–1. | Rises over `rainCover` (0.6 to 0.9). |

| `CloudWeatherMapOptions` | Default | Meaning |
| --- | --- | --- |
| `size` | 256 (cube face), 128 (tile) | Texels along an edge. Radial up: a cube map, 6 × 256² RGBA8 (1.5 MiB). Flat: one tile round the eye. |
| `tileM` | 64,000 | Edge of the flat tile in metres. |
| `interval` | 30 | Frames between refreshes while its inputs change; one cube face per frame. |

- `cloudWeatherKind(cover, rules)` gives [G, B] on the CPU. `rules` may change at any time.
- Rain shapes the clouds: full rain closes the cover, fills low densities and makes a cloud up to three times as dense (`CLOUD_RAIN_DENSITY`) and darker. Partial rain can still leave gaps.
- The map does not decide whether it rains on the ground; that is `weather.precipitation`.
- Bind it with `bind(device, unit)` and read it with `CLOUD_WEATHER_GLSL`: `cloudWeatherCube(map, up)` or `cloudWeatherTile(map, tile, xz)`.

### Volumetric clouds

`cloudVolume: true` (or `CloudVolumeOptions`) adds `engine.cloudVolume`: a layer of clouds with a body, seen from the ground, from inside and from above. It needs a perspective view. A flat world uses the global cover; a sphere the global cover or `cloudFieldSlot`.

| Shape option | Default | Meaning |
| --- | --- | --- |
| `baseM`, `topM` | 1500, 4000 | The layer, metres above the ground (the radial-up sphere, or y = 0). |
| `extinctionPerM` | 0.03 | Extinction where the density is 1. |
| `shapeSizeM` | 9600 | Edge of one tile of the shape noise. |
| `wideSizeM`, `wideCover` | 41,700, 0.3 | A wide lookup moves the cover by up to ±`wideCover` / 2, so an even cover still has fields and holes. |
| `detailSizeM`, `erosion` | 1700, 0.45 | The detail noise eats into the edges. |

| Other option | Default | Meaning |
| --- | --- | --- |
| `quality` | `'medium'` | A name or its own numbers over `medium`. Also `layer.quality` at run time. |
| `fadeFromM`, `fadeToM` | 15,000, 30,000 | Eye heights between which the volume fades out (`weight`). |
| `handoverFromM`, `handoverToM` | 20,000, 40,000 | Distances along a ray over which the volume hands its clouds to the shell. |
| `maxDistanceM` | 120,000 | Farthest distance marched. Without a far layer the clouds fade over its last fifth. |
| `history` | true | Keep the clouds from frame to frame. Needs a float target. |
| `seed` | 0 | Seed of the noise volumes. |
| `weather` | – | Options of its weather map. |

| `quality` | `scale` | `steps` | `lightSteps` | `detail` |
| --- | --- | --- | --- | --- |
| `'low'` | 0.35 | 16 | 3 | off |
| `'medium'` | 0.5 | 20 | 4 | on |
| `'high'` | 0.5 | 40 | 5 | on |

`scale` is the share of the screen's width and height the clouds are marched at; `steps` is clamped to 1–128 and `lightSteps` to 1–8, and a ray takes at most 160 samples.

| Run-time member | Default | Meaning |
| --- | --- | --- |
| `enabled` | true | false: no march; the shell shows in full. |
| `shell` | `null` | A `CloudFarLayer`: the cloud shell. |
| `style` | `DEFAULT_CLOUD_VOLUME_STYLE` | `edge` (above 1: crisp edges), `selfShadow`, `even` (0–1: no bright rim), `lit`, `shade` (RGB multiples of the sun's and of the sky's light in the clouds). |
| `rainShafts` | 1 | Strength of the rain curtains under raining clouds; 0 off. |
| `rainShare` | 1 | Read: the share of the frame's precipitation that falls at the eye. |
| `shadowSamples` | 12 | Samples of a shadow texel along the light. |
| `frameIndex`, `resetHistory()` | – | Move the jitter by hand; drop the history after a cut. |
| `noise`, `weather` | – | Its noise volumes and weather map. |

- **Order.** The layer is the first of the stage `'clouds'`: after the stage `'world'`, before the precipitation. The clouds write no scene depth, so a blended layer drawn after them is laid over them. Add water with `engine.add(layer)` (before the shell) so the clouds cover it from above. What blends in front of the clouds from every view goes to `engine.add(layer, { stage: 'clouds' })`.
- **The scene inside the layer.** Where the device has readable scene depth and the previous frame matches the target's size, a ray's march ends at the previous frame's depth, so a mountain in the layer has clouds in front and none behind. On a canvas-only target, in the first frame and after a resize the march ignores the terrain. A fast mover lags the clouds by a frame.
- **History.** With `history` the layer marches a quarter of its texels per frame and accumulates up to 12 samples per texel (4 while the eye moves). The history is dropped after a turn of 30° or more or a move over max(100 m, a quarter of the distance to the layer). A still view settles in about a second; a view that reveals new sky is softer for a few frames. `history = false` marches every texel; the previous frame's depth and the weather map still carry over.
- **Shadows.** With `cloudShadows` the texture integrates the volume's density along the light, blended with the pattern by the volume's `weight`. Beyond the texture's square the shadows are the pattern's.
- **Handover.** Under radial up the shell draws the same clouds: the volume draws all of them up to `handoverFromM` along a ray and none from `handoverToM`; between eye heights `fadeFromM` and `fadeToM` its share falls to 0 everywhere.
- **Rain shafts.** With the eye under the base the march draws grey curtains under raining clouds, up to 30 km. None from above the base or in the shell.
- **Rain under the clouds.** `rainShare` sums the density of the whole column at the eye's place: 0 up to an optical depth of 0.5, 1 from 3. The precipitation layer multiplies `weather.precipitation` by it, all drops at once. You still say that it rains, and fade the rain out with the eye's height.
- **Limits.** One layer between two heights: heaped clouds, a flat deck and tall raining clouds. No cirrus, no anvils above the layer, no fog. An eye inside a cloud sees a white-out.

<!-- check: wrap -->
```ts
import type { Engine } from 'wallhammer-web/runtime';
declare const engine: Engine; // created with cloudVolume: { quality: 'medium', baseM: 1200, topM: 3500 }

const clouds = engine.cloudVolume;
if (clouds) {
  clouds.quality = { ...clouds.quality, lightSteps: 3 };
  clouds.style = { edge: 6, selfShadow: 0.8, even: 0.6, lit: [1.05, 1.04, 1], shade: [1.3, 1.35, 1.75] };
}
```

### The clouds' light in a pass of one's own

A layer of your own that draws something lit as the clouds are (a fog bank, mist) can use the volume's light, `CLOUD_VOLUME_LIGHT_GLSL` of `wallhammer-web/runtime`. Paste it after `#include <header>`, `<noise>`, `<lighting>` and `<atmosphere>`, in that order. It reads the Frame block, three uniforms of its own and, with the atmosphere, its tables.

| GLSL | Use |
| --- | --- |
| `cvLightAt(rel, world)` | Once per pixel: the point relative to the centre of local up (`Renderer.upCenter()`; on a flat world only its height counts) and in render space. Sets `cvL`, `cvSun`, `cvSkyGrey`, `cvSkyBlue`, `cvGround`. |
| `cvPhases(dir)` | The phase values of the unit view ray. |
| `cvSampleLight(tau, d, h, weather, ph, cosT)` | The light a sample scatters toward the eye per unit of opacity, linear; sum it and pass it through `toDisplay`. `tau`: optical depth toward the light; `d`: density 0–1; `h`: height in the layer 0–1; `weather`: cover, deck share, precipitation (`vec3(0.5, 0.0, 0.0)` for plain heaped cloud); `cosT = dot(dir, cvL)`. |

- **Uniforms.** `cloudVolume.lightUniforms()`, or without a volume `cloudVolumeLightUniforms(style?, cloudCover?)`.
- **Atmosphere tables.** Unit `ATMOSPHERE_TABLE_UNIT` (14), held during the colour pass. A layer that draws in its `prepare` binds them with `AtmosphereLayer.bindTables(device)`.
- **Scene depth.** `SCENE_DEPTH_GLSL` of `wallhammer-web/env` gives `sceneDepthDistance(depth, map)` for a value of `Device.sceneDepth()`, with `map = cloudVolumeDepthMap(device.depthMode, projection.viewProj, projection.logScale)`. `sceneDepth()` is `null` on a canvas target and during context loss: skip the test then.

The fragment below is an excerpt. A working pass also compiles it with a vertex shader, binds the depth texture to `u_scene`, sets `u_eye` and `u_center` and draws.

<!-- check: wrap -->
```ts
import { cloudVolumeDepthMap } from 'wallhammer-web/env';
import type { Material, Renderer } from 'wallhammer-web/render';
import { cloudVolumeLightUniforms } from 'wallhammer-web/runtime';
import type { Engine } from 'wallhammer-web/runtime';
declare const engine: Engine;
declare const renderer: Renderer;
declare const bank: Material; // its fragment shader: the includes above, then the lines in the comment

// float t = min(sceneDepthDistance(texelFetch(u_scene, ivec2(gl_FragCoord.xy), 0).r, u_sceneMap) * length(v_dir), 4000.0);
// vec3 dir = normalize(v_dir); vec3 p = u_eye + dir * (0.5 * t);
// cvLightAt(p - u_center, p);
// vec3 light = cvSampleLight(2.0, 0.6, 0.5, vec3(0.5, 0.0, 0.0), cvPhases(dir), dot(dir, cvL));
// float alpha = 1.0 - exp(-0.0004 * t); o_color = vec4(toDisplay(light) * alpha, alpha);

const program = bank.program('color')!;
const p = renderer.projection;
const light = engine.cloudVolume ? engine.cloudVolume.lightUniforms() : cloudVolumeLightUniforms();
for (const name in light) program.set(name, light[name]!);
program.set('u_sceneMap', { vec4: cloudVolumeDepthMap(renderer.device.depthMode, p.viewProj, p.logScale) });
```

## Fog

Fog is `weather.fog` shaped by a height layer, `env.fogLayer = { bottomY, topY }`. The default layer is 0 to 1 m: set it when the scene is known. `applyFog(display, worldPos)` mixes the colour toward the fog colour by `fog × (0.5 + 0.38 × valley + 0.24 × (wisp − 0.5))`, at most 0.94:

- `valley` is 1 at `bottomY` and falls to 0 over max(1 m, 0.8 × the layer's height). The base share and the wisps remain above the layer.
- The wisps are value noise 140 m across, drifting at 0.4 times the cloud drift.
- The fog colour is light grey by day, dark blue at night, reddish at dusk, a little darker under overcast.
- Under radial up the heights are above the base sphere.

`applyFog` works on screen colours, after `toDisplay`. It has no term for distance and no light of its own. Distance comes from the sky's haze (`aerialPerspective`), which fog shortens, or from the atmosphere. The volumetric clouds draw no fog.

## Wind

`env.wind` (`WindConfig`):

| Field | Default | Meaning |
| --- | --- | --- |
| `fromDeg` | 270 | Where the wind blows from: 0 north, 90 east. |
| `speedMps` | 3 | Speed in m/s. |
| `gustLengthM` | 70 | Distance between the gust waves (`u_gust`), which travel with the wind at its speed (at least 0.5 m/s). |

| User | How |
| --- | --- |
| Clouds and their shadows | Drift at `speedFactor` times the wind. |
| Fog wisps | Drift at 0.4 times the cloud drift. |
| Rain and snow | Drift across the fall ([Rain and snow](#rain-and-snow)). |
| Trees (`gen-vegetation`) | `swaySlot` fills `u_wind.zw` with the bend of a tree top and the flutter of leaves. |
| Your materials | Read `u_wind`, `u_gust` and `u_time.x`. |

There is one wind for the whole scene. `NearInstanceLayer` has a wind of its own (`layer.wind`).

## Seasons and snow

The season and snow are slots of `gen-ground`, read by its terrain and by the trees of `gen-vegetation`. The engine carries only the date and the snow cover.

- **`seasonSlot(phenology?)`** puts `u_season` into the block: x broadleaf foliage (1 full, 0 bare), y autumn colour, z fresh spring green, w grass outside its growing season. It is a pure function of `env.dayOfYear` and a `PhenologyConfig` (`DEFAULT_PHENOLOGY`: leaf-out days 95–132, colour from 262, bare by 322). `seasonAt(dayOfYear, phenology)` gives `{ leafDensity, autumn, fresh, dormancy }` on the CPU. Its shadow key is the leaf density rounded to three decimals: a date that changes it redraws the shadow map.
- **`snowSlot()`** has no members. Its include `<snow>` gives `snowOn(worldPos, n, bias)`: 0–1 snow on a surface with normal `n`, from `weather.snowCover`. Snow lies on surfaces that face up (the local up under radial up); `bias` keeps it longer (positive) or shorter (negative).
- **`windowLightSlot()`** (`gen-arch`): a glow from a sun height of 8° down to −4° and a share of lit windows by hour, in `u_time.zw`. Day mode only.

Register `seasonSlot`, `snowSlot` and `swaySlot` together when you draw the trees of [gen-vegetation](generators.md#content-module-gen-vegetation). The phenology is one table by day of year; it does not follow latitude.

## Environment slots

A slot (`EnvSlot<P, V>`) is how content adds to the environment:

| Field | Meaning |
| --- | --- |
| `name` | Unique. Also the name of its include. |
| `params` | Plain, mutable parameters. A change applies from the next frame. |
| `fields` | The vec4 members it declares (`member`, `order`, `lanes`, `doc`, `region`, default `'afterView'`), or lanes of a member another slot declares (no `order`). |
| `compute(env, params)` | A pure function of the `FrameEnvironment` and the params. |
| `lanes(values)` | The values as numbers, in the order of the fields' lanes. |
| `glsl`, `glslNeeds` | Optional: registered as `#include <name>`, with the includes it needs. |
| `shadowKey(values)` | Optional: part of the shadow map's key. |

- The block is fixed when the engine is created: pass every slot to `createEngine({ slots })`.
- `assembleFrameBlock(slots)` puts `ENV_CORE_SLOT` first and sorts members by `order`, then by name, within their region. It throws on a duplicate slot name, a member declared twice, a lane filled twice or with an unknown letter, a field on a member nobody declares, and a member placed in two regions.
- Packing throws when `lanes()` returns another number of values than the fields declare.
- `engine.link.value(slot)` returns the slot's values of the last frame, or `undefined` before the first frame and for a slot that is not registered.

| Slot | From | Members (order) |
| --- | --- | --- |
| core | `ENV_CORE_SLOT` | the table above (10–90) |
| `season` | `gen-ground` | `u_season` (65) |
| `sky` | `sky` | `u_sky…` (1000–1070) |
| `atmosphere` | `atmosphere` | `u_atm…` (1100–1190), with a paint 1191–1196 |
| `cloudField` | `cloudFieldSlot` | `u_cloudField…` (1200–1240), with regions `u_cloudRegion…` (1250–1360) |
| `cloudShadow` | `cloudShadows` | `u_cloudShadow…` (1300–1340) |
| `snow` | `gen-ground` | none, include `<snow>` |
| `sway`, `window-light` | `gen-vegetation`, `gen-arch` | lanes `u_wind.zw`, `u_time.zw` |

A slot of your own, in its own member, with a function for shaders ([Recipes](recipes.md#add-an-environment-slot) has a complete walk-through):

```ts
import type { EnvSlot } from 'wallhammer-web/base';

/** `u_frost.x`: frost 0–1 on cold, clear mornings. */
export const frost: EnvSlot<{ goneAtDeg: number }, number> = {
  name: 'frost',
  params: { goneAtDeg: 15 },
  fields: [{ member: 'u_frost', order: 120, lanes: 'x', doc: 'x frost 0–1' }],
  compute: (env, p) => (env.mode === 'day' && env.hour < 12 ? (1 - Math.min(1, Math.max(0, env.sunElevationDeg / p.goneAtDeg))) * (1 - env.cloudCover) : 0),
  lanes: (v) => [v],
  glsl: `float frostOn(vec3 n) { return u_frost.x * smoothstep(0.5, 0.9, n.y); }`,
};
// createEngine({ …, slots: [frost] }); in a material: #include <frost>, then mix(albedo, vec3(0.85), frostOn(n))
```

## Shaders

A material reads the environment through includes, after `#include <header>`. Each include brings the includes it needs.

| Include | Gives |
| --- | --- |
| `header` | The `Frame` block, `localUp`, `localHeight`, `localFrame`, the pixel size helpers. |
| `noise` | `vnoise`, `vnoise3` and the hashes. |
| `lighting` | The sun visibility of `<shadow>`, plus `lightOn`, `lightOnAt`, `applyFog`, `toDisplay`. |
| `shadow` | Only the sun visibility, for a material with its own light model. |
| `sky` | `aerialPerspective`, `skyColorDir`, `skyToEye`; stand-ins without the slot. |
| `atmosphere` | `atmosphereAir`, `atmosphereApply`, and with the slot `atmosphereLight`, `atmosphereSun`, `atmosphereSky`. Without the slot only `atmosphereAir` and `atmosphereApply` exist: guard the others with `#ifdef WH_ATMOSPHERE`. |
| `surface` | `shadeSurface`, `surfaceLight`, `surfaceAir`: the order below in one call. |
| a slot's name | Its `glsl`, for example `<snow>`. |

| Function | Returns |
| --- | --- |
| `sunVisibility(worldPos, n, offsetTexels)` | Share of the direct sun: the shadow map (4 × 4 filtered) times `cloudLight`. Usually 0–1; above 1 with a cover by place (see there). Variants: [Shadow modes](rendering.md#shadow-modes). |
| `cloudLight(worldPos)` | The cloud shadow alone. |
| `lightOn(n, sun, ao)` | The light as a multiple of the surface colour. On a flat world: `u_sunColor × max(n · sunDir, 0) × sun + (u_ambient + u_skyFill × (n.y × 0.5 + 0.5) + u_bounce × (1 − n.y)) × ao`. Under radial up it uses the last local up set by a call such as `sunVisibility` and fades the light across the horizon. |
| `lightOnAt(worldPos, n, sun, ao)` | `lightOn` for the up of that point. |
| `toDisplay(c)` | Times the exposure (`u_warmTint.a`), then a soft knee above 0.8. |
| `applyFog(display, worldPos)` | The overcast's loss of saturation and the fog. On screen colours. |
| `aerialPerspective(display, worldPos)` | The haze toward the sky behind. On screen colours. |

The order in a fragment shader: surface colour × `u_warmTint.rgb` × light, then `toDisplay`, then `applyFog`, then `aerialPerspective` or `atmosphereApply`. `shadeSurface(albedo, n, v_world, sun, ao)` does all of it, and `litMaterial` writes the whole material ([Lit materials](rendering.md#lit-materials)):

```ts
import { HEIGHT_FIELD_LAYOUT } from 'wallhammer-web';
import { litMaterial } from 'wallhammer-web/render';

export const GROUND = litMaterial({
  name: 'ground',
  layout: HEIGHT_FIELD_LAYOUT,
  declarations: `vec3 weathered(vec3 albedo, vec3 n) {
  albedo *= 1.0 - 0.35 * u_weather.y;                                        // wet: darker
  return mix(albedo, u_snow.rgb, u_weather.x * smoothstep(0.6, 0.9, n.y));   // snow on what faces up
}`,
  albedo: 'weathered(vec3(0.45, 0.47, 0.3), n)',
});
```

The light is colours as multiples of the surface colour with a soft knee, tuned by eye; only the atmosphere models real air. `Environment.frame()` and `FrameBlock.pack()` allocate a little every frame.

## See it live

The examples run at <https://freema.github.io/wallhammer-web/>. Each has its own URL parameters; its README lists them.

| Link | What to look at |
| --- | --- |
| [minimal-3d, rain at dusk](https://freema.github.io/wallhammer-web/minimal-3d/#hour=18.5&day=250&w=rain) | The sky, the haze, rain and a slot of the example's own. `w=clear` shows the low moon. |
| [minimal-3d, fog](https://freema.github.io/wallhammer-web/minimal-3d/#hour=8&w=fog) | Fog gathering in low ground. |
| [endless, clouds](https://freema.github.io/wallhammer-web/endless/#hour=15&w=clouds) | Volumetric clouds and their shadows over a flat streamed landscape; `#vol=0` goes back to the flat deck. |
| [destruction, rain](https://freema.github.io/wallhammer-web/destruction/#hour=14&day=250&w=rain) | `snowSlot` and `windowLightSlot` on generated buildings. |
| [outpost](https://freema.github.io/wallhammer-web/outpost/) | A fixed light without weather. |
| [planet](https://freema.github.io/wallhammer-web/planet/) | The atmosphere and the volumetric clouds from the ground to orbit, over a cover by place ([The planet example](planet.md)). |
| [system, clouds of Hearth](https://freema.github.io/wallhammer-web/system/#body=Hearth&alt=8000&pitch=28) | Cover by place, volume, shell and shadow texture; for rain or snow descend below 2 km ([The system example](system.md)). |

## A scene that plays in a circle

The loop functions of `wallhammer-web/env` are the arithmetic of a scene that ends where it began. All times are seconds.

| Function | Returns |
| --- | --- |
| `loopWrap(t, loopS)` | `t` brought into one pass, 0 ≤ result < `loopS`. |
| `loopClock(t, loopS, clockS, baseS = 0, passes = 0)` | An animation clock that runs `clockS` seconds per pass from `baseS`. A shader sine whose period divides `clockS` closes with the loop. |
| `loopTurns(t, n, loopS, phase = 0)` | A sine that passes `n` whole times in a pass. |
| `loopFade(t, loopS)` | 0–1: the share of a fade over to the same motion one pass earlier, with no speed at either end. |

- `loopClock` only computes a number: write it to the clock with `engine.setTime`.
- `LiquidSurface.setLoop(seconds, clockS)` makes a liquid's waves close with the loop.
- `PrecipitationLayer.loopS` (default `null`, no loop) is the clock's seconds per pass. Each kind's life is fitted so a whole number of lives fill a pass (`precipitationLoopLife(lifeS, loopS)`); a short loop changes it a lot: a pass of 1 s gives snow a life of 1 s instead of 4 s.
- The landing marks and the look `'screen'` do not loop: turn `impacts` off where a pass must close exactly. The volumetric clouds' history does not loop either.

<!-- check: wrap -->
```ts
import { loopClock } from 'wallhammer-web/env';
import type { Engine } from 'wallhammer-web/runtime';
declare const engine: Engine;
declare const t: number; // the scene's own time in seconds

const CLOCK_S = 20 * Math.PI; // ten turns of a 1 rad/s sine per pass
engine.setTime(loopClock(t, 60, CLOCK_S, 200 * Math.PI));
if (engine.precipitation) {
  engine.precipitation.loopS = CLOCK_S;
  engine.precipitation.impacts = false;
}
```
