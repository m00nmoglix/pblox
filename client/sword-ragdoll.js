import * as THREE from 'three';

const position = new THREE.Vector3();
const rotation = new THREE.Quaternion();
const scale = new THREE.Vector3(1, 1, 1);
const world = new THREE.Matrix4();
const relative = new THREE.Matrix4();

export function stepSwordRagdoll(avatar, dt) {
  const parts = avatar._ragdoll?.parts;
  if (!parts) return;
  const nodes = {
    Torso: avatar.nodes.torso,
    Head: avatar.nodes.head,
    'Left Arm': avatar.limbs.armL,
    'Right Arm': avatar.limbs.armR,
    'Left Leg': avatar.limbs.legL,
    'Right Leg': avatar.limbs.legR,
  };
  const blend = avatar._ragdollPlaced ? Math.min(1, dt * 20) : 1;
  avatar.root.updateMatrixWorld(true);
  for (const [name, node] of Object.entries(nodes)) {
    const pose = parts[name];
    if (!pose) continue;
    position.set(pose[0], pose[1], pose[2]);
    rotation.set(pose[3], pose[4], pose[5], pose[6]);
    world.compose(position, rotation, scale);
    relative.copy(node.parent.matrixWorld).invert().multiply(world);
    relative.decompose(position, rotation, scale);
    node.position.lerp(position, blend);
    node.quaternion.slerp(rotation, blend);
    node.updateMatrixWorld(true);
  }
  avatar._ragdollPlaced = true;
}

export function clearSwordRagdoll(avatar) {
  avatar._ragdoll = null;
  avatar._ragdollPlaced = false;
  avatar.nodes.torso.position.set(0, 3, 0);
  avatar.nodes.head.position.set(0, 1.5, 0);
  avatar.limbs.armL.position.set(-1.5, 0, 0);
  avatar.limbs.armR.position.set(1.5, 0, 0);
  avatar.limbs.legL.position.set(-0.5, -2, 0);
  avatar.limbs.legR.position.set(0.5, -2, 0);
  for (const node of [avatar.nodes.torso, avatar.nodes.head, ...Object.values(avatar.limbs)]) {
    node.quaternion.identity();
  }
}
