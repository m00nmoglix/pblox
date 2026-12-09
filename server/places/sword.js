/** Server-owned sword actions, contact damage and respawn on the baseplate. */
import fs from 'node:fs';
import * as THREE from 'three';
import { OBB } from 'three/addons/math/OBB.js';
import { SWORD_RULES, swordAnimation, swordHandleMatrix, swordBodyMatrices } from '../../client/sword.js';
import { createSwordRagdolls } from './sword-ragdoll.js';

export const SWORD_MAPS = [{ slug: 'baseplate', name: 'Baseplate' }];
export const SWORD_PASSIVES = {};

export function loadSwordWeapons() {
  const catalog = JSON.parse(fs.readFileSync(new URL('../../assets/sword-weapons.json', import.meta.url), 'utf8'));
  return { Sword: { ...catalog.Sword, ...SWORD_RULES } };
}

export function createSwordPlace({ clients, send, broadcast }) {
  const animData = JSON.parse(fs.readFileSync(new URL('../../assets/r6-anims.json', import.meta.url), 'utf8'));
  const contacts = new Map();
  const previousTransforms = new Map();
  const respawns = new Map();
  const ragdolls = createSwordRagdolls(animData);

  function spawn(player) {
    ragdolls.remove(player.id);
    player.ragdoll = null;
    player.hp = 100;
    player.maxHp = 100;
    player.dead = false;
    player.downed = false;
    player.playing = true;
    player.equippedSword = 'Sword';
    player.equippedTool = 'Sword';
    player.swordAction = null;
    player.position = [(Math.random() - 0.5) * 24, 0, (Math.random() - 0.5) * 24];
    player.lastSwordActivationAt = 0;
    player.lastSwordSwingAt = 0;
    previousTransforms.delete(player.id);
    contacts.delete(player.id);
    for (const hits of contacts.values()) hits.delete(player.id);
  }

  function sendSpawn(ws, player) {
    send(ws, { t: 'swordSpawn', position: player.position });
    broadcast({ t: 'swordRespawn', id: player.id, position: player.position, hp: 100 }, null, 'sword');
  }

  function damage(victim, amount, attacker) {
    victim.hp = Math.max(1, victim.hp - amount);
    victim.downed = victim.hp <= SWORD_RULES.downedHealth;
    if (victim.downed) {
      victim.ragdoll = ragdolls.add(victim, attacker);
      victim.equippedTool = null;
      victim.swordAction = null;
      broadcast({ t: 'toolEquip', id: victim.id, toolId: null }, null, 'sword');
    }
    broadcast({ t: 'hp', id: victim.id, hp: victim.hp, maxHp: 100, dead: false,
      downed: victim.downed, ragdoll: victim.ragdoll }, null, 'sword');
  }

  function finish(player, targetId) {
    if (player.dead || player.downed || targetId === player.id) return;
    const targetEntry = [...clients.entries()].find(([, p]) => p.id === targetId && p.place === 'sword');
    if (!targetEntry) return;
    const [victimWs, victim] = targetEntry;
    if (!victim.downed || victim.dead) return;
    const bodyPosition = ragdolls.position(victim.id);
    if (!bodyPosition || Math.hypot(...bodyPosition.map((n, i) => n - (player.position[i] + (i === 1 ? 3 : 0)))) > SWORD_RULES.interactionRange) return;
    victim.hp = 0;
    victim.dead = true;
    victim.downed = false;
    broadcast({ t: 'hp', id: victim.id, hp: 0, maxHp: 100, dead: true, downed: false }, null, 'sword');
    const timer = setTimeout(() => {
      respawns.delete(victim.id);
      if (!clients.has(victimWs)) return;
      spawn(victim);
      sendSpawn(victimWs, victim);
    }, SWORD_RULES.respawnSeconds * 1000);
    timer.unref?.();
    respawns.set(victim.id, timer);
  }

  function checkContacts() {
    ragdolls.step();
    const poses = ragdolls.snapshots();
    for (const pose of poses) {
      const player = [...clients.values()].find(p => p.id === pose.id);
      if (player) player.ragdoll = pose;
    }
    if (poses.length) broadcast({ t: 'swordRagdolls', ragdolls: poses }, null, 'sword');
    const players = [...clients.entries()].filter(([, p]) => p.place === 'sword' && !p.dead && !p.downed);
    const now = Date.now();
    for (const [attackerWs, attacker] of players) {
      const previous = previousTransforms.get(attacker.id) || { position: attacker.position, yaw: attacker.yaw, time: now };
      previousTransforms.set(attacker.id, { position: [...attacker.position], yaw: attacker.yaw, time: now });
      if (attacker.equippedTool !== 'Sword' || attacker.downed) continue;
      let hits = contacts.get(attacker.id);
      if (!hits) contacts.set(attacker.id, hits = new Map());
      const steps = Math.min(8, Math.max(1, Math.ceil((now - previous.time) / 10)));
      for (const [victimWs, victim] of players) {
        if (victimWs === attackerWs || victim.dead || victim.downed) continue;
        const distance = Math.hypot(...victim.position.map((n, i) => n - attacker.position[i]));
        if (distance > 12 || now - (hits.get(victim.id) || 0) < SWORD_RULES.contactCooldown * 1000) continue;
        const body = swordBodyMatrices(animData, victim, now).map(part =>
          new OBB(new THREE.Vector3(), new THREE.Vector3(...part.halfSize)).applyMatrix4(part.matrix));
        for (let step = 1; step <= steps; step++) {
          const alpha = step / steps;
          const position = attacker.position.map((n, i) => previous.position[i] + (n - previous.position[i]) * alpha);
          const yawDelta = Math.atan2(Math.sin(attacker.yaw - previous.yaw), Math.cos(attacker.yaw - previous.yaw));
          const time = previous.time + (now - previous.time) * alpha;
          const matrix = swordHandleMatrix(animData, position, previous.yaw + yawDelta * alpha, attacker.swordAction, time);
          const blade = new OBB(new THREE.Vector3(), new THREE.Vector3(0.5, 0.4, 2)).applyMatrix4(matrix);
          if (!body.some(part => blade.intersectsOBB(part))) continue;
          hits.set(victim.id, now);
          damage(victim, swordAnimation(attacker.swordAction, time).damage, attacker);
          break;
        }
      }
    }
  }

  const tick = setInterval(checkContacts, 50);
  tick.unref?.();

  return {
    slug: 'sword',
    getCurrentMap: () => 'baseplate',
    initPlayer: spawn,
    onJoin: sendSpawn,
    onToolEquip(ws, player, toolId) {
      player.equippedTool = !player.dead && !player.downed && toolId === 'Sword' ? 'Sword' : null;
      player.swordAction = null;
      broadcast({ t: 'toolEquip', id: player.id, toolId: player.equippedTool }, null, 'sword');
    },
    onMessage(ws, player, msg) {
      if (msg.t === 'swordFinish') {
        finish(player, String(msg.targetId || ''));
        return true;
      }
      if (msg.t !== 'swordSwing') return false;
      const now = Date.now();
      const busy = player.swordAction?.mode === 'lunge'
        && now - player.swordAction.startedAt < SWORD_RULES.lungeSeconds * 1000;
      if (player.dead || player.downed || player.equippedTool !== 'Sword' || busy
        || now - player.lastSwordActivationAt < SWORD_RULES.activationInterval * 1000) {
        send(ws, { t: 'swordState', action: player.swordAction });
        return true;
      }
      const mode = now - player.lastSwordActivationAt < SWORD_RULES.doubleClickSeconds * 1000 ? 'lunge' : 'slash';
      player.lastSwordActivationAt = now;
      player.lastSwordSwingAt = now;
      player.swordAction = { mode, startedAt: now };
      broadcast({ t: 'swordSwing', id: player.id, ...player.swordAction }, null, 'sword');
      return true;
    },
    onDisconnect(player) {
      ragdolls.remove(player.id);
      clearTimeout(respawns.get(player.id));
      respawns.delete(player.id);
      previousTransforms.delete(player.id);
      contacts.delete(player.id);
      for (const hits of contacts.values()) hits.delete(player.id);
    },
    dispose() {
      ragdolls.dispose();
      clearInterval(tick);
      for (const timer of respawns.values()) clearTimeout(timer);
    },
  };
}
