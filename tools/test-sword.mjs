import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as THREE from 'three';
import { sampleR6Joint } from '../client/anim.js';
import { swordAnimation } from '../client/sword.js';
import { createSwordPlace } from '../server/places/sword.js';
import { createPlayer } from '../server/state.js';

const animations = JSON.parse(fs.readFileSync(new URL('../assets/r6-anims.json', import.meta.url)));

test('second-click lunge holds the sword horizontally without a full-body animation', () => {
  const action = { mode: 'lunge', startedAt: 1000 };
  for (const now of [1000, 1200, 1700]) {
    const pose = swordAnimation(action, now);
    assert.equal(pose.name, 'toolnone');
    assert.equal(pose.grip, 'out');
    assert.equal(pose.damage, 8);
  }
  assert.equal(swordAnimation(action, 1800).grip, 'up');
  assert.equal(swordAnimation({ mode: 'slash', startedAt: 1000 }, 1050).name, 'toolslash');
});

test('official tool animations rotate around the R6 shoulder', () => {
  assert.equal(animations.anims.toolnone.assetId, '182393478');
  for (const name of ['toolnone', 'toolslash', 'toollunge']) {
    for (let time = 0; time <= animations.anims[name].length; time += 0.025) {
      const arm = sampleR6Joint(animations, name, 'Right Arm', time);
      const shoulder = new THREE.Vector3(-0.5, 0.5, 0).applyMatrix4(arm);
      assert.ok(shoulder.distanceTo(new THREE.Vector3(1, 0.5, 0)) < 0.001, name);
    }
  }
});

function arena(t) {
  t.mock.timers.enable({ apis: ['Date', 'setInterval', 'setTimeout'], now: 100000 });
  const clients = new Map();
  const events = [];
  const place = createSwordPlace({
    clients,
    send: (_ws, msg) => events.push(msg),
    broadcast: msg => events.push(msg),
  });
  const add = id => {
    const ws = {};
    const player = createPlayer(id, id);
    player.place = 'sword';
    place.initPlayer(player);
    player.position = [0, 0, 0];
    clients.set(ws, player);
    return { ws, player };
  };
  t.after(() => place.dispose());
  return { place, events, add };
}

test('server determines double-click lunge and enforces its lockout', t => {
  const { place, events, add } = arena(t);
  const { ws, player } = add('attacker');
  place.onMessage(ws, player, { t: 'swordSwing', mode: 'lunge' });
  assert.equal(player.swordAction.mode, 'slash');
  t.mock.timers.tick(100);
  place.onMessage(ws, player, { t: 'swordSwing' });
  assert.equal(player.swordAction.mode, 'lunge');
  const startedAt = player.swordAction.startedAt;
  t.mock.timers.tick(100);
  place.onMessage(ws, player, { t: 'swordSwing' });
  assert.equal(player.swordAction.startedAt, startedAt);
  assert.equal(events.at(-1).t, 'swordState');
  t.mock.timers.tick(800);
  place.onToolEquip(ws, player, null);
  place.onMessage(ws, player, { t: 'swordSwing' });
  assert.equal(player.swordAction, null);
});

test('contact follows the blade, rejects targets behind it and survives equip spam', t => {
  const { place, add } = arena(t);
  const attacker = add('attacker');
  const victim = add('victim');
  const behind = add('behind');
  const distant = add('distant');
  victim.player.position = [1.5, 0, -1.5];
  behind.player.position = [0, 0, 4];
  distant.player.position = [50, 0, 0];
  for (const target of [victim, behind, distant]) place.onToolEquip(target.ws, target.player, null);
  t.mock.timers.tick(50);
  assert.equal(victim.player.hp, 99);
  assert.equal(behind.player.hp, 100);
  assert.equal(distant.player.hp, 100);
  place.onToolEquip(attacker.ws, attacker.player, null);
  place.onToolEquip(attacker.ws, attacker.player, 'Sword');
  t.mock.timers.tick(50);
  assert.equal(victim.player.hp, 99);
});

