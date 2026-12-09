// Local storage is only a working cache; the account on the server owns these settings.
export const appearanceKeys = [
  'robloxSkin', 'skin', 'baseBody', 'autoUvAll', 'uvPartPrefs', 'morphTextures', 'morphTextureMode',
  'rblxNick', 'localPresets',
  ...Array.from({ length: 8 }, (_, i) => `col${i + 1}`),
].map(key => `morph-test:${key}`);

export function snapshotAppearance(storage) {
  return Object.fromEntries(appearanceKeys.flatMap(key => {
    const value = storage.getItem(key);
    return value === null ? [] : [[key, value]];
  }));
}

export function replaceAppearanceCache(storage, settings) {
  storage.removeItem('morph-test:equippedMorphs');
  for (const key of appearanceKeys) {
    if (typeof settings?.[key] === 'string') storage.setItem(key, settings[key]);
    else storage.removeItem(key);
  }
}

export function createAccountAppearance({ storage, request = fetch, onError = console.warn }) {
  let token = '';
  let ready = false;
  let lastSaved = '';
  let pending = Promise.resolve();
  const headers = () => ({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' });

  async function hydrate() {
    token = storage.getItem('morph-test:authToken') || '';
    if (!token) return;
    try {
      const response = await request('/api/account/appearance', { headers: headers(), cache: 'no-store', signal: AbortSignal.timeout(10000) });
      if (!response.ok) throw new Error('Could not load account appearance');
      let data = await response.json();
      const owner = storage.getItem('morph-test:appearanceOwner');
      let legacy = snapshotAppearance(storage);
      if (!Object.keys(legacy).length) {
        try {
          const recovery = JSON.parse(storage.getItem('morph-test:appearanceRecovery') || 'null');
          if (recovery && (!recovery.owner || recovery.owner === data.username)) legacy = recovery.settings;
        } catch { /* ignore invalid recovery data */ }
      }
      if (data.settings === null && (!owner || owner === data.username) && Object.keys(legacy).length) {
        const migration = await request('/api/account/appearance', {
          method: 'PUT', headers: headers(), body: JSON.stringify({ settings: legacy, initializeOnly: true }), signal: AbortSignal.timeout(10000),
        });
        if (!migration.ok) throw new Error('Could not migrate account appearance');
        data = await migration.json();
      }
      replaceAppearanceCache(storage, data.settings || {});
      storage.setItem('morph-test:appearanceOwner', data.username);
      lastSaved = JSON.stringify(snapshotAppearance(storage));
      ready = true;
      storage.removeItem('morph-test:appearanceRecovery');
    } catch (error) {
      // Do not display a different account's cached appearance after a failed load.
      const settings = snapshotAppearance(storage);
      if (Object.keys(settings).length) {
        storage.setItem('morph-test:appearanceRecovery', JSON.stringify({
          owner: storage.getItem('morph-test:appearanceOwner'), settings,
        }));
      }
      replaceAppearanceCache(storage, {});
      onError(error);
    }
  }

  function flush({ keepalive = false } = {}) {
    pending = pending.catch(() => {}).then(async () => {
      if (!ready || storage.getItem('morph-test:authToken') !== token) return;
      const settings = snapshotAppearance(storage);
      const serialized = JSON.stringify(settings);
      if (serialized === lastSaved) return;
      const response = await request('/api/account/appearance', {
        method: 'PUT', headers: headers(), body: JSON.stringify({ settings }), keepalive, signal: AbortSignal.timeout(10000),
      });
      if (!response.ok) throw new Error('Could not save account appearance');
      lastSaved = serialized;
    });
    return pending.catch(onError);
  }
  return { hydrate, flush };
}
