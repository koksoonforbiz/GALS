/** Stable colours per member (cursors, presence, authorship view). */
const PALETTE = [
  { light: '#dbeafe', dark: '#1d4ed8' },
  { light: '#fde68a', dark: '#b45309' },
  { light: '#bbf7d0', dark: '#15803d' },
  { light: '#fbcfe8', dark: '#be185d' },
  { light: '#ddd6fe', dark: '#6d28d9' },
  { light: '#fed7aa', dark: '#c2410c' },
  { light: '#a5f3fc', dark: '#0e7490' },
  { light: '#e5e7eb', dark: '#374151' },
];

export function colorFor(key: string): { light: string; dark: string } {
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0;
  return PALETTE[h % PALETTE.length]!;
}

export const COLLAB_COLORS = PALETTE;
