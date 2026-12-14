import type { Config } from 'tailwindcss';

const config: Config = {
  content: [
    './src/pages/**/*.{js,ts,jsx,tsx,mdx}',
    './src/components/**/*.{js,ts,jsx,tsx,mdx}',
    './src/app/**/*.{js,ts,jsx,tsx,mdx}',
  ],
  theme: {
    extend: {
      colors: {
        // Noor Design System
        noor: {
          black: '#000000',
          white: '#FFFFFF',
          gray: {
            50: '#F9FAFB',
            100: '#F3F4F6',
            200: '#E5E7EB',
            300: '#D1D5DB',
            400: '#9CA3AF',
            500: '#6B7280',
            600: '#4B5563',
          },
        },
        // Screen redesign tokens; DESIGN.md says where each one may be used.
        ui: {
          ink: '#000000',
          muted: '#555555',
          line: '#E6E6E8',
          surface: '#F4F4F5',
          accent: '#2F6B4F',
          accentSoft: '#D3E4D9',
          danger: '#D93A2B',
          dangerSoft: '#FBEFED',
          inverseSurface: '#1E1E21',
          inverseMuted: '#C9C9CE',
          inverseLine: '#55555B',
          chart1: '#000000',
          chart2: '#77777E',
          chart3: '#C9C9CE',
        },
      },
      fontFamily: {
        serif: ['Georgia', 'Cambria', 'Times New Roman', 'serif'],
        sans: ['var(--font-ui)', 'Helvetica Neue', 'Helvetica', 'sans-serif'],
        // The first family covers '$' only (globals.css).
        display: ['"Noor Display Dollar"', 'var(--font-display)', 'Georgia', 'Cambria', 'Times New Roman', 'serif'],
        ui: ['var(--font-ui)', 'Helvetica Neue', 'Helvetica', 'sans-serif'],
      },
      borderRadius: {
        'noor': '12px',
        'noor-lg': '16px',
        'ui-lg': '12px',
        'ui-sm': '6px',
      },
    },
  },
  plugins: [],
};

export default config;
