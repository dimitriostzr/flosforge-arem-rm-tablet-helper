'use strict';

// "Remember window size and position": where the window was when the app was last open.
// Plain functions, no Electron, so they can be unit-tested.

const DEFAULT_SIZE = { width: 1240, height: 800 };
const MIN_SIZE = { width: 860, height: 560 };
// How much of the window's top strip (what you drag it by) must be on a screen.
const GRIP = { width: 120, height: 32 };

/** A saved { x, y, width, height, maximized, fullScreen }, or null if it isn't one. */
function parseWindowState(saved) {
  if (!saved || !['x', 'y', 'width', 'height'].every((key) => Number.isInteger(saved[key]))) return null;
  if (saved.width <= 0 || saved.height <= 0) return null;
  const { x, y, width, height } = saved;
  return { x, y, width, height, maximized: saved.maximized === true, fullScreen: saved.fullScreen === true };
}

/** Is enough of the window's top strip inside `area` to see it and drag it? */
function reachable({ x, y, width }, area) {
  const across = Math.min(x + width, area.x + area.width) - Math.max(x, area.x);
  const down = Math.min(y + GRIP.height, area.y + area.height) - Math.max(y, area.y);
  return across >= GRIP.width && down >= GRIP.height / 2;
}

/**
 * The bounds to open the window with. workAreas: the usable part of each screen, the main one
 * first. Without x and y, the window is centred: nothing was saved, or the screen it was on is
 * gone (then it keeps its size, as far as that fits the main screen).
 */
function windowBounds(saved, workAreas) {
  if (!saved) return { ...DEFAULT_SIZE };
  const width = Math.max(MIN_SIZE.width, saved.width);
  const height = Math.max(MIN_SIZE.height, saved.height);
  if (workAreas.some((area) => reachable(saved, area))) return { x: saved.x, y: saved.y, width, height };
  const main = workAreas[0];
  if (!main) return { width, height };
  return {
    width: Math.max(MIN_SIZE.width, Math.min(width, main.width)),
    height: Math.max(MIN_SIZE.height, Math.min(height, main.height)),
  };
}

module.exports = { parseWindowState, windowBounds, DEFAULT_SIZE, MIN_SIZE };
