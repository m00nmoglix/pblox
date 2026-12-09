import { buildRobloxSwordMesh, attachToolToAvatar } from '../tools.js';
import { loadR6Anims, applyToolAnimation } from '../anim.js';
import { SWORD_RULES, swordAnimation, setSwordGrip } from '../sword.js';
import { stepSwordRagdoll, clearSwordRagdoll } from '../sword-ragdoll.js';

export function syncAvatarSwordVisual(avatar, show, weapon = null) {
  attachToolToAvatar(avatar, show ? { buildMesh: () => buildRobloxSwordMesh(weapon) } : null);
}

export function createSwordPlaceRuntime($) {
  let active = false;
  let weapon = null;
  let animData = null;
  let lastActivationAt = -Infinity;
  let savedBackground = null;
  let savedFogColor = null;
  let targetId = null;
  let bound = false;
  const equipStates = new WeakMap();
  const sounds = Object.fromEntries(['equip', 'slash', 'lunge'].map(name => {
    const sound = new Audio('/assets/sword-audio/' + name + '.audio');
    sound.preload = 'auto';
    return [name, sound];
  }));

  function playSound(name, avatar, ctx) {
    const distance = avatar.root.position.distanceTo(ctx.local.root.position);
    const volume = Math.max(0, 1 - distance / 70);
    if (!volume) return;
    const sound = sounds[name].cloneNode();
    sound.volume = volume * (name === 'equip' ? 1 : 0.7);
    sound.play().catch(() => {});
  }

  function updateHealth(avatar, ctx) {
    avatar.root.visible = true;
    if (avatar === ctx.local && $('swordHealth')) {
      $('swordHealth').textContent = avatar._dead ? 'Возрождение…'
        : avatar._downed ? 'Вы повержены' : (avatar._hp ?? 100) + ' / 100';
    }
  }

  function giveSword(ctx) {
    ctx.toolSystem.setTools([{
      id: 'Sword',
      name: 'Sword',
      buildMesh: () => buildRobloxSwordMesh(weapon),
      onActivate: (c) => triggerSwing(c || ctx),
    }], true);
  }

  function triggerSwing(ctx) {
    if (!active || ctx.local._dead || ctx.local._downed || !ctx.toolSystem.getEquipped()) return;
    const now = Date.now();
    const action = ctx.local.swordAction;
    if (action?.mode === 'lunge' && now - action.startedAt < SWORD_RULES.lungeSeconds * 1000) return;
    if (now - lastActivationAt < SWORD_RULES.activationInterval * 1000) return;
    const mode = now - lastActivationAt < SWORD_RULES.doubleClickSeconds * 1000 ? 'lunge' : 'slash';
    lastActivationAt = now;
    ctx.local.swordAction = { mode, startedAt: now };
    playSound(mode, ctx.local, ctx);
    ctx.getNet()?.swordSwing();
  }

  function interact(code, ctx) {
    if (!active || ctx.local._dead || ctx.local._downed || !targetId) return;
    if (code === 'KeyE') ctx.getNet()?.send({ t: 'swordFinish', targetId });
    else ctx.note?.(code === 'KeyG' ? 'Glory пока не добавлено' : 'Поднятие игрока пока не добавлено');
  }

  return {
    slug: 'sword',
    async mount(ctx) {
      active = true;
      lastActivationAt = -Infinity;
      savedBackground = ctx.scene.background.clone();
      savedFogColor = ctx.scene.fog.color.clone();
      ctx.scene.background.setHex(0x9bc9ec);
      ctx.scene.fog.color.setHex(0x9bc9ec);
      $('goatUiRoot')?.classList.add('is-hidden');
      $('swordUiRoot')?.classList.add('is-hidden');
      $('coreReset')?.classList.add('is-hidden');
      $('swordHealth')?.classList.remove('is-hidden');
      const [res, animations] = await Promise.all([fetch('/api/sword/config'), loadR6Anims()]);
      if (!res.ok || !animations?.anims.toolnone) throw new Error('Sword assets failed to load');
      weapon = (await res.json()).weapons.Sword;
      animData = animations;
      if (!active) return;
      ctx.local._dead = false;
      ctx.local._downed = false;
      clearSwordRagdoll(ctx.local);
      ctx.local._hp = 100;
      updateHealth(ctx.local, ctx);
      giveSword(ctx);
    },
    unmount(ctx) {
      active = false;
      ctx.local._downed = false;
      ctx.local._dead = false;
      ctx.local.root.visible = true;
      clearSwordRagdoll(ctx.local);
      targetId = null;
      $('swordDownedActions')?.classList.add('is-hidden');
      ctx.toolSystem.clearTools();
      $('swordHealth')?.classList.add('is-hidden');
      if (savedBackground) ctx.scene.background.copy(savedBackground);
      if (savedFogColor) ctx.scene.fog.color.copy(savedFogColor);
    },
    onSpawnPeer(avatar, player) {
      syncAvatarSwordVisual(avatar, player.equippedTool === 'Sword', weapon);
      avatar.swordAction = player.swordAction;
      avatar._hp = player.hp ?? 100;
      avatar._dead = Boolean(player.dead);
      avatar._downed = Boolean(player.downed);
      avatar._ragdoll = player.ragdoll;
      avatar.root.visible = true;
    },
    onNetMessage(msg, ctx) {
      const avatar = msg.id === ctx.getMyId() ? ctx.local : ctx.peers.get(msg.id);
      switch (msg.t) {
        case 'swordRagdolls':
          for (const pose of msg.ragdolls) {
            const target = pose.id === ctx.getMyId() ? ctx.local : ctx.peers.get(pose.id);
            if (target && (target._downed || target._dead)) target._ragdoll = pose;
          }
          return true;
        case 'swordSpawn':
          ctx.teleport(msg.position);
          return true;
        case 'swordRespawn':
          if (!avatar) return true;
          avatar._hp = 100;
          avatar._dead = false;
          avatar._downed = false;
          clearSwordRagdoll(avatar);
          avatar.swordAction = null;
          avatar.root.position.set(...msg.position);
          if (avatar === ctx.local) {
            lastActivationAt = -Infinity;
            ctx.teleport(msg.position);
            giveSword(ctx);
          } else {
            avatar.target?.set(...msg.position);
            syncAvatarSwordVisual(avatar, true, weapon);
          }
          updateHealth(avatar, ctx);
          return true;
        case 'toolEquip':
          if (!avatar) return true;
          if (avatar !== ctx.local) syncAvatarSwordVisual(avatar, msg.toolId === 'Sword', weapon);
          if (avatar === ctx.local && !msg.toolId && (avatar._dead || avatar._downed)) ctx.toolSystem.clearTools();
          return true;
        case 'swordSwing':
          if (!avatar) return true;
          if (avatar !== ctx.local || avatar.swordAction?.mode !== msg.mode) playSound(msg.mode, avatar, ctx);
          avatar.swordAction = { mode: msg.mode, startedAt: msg.startedAt };
          return true;
        case 'swordState':
          ctx.local.swordAction = msg.action;
          return true;
        case 'hp':
          if (!avatar) return true;
          avatar._hp = msg.hp;
          avatar._dead = Boolean(msg.dead);
          avatar._downed = Boolean(msg.downed);
          if (msg.ragdoll) avatar._ragdoll = msg.ragdoll;
          if (avatar._dead || avatar._downed) {
            avatar.swordAction = null;
            if (avatar === ctx.local) ctx.toolSystem.clearTools();
          }
          updateHealth(avatar, ctx);
          return true;
      }
      return false;
    },
    onKeyDown(e, ctx) {
      if (['KeyE', 'KeyG', 'KeyC'].includes(e.code)) {
        interact(e.code, ctx);
        return true;
      }
      if (e.code !== 'KeyF') return false;
      triggerSwing(ctx);
      return true;
    },
    update(dt, ctx) {
      if (!active) return;
      const now = Date.now();
      for (const avatar of [ctx.local, ...ctx.peers.values()]) {
        if (avatar._ragdoll) {
          stepSwordRagdoll(avatar, dt);
          continue;
        }
        const equipped = Boolean(avatar._hasToolEquipped);
        if (equipped && !equipStates.get(avatar)) playSound('equip', avatar, ctx);
        equipStates.set(avatar, equipped);
        if (!equipped || avatar._dead || avatar._downed) continue;
        const pose = swordAnimation(avatar.swordAction, now);
        const blend = pose.name === 'toolnone'
          ? Math.min(1, (performance.now() - avatar.toolEquippedAt) / 100) : 1;
        applyToolAnimation(avatar, animData, pose.name, pose.time, blend);
        const tool = avatar.limbs.armR.getObjectByName('equippedTool');
        if (tool) setSwordGrip(tool, pose.grip);
      }
      targetId = null;
      let nearestDistance = SWORD_RULES.interactionRange;
      if (!ctx.local._dead && !ctx.local._downed) {
        for (const [id, peer] of ctx.peers) {
          const torso = peer._ragdoll?.parts?.Torso;
          if (!peer._downed || peer._dead || !torso) continue;
          const distance = Math.hypot(torso[0] - ctx.pos.x, torso[1] - ctx.pos.y - 3, torso[2] - ctx.pos.z);
          if (distance < nearestDistance) {
            nearestDistance = distance;
            targetId = id;
          }
        }
      }
      $('swordDownedActions')?.classList.toggle('is-hidden', !targetId);
      if (targetId && $('swordDownedName')) $('swordDownedName').textContent = ctx.peers.get(targetId).playerName || 'Player';
      if (!ctx.local._dead && !ctx.local._downed && (Math.abs(ctx.pos.x) > 128 || Math.abs(ctx.pos.z) > 128 || ctx.pos.y < -8)) {
        ctx.teleport([0, 0, 0]);
      }
    },
    bindUi(ctxProvider) {
      if (bound) return;
      bound = true;
      for (const [id, code] of [['swordActionFinish', 'KeyE'], ['swordActionGlory', 'KeyG'], ['swordActionCarry', 'KeyC']]) {
        $(id)?.addEventListener('click', () => interact(code, ctxProvider()));
      }
    },
  };
}
