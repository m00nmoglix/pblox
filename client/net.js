/**
 * net.js — WebSocket-клиент.
 *
 * Протокол (сервер/index.js):
 *   → welcome   { you, tickMs }
 *   → snapshot  { players }
 *   → join      { you }
 *   → leave     { id }
 *   → tick      { players: [{id, position, yaw}] }
 *   → morph     { id, slot, morphId }
 *   → error     { code, ... }
 *
 * Клиент: move (20 Гц), morph, ping.
 */
export function createNet({ onEvent, name, place = 'goat' }) {
  let ws = null;
  let closedByUs = false;
  let retry = 0;
  let timer = null;

  const url = () => {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${location.host}/ws?name=${encodeURIComponent(name)}&place=${encodeURIComponent(place)}`;
  };

  function connect() {
    closedByUs = false;
    ws = new WebSocket(url());

    ws.addEventListener('open', () => {
      retry = 0;
      onEvent({ t: 'open' });
    });

    ws.addEventListener('message', (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      onEvent(msg);
    });

    ws.addEventListener('close', () => {
      onEvent({ t: 'close' });
      if (closedByUs) return;
      // Экспоненциальный бэкофф, потолок 8 с.
      const delay = Math.min(8000, 400 * 2 ** retry++);
      timer = setTimeout(connect, delay);
    });

    ws.addEventListener('error', () => {
      ws?.close();
    });
  }

  connect();

  const send = (msg) => {
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  };

  return {
    send,
    move: (position, yaw) => send({ t: 'move', position, yaw }),
    setMorph: (slot, morphId) => send({ t: 'morph', slot, morphId }),
    setPalette: (palette) => send({ t: 'palette', palette }),
    setSkin: (skinId) => send({ t: 'skin', skinId }),
    setRobloxSkin: (skin) => send({ t: 'robloxSkin', skin }),
    setEmote: (emote) => send({ t: 'emote', emote }),
    syncInvite: (targetId) => send({ t: 'syncInvite', targetId }),
    syncCancel: (targetId) => send({ t: 'syncCancel', targetId }),
    syncRespond: (fromId, accept) => send({ t: 'syncRespond', fromId, accept }),
    syncEmote: (payload) => send({ t: 'syncEmote', ...payload }),
    syncStop: () => send({ t: 'syncStop' }),
    roomCreate: (preset) => send({ t: 'roomCreate', preset }),
    roomTeleport: () => send({ t: 'roomTeleport' }),
    roomInvite: (targetName) => send({ t: 'roomInvite', targetName }),
    roomRespond: (roomId, accept) => send({ t: 'roomRespond', roomId, accept }),
    roomKick: (targetId) => send({ t: 'roomKick', targetId }),
    roomLeave: () => send({ t: 'roomLeave' }),
    roomRemove: () => send({ t: 'roomRemove' }),
    sendChat: (text) => send({ t: 'chat', text }),
    swordPlay: () => send({ t: 'swordPlay' }),
    swordReturnMenu: () => send({ t: 'swordReturnMenu' }),
    swordBuy: (itemId) => send({ t: 'swordBuy', itemId }),
    swordEquip: (swordId) => send({ t: 'swordEquip', swordId }),
    swordVote: (map) => send({ t: 'swordVote', map }),
    swordSwing: (mode = 'slash') => send({ t: 'swordSwing', mode }),
    swordFinish: (targetId) => send({ t: 'swordFinish', targetId }),
    swordGlory: (targetId) => send({ t: 'swordGlory', targetId }),
    swordSpawnBot: () => send({ t: 'swordSpawnBot' }),
    revive: () => send({ t: 'revive' }),
    ping: () => send({ t: 'ping', at: Date.now() }),
    close() {
      closedByUs = true;
      clearTimeout(timer);
      ws?.close();
    },
    get state() {
      return ws?.readyState === WebSocket.OPEN ? 'open' : 'closed';
    },
  };
}