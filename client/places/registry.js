/**
 * places/registry.js — PHBLOX platform place catalog & metadata.
 */
export const PLACES = {
  goat: {
    slug: 'goat',
    title: 'GOAT',
    badge: 'GOAT',
    thumbBg: '',
    desc: 'Welcome to GOAT on PornBlox. Morphs, animations, private rooms and much more.',
    genre: 'Social',
    spawn: [0, 0.5, 0],
    loadMorphsAndAnims: true,
    loaderTotal: 5,
  },
  sword: {
    slug: 'sword',
    title: 'Baseplate with Swords',
    badge: 'BASEPLATE WITH SWORDS',
    thumbBg: '#13151a',
    desc: 'A simple baseplate with a classic sword for every player. (Future Sword 0.7)',
    genre: 'Fighting',
    spawn: [0, 0.5, 0],
    loadMorphsAndAnims: false,
    loaderTotal: 2,
  },
};

export function getPlaceMeta(slug) {
  return PLACES[slug] || PLACES.goat;
}
