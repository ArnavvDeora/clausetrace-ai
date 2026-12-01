import plugin from 'tailwindcss/plugin';

/**
 * One palette, named by role rather than by hue, so a panel never has to know which
 * grey it is supposed to be — and, because every role has a light and a dark value,
 * no component has to know which theme it is in either. Each pair becomes a CSS
 * variable; the theme is a single attribute on <html>.
 *
 * [light, dark]
 */
const PALETTE = {
  ink: {
    DEFAULT: ['#F8FAFD', '#131314'], // the page
    sunken: ['#F1F5FA', '#18191A'], // strips and wells below the surface
    header: ['#FFFFFF', '#1E1F20'], // the meeting header
    panel: ['#FFFFFF', '#1E1F20'], // a card body
    head: ['#F8FAFD', '#232426'], // a card's own header
    chip: ['#F1F5FA', '#282A2C'], // chips and inline tokens
    raised: ['#E8F0FE', '#2D3A4F'], // selected things
    suggest: ['#FEF7E0', '#2A2618'], // the advisory strip
    side: ['#F0F4F9', '#1E1F20'], // the sidebar
  },
  edge: {
    DEFAULT: ['#E3E8EF', '#2E3033'],
    strong: ['#D2DAE6', '#3C4043'],
    soft: ['#EEF2F7', '#26282A'],
    chip: ['#DCE3EC', '#3C4043'],
    btn: ['#C9D3E0', '#4A4D50'],
  },
  fg: {
    DEFAULT: ['#1F1F1F', '#E3E3E3'],
    bright: ['#0B0D10', '#FFFFFF'],
    body: ['#2B2F33', '#D7DADC'],
    mid: ['#5F6368', '#A8ADB2'],
    muted: ['#5F6368', '#A8ADB2'],
    dim: ['#6B7075', '#8E9499'],
    faint: ['#80868B', '#7E848A'],
    ghost: ['#A0A5AA', '#5F6368'],
    label: ['#5F6368', '#9AA0A6'],
  },
  signal: {
    ok: ['#188038', '#81C995'],
    warn: ['#B06000', '#FDD663'],
    bad: ['#D93025', '#F28B82'],
    badText: ['#C5221F', '#F6AEA9'],
    info: ['#1A73E8', '#8AB4F8'], // also the accent
  },
  sev: {
    DEFAULT: ['#C5221F', '#B4232A'],
    fg: ['#FFFFFF', '#FFE3E3'],
  },
  // Entity types. Paired with an underline style in entityTypes.ts so the encoding
  // survives greyscale and colour blindness.
  ent: {
    err: ['#C5221F', '#F28B82'],
    stack: ['#8430CE', '#D7AEFB'],
    file: ['#00796B', '#7FD8C8'],
    ep: ['#9A5200', '#FCC774'],
    svc: ['#1967D2', '#A8C7FA'],
    tech: ['#0B6E99', '#7DD3F0'],
    ident: ['#A8247F', '#F4A6DC'],
    metric: ['#1E7B34', '#8FDB9E'],
    qty: ['#7A5C00', '#F2D675'],
    version: ['#4338CA', '#B6B0F7'],
    inst: ['#4B5A6B', '#C3CEDA'],
    http: ['#B0204A', '#FFA3BC'],
  },
};

const channels = (hex) => {
  const n = parseInt(hex.slice(1), 16);
  return `${(n >> 16) & 255} ${(n >> 8) & 255} ${n & 255}`;
};
const varName = (group, key) => `--c-${group}${key === 'DEFAULT' ? '' : `-${key}`}`;

const colors = {};
const light = {};
const dark = {};
for (const [group, shades] of Object.entries(PALETTE)) {
  colors[group] = {};
  for (const [key, [l, d]] of Object.entries(shades)) {
    const name = varName(group, key);
    colors[group][key] = `rgb(var(${name}) / <alpha-value>)`;
    light[name] = channels(l);
    dark[name] = channels(d);
  }
}

/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  // `dark:` follows the same attribute the variables do, for the few places that
  // pick a Tailwind hue directly (speaker colours).
  darkMode: ['selector', '[data-theme="dark"]'],
  theme: {
    extend: {
      // New memory should be seen arriving: a card that simply appears is easy to miss
      // while people are talking.
      keyframes: {
        arrive: {
          '0%': { opacity: '0', transform: 'translateY(6px)' },
          '100%': { opacity: '1', transform: 'none' },
        },
      },
      animation: { arrive: 'arrive 350ms ease-out both' },
      colors,
      fontFamily: {
        sans: ['"Inter"', 'ui-sans-serif', 'system-ui', 'sans-serif'],
        mono: ['"JetBrains Mono"', 'ui-monospace', 'SFMono-Regular', 'monospace'],
      },
      letterSpacing: {
        label: '0.08em',
        badge: '0.12em',
      },
    },
  },
  plugins: [
    plugin(({ addBase }) => {
      addBase({
        ':root': { ...light, colorScheme: 'light' },
        '[data-theme="dark"]': { ...dark, colorScheme: 'dark' },
      });
    }),
  ],
};
