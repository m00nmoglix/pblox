/**
 * places/goat.js — isolated GOAT place UI/lifecycle controller.
 */
export function createGoatPlaceRuntime($) {
  return {
    slug: 'goat',
    mount() {
      $('swordHud')?.classList.add('is-hidden');
      $('downedPrompt')?.classList.add('is-hidden');
      $('goatUiRoot')?.classList.remove('is-hidden');
      $('coreReset')?.classList.remove('is-hidden');
    },
    unmount() {
      $('goatUiRoot')?.classList.add('is-hidden');
    },
    onSpawnPeer() {},
    onNetMessage() {
      return false;
    },
    onKeyDown() {
      return false;
    },
    update() {},
  };
}
