import * as CANNON from 'cannon-es';
import * as THREE from 'three';
import { swordBodyMatrices } from '../../client/sword.js';

export function createSwordRagdolls(animData) {
  const world = new CANNON.World({ gravity: new CANNON.Vec3(0, -75, 0), allowSleep: true });
  world.solver.iterations = 16;
  world.defaultContactMaterial.friction = 0.65;
  world.defaultContactMaterial.restitution = 0.05;
  const floor = new CANNON.Body({ mass: 0, shape: new CANNON.Plane() });
  floor.quaternion.setFromEuler(-Math.PI / 2, 0, 0);
  world.addBody(floor);
  const dolls = new Map();
  const names = ['Torso', 'Head', 'Left Arm', 'Right Arm', 'Left Leg', 'Right Leg'];

  function remove(id) {
    const doll = dolls.get(id);
    if (!doll) return;
    for (const constraint of doll.constraints) world.removeConstraint(constraint);
    for (const body of doll.bodies) world.removeBody(body);
    dolls.delete(id);
  }

  function add(player, attacker) {
    remove(player.id);
    const parts = swordBodyMatrices(animData, player, Date.now());
    const bodies = parts.map((part, i) => {
      const position = new THREE.Vector3();
      const rotation = new THREE.Quaternion();
      part.matrix.decompose(position, rotation, new THREE.Vector3());
      const body = new CANNON.Body({
        mass: i === 0 ? 5 : 1,
        shape: new CANNON.Box(new CANNON.Vec3(...part.halfSize)),
        position: new CANNON.Vec3(position.x, position.y, position.z),
        quaternion: new CANNON.Quaternion(rotation.x, rotation.y, rotation.z, rotation.w),
        linearDamping: 0.3,
        angularDamping: 0.65,
        sleepSpeedLimit: 0.15,
        sleepTimeLimit: 1,
      });
      const dx = player.position[0] - attacker.position[0];
      const dz = player.position[2] - attacker.position[2];
      const distance = Math.hypot(dx, dz) || 1;
      body.velocity.set(dx / distance * 4, 1, dz / distance * 4);
      body.angularVelocity.set(1.8, 0.2 * i, 0.5);
      world.addBody(body);
      return body;
    });
    const pivots = [[0, 1, 0], [-1, 0.5, 0], [1, 0.5, 0], [-0.5, -1, 0], [0.5, -1, 0]];
    const childPivots = [[0, -0.5, 0], [0.5, 0.5, 0], [-0.5, 0.5, 0], [0, 1, 0], [0, 1, 0]];
    const constraints = pivots.map((pivot, i) => {
      const constraint = new CANNON.ConeTwistConstraint(bodies[0], bodies[i + 1], {
        pivotA: new CANNON.Vec3(...pivot),
        pivotB: new CANNON.Vec3(...childPivots[i]),
        axisA: new CANNON.Vec3(0, i === 0 ? 1 : -1, 0),
        axisB: new CANNON.Vec3(0, i === 0 ? 1 : -1, 0),
        angle: i === 0 ? Math.PI / 4 : Math.PI / 2,
        twistAngle: Math.PI / 4,
        collideConnected: false,
      });
      world.addConstraint(constraint);
      return constraint;
    });
    dolls.set(player.id, { bodies, constraints });
    return snapshot(player.id);
  }

  function snapshot(id) {
    const doll = dolls.get(id);
    if (!doll) return null;
    return { id, parts: Object.fromEntries(doll.bodies.map((body, i) => [names[i], [
      body.position.x, body.position.y, body.position.z,
      body.quaternion.x, body.quaternion.y, body.quaternion.z, body.quaternion.w,
    ]])) };
  }

  return {
    add,
    remove,
    step() {
      if (dolls.size) world.step(1 / 60, 0.05, 3);
    },
    snapshots: () => [...dolls.keys()].map(snapshot),
    position(id) {
      const body = dolls.get(id)?.bodies[0];
      return body ? [body.position.x, body.position.y, body.position.z] : null;
    },
    dispose() {
      for (const id of [...dolls.keys()]) remove(id);
    },
  };
}
