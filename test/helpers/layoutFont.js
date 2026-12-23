// One font for the suites that measure text in a real browser: Inter, inlined, in place of the app's
// `--font`, which names the operating system's own interface font.
//
// Why: that font is San Francisco on a Mac, Segoe UI on Windows and whatever a Linux desktop chose, so a
// line's height and where it wraps differ from machine to machine. Noto Sans (GNOME's) made an input 3px
// taller and wrapped a line that fits in the others, and two suites failed for the font, not the layout.
const fs = require('node:fs');
const { repoPath } = require('./sources.js');

const FONT_FILE = 'studio/test/fixtures/site/src/assets/fonts/inter-regular.woff2';
const FAMILY = 'Stacki Layout Test';

/** Rules to put after the app's own styles. */
function layoutFontRules() {
  const font = fs.readFileSync(repoPath(FONT_FILE)).toString('base64');
  return `@font-face{font-family:'${FAMILY}';font-weight:100 900;src:url(data:font/woff2;base64,${font}) format('woff2')}:root{--font:'${FAMILY}'}`;
}

/** A page expression for Electron probes: resolves to true once the font is ready to measure, and fails if it cannot be read. */
const LAYOUT_FONT_READY_EXPRESSION = `document.fonts.load("12px '${FAMILY}'").then((faces) => { if (faces.length === 0) { throw new Error('the layout font did not load'); } return true; })`;

module.exports = { LAYOUT_FONT_READY_EXPRESSION, layoutFontRules };