test('defeat leaves a ragdoll until a nearby player finishes it, then respawns', t => {
  const { place, events, add } = arena(t);
  const attacker = add('attacker');
  const { ws, player } = add('victim');
  place.onToolEquip(ws, player, null);
  player.position = [1.5, 0, -1.5];
  player.hp = 1;
  t.mock.timers.tick(50);
  assert.equal(player.dead, false);
  assert.equal(player.downed, true);
  assert.ok(player.ragdoll.parts.Torso);
  assert.equal(player.equippedTool, null);
  place.onToolEquip(ws, player, 'Sword');
  assert.equal(player.equippedTool, null);
  t.mock.timers.tick(5000);
  assert.equal(player.downed, true);
  assert.equal(player.dead, false);
  const torso = player.ragdoll.parts.Torso;
  attacker.player.position = [torso[0], 0, torso[2]];
  place.onMessage(attacker.ws, attacker.player, { t: 'swordFinish', targetId: player.id });
  assert.equal(player.dead, true);
  t.mock.timers.tick(3000);
  assert.equal(player.dead, false);
  assert.equal(player.hp, 100);
  assert.equal(player.equippedTool, 'Sword');
  assert.equal(player.ragdoll, null);
  assert.ok(events.some(e => e.t === 'swordRespawn' && e.id === player.id));
});

test('finish validates distance, target state and attacker state', t => {
  const { place, add } = arena(t);
  const attacker = add('attacker');
  const victim = add('victim');
  place.onMessage(attacker.ws, attacker.player, { t: 'swordFinish', targetId: victim.player.id });
  assert.equal(victim.player.dead, false);
  victim.player.position = [1.5, 0, -1.5];
  victim.player.hp = 26;
  place.onToolEquip(victim.ws, victim.player, null);
  t.mock.timers.tick(50);
  assert.equal(victim.player.hp, 25);
  assert.equal(victim.player.downed, true);
  attacker.player.position = [100, 0, 100];
  place.onMessage(attacker.ws, attacker.player, { t: 'swordFinish', targetId: victim.player.id });
  assert.equal(victim.player.dead, false);
  attacker.player.position = [0, 0, 0];
  attacker.player.downed = true;
  place.onMessage(attacker.ws, attacker.player, { t: 'swordFinish', targetId: victim.player.id });
  assert.equal(victim.player.dead, false);
  attacker.player.downed = false;
  place.onMessage(attacker.ws, attacker.player, { t: 'swordFinish', targetId: victim.player.id });
  assert.equal(victim.player.dead, true);
});

test('ragdoll physics settles on the floor and keeps all body parts attached', t => {
  const { place, events, add } = arena(t);
  const attacker = add('attacker');
  const victim = add('victim');
  victim.player.position = [1.5, 0, -1.5];
  victim.player.hp = 26;
  place.onToolEquip(victim.ws, victim.player, null);
  t.mock.timers.tick(50);
  place.onToolEquip(attacker.ws, attacker.player, null);
  const initialHeight = victim.player.ragdoll.parts.Torso[1];
  t.mock.timers.tick(5000);
  const parts = victim.player.ragdoll.parts;
  assert.equal(Object.keys(parts).length, 6);
  assert.ok(parts.Torso[1] < initialHeight - 1);
  for (const pose of Object.values(parts)) {
    assert.ok(pose.every(Number.isFinite));
    assert.ok(pose[1] > 0.2);
    assert.ok(Math.hypot(...pose.slice(0, 3).map((v, i) => v - parts.Torso[i])) < 4);
  }
  assert.equal(victim.player.hp, 25);
  assert.ok(events.some(e => e.t === 'swordRagdolls'));
});

test('slash and lunge apply the original damage values on contact', t => {
  const { place, add } = arena(t);
  const attacker = add('attacker');
  const victim = add('victim');
  place.onToolEquip(victim.ws, victim.player, null);
  victim.player.position = [1.5, 0, -1.5];
  place.onMessage(attacker.ws, attacker.player, { t: 'swordSwing' });
  t.mock.timers.tick(50);
  assert.equal(victim.player.hp, 94);
  victim.player.position = [50, 0, 0];
  t.mock.timers.tick(600);
  place.onMessage(attacker.ws, attacker.player, { t: 'swordSwing' });
  t.mock.timers.tick(100);
  place.onMessage(attacker.ws, attacker.player, { t: 'swordSwing' });
  victim.player.position = [1.5, 0, -4];
  t.mock.timers.tick(250);
  assert.equal(victim.player.hp, 86);
});
