/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        rewe: {
          navy: '#00195A',
          navyLight: '#0A2773',
          midnight: '#000F36',
          lime: '#D2EB23',
          limeHover: '#C2DB14',
          limeText: '#556100',
          ice: '#E0F6FB',
          iceBorder: '#B7E6F2',
          surface: '#F4F7FB',
          muted: '#99A3BD',
        },
      },
      fontFamily: {
        sans: [
          'Inter',
          'Calibri',
          '-apple-system',
          'BlinkMacSystemFont',
          '"Segoe UI"',
          'Roboto',
          'sans-serif',
        ],
        mono: [
          '"JetBrains Mono"',
          'ui-monospace',
          'SFMono-Regular',
          'Menlo',
          'monospace',
        ],
      },
    },
  },
  plugins: [],
};
