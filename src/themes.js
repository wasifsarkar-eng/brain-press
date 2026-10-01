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
