import { appearanceKeys } from '../client/account-appearance.js';

export function sanitizeAppearanceSettings(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const settings = {};
  let length = 0;
  for (const key of appearanceKeys) {
    const value = input[key];
    if (value === undefined) continue;
    if (typeof value !== 'string' || value.length > 40000) return null;
    length += key.length + value.length;
    if (length > 48000) return null;
    settings[key] = value;
  }
  return Buffer.byteLength(JSON.stringify(settings), 'utf8') <= 48000 ? settings : null;
}

export function installAccountAppearance(app, { readUsers, writeUsers }) {
  app.use('/api/account/appearance', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const auth = String(req.headers.authorization || '');
    const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    const users = readUsers();
    const user = token ? users.find(user => user.token === token) : null;
    if (!user) return res.status(401).json({ error: 'unauthorized' });
    req.appearanceAccount = { users, user };
    next();
  });
  app.get('/api/account/appearance', (req, res) => {
    const { user } = req.appearanceAccount;
    res.json({ username: user.username, settings: user.appearanceSettings || null });
  });
  app.put('/api/account/appearance', (req, res) => {
    const settings = sanitizeAppearanceSettings(req.body?.settings);
    if (!settings) return res.status(400).json({ error: 'Invalid appearance settings' });
    const { users, user } = req.appearanceAccount;
    if (!req.body.initializeOnly || !user.appearanceSettings) {
      user.appearanceSettings = settings;
      writeUsers(users);
    }
    res.json({ username: user.username, settings: user.appearanceSettings });
  });
}
