// Paint the requested page before Three.js and account hydration finish.
(() => {
  const get = (id) => document.getElementById(id);
  const path = location.pathname;
  let token = '';
  let name = '';
  try {
    token = localStorage.getItem('morph-test:authToken') || '';
    name = localStorage.getItem('morph-test:name') || '';
  } catch { /* The server session check still determines access. */ }
  if (token && /^\/games\/(goat|sword)\/play$/.test(path)) {
    const title = path.startsWith('/games/sword') ? 'Baseplate with Swords' : 'GOAT';
    get('rbxLoaderBadge').textContent = title.toUpperCase();
    get('rbxLoaderTitle').textContent = `Joining ${title}...`;
    get('rbxLoaderText').textContent = 'Preparing place...';
    get('rbxPlaceLoader').classList.remove('is-hidden');
    document.documentElement.dataset.surface = 'place-loading';
    return;
  }
  get('rbxPortal').classList.remove('is-hidden');
  if (!token && (path === '/login' || path === '/register' || path === '/')) {
    get('rbxAuthScreen').classList.remove('is-hidden');
    get(path === '/register' ? 'rbxRegView' : 'rbxLoginView').classList.remove('is-hidden');
    return;
  }
  get('rbxAuthScreen').classList.add('is-hidden');
  get('rbxHomeScreen').classList.remove('is-hidden');
  get('homeUsername').textContent = name;
  get('homeSideUser').textContent = name;
  const tab = path === '/avatar' ? 'avatar' : path.startsWith('/games/') ? 'game' : 'home';
  for (const id of ['home', 'avatar', 'game']) {
    get(`rbxTab${id[0].toUpperCase()}${id.slice(1)}`).classList.toggle('is-hidden', id !== tab);
  }
  document.querySelectorAll('[data-rbx-tab]').forEach((button) => {
    button.classList.toggle('is-active', button.dataset.rbxTab === tab);
  });
  if (tab === 'game') {
    const sword = path.startsWith('/games/sword');
    get('gameDetailTitle').textContent = sword ? 'Baseplate with Swords' : 'GOAT';
    get('gameHeroBadge').textContent = sword ? 'BASEPLATE WITH SWORDS' : 'GOAT';
    get('gameDetailDesc').textContent = sword
      ? 'A simple baseplate with a classic sword for every player. (Future Sword 0.7)'
      : 'Welcome to GOAT on PornBlox. Morphs, animations, private rooms and much more.';
    get('gameDetailGenre').textContent = sword ? 'Fighting' : 'Social';
  }
})();
