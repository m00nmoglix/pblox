/**
 * server/places/goat.js — isolated server-side runtime for the GOAT place.
 * Handles morphs, palettes, skins, sync pairs, and private rooms.
 */
import { getMorph } from '../morphs.js';
import { applyMorph, sanitizePalette } from '../state.js';

const ROOM_SLUGS = {
  'Comfy': 'comfy',
  'Gang House': 'gang-house',
  'Blacked Room': 'blacked-room',
};

export function createGoatPlace({ clients, send, broadcast }) {
  const privateRooms = new Map(); // roomId -> { id, preset, slug, ownerId, ownerName, pos, members }
  const syncGroups = new Map(); // groupId -> { id, anchorId, members: [playerId] }
  let nextSyncGroupSeq = 1;

  function findClientWsById(id) {
    for (const [ws, p] of clients.entries()) {
      if (p.id === id && p.place === 'goat') return ws;
    }
    return null;
  }

  function findPlayer(id) {
    for (const p of clients.values()) {
      if (p.id === id && p.place === 'goat') return p;
    }
    return null;
  }

  function findPlayerRoom(playerId) {
    for (const room of privateRooms.values()) {
      if (room.members.some((m) => m.id === playerId)) return room;
    }
    return null;
  }

  function sendRoomStateToMembers(room) {
    const payload = {
      id: room.id,
      preset: room.preset,
      slug: room.slug,
      ownerId: room.ownerId,
      ownerName: room.ownerName,
      pos: room.pos,
      members: room.members,
    };
    for (const m of room.members) {
      const mws = findClientWsById(m.id);
      if (mws) send(mws, { t: 'roomState', room: payload });
    }
  }

  function sendSyncGroupState(group) {
    if (!group) return;
    const members = group.members
      .map((id) => findPlayer(id))
      .filter(Boolean)
      .map((p) => ({ id: p.id, name: p.name, role: p.sync?.role || null }));
    for (const m of members) {
      const mws = findClientWsById(m.id);
      if (mws) {
        send(mws, {
          t: 'syncGroupState',
          groupId: group.id,
          anchorId: group.anchorId,
          members,
        });
      }
    }
  }

  function stopPlayerSync(player) {
    const groupId = player?.sync?.groupId;
    if (!groupId && !player?.sync) return;
    const group = groupId ? syncGroups.get(groupId) : null;
    player.sync = null;
    player.emote = null;
    if (!group) {
      broadcast({ t: 'syncStop', ids: [player.id] }, null, 'goat');
      return;
    }
    group.members = group.members.filter((id) => id !== player.id && findPlayer(id));
    if (group.members.length < 2) {
      const ids = [player.id, ...group.members];
      for (const id of group.members) {
        const mp = findPlayer(id);
        if (mp) {
          mp.sync = null;
          mp.emote = null;
        }
      }
      syncGroups.delete(group.id);
      broadcast({ t: 'syncStop', ids }, null, 'goat');
    } else {
      if (!group.members.includes(group.anchorId)) group.anchorId = group.members[0];
      broadcast({ t: 'syncStop', ids: [player.id] }, null, 'goat');
      sendSyncGroupState(group);
    }
  }

  function allocateRoomPos() {
    for (let i = 0; i < 64; i++) {
      const angle = i * 0.85;
      const dist = 1600 + i * 380;
      const pos = [Math.round(Math.cos(angle) * dist), 25, Math.round(Math.sin(angle) * dist)];
      let ok = true;
      for (const r of privateRooms.values()) {
        const d = Math.hypot(r.pos[0] - pos[0], r.pos[2] - pos[2]);
        if (d < 340) { ok = false; break; }
      }
      if (ok) return pos;
    }
    return [2200, 25, 2200];
  }

  function clearRoom(room) {
    for (const m of room.members) {
      const mp = findPlayer(m.id);
      if (mp) { stopPlayerSync(mp); mp.position = [0, 0.5, 0]; }
      const mws = findClientWsById(m.id);
      if (mws) send(mws, { t: 'roomState', room: null, teleportSpawn: true });
    }
    privateRooms.delete(room.id);
  }

  return {
    slug: 'goat',
    initPlayer(player) {
      player.sync = null;
    },
    async onMessage(ws, player, msg) {
      switch (msg.t) {
        case 'morph': {
          const slot = String(msg.slot ?? '');
          const morphId = msg.morphId === null ? null : String(msg.morphId);
          if (morphId !== null && !(await getMorph(morphId))) {
            send(ws, { t: 'error', code: 'morph-not-found', morphId });
            return true;
          }
          if (!applyMorph(player, slot, morphId)) {
            send(ws, { t: 'error', code: 'bad-slot', slot });
            return true;
          }
          broadcast({ t: 'morph', id: player.id, slot, morphId }, ws, 'goat');
          return true;
        }

        case 'palette': {
          const pal = sanitizePalette(msg.palette);
          if (!pal) return true;
          player.palette = pal;
          broadcast({ t: 'palette', id: player.id, palette: player.palette }, ws, 'goat');
          return true;
        }

        case 'skin': {
          player.skinId = typeof msg.skinId === 'string' ? msg.skinId.slice(0, 64) : '';
          broadcast({ t: 'skin', id: player.id, skinId: player.skinId }, ws, 'goat');
          return true;
        }

        case 'syncInvite': {
          const targetId = String(msg.targetId ?? '');
          if (!targetId || targetId === player.id) return true;
          const targetWs = findClientWsById(targetId);
          const targetPlayer = targetWs ? clients.get(targetWs) : null;
          if (!targetWs || !targetPlayer) {
            send(ws, { t: 'syncError', code: 'player-offline' });
            return true;
          }
          send(targetWs, { t: 'syncInvite', fromId: player.id, fromName: player.name });
          send(ws, { t: 'syncInviteSent', targetId: targetPlayer.id, targetName: targetPlayer.name });
          return true;
        }

        case 'syncCancel': {
          const targetWs = findClientWsById(String(msg.targetId ?? ''));
          if (targetWs) send(targetWs, { t: 'syncCanceled', fromId: player.id });
          return true;
        }

        case 'syncRespond': {
          const fromId = String(msg.fromId ?? '');
          const accept = Boolean(msg.accept);
          const fromWs = findClientWsById(fromId);
          const fromPlayer = fromWs ? clients.get(fromWs) : null;
          if (!fromWs || !fromPlayer) {
            if (accept) send(ws, { t: 'syncError', code: 'player-offline' });
            return true;
          }
          if (!accept) {
            send(fromWs, { t: 'syncDeclined', byId: player.id, byName: player.name });
            return true;
          }
          let group = null;
          if (fromPlayer.sync?.groupId && !player.sync?.groupId) {
            group = syncGroups.get(fromPlayer.sync.groupId);
            if (group && !group.members.includes(player.id)) group.members.push(player.id);
          } else if (player.sync?.groupId && !fromPlayer.sync?.groupId) {
            group = syncGroups.get(player.sync.groupId);
            if (group && !group.members.includes(fromPlayer.id)) group.members.push(fromPlayer.id);
          } else {
            for (const p of [player, fromPlayer]) {
              if (p.sync?.groupId) stopPlayerSync(p);
            }
            const groupId = `sg_${nextSyncGroupSeq++}`;
            group = { id: groupId, anchorId: fromPlayer.id, members: [fromPlayer.id, player.id] };
            syncGroups.set(groupId, group);
          }
          if (!group) return true;
          for (const id of group.members) {
            const mp = findPlayer(id);
            if (mp) mp.sync = { groupId: group.id, anchorId: group.anchorId, role: mp.sync?.role || null };
          }
          sendSyncGroupState(group);
          return true;
        }

        case 'syncEmote': {
          const groupId = player.sync?.groupId;
          const group = groupId ? syncGroups.get(groupId) : null;
          if (!group) {
            player.sync = null;
            send(ws, { t: 'syncStop', ids: [player.id] });
            return true;
          }
          group.members = group.members.filter((id) => Boolean(findPlayer(id)));
          if (group.members.length < 2) {
            stopPlayerSync(player);
            return true;
          }
          if (!group.members.includes(group.anchorId)) group.anchorId = group.members[0];

          const myAnimId = msg.animId ? String(msg.animId).slice(0, 64) : null;
          const spd = Number(msg.speed);
          const speed = Number.isFinite(spd) ? Math.max(0.1, Math.min(5, spd)) : 1;
          const rawAssignments = Array.isArray(msg.assignments) ? msg.assignments : null;

          if (!myAnimId && !rawAssignments?.length) {
            for (const id of group.members) {
              const mp = findPlayer(id);
              if (!mp) continue;
              mp.emote = null;
              mp.sync = { groupId: group.id, anchorId: group.anchorId, role: null };
            }
            broadcast({ t: 'syncEmoteClear', ids: [...group.members] }, null, 'goat');
            return true;
          }

          const outMembers = [];
          if (rawAssignments?.length) {
            const byId = new Map();
            for (const a of rawAssignments) {
              if (a?.id && a?.animId) {
                byId.set(String(a.id), {
                  animId: String(a.animId).slice(0, 64),
                  role: String(a.role || 'f').slice(0, 16),
                  isMulti: Boolean(a.isMulti),
                });
              }
            }
            for (const id of group.members) {
              const mp = findPlayer(id);
              if (!mp) continue;
              const entry = byId.get(id) || { animId: myAnimId || '', role: 'f', isMulti: Boolean(msg.isMulti) };
              if (!entry.animId) continue;
              mp.emote = { id: entry.animId, speed };
              mp.sync = { groupId: group.id, anchorId: group.anchorId, role: entry.role, isMulti: entry.isMulti };
              outMembers.push({ id, animId: entry.animId, role: entry.role, isMulti: entry.isMulti });
            }
          } else {
            const partnerAnimId = msg.partnerAnimId ? String(msg.partnerAnimId).slice(0, 64) : myAnimId;
            const myRole = msg.myRole === 'f' ? 'f' : 'm';
            const partnerRole = myRole === 'm' ? 'f' : 'm';
            for (const id of group.members) {
              const mp = findPlayer(id);
              if (!mp) continue;
              const isMe = id === player.id;
              const animId = isMe ? myAnimId : partnerAnimId;
              const role = isMe ? myRole : partnerRole;
              mp.emote = { id: animId, speed };
              mp.sync = { groupId: group.id, anchorId: group.anchorId, role, isMulti: false };
              outMembers.push({ id, animId, role, isMulti: false });
            }
          }
          broadcast({ t: 'syncGroupStart', anchorId: group.anchorId, members: outMembers, speed }, null, 'goat');
          return true;
        }

        case 'syncStop': {
          stopPlayerSync(player);
          return true;
        }

        case 'roomCreate': {
          const preset = String(msg.preset ?? '');
          const slug = ROOM_SLUGS[preset];
          if (!slug) return true;
          if (findPlayerRoom(player.id)) {
            send(ws, { t: 'roomNotice', ok: false, text: 'Already in a room!' });
            return true;
          }
          stopPlayerSync(player);
          const roomId = `Room_${player.id}_${Date.now()}`;
          if (privateRooms.has(roomId)) clearRoom(privateRooms.get(roomId));
          const room = {
            id: roomId,
            preset,
            slug,
            ownerId: player.id,
            ownerName: player.name,
            pos: allocateRoomPos(),
            members: [{ id: player.id, name: player.name }],
          };
          privateRooms.set(roomId, room);
          player.position = [room.pos[0], room.pos[1] + 2, room.pos[2]];
          sendRoomStateToMembers(room);
          send(ws, { t: 'roomTeleport', roomId, slug, pos: room.pos });
          return true;
        }

        case 'roomTeleport': {
          const room = findPlayerRoom(player.id);
          if (!room) return true;
          player.position = [room.pos[0], room.pos[1] + 2, room.pos[2]];
          send(ws, { t: 'roomTeleport', roomId: room.id, slug: room.slug, pos: room.pos });
          return true;
        }

        case 'roomInvite': {
          const room = findPlayerRoom(player.id);
          if (!room || room.ownerId !== player.id) return true;
          const targetName = String(msg.targetName ?? '').trim().toLowerCase();
          if (!targetName) return true;
          let targetWs = null;
          let targetPlayer = null;
          for (const [cws, cp] of clients.entries()) {
            if (cp.place === 'goat' && cp.id !== player.id && (cp.name.toLowerCase() === targetName || cp.id.toLowerCase() === targetName)) {
              targetWs = cws;
              targetPlayer = cp;
              break;
            }
          }
          if (!targetWs || !targetPlayer) {
            send(ws, { t: 'roomNotice', ok: false, text: 'Player not found!' });
            return true;
          }
          if (findPlayerRoom(targetPlayer.id)) {
            send(ws, { t: 'roomNotice', ok: false, text: 'Player already in a room!' });
            return true;
          }
          send(targetWs, { t: 'roomInvite', fromId: player.id, fromName: player.name, roomId: room.id, preset: room.preset });
          send(ws, { t: 'roomNotice', ok: true, text: 'Player Invited!' });
          return true;
        }

        case 'roomRespond': {
          const room = privateRooms.get(String(msg.roomId ?? ''));
          if (!room || !msg.accept || findPlayerRoom(player.id)) return true;
          stopPlayerSync(player);
          room.members.push({ id: player.id, name: player.name });
          player.position = [room.pos[0], room.pos[1] + 2, room.pos[2]];
          sendRoomStateToMembers(room);
          send(ws, { t: 'roomTeleport', roomId: room.id, slug: room.slug, pos: room.pos });
          return true;
        }

        case 'roomKick': {
          const room = findPlayerRoom(player.id);
          if (!room || room.ownerId !== player.id) return true;
          const targetId = String(msg.targetId ?? '');
          if (!targetId || targetId === player.id) return true;
          const idx = room.members.findIndex((m) => m.id === targetId);
          if (idx === -1) return true;
          room.members.splice(idx, 1);
          const tp = findPlayer(targetId);
          if (tp) { stopPlayerSync(tp); tp.position = [0, 0.5, 0]; }
          const tws = findClientWsById(targetId);
          if (tws) send(tws, { t: 'roomState', room: null, teleportSpawn: true });
          sendRoomStateToMembers(room);
          return true;
        }

        case 'roomLeave': {
          const room = findPlayerRoom(player.id);
          if (!room) return true;
          stopPlayerSync(player);
          const idx = room.members.findIndex((m) => m.id === player.id);
          if (idx !== -1) room.members.splice(idx, 1);
          player.position = [0, 0.5, 0];
          send(ws, { t: 'roomState', room: null, teleportSpawn: true });
          if (room.ownerId === player.id || room.members.length === 0) {
            clearRoom(room);
          } else {
            sendRoomStateToMembers(room);
          }
          return true;
        }

        case 'roomRemove': {
          const room = findPlayerRoom(player.id);
          if (!room || room.ownerId !== player.id) return true;
          clearRoom(room);
          return true;
        }

        default:
          return false;
      }
    },
    onDisconnect(player) {
      const room = findPlayerRoom(player.id);
      if (room) {
        const idx = room.members.findIndex((m) => m.id === player.id);
        if (idx !== -1) room.members.splice(idx, 1);
        if (room.ownerId === player.id || room.members.length === 0) {
          for (const m of room.members) {
            const mws = findClientWsById(m.id);
            if (mws) send(mws, { t: 'roomState', room: null, teleportSpawn: true });
          }
          privateRooms.delete(room.id);
        } else {
          sendRoomStateToMembers(room);
        }
      }
      stopPlayerSync(player);
    },
  };
}
