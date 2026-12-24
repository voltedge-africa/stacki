// Goal: no control in the app shows the browser's or the operating system's own drawing. The native element may stay underneath;
// src/ui/controls.css draws checkboxes, radios, number, search and file fields, progress bars and disclosures for the whole app.
// Method: two source scans, because the look is lost by writing something, not by a state a suite could drive. First, no stylesheet
// tints a native control with `accent-color` or asks for its look back with `appearance: auto` outside forced colors: a tint is a
// sign that the platform still draws the control. A block that also declares `appearance: none` draws itself, so its tint is only
// dead text and passes. Second, no component renders an input whose picker the platform draws and CSS cannot restyle (date, time,
// range, color and the like): the app has DateTimePicker, DragSlider and ColorPicker. Negative space: both scanners are run on text
// that must fail.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { test } from 'vite-plus/test';

const REPOSITORY = process.cwd();
const ROOTS = ['src', 'studio/src'] as const;
const PLATFORM_PICKER =
  /type=(?:"|\{')(date|datetime-local|time|month|week|range|color)(?:"|'\})|\?\s*'(date|datetime-local|time|month|week|range|color)'\s*:\s*'text'/g;

function listFiles(extension: string): readonly string[] {
  return ROOTS.flatMap((root) =>
    readdirSync(path.join(REPOSITORY, root), { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith(extension))
      .map((file) => `${root}/${file.split(path.sep).join('/')}`),
  );
}

function platformTints(css: string): readonly string[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/@media \(forced-colors: active\) \{(?:[^{}]*\{[^{}]*\})*\s*\}/g, '');
  const found: string[] = [];
  for (const match of text.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const body = match[2] ?? '';
    const tinted = /(?:^|[\s;])(?:accent-color\s*:|appearance\s*:\s*auto)/.test(body);
    if (tinted && !/(?:^|[\s;])appearance\s*:\s*none/.test(body)) {
      found.push((match[1] ?? '').trim());
    }
  }
  return found;
}

function platformPickers(source: string): readonly string[] {
  return [...source.matchAll(PLATFORM_PICKER)].map((match) => match[0]);
}

test('no stylesheet leaves a control to the platform and tints it', () => {
  const failures = listFiles('.css').flatMap((file) =>
    platformTints(readFileSync(path.join(REPOSITORY, file), 'utf8')).map((selector) => `${file}: ${selector}`),
  );
  assert.deepEqual(failures, [], 'draw the control in src/ui/controls.css instead of tinting the native one');
});

test('no component shows a picker the platform draws', () => {
  const found = listFiles('.tsx').filter((file) => platformPickers(readFileSync(path.join(REPOSITORY, file), 'utf8')).length > 0);
  assert.deepEqual(found, [], 'use DateTimePicker, DragSlider or ColorPicker');
});

test('the scanners refuse what they are meant to refuse', () => {
  assert.deepEqual(platformTints('.a { accent-color: red; }'), ['.a']);
  assert.deepEqual(platformTints('.a { appearance: auto; }'), ['.a']);
  assert.deepEqual(platformTints('.a { appearance: none; accent-color: red; }'), []);
  assert.deepEqual(platformTints('/* accent-color: red */ .a { color: red; }'), []);
  assert.deepEqual(platformTints('@media (forced-colors: active) { .a { appearance: auto; } }'), []);
  assert.equal(platformPickers('<input type="date" />').length, 1);
  assert.equal(platformPickers("type={date ? 'date' : 'text'}").length, 1);
  assert.equal(platformPickers('<input type="color" />').length, 1);
  assert.equal(platformPickers("<input type={'color'} />").length, 1);
  assert.equal(platformPickers("type={picking ? 'color' : 'text'}").length, 1);
  assert.equal(platformPickers('<input type="text" />').length, 0);
  assert.equal(platformPickers('<button type="button" className="prop-color-swatch" />').length, 0, 'the app swatch is a button');
});
