# <img src="https://raw.githubusercontent.com/jango-git/sparcoon/main/assets/logo.svg" width="30" height="30" alt="" align="top" /> Sparcoon

A three.js runtime that plays effects exported from the
[Sparcoon Editor](https://github.com/jango-git/sparcoon-editor). The editor compiles node graphs into
an ES module with ready shaders and simulation code, and the runtime draws the particles and plays
the timeline.

**[Editor](https://jango-git.github.io/sparcoon-editor/)** -
**[Examples](https://jango-git.github.io/sparcoon/)** -
[Editor source](https://github.com/jango-git/sparcoon-editor) -
[npm](https://www.npmjs.com/package/sparcoon)

<table>
  <tr>
    <td align="center"><img src="https://raw.githubusercontent.com/jango-git/sparcoon-editor/main/assets/gallery/campfire.webp" width="400" alt="Campfire" /><br /><b>Campfire</b><br /><sub>flipbook, Half-Lit, SDF collision</sub></td>
    <td align="center"><img src="https://raw.githubusercontent.com/jango-git/sparcoon-editor/main/assets/gallery/lightning-crack.webp" width="400" alt="Lightning Crack" /><br /><b>Lightning Crack</b><br /><sub>mesh particles, shadows, soft particles</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="https://raw.githubusercontent.com/jango-git/sparcoon-editor/main/assets/gallery/portal.webp" width="400" alt="Portal" /><br /><b>Portal</b><br /><sub>vortex, soft particles</sub></td>
    <td align="center"><img src="https://raw.githubusercontent.com/jango-git/sparcoon-editor/main/assets/gallery/shield.webp" width="400" alt="Energy Shield" /><br /><b>Energy Shield</b><br /><sub>sphere collision, death reactions, trails</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="https://raw.githubusercontent.com/jango-git/sparcoon-editor/main/assets/gallery/fireworks.webp" width="400" alt="Fireworks" /><br /><b>Fireworks</b><br /><sub>chained reactions, inherited color, trails</sub></td>
    <td align="center"><img src="https://raw.githubusercontent.com/jango-git/sparcoon-editor/main/assets/gallery/destruction.webp" width="400" alt="Destruction" /><br /><b>Destruction</b><br /><sub>mesh particles, shadows, lighting, collisions</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="https://raw.githubusercontent.com/jango-git/sparcoon-editor/main/assets/gallery/fireflies.webp" width="400" alt="Fireflies" /><br /><b>Fireflies</b><br /><sub>spawn on a mesh, curl noise, SDF avoidance</sub></td>
    <td align="center"><img src="https://raw.githubusercontent.com/jango-git/sparcoon-editor/main/assets/gallery/sparks.webp" width="400" alt="Sparks" /><br /><b>Sparks</b><br /><sub>GPU simulation, scene depth collision, shadows</sub></td>
  </tr>
  <tr>
    <td colspan="2" align="center"><img src="https://raw.githubusercontent.com/jango-git/sparcoon-editor/main/assets/editor.webp" width="100%" alt="The Portal preset in the editor" /><br /><b>Portal in the editor</b></td>
  </tr>
</table>

Every effect above plays on the [examples page](https://jango-git.github.io/sparcoon/).

> **0.x.** The export format still changes, so an effect plays only on the runtime minor version it
> was exported for. After updating the runtime, export your effects again.

## Features

- Effects made of particle emitters and meshes under a shared timeline.
- Billboard and mesh particles, several meshes in one emitter, particle trails and ribbons.
- Random points on the surface of a mesh, as a shape of the effect or on a mesh of your scene, a
  skinned one in its current pose, with the mesh's UVs, vertex colors and vertex attributes of your
  own.
- Collisions with planes, boxes, spheres, cones, signed distance fields (SDF) baked from meshes and
  the depth of the rendered scene.
- Particle birth, death and signal events for reactions between emitters and for listeners in your
  code, with attribute inheritance.
- One effect spawned at many points at once, every spawn simulated and drawn by its shared
  emitters.
- Soft particles, scene lighting and shadows.
- GPU simulation.
- Quality levels for weaker devices, switched without recompiling.

## Requirements

|          |                                            |
| -------- | ------------------------------------------ |
| three.js | `>=0.157 <0.189`, the only peer dependency |
| Renderer | `WebGLRenderer`                            |
| WebGL    | WebGL2, or WebGL1 with three 0.157-0.162   |
| Bundler  | Vite, webpack, Rollup, esbuild             |
| JS level | ES2020                                     |

- An effect carries shaders for two tiers, Standard (WebGL2) and Baseline (WebGL1). The runtime
  picks the tier by the renderer. An emitter simulates on the GPU if the device supports it, and on
  the CPU otherwise. three dropped WebGL1 in 0.163, so a WebGL1 device needs three 0.157-0.162.
- An effect exported for WebGL2 only carries the Standard tier alone, and no CPU simulation for the
  emitters simulated on the GPU. Creating one without `renderer`, or with a WebGL1 renderer, throws
  an error.
- `WebGPURenderer` is not supported. An effect given one, or drawn by one, throws an error. If the
  bundler maps `three` to `three/webgpu`, the import of sparcoon fails, because that build has no
  `UniformsLib`. To ask for WebGPU support, open an
  [issue](https://github.com/jango-git/sparcoon/issues).
- Neither the runtime nor the export calls `eval` or `new Function`, so effects run under a CSP that
  forbids code generation.
- The package is unbundled, unminified ESM with types. Loading it through a `<script>` tag is not
  supported. For older devices, transpile it together with your own code.
- The published code prefixes class members outside the API with `_private_`. A minifier shortens
  them when given the prefix: terser `mangle: { properties: { regex: /^_private_/ } }`, esbuild
  `--mangle-props=^_private_`.

## Quick start

```sh
npm install sparcoon three
```

A module from the editor exports the effect class and the interface of its assets. You load the
textures and geometries yourself:

```ts
import { TextureLoader } from "three";
import { FXWorld } from "sparcoon";
import { MyEffect, type MyEffectAssets } from "./effects/MyEffect"; // emitted by the editor

const loader = new TextureLoader();
const assets: MyEffectAssets = {
  spark: loader.load("spark.png"),
};

const effect = new MyEffect(assets, { renderer, camera });
scene.add(effect); // an effect is a THREE.Group
effect.play();

function frame(deltaSeconds: number): void {
  FXWorld.update(deltaSeconds); // advances every effect
  renderer.render(scene, camera);
}
```

A whole page that plays the editor's presets this way is in [examples](examples/).

`renderer` is needed to select the shader tier and for GPU simulation. Without it the effect runs on
Baseline and the CPU, and an effect exported for WebGL2 only throws an error. An effect with depth
sorting or with collisions against the scene's depth requires `camera`.

## Lifecycle

- `play()` starts the timeline from the beginning.
- `stop()` halts it, removes the particles and returns the effect to frame zero.
- A looping effect starts each new lap without removing live particles.
- A one-shot effect (set so in the editor, or started with `play({ loop: false })`) holds its
  last frame and dispatches `"finished"`, then `"drained"` once the last particle and the last trail
  are gone.
- `dispose()` frees the effect's emitters and meshes. The runtime does not free your textures and
  geometries.

```ts
effect.addEventListener("drained", () => effect.dispose());
effect.play({ loop: false });
```

If the editor could not tell an emitter's longest particle lifetime, `"drained"` does not arrive
once that emitter has spawned. The editor warns about such an emitter in its behavior graph. Stop
such an effect yourself, waiting out the particle lifetime after `"finished"`.

### Pool

A one-shot effect can go back to a pool on `"drained"` and play again:

```ts
class Pool {
  private readonly idle: MyEffect[] = [];

  constructor(private readonly build: () => MyEffect) {}

  play(scene: Scene, position: Vector3): void {
    const effect = this.idle.pop() ?? this.build();
    effect.position.copy(position);
    scene.add(effect);
    const onDrained = (): void => {
      effect.removeEventListener("drained", onDrained);
      effect.stop();
      effect.removeFromParent();
      this.idle.push(effect);
    };
    effect.addEventListener("drained", onDrained);
    effect.play({ loop: false });
  }
}
```

- A replay resets the timeline, the particles and scheduled emission. The transform, parameters and
  event listeners are kept.
- A pooled effect simulates no particles, but its meshes are still drawn - take it out of the scene.

### Spawning at a point

A one-shot effect fired often, such as a shot or a hit, can be one instance that spawns at every
point instead of a copy per point. Its emitters then tick and draw once a frame for all of its
spawns.

```ts
const hits = new ImpactConcrete(assets, { renderer, camera, overlap: 10 });
scene.add(hits);

function impact(point: Vector3, normal: Vector3): void {
  turn.setFromUnitVectors(UP, normal);
  hits.spawnAt({ position: point.toArray(), quaternion: turn.toArray() });
}

shot.spawnAt({
  position: muzzle.toArray(),
  quaternion: aim.toArray(),
  inherited: { Tracer: [range, ...tint] }, // what the Tracer emitter's births inherit
});
```

- `spawnAt` fires every burst and play of the timeline once, each after its time, as if the effect
  stood at the origin. The origin's rotation and scale default to the effect's own. Every spawn
  keeps its point, the later events included, and the particles of earlier spawns live on.
- The effect needs no `play()`. Leave it where it is, since an emitter that simulates in its own
  space keeps its particles relative to the effect. `play()` and `stop()` clear the particles of
  every spawn, and `"finished"` and `"drained"` do not come.
- `overlap` is how many spawns can be alive at once. Every emitter holds that many times the
  particles the editor sized it for. A sorted emitter then sorts that many times more particles,
  and on the GPU its cost grows with the square of that.
- On the GPU a burst of a spawn costs its emitter one extra simulation pass over the new particles,
  and a play one such pass on every frame it spawns in.
- three orders transparent objects by the position of the object, so every spawn of the effect is
  ordered against other effects as if it stood where the effect does. Where that shows, set the
  effect's `renderOrder`.
- The blended emitters of the effect draw in the order the editor lists them in, wherever each
  stands in the effect. An emitter that simulates in its own space or whose shaders read World
  Matrix is still ordered by where it stands, so an effect with two of those at different points can
  change its order as the camera moves. The order holds until `play()` or `stop()`. In a playing
  effect every emitter is ordered by where it stands.
- Each emitter draws the particles of all spawns at once, so where two spawns overlap on screen,
  every particle of a later emitter covers those of an earlier one, the nearer spawn's included.
- An effect that cannot be spawned at a point throws on the first call. It must have no VFX mesh,
  no value track and no play without end or over distance. An emitter that moves on the timeline can burst
  but not play, and one with a ribbon bursts only whole sections of it. The error names the
  emitter.

### Compiling ahead

Shaders compile on the first frame they draw in, for an emitter the first frame it has particles,
and that frame can stall. Some GPU drivers, Metal on iPhone among them, also build part of a draw
only when it first runs. `compile()` prepares both, for example behind a loading screen:

```ts
const effect = new MyEffect(assets, { renderer, camera });
scene.add(effect);
await effect.compile(renderer, camera, scene);
renderer.render(scene, camera);
```

`compile()` resolves once the programs are built. The first frame after that which draws the effect
draws every emitter with no particle shown, into every target the effect is drawn into, and the
driver builds the rest of its draws there. That frame can stall, so draw it while a stall does not
show: behind the loading screen, as above, or at a moment the game holds still. After it the effect
can leave the scene.

`compile()` also waits for the programs of the GPU simulation and the GPU sort, which three does
not build. `simulationReady()` waits for them alone, for a game that compiles three's programs
itself:

```ts
await renderer.compileAsync(scene, camera);
await effect.simulationReady();
```

Such a game leaves the first draw of each emitter to the first frame it has particles.

- On three r157 `compile()` compiles the whole `scene` synchronously and stalls until three's
  programs are built, so add the effect to the scene before the call. From r158 it waits without
  stalling.
- Without `KHR_parallel_shader_compile` a build cannot be waited for without stalling. `compile()`
  then stalls once for each program sparcoon builds, in a timer callback of its own. On r157 each
  of three's programs stalls on its first draw. From r158 `compile()` stalls for three's programs
  the same way, and the first frame that draws the effect does not wait for the links.
- Turn `renderer.debug.checkShaderErrors` off in production. With it on, three reads the logs of
  every program it builds: on r157 while compiling, from r158 on its first draw, or in `compile()`
  without `KHR_parallel_shader_compile`.
- A program the driver rejects does not reject `compile()` or `simulationReady()`. The failure is
  logged and `getEmitter(name)?.simulationFailure` holds the driver's log. Without its simulation program the
  emitter spawns no particles, and without its sort program it draws them unsorted.
- `compile()` builds three's programs for the render target set on the renderer. If the effect
  draws into a post-processing buffer, set that target before the call: the programs for any other
  target build, with a stall, in the first frame that draws the effect.
- Shadow pass shaders build in the first frame that draws the effect, when the shadow map is
  rendered in it.
- An effect built after every earlier copy of it was disposed compiles again.

## Driving it from code

### Parameters and objects

```ts
effect.setEmitterParam("Sparks", "intensity", 0.7);
effect.setMeshParam("Shockwave", "glow", [1, 0.4, 0.1]);

effect.getEmitter("Sparks")?.position.set(0, 1, 0);
effect.getMesh("Shockwave")?.rotateY(Math.PI);
```

- Emitter, mesh and parameter names are typed in the exported module, and an unknown parameter name
  is ignored.
- Channels excluded from the export in the editor are left alone by the timeline - your code sets
  their values.

### Moving an emitter

An emitter simulates in world space or in its own space, as the editor sets it.

- In world space a particle stays where it was born while you move the emitter, and its trail
  stays behind.
- In its own space the particles, their trails and ribbons move, turn and scale with the emitter.

### Emission

```ts
const sparks = effect.getEmitter("Sparks");
if (sparks) {
  sparks.burst(64); // a burst, returns a handle for stop()
  sparks.burst(16, { origin: { position: [2, 1, 0] } }); // a burst from another point
  sparks.play(120); // particles per second
  sparks.play(8, { over: "distance" }); // particles per unit the emitter travels
  // 200 per second, fading out to none over a second
  sparks.play(200, {
    duration: 1,
    rateCurve: [
      [0, 1],
      [1, 0],
    ],
  });
  sparks.stop(); // with no argument, cancels all of the emitter's emission
  sparks.prewarm(2); // simulate 2 seconds ahead
}
```

- `origin` sets the birth point and velocity in world space. Its rotation and scale default to the
  emitter's.
- `rateCurve` multiplies the rate over the play's duration, which must be finite and above 0. Each
  point is a fraction of the duration from 0 to 1, in ascending order, and a multiplier of 0 or
  more. The curve is linear between points and held beyond the first and last.
- Below the `"high"` quality level a burst and a play are thinned (see [Quality](#quality)).

### Particle events

```ts
const shells = effect.getEmitter("Shells");
const stopListening = shells?.onParticleEvent("death", (death) => {
  playBang(death.position); // the object is reused, so copy what you keep
});
shells?.onParticleEvent("birth", (birth) => playLaunch(birth.position));
shells?.onParticleEvent({ signal: "hit" }, (hit) => playThud(hit.position));
```

- A signal is raised by the emitter's behavior graph during a particle's life, once per update in
  which its value is above 0.5. `particleSignals` lists the names an emitter raises, and a name it
  does not raise throws.
- Only a CPU emitter reports events (`reportsParticleEvents`). The source of a reaction simulates
  on the CPU if the emitter reacting to it is built at the current quality level.
- Listeners run after every emitter of the world has ticked: in one frame signals first, then
  deaths, then births.
- Positions and velocities are reported in world space. A birth is reported at the position its
  spawn chose, with the velocity of the emitter or of the spawn origin. A death is reported after
  the particle's last update and a signal after the update that raised it, each with how fast the
  particle moved through the world over that frame.
- `slot` holds every attribute of the particle, in the space the emitter simulates in. At a birth only what its spawn wrote is set. To let
  the particles of your own burst inherit values, pass them in `origin.inherited`. Without it the
  particles get the default values.

### Sorting and capacity

```ts
if (sparks?.sort !== undefined) {
  sparks.camera = closeUpCamera; // sorts by distance from another camera
  sparks.sort.fraction = 0.25; // share of frames that re-sort
}
```

- An emitter sorts its particles back to front when the editor gives it a sort interval, on the CPU
  and on the GPU. Whether it sorts is fixed when the effect is built: an emitter without sorting
  has no `sort`, and the fraction of one with it can be changed. It sorts from the emitter's
  `camera`, which can be changed too.
- An emitter with a trail or a ribbon, or one that does not draw its particles, does not sort.
- On the GPU the cost of a sort grows with the square of the capacity.
- An emitter's capacity is set in the editor and does not grow. A new particle takes the next slot
  even if a live one is there, so the capacity has to cover the emission rate times the lifetime.
- `particleCount`, `particleCapacity` and `particleOverflowCount` show the occupancy. A nonzero
  `particleOverflowCount` means the capacity is too small. The GPU has no exact count, so
  `particleCount` equals the capacity and `particleOverflowCount` is `undefined`.

## Worlds

A world sets the clock for its effects. By default every effect is in one world, and `FXWorld.update`
advances them by one delta. A separate world is needed to slow down or pause some of the effects:

```ts
const slowmo = new FXWorld();
const boss = new MyEffect(assets, { renderer, world: slowmo });
scene.add(boss);

function frame(deltaSeconds: number): void {
  FXWorld.update(deltaSeconds);
  slowmo.update(deltaSeconds * 0.3);
  renderer.render(scene, camera);
}
```

`world.dispose()` disposes every effect of the world.

## Quality

One quality level, `"low"`, `"medium"` or `"high"`, holds for every effect of the library. Picking
it for the device is up to the game. Set it before creating effects:

```ts
import { fxSetQuality } from "sparcoon";

fxSetQuality(isWeakDevice ? "low" : "high");
const effect = new MyEffect(assets, { renderer, camera });

fxSetQuality("medium"); // later, if frames run long
```

|                                            | `"high"` | `"medium"` | `"low"` |
| ------------------------------------------ | -------- | ---------- | ------- |
| Births of bursts and plays                 | all      | 0.6        | 0.3     |
| Sorts                                      | all      | 0.5        | 0.25    |
| Emitters and meshes shown from `"medium"`  | yes      | yes        | no      |
| Emitters and meshes shown only at `"high"` | yes      | no         | no      |
| Shadows cast                               | yes      | yes        | no      |

- A change applies from the next frame and compiles nothing.
- An effect created at a level does not build the emitters and meshes shown only above it, and an
  effect created at `"low"` builds no shadows. Raising the level later does not bring them back, and
  `getEmitter` and `getMesh` return `undefined` for an emitter or mesh that was not built.
- A burst is thinned to no fewer than one particle. An emitter that draws a ribbon is not thinned,
  since its particles are the ribbon's points. For a spawn of your own that follows another
  emitter's particles, which are thinned already, pass `{ scaleByQuality: false }` to `burst` or
  `play`.
- Below the level an emitter is shown from, its particles are cleared and it spawns none. Its
  plays and delayed bursts run out their time meanwhile. A mesh below its level hides its material, so its own
  `visible` stays yours. Both levels can be changed in code through `minQuality`.
- The capacity of an emitter is the same at every level.

## Scene

### Lighting and shadows

- Lit effects use the lights of your scene. Lambert and Half-Lit take all of three's lights, ambient
  takes only the ambient, hemisphere and light probe ones. The editor's preview lighting is not
  exported.
- Since 0.188 three ignores a `LightProbe`, so it does not light the effects either. Light them with
  an `AmbientLight` or a `HemisphereLight` instead.
- Which objects of an effect cast and receive shadows is set in the editor.

### Scene depth

Three nodes read the depth of the opaque scene a camera sees. Depth Fade fades particles out near
its surfaces (soft particles), Depth Sample lets GPU-simulated particles collide with them, and
Random Depth Point gives GPU-simulated particles a birth point on them. For each the camera needs a
depth texture of the opaque scene:

```ts
import { DepthTexture, Group, WebGLRenderTarget } from "three";
import { fxSetCameraDepth } from "sparcoon";

const depthPass = new WebGLRenderTarget(width, height, {
  depthTexture: new DepthTexture(width, height),
});
fxSetCameraDepth(camera, depthPass.depthTexture);

const effects = new Group();
scene.add(effects);
effects.add(effect);

// each frame
effects.visible = false;
renderer.setRenderTarget(depthPass);
renderer.render(scene, camera);
effects.visible = true;
renderer.setRenderTarget(null);
renderer.render(scene, camera);
```

- Any depth texture works, at any resolution, for example from a separate pass, a copy of the depth
  buffer or post-processing, as long as the camera's whole view fills it. The camera itself may
  draw into a part of the canvas or target through `renderer.setViewport`. Keeping the depth
  current, resizes included, is up to you.
- A depth drawn into the bottom left corner of a larger texture, for example at a dynamic
  resolution, is given with its size in texels: `fxSetCameraDepth(camera, texture, region)`, where
  `region` is a `Vector2`. Change it in place whenever the depth is drawn at another size. Depth
  Sample reads it with the depth of the frame before, so update it together with that depth.
- Without depth, Depth Fade draws hard edges, Depth Sample finds no surface and Random Depth Point
  no point. Depth Fade also draws hard edges into the target that owns the camera's depth.
- Do not give a camera the depth of a target another camera draws the effects into.
- Logarithmic and reversed depth buffers are not supported.

Collisions with the depth and births on it have rules of their own:

- They run only in the GPU simulation, on WebGL2. On Baseline and in the CPU simulation Depth
  Sample finds no surface and Random Depth Point no point.
- A tick reads the depth of the frame rendered before it, so collisions and births lag one frame
  behind the scene. Move the camera before `FXWorld.update`, not between it and `renderer.render`.
- Only what the depth holds counts: opaque surfaces in view. Particles off screen, behind the
  camera or more than the node's thickness behind a surface find none, and births land only on
  surfaces in view.
- An emitter reads the depth of its `camera`, the effect's `options.camera` unless changed. Other
  cameras drawing the effect do not change it.
- Where Random Depth Point finds no point, an effect usually kills the birth. A particle killed at
  birth is reported neither as a birth nor as a death.

### Atlases

A texture slot accepts a sprite from an atlas. `fxAtlasRegion` builds it from a TexturePacker or
free-tex-packer frame entry:

```ts
import { fxAtlasRegion } from "sparcoon";

const atlas = loader.load("atlas.png");
const { frames, meta } = atlasJson; // the packer's JSON

const assets: MyEffectAssets = {
  spark: fxAtlasRegion(atlas, frames["spark.png"], meta.size),
};
```

- Texture wrapping repeats the sprite, not the atlas.
- An atlas sprite costs a few shader operations and a shader of its own.

### Signed distance fields

An effect whose particles sample an SDF takes it among its assets as a `Data3DTexture` in R8:
`RedFormat` and `UnsignedByteType`, texels in `image.data` with x varying fastest, then y, then z.
The box the field fills and how a texel encodes a distance are part of the effect, so the texture
carries only the texels. How you store and load them is up to you.

The editor downloads a baked SDF as a grayscale PNG of its slices, with the size in the file name
(`Box SDF 64x64x64.png`). Slice `z` is the tile at column `z % columns` and row
`floor(z / columns)`, where `columns` is `ceil(sqrt(depth))`, and its rows run from the top. This
builds the texture from it:

```ts
import { Data3DTexture, RedFormat, UnsignedByteType } from "three";

function sdfFromSlices(image: HTMLImageElement, width: number, height: number, depth: number) {
  const canvas = document.createElement("canvas");
  canvas.width = image.width;
  canvas.height = image.height;
  const context = canvas.getContext("2d")!;
  context.drawImage(image, 0, 0);
  const pixels = context.getImageData(0, 0, image.width, image.height).data;
  const columns = Math.ceil(Math.sqrt(depth));
  const texels = new Uint8Array(width * height * depth);
  for (let z = 0; z < depth; z++) {
    const left = (z % columns) * width;
    const top = Math.floor(z / columns) * height;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        texels[(z * height + y) * width + x] = pixels[((top + y) * image.width + left + x) * 4];
      }
    }
  }
  const sdf = new Data3DTexture(texels, width, height, depth);
  sdf.format = RedFormat;
  sdf.type = UnsignedByteType;
  return sdf;
}
```

- Keep `image.data` after loading. The simulation reads the texels from it.
- The texture's filter and wrap settings are ignored. Both simulations sample it trilinearly,
  clamped to its edges.

### Mesh variants

An emitter can draw several meshes, each particle one of them, in one draw call. The effect asks for
each mesh as a `BufferGeometry` under its own name:

```ts
const assets: MyEffectAssets = {
  chunkA: chunks.getObjectByName("ChunkA").geometry,
  chunkB: chunks.getObjectByName("ChunkB").geometry,
};
```

- The meshes are merged into one geometry when the emitter is built. A change made to a mesh
  afterwards does not reach it, and reaches the emitters built after the change.
- Every particle runs the vertices of all the meshes, and those of the meshes it does not draw are
  dropped before rasterization. A heavy mesh beside a light one makes every particle cost as much
  as both.

### Meshes of the scene

An effect samples a mesh's surface in one of two ways, as its graph says:

- As a shape of the effect: points in the mesh's own space, which the effect takes where it goes.
  The effect asks for a `BufferGeometry`.
- As an object of your scene: points in the world, where three draws the mesh, wherever the effect
  is. The effect asks for the `Mesh` or `SkinnedMesh` your scene draws. A skinned mesh is bound to
  its skeleton, with `skinIndex` and `skinWeight` in its geometry.

```ts
const assets: MyEffectAssets = {
  rock: level.getObjectByName("Rock") as Mesh,
  hero: heroModel.getObjectByName("Body") as SkinnedMesh,
};
```

A mesh's points are taken through its world matrix. A skinned mesh's are posed by the bone
matrices of its skeleton, so they land where three draws the body, whatever nodes it hangs under (a
glTF armature scaled by 0.01 included), whatever their scale and in either bind mode.

- `FXWorld.update` reads every mesh's world matrix and skeleton once, before its effects step.
  three updates both while it renders the scene, so a step before the frame's render reads the
  previous frame's place and pose, and a mesh three skips, hidden or frustum-culled, keeps its last
  pose. To spawn on this frame's, update the scene's world matrices and call a skinned mesh's
  `skeleton.update()` before `FXWorld.update`. Until its skeleton is first updated a skinned mesh's
  surface keeps its unposed shape.
- A point's velocity is its move from the previous place and pose to the current one over the
  world's time between them, the move of the whole mesh included. It is zero before a second pose,
  and once the pose has gone unchanged for twice its last interval (a mesh standing still, a hidden
  mesh, a paused animation). An emitter that simulates in its own space takes the velocity against
  itself, so a mesh that moves with it adds none.
- After you put a mesh somewhere else in one step, a respawn or a teleport, tell its world to
  forget how it moved. Otherwise the particles born next take that step as its velocity.

  ```ts
  hero.position.copy(spawnPoint);
  FXWorld.getDefault().forgetMotion(heroBody);
  ```

- An effect can read vertex attributes at the points, such as `uv`, `color` or one of your own,
  blended between the vertices of the triangle. Creating the effect throws an error when the
  geometry lacks one or it has fewer components than the effect reads. Only missing normals are
  computed, as three does.
- `GLTFLoader` gives an attribute of your own its name in lower case: `_WAVE` in the file is `_wave`
  in the geometry. A model optimizer that drops the attributes the material does not use has to
  keep the ones the effect reads.
- Vectors in an attribute other than the normal come as stored. The mesh's place and pose do not
  turn them.
- Morph targets do not move the surface.
- A change to the geometry after the effect is built does not reach it. The place and pose are
  read on every step.

## Checks

- Argument checks run only in a development build and are removed with `NODE_ENV=production`.
- An effect exported for another minor version logs a warning naming both versions. The runtime's
  version is `FX_RUNTIME_VERSION`.
- Given a `renderer`, a trail or a ribbon that needs more vertex attributes, varyings, uniforms or
  textures than the GPU offers (a heavy one on WebGL1) is skipped with a warning, and its particles
  draw without it.

## The `sparcoon/editor` entry point

An unstable API for tools that build emitters and meshes from artifacts directly. It is not needed
for playing effects.

## The `sparcoon/helpers` entry point

The code exported effects share. They import it themselves, and a game does not call it.

## Development

```sh
npm ci
npm run build
npm test
npm run lint
```

The GLSL helpers in `src/helpers/glsl.ts` are generated from `scripts/glsl`. After changing them,
run `npm run generate`.

When reporting a bug, attach a minimal reproduction and the editor project `.json`.

## License

MIT. See [LICENSE](LICENSE).
