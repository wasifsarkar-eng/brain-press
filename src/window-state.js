// Restores the main window where it was last closed, unless that place is no
// longer on any screen (a monitor was unplugged or the resolution changed).

const DEFAULT_SIZE = { width: 1440, height: 900 };
const MIN_SIZE = { width: 1080, height: 680 };
// At least this much of the title bar must be visible to accept a saved position.
const VISIBLE_GRIP = { width: 160, height: 40 };

function finite(value) {
  return Number.isFinite(value) ? Math.round(value) : null;
}

function intersects(rect, area) {
  const left = Math.max(rect.x, area.x);
  const top = Math.max(rect.y, area.y);
  const right = Math.min(rect.x + rect.width, area.x + area.width);
  const bottom = Math.min(rect.y + rect.height, area.y + area.height);
  return right - left >= VISIBLE_GRIP.width && bottom - top >= VISIBLE_GRIP.height;
}

// `displays` are Electron workAreas ({ x, y, width, height }). Returns options
// for BrowserWindow plus whether to maximize once it is shown.
function restoreBounds(saved, displays) {
  const largest = displays.reduce((best, area) => (!best || area.width * area.height > best.width * best.height ? area : best), null)
    || { x: 0, y: 0, ...DEFAULT_SIZE };
  const fit = (value, fallback, min, max) => Math.min(Math.max(finite(value) ?? fallback, min), Math.max(min, max));
  const width = fit(saved?.width, DEFAULT_SIZE.width, MIN_SIZE.width, largest.width);
  const height = fit(saved?.height, DEFAULT_SIZE.height, MIN_SIZE.height, largest.height);
  const bounds = { width, height };
  const x = finite(saved?.x);
  const y = finite(saved?.y);
  if (x !== null && y !== null) {
    const grip = { x, y, width: Math.min(width, VISIBLE_GRIP.width * 2), height: VISIBLE_GRIP.height };
    if (displays.some((area) => intersects(grip, area))) Object.assign(bounds, { x, y });
  }
  return { bounds, maximized: saved?.maximized === true };
}

function captureBounds(window) {
  const { x, y, width, height } = window.getNormalBounds();
  return { x, y, width, height, maximized: window.isMaximized() };
}

module.exports = { DEFAULT_SIZE, MIN_SIZE, captureBounds, restoreBounds };
