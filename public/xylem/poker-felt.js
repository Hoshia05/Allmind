// The poker table colors: the only place felt colors are written. The overlay layer and Stan's panel import this file; the
// team page gets the CSS variables in its feed (modules/xylem/poker-views.js). No color-mix(): OBS's browser is too old for it.
export const DEFAULT_FELT = 'burgundy';
export const FELTS = {
  burgundy: { label: '버건디', light: '#8c2a42', mid: '#661a2e', dark: '#43101e' },
  midnight: { label: '미드나잇 블루', light: '#24508c', mid: '#173863', dark: '#0d2140' },
  charcoal: { label: '차콜', light: '#4b5058', mid: '#34383f', dark: '#202328' },
  green: { label: '클래식 그린', light: '#1f8a52', mid: '#126138', dark: '#0a4528' },
};
export const feltId = (id) => (Object.hasOwn(FELTS, id) ? id : DEFAULT_FELT);

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(',');
export function feltVars(id) {
  const f = FELTS[feltId(id)];
  const out = {};
  for (const k of ['light', 'mid', 'dark']) { out[`--felt-${k}`] = f[k]; out[`--felt-${k}-rgb`] = rgb(f[k]); }
  return out;
}
export const feltStyle = (id) => Object.entries(feltVars(id)).map(([k, v]) => `${k}:${v}`).join(';');
