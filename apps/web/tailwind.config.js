/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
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
      // One palette, named by role rather than by hue, so a panel never has to know
      // which slate it is supposed to be.
      colors: {
        ink: {
          DEFAULT: '#0A0D12', // the page
          sunken: '#0C1118', // footers and strips below the surface
          header: '#0D1219', // the incident header
          panel: '#0F141C', // a panel body
          head: '#121926', // a panel's own header
          chip: '#141C27', // chips and inline tokens
          raised: '#101A24', // the followed-entity footer
          suggest: '#101724', // the advisory strip
        },
        edge: {
          DEFAULT: '#1E2733',
          strong: '#23303F', // the matches panel, which outranks its neighbours
          soft: '#171F2B', // dividers inside a panel
          chip: '#202B3A',
          btn: '#26313F',
        },
        fg: {
          DEFAULT: '#E6ECF4',
          bright: '#F2F6FB', // the incident title and the post-mortem headline
          body: '#DCE4EE', // transcript prose
          mid: '#93A2B5',
          dim: '#7B8798',
          faint: '#5A6779', // section labels
          ghost: '#4E5B6D',
          label: '#8494A8',
        },
        signal: {
          ok: '#3DDC8B',
          warn: '#F2A93B',
          bad: '#FF6B6B',
          badText: '#FF8B8B',
          info: '#5AA9FF',
        },
        sev: {
          DEFAULT: '#B4232A',
          fg: '#FFE3E3',
        },
        // Entity types. Paired with an underline style in entityTypes.ts so the
        // encoding survives greyscale and colour blindness.
        ent: {
          err: '#FF8B8B',
          stack: '#C79BFF',
          file: '#7FD8FF',
          ep: '#FFC46B',
          svc: '#5EE6A8',
        },
      },
      fontFamily: {
        sans: ['"IBM Plex Sans"', 'ui-sans-serif', 'system-ui', 'sans-serif'],
        mono: ['"IBM Plex Mono"', 'ui-monospace', 'SFMono-Regular', 'monospace'],
      },
      letterSpacing: {
        label: '0.14em',
        badge: '0.18em',
      },
    },
  },
  plugins: [],
};
