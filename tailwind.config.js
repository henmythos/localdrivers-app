/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        navy: {
          50: '#f0f4f9',
          100: '#dce5f1',
          800: '#0b1e36',
          900: '#031735',
          950: '#020e23',
        },
        yellow: {
          400: '#ffc107',
          500: '#ffb703',
          600: '#e09f00',
        },
        brand: {
          50: '#eef6fb',
          100: '#d7ebf6',
          200: '#b3d7ec',
          500: '#1f74a3',
          600: '#185F87',
          700: '#134c6d',
          800: '#0f3d58',
          900: '#0a2b3f',
        },
        cardBlue: {
          bg: '#ebf5ff',
          border: '#bfdbfe',
          pill: '#e0f2fe',
          text: '#0369a1',
        },
        cardGreen: {
          bg: '#ecfdf5',
          border: '#a7f3d0',
          pill: '#d1fae5',
          text: '#047857',
        },
        cardPurple: {
          bg: '#f5f3ff',
          border: '#ddd6fe',
          pill: '#ede9fe',
          text: '#6d28d9',
        },
        cardPeach: {
          bg: '#fff7ed',
          border: '#fed7aa',
          pill: '#ffedd5',
          text: '#c2410c',
        }
      },
      fontFamily: {
        sans: ['Plus Jakarta Sans', 'Inter', 'system-ui', '-apple-system', 'sans-serif'],
      },
      boxShadow: {
        'soft': '0 1px 3px rgba(15, 23, 42, 0.06), 0 1px 2px rgba(15, 23, 42, 0.04)',
        'card': '0 4px 12px rgba(15, 23, 42, 0.06), 0 1px 3px rgba(15, 23, 42, 0.04)',
        'floating': '0 6px 16px -2px rgba(24, 95, 135, 0.28)',
      }
    },
  },
  plugins: [],
}
