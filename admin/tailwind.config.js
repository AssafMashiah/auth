/** Every colour comes from src/tokens.css, so a class such as `bg-surface` follows the theme. */
const token = (name) => `var(--${name})`;
const state = (name) => ({ DEFAULT: token(name), soft: token(`${name}-soft`) });

/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  darkMode: 'class',
  theme: {
    colors: {
      transparent: 'transparent',
      current: 'currentColor',
      white: '#fff',
      bg: token('bg'),
      surface: { DEFAULT: token('surface'), 2: token('surface-2') },
      fg: state('fg'),
      muted: token('muted'),
      border: token('border'),
      accent: { ...state('accent'), on: token('on-accent') },
      danger: { ...state('danger'), on: token('on-danger') },
      target: state('target'),
      warn: state('warn'),
      ok: state('ok'),
    },
    fontFamily: {
      display: token('font-display'),
      sans: token('font-body'),
      mono: token('font-mono'),
    },
    borderRadius: { none: '0', DEFAULT: '6px', lg: '12px', full: '9999px' },
    extend: {
      boxShadow: { pop: `0 12px 32px -8px ${token('shadow')}` },
    },
  },
  plugins: [],
};
