import * as THREE from "three";

/** JPEG stills of a scene through any camera, as the screen would show it. Keeps one render target and one canvas. */
export class StillRenderer {
  private target?: THREE.WebGLRenderTarget;
  private readonly canvas = document.createElement("canvas");

  constructor(private readonly renderer: THREE.WebGLRenderer) {}

  render(scene: THREE.Scene, camera: THREE.Camera, [width, height]: readonly [number, number]): string {
    if (this.target?.width !== width || this.target.height !== height) {
      this.target?.dispose();
      // An sRGB target makes the GPU encode the linear shader output, so the bytes read back are display values.
      this.target = new THREE.WebGLRenderTarget(width, height, { samples: 4, colorSpace: THREE.SRGBColorSpace });
    }
    const { renderer, target, canvas } = this;
    const before = renderer.getRenderTarget();
    const scissor = renderer.getScissorTest();
    const bytes = new Uint8ClampedArray(width * height * 4);
    try {
      renderer.setScissorTest(false);
      renderer.setRenderTarget(target);
      renderer.clear();
      renderer.render(scene, camera);
      renderer.readRenderTargetPixels(target, 0, 0, width, height, bytes);
    } finally {
      renderer.setRenderTarget(before);
      renderer.setScissorTest(scissor);
    }
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Couldn't draw a still.");
    const image = context.createImageData(width, height);
    // WebGL rows run bottom-up.
    for (let y = 0; y < height; y += 1) image.data.set(bytes.subarray((height - 1 - y) * width * 4, (height - y) * width * 4), y * width * 4);
    for (let alpha = 3; alpha < image.data.length; alpha += 4) image.data[alpha] = 255;
    context.putImageData(image, 0, 0);
    return canvas.toDataURL("image/jpeg", 0.86);
  }

  dispose(): void { this.target?.dispose(); }
}
