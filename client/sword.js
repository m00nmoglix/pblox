import * as THREE from 'three';
import { sampleR6Joint } from './anim.js';

// Values and grip transforms from Workspace.Sword.SwordScript.
export const SWORD_RULES = {
  baseDamage: 1,
  slashDamage: 6,
  lungeDamage: 8,
  doubleClickSeconds: 0.2,
  activationInterval: 1 / 60,
  slashSeconds: 0.3,
  lungeSeconds: 0.8,
  gripOutAt: 0,
  lungeLiftSeconds: 0.4,
  lungeLiftSpeed: 10,
  contactCooldown: 0.5,
  respawnSeconds: 3,
  downedHealth: 25,
  interactionRange: 7,
};

function cframe(values) {
  const [x, y, z, a, b, c, d, e, f, g, h, i] = values;
  return new THREE.Matrix4().set(a, b, c, x, d, e, f, y, g, h, i, z, 0, 0, 0, 1);
}

const rightGripC0 = new THREE.Matrix4().makeTranslation(0, -1, 0)
  .multiply(new THREE.Matrix4().makeRotationX(-Math.PI / 2));
const grips = {
  up: cframe([0, 0, -1.70000005, 0, 0, 1, 1, 0, 0, 0, 1, 0]),
  out: cframe([0, 0, -1.70000005, 0, 1, 0, 1, 0, 0, 0, 0, -1]),
};
const gripMatrices = {
  up: rightGripC0.clone().multiply(grips.up.clone().invert()),
  out: rightGripC0.clone().multiply(grips.out.clone().invert()),
};

export function swordAnimation(action, now) {
  const elapsed = action ? Math.max(0, (now - action.startedAt) / 1000) : 0;
  if (action?.mode === 'lunge' && elapsed < SWORD_RULES.lungeSeconds) {
    return { name: 'toolnone', time: now / 1000, damage: SWORD_RULES.lungeDamage,
      grip: elapsed >= SWORD_RULES.gripOutAt ? 'out' : 'up' };
  }
  if (action?.mode === 'slash' && elapsed < SWORD_RULES.slashSeconds) {
    return { name: 'toolslash', time: elapsed, damage: SWORD_RULES.slashDamage, grip: 'up' };
  }
  return { name: 'toolnone', time: now / 1000, damage: SWORD_RULES.baseDamage, grip: 'up' };
}

export function setSwordGrip(tool, grip = 'up') {
  gripMatrices[grip].decompose(tool.position, tool.quaternion, tool.scale);
}

export function swordHandleMatrix(animData, position, yaw, action, now) {
  const pose = swordAnimation(action, now);
  const torso = sampleR6Joint(animData, pose.name, 'Torso', pose.time) || new THREE.Matrix4();
  torso.elements[13] += 3;
  const arm = sampleR6Joint(animData, pose.name, 'Right Arm', pose.time);
  const world = new THREE.Matrix4().makeTranslation(...position)
    .multiply(new THREE.Matrix4().makeRotationY(yaw));
  return world.multiply(torso).multiply(arm).multiply(gripMatrices[pose.grip]);
}

export function swordBodyMatrices(animData, player, now) {
  const pose = swordAnimation(player.equippedTool === 'Sword' ? player.swordAction : null, now);
  const torso = sampleR6Joint(animData, pose.name, 'Torso', pose.time) || new THREE.Matrix4();
  torso.elements[13] += 3;
  const world = new THREE.Matrix4().makeTranslation(...player.position)
    .multiply(new THREE.Matrix4().makeRotationY(player.yaw)).multiply(torso);
  const parts = [
    ['Torso', [0, 0, 0], [1, 1, 0.5]],
    ['Head', [0, 1.5, 0], [0.6, 0.6, 0.6]],
    ['Left Arm', [-1.5, 0, 0], [0.5, 1, 0.5]],
    ['Right Arm', [1.5, 0, 0], [0.5, 1, 0.5]],
    ['Left Leg', [-0.5, -2, 0], [0.5, 1, 0.5]],
    ['Right Leg', [0.5, -2, 0], [0.5, 1, 0.5]],
  ];
  return parts.map(([name, offset, halfSize]) => {
    const joint = name === 'Torso' ? new THREE.Matrix4()
      : (player.equippedTool === 'Sword' && sampleR6Joint(animData, pose.name, name, pose.time))
        || new THREE.Matrix4().makeTranslation(...offset);
    return { matrix: world.clone().multiply(joint), halfSize };
  });
}
