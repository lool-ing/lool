// Authored for lool. Not ported from upstream.
//
// What the public pages share: the competition's theme, and the
// organiser's logo when the operator has put one up (GET /logo).

let asked = false;
let mascot = '/img/grislopare.webp';

/** The pig runner, or the organiser's own mascot once it has loaded. */
export const mascotSrc = () => mascot;

/** Sets the theme from the competition (at Christmas a marzipan pig for
 * the tab icon) and, the first time, puts the logo in `slot` once it has
 * loaded. Without a logo the slot stays empty. `onMascot` runs if the
 * operator has put up a mascot of their own (GET /maskot). */
export function dress(competition, slot, onMascot) {
  const jul = competition?.theme === 'jul';
  document.documentElement.dataset.theme = jul ? 'jul' : 'none';
  if (jul && !document.querySelector('link[rel=icon]')) {
    const icon = document.createElement('link');
    icon.rel = 'icon';
    icon.href = '/img/grishuvud.png';
    document.head.append(icon);
  }
  if (asked || !slot) return;
  asked = true;
  const img = new Image();
  img.alt = '';
  img.addEventListener('load', () => slot.replaceChildren(img), { once: true });
  img.src = '/logo';
  const own = new Image();
  own.addEventListener(
    'load',
    () => {
      mascot = '/maskot';
      onMascot?.();
    },
    { once: true }
  );
  own.src = '/maskot';
}
