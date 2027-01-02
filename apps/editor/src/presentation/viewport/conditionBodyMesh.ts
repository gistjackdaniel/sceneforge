import { CylinderGeometry, Group, Mesh, MeshStandardMaterial, Quaternion, SphereGeometry, Vector3 } from "three";
import type { Capsule } from "../../domain/render/conditionBody";

const UP = new Vector3(0, 1, 0);

/**
 * Clay capsules that stand in for an actor in the condition bundle. Each capsule is a tube and two balls that share
 * unit geometry. `group` belongs at the scene's origin: capsules are placed in world space.
 */
export class ConditionBodyMesh {
  readonly group = new Group();
  private readonly tube = new CylinderGeometry(1, 1, 1, 24, 1, true);
  private readonly ball = new SphereGeometry(1, 24, 12);
  private readonly clay = new MeshStandardMaterial({ color: 0xb4b4b4, roughness: 0.9 });
  private readonly parts: Array<{ tube: Mesh; from: Mesh; to: Mesh }> = [];
  private readonly axis = new Vector3();
  private readonly turn = new Quaternion();

  /** Moves the capsules. Meshes are made on the first call and hidden when a later call brings fewer capsules. */
  set(capsules: readonly Capsule[]): void {
    while (this.parts.length < capsules.length) {
      const part = { tube: new Mesh(this.tube, this.clay), from: new Mesh(this.ball, this.clay), to: new Mesh(this.ball, this.clay) };
      this.group.add(part.tube, part.from, part.to);
      this.parts.push(part);
    }
    this.parts.forEach(({ tube, from, to }, index) => {
      const capsule = capsules[index];
      tube.visible = from.visible = to.visible = Boolean(capsule);
      if (!capsule) return;
      from.position.fromArray(capsule.from);
      to.position.fromArray(capsule.to);
      from.scale.setScalar(capsule.radius);
      to.scale.setScalar(capsule.radius);
      const span = this.axis.subVectors(to.position, from.position).length();
      tube.visible = span > 1e-6;
      tube.position.addVectors(from.position, to.position).multiplyScalar(0.5);
      tube.quaternion.copy(this.turn.setFromUnitVectors(UP, this.axis.divideScalar(span || 1)));
      tube.scale.set(capsule.radius, span, capsule.radius);
    });
  }

  dispose(): void {
    this.group.removeFromParent();
    this.tube.dispose();
    this.ball.dispose();
    this.clay.dispose();
  }
}
