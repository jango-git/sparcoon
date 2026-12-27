import type { Camera, Mesh, Object3D } from "three";
import { PerspectiveCamera, Scene, WebGLRenderer } from "three";

import { completeContext } from "./currentRenderer";
import { mockWebGL } from "./mockWebGL";

/** A camera 10 units in front of the origin, looking at it from `pitch` above and `yaw` aside. */
export function cameraAround(pitch: number, yaw: number): PerspectiveCamera {
  const camera = new PerspectiveCamera(50, 1, 0.1, 100);
  camera.position.set(
    10 * Math.sin(yaw) * Math.cos(pitch),
    10 * Math.sin(pitch),
    10 * Math.cos(yaw) * Math.cos(pitch),
  );
  camera.lookAt(0, 0, 0);
  return camera;
}

/** Cameras around the origin: from above, from below and from every side. */
export const CAMERAS_AROUND: readonly PerspectiveCamera[] = [-1.2, -0.4, 0.4, 1.2].flatMap(
  (pitch) => [0, 1.6, 3.1, 4.7].map((yaw) => cameraAround(pitch, yaw)),
);

/** The orders three draws `meshes` of `root` in, one for each of `cameras`, as the names given. */
export function drawOrders(
  root: Object3D,
  meshes: Readonly<Record<string, Mesh>>,
  cameras: readonly Camera[] = CAMERAS_AROUND,
): string[] {
  const { context } = mockWebGL();
  const canvas = Object.assign(context.canvas, { width: 100, height: 100, style: {} });
  const renderer = new WebGLRenderer({
    canvas: canvas as HTMLCanvasElement,
    context: completeContext(context, []),
  });
  const scene = new Scene();
  scene.add(root);
  let drawn: string[] = [];
  for (const [name, mesh] of Object.entries(meshes)) {
    mesh.onBeforeRender = (): void => {
      drawn.push(name);
    };
  }
  return cameras.map((camera) => {
    drawn = [];
    renderer.render(scene, camera);
    return drawn.join(" ");
  });
}
