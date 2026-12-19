/** @type {import('tailwindcss').Config} */
const channel = (name) => `rgb(var(--${name}) / <alpha-value>)`;

export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        app: channel('c-bg'),
        surface: channel('c-surface'),
        panel: channel('c-panel'),
        elevated: channel('c-elevated'),
        hover: channel('c-hover'),
        line: channel('c-border'),
        strong: channel('c-border-strong'),
        ink: channel('c-text'),
        muted: channel('c-text-muted'),
        faint: channel('c-text-faint'),
        accent: channel('c-accent'),
        'accent-hover': channel('c-accent-hover'),
        'accent-ink': channel('c-accent-ink'),
        'accent-soft': channel('c-accent-soft'),
        danger: channel('c-danger'),
        'danger-soft': channel('c-danger-soft'),
        warn: channel('c-warn'),
        success: channel('c-success'),
        canvas: channel('c-canvas'),
      },
      fontFamily: {
        sans: ['Inter', 'ui-sans-serif', 'system-ui', '-apple-system', 'Segoe UI', 'Roboto', 'Helvetica Neue', 'Arial', 'sans-serif'],
        mono: ['ui-monospace', 'SFMono-Regular', 'Menlo', 'Consolas', 'monospace'],
      },
      fontSize: {
        '2xs': ['10px', '14px'],
        xs: ['11px', '16px'],
        sm: ['12px', '17px'],
        base: ['13px', '19px'],
      },
      boxShadow: {
        panel: '0 1px 2px rgb(0 0 0 / 0.06)',
        float: '0 8px 24px rgb(0 0 0 / 0.14), 0 1px 3px rgb(0 0 0 / 0.1)',
        dialog: '0 20px 50px rgb(0 0 0 / 0.25), 0 2px 8px rgb(0 0 0 / 0.12)',
      },
      borderRadius: {
        DEFAULT: '5px',
        md: '6px',
        lg: '8px',
      },
    },
  },
  plugins: [],
};
