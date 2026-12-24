'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');

const { parseWindowState, windowBounds, DEFAULT_SIZE } = require('../src/windowstate');

const LAPTOP = { x: 0, y: 25, width: 1440, height: 875 };
const LEFT_SCREEN = { x: -2560, y: 0, width: 2560, height: 1440 };

describe('Remembered window size and position', () => {
  test('nothing saved: the standard size, centred', () => {
    assert.deepEqual(windowBounds(null, [LAPTOP]), DEFAULT_SIZE);
  });

  test('opens where it was, on a second screen too', () => {
    const here = { x: 100, y: 60, width: 1000, height: 700 };
    assert.deepEqual(windowBounds(here, [LAPTOP]), here);
    const left = { x: -2000, y: 100, width: 1800, height: 1200 };
    assert.deepEqual(windowBounds(left, [LAPTOP, LEFT_SCREEN]), left);
  });

  test('partly off the screen is kept while it can still be dragged', () => {
    const edge = { x: 1300, y: 60, width: 1000, height: 700 };
    assert.deepEqual(windowBounds(edge, [LAPTOP]), edge);
    for (const lost of [{ ...edge, x: 1400 }, { ...edge, y: -300 }, { ...edge, y: 895 }]) {
      assert.deepEqual(windowBounds(lost, [LAPTOP]), { width: 1000, height: 700 });
    }
  });

  test('its screen is gone: centred, no bigger than the main screen', () => {
    const left = { x: -2000, y: 100, width: 1800, height: 1200 };
    assert.deepEqual(windowBounds(left, [LAPTOP]), { width: 1440, height: 875 });
  });

  test('a damaged entry in config.json is ignored', () => {
    for (const bad of [null, 'x', {}, { x: 0, y: 0, width: '900', height: 700 }, { x: 0, y: 0, width: 0, height: 700 }]) {
      assert.equal(parseWindowState(bad), null);
    }
    assert.deepEqual(parseWindowState({ x: 1, y: 2, width: 900, height: 700, maximized: 1 }), {
      x: 1, y: 2, width: 900, height: 700, maximized: false, fullScreen: false,
    });
  });
});
