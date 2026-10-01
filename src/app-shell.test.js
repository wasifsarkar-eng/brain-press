const assert = require('node:assert/strict');
const test = require('node:test');
const { MENU_IDS, buildMenuTemplate, buildSiteContextTemplate } = require('./app-menu');
const { DEFAULT_THEME, THEMES, normalizeTheme, themeById } = require('./themes');
const { MIN_SIZE, restoreBounds } = require('./window-state');

function menu(context = {}) {
  const sent = [];
  const actions = Object.fromEntries(['quit', 'setTheme', 'openWorkspace', 'openDocs', 'openLogs', 'openData', 'about'].map((name) => [name, () => sent.push(name)]));
  const template = buildMenuTemplate({ context, theme: DEFAULT_THEME, themes: THEMES, send: (command) => sent.push(command), actions });
  const items = (id) => template.find((entry) => entry.id === id).submenu;
  const byId = (list, id) => list.find((entry) => entry.id === id);
  return { template, items, byId, sent };
}

test('the application menu has File, Sites, View, and Help with the requested commands', () => {
  const { template, items, byId } = menu();
  assert.deepEqual(template.map((entry) => entry.label), ['File', 'Sites', 'View', 'Help']);
  assert.deepEqual(template.map((entry) => entry.id), Object.values(MENU_IDS));
  for (const id of ['new-site', 'add-account', 'open-workspace', 'quit']) assert.ok(byId(items(MENU_IDS.file), id), id);
  for (const id of ['site:start', 'site:stop', 'site:open']) assert.ok(byId(items(MENU_IDS.sites), id), id);
  const theme = byId(items(MENU_IDS.view), 'theme');
  assert.equal(theme.submenu.length, THEMES.length);
  assert.ok(theme.submenu.every((entry) => entry.type === 'radio'));
  assert.ok(items(MENU_IDS.view).some((entry) => entry.role === 'reload'));
  assert.ok(items(MENU_IDS.view).some((entry) => entry.role === 'zoomIn'));
  for (const id of ['docs', 'logs', 'about']) assert.ok(byId(items(MENU_IDS.help), id), id);
});

test('site commands follow the selected site', () => {
  const none = menu();
  assert.ok(none.items(MENU_IDS.sites).filter((entry) => entry.id).every((entry) => entry.enabled === false), 'nothing to act on');

  const stopped = menu({ site: { id: 's1', running: false, linked: true } });
  assert.equal(stopped.byId(stopped.items(MENU_IDS.sites), 'site:start').enabled, true);
  assert.equal(stopped.byId(stopped.items(MENU_IDS.sites), 'site:stop').enabled, false);
  assert.equal(stopped.byId(stopped.items(MENU_IDS.sites), 'site:open').enabled, false);
  assert.equal(stopped.byId(stopped.items(MENU_IDS.sites), 'site:push').enabled, true);

  const local = menu({ site: { id: 's2', running: true, linked: false } });
  assert.equal(local.byId(local.items(MENU_IDS.sites), 'site:stop').enabled, true);
  assert.equal(local.byId(local.items(MENU_IDS.sites), 'site:push').enabled, false);
  local.byId(local.items(MENU_IDS.sites), 'site:stop').click();
  assert.deepEqual(local.sent, ['site:stop']);
});

test('the site context menu sends commands for that site', () => {
  const sent = [];
  const template = buildSiteContextTemplate({ id: 'abc', running: false, linked: false }, (command, siteId) => sent.push([command, siteId]));
  template.find((entry) => entry.label === 'Start site').click();
  assert.deepEqual(sent, [['site:start', 'abc']]);
  assert.equal(template.find((entry) => entry.label === 'Push to cPanel…').enabled, false);
});

test('an unknown or missing theme falls back to Modern Dark', () => {
  assert.equal(DEFAULT_THEME, 'modern-dark');
  assert.equal(normalizeTheme('no-such-theme'), 'modern-dark');
  assert.equal(normalizeTheme(undefined), 'modern-dark');
  for (const theme of THEMES) {
    assert.equal(normalizeTheme(theme.id), theme.id);
    assert.match(themeById(theme.id).background, /^#[0-9a-f]{6}$/i);
    assert.match(themeById(theme.id).titleBar.color, /^#[0-9a-f]{6}$/i);
  }
});

test('the window reopens where it was, unless that place is off every screen', () => {
  const screens = [{ x: 0, y: 0, width: 1920, height: 1040 }, { x: 1920, y: 0, width: 1280, height: 984 }];
  assert.deepEqual(restoreBounds({ x: 2000, y: 40, width: 1200, height: 800, maximized: true }, screens),
    { bounds: { x: 2000, y: 40, width: 1200, height: 800 }, maximized: true });
  // The second monitor was unplugged: keep the size, let Windows place it.
  assert.deepEqual(restoreBounds({ x: 2000, y: 40, width: 1200, height: 800 }, [screens[0]]),
    { bounds: { width: 1200, height: 800 }, maximized: false });
  // Too small or larger than any screen is clamped; garbage is ignored.
  assert.deepEqual(restoreBounds({ width: 300, height: 99999 }, screens).bounds, { width: MIN_SIZE.width, height: 1040 });
  assert.deepEqual(restoreBounds({ x: 'left', width: NaN }, screens).bounds, { width: 1440, height: 900 });
  assert.deepEqual(restoreBounds(undefined, []).bounds, { width: 1440, height: 900 });
});
