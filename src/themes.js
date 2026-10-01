// The interface themes. Each theme is a set of CSS tokens on the same markup
// (styles.css and themes.css); this list gives the main process what it needs
// before the page loads: the window background and the title bar button colours.
const THEMES = Object.freeze([
  {
    id: 'modern-dark',
    label: 'Modern Dark',
    description: 'Deep near-black with soft indigo light.',
    mode: 'dark',
    background: '#050506',
    titleBar: { color: '#050506', symbolColor: '#8A8F98' }
  },
  {
    id: 'terminal',
    label: 'Terminal',
    description: 'Phosphor green on black. Monospace, no curves.',
    mode: 'dark',
    background: '#0a0a0a',
    titleBar: { color: '#0a0a0a', symbolColor: '#33ff00' }
  },
  {
    id: 'kinetic',
    label: 'Kinetic',
    description: 'Bold uppercase type, acid yellow, motion.',
    mode: 'dark',
    background: '#09090b',
    titleBar: { color: '#09090b', symbolColor: '#fafafa' }
  },
  {
    id: 'claymorphism',
    label: 'Claymorphism',
    description: 'Soft clay shapes on pale lavender.',
    mode: 'light',
    background: '#f4f1fa',
    titleBar: { color: '#f8f6fc', symbolColor: '#332f3a' }
  },
  {
    id: 'enterprise',
    label: 'Enterprise',
    description: 'Clean SaaS: white, slate, indigo gradients.',
    mode: 'light',
    background: '#f8fafc',
    titleBar: { color: '#ffffff', symbolColor: '#0f172a' }
  }
]);

const DEFAULT_THEME = 'modern-dark';

function normalizeTheme(id) {
  return THEMES.some((theme) => theme.id === id) ? id : DEFAULT_THEME;
}

function themeById(id) {
  return THEMES.find((theme) => theme.id === normalizeTheme(id));
}

module.exports = { DEFAULT_THEME, THEMES, normalizeTheme, themeById };
