/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      // Família única e tokens do docs/design.md ("O Estúdio de Estudo Noturno").
      fontFamily: {
        sans: [
          '"Inter Variable"',
          'ui-sans-serif',
          'system-ui',
          '-apple-system',
          '"Segoe UI"',
          'Roboto',
          '"Helvetica Neue"',
          'Arial',
          'sans-serif',
        ],
      },
      colors: {
        'studio-black': '#0a0a0a',
        'screen-black': '#000000',
        graphite: '#171717',
        charcoal: '#262626',
        slate: '#404040',
        'focus-blue': '#2563eb',
        'progress-blue': '#3b82f6',
        'signal-blue': '#60a5fa',
        'done-green': '#4ade80',
      },
    },
  },
  plugins: [],
};
