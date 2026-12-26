// Goal: an address or a file name can never become a command, whatever is in it.
// Method: the pure functions that choose a program and its arguments, for each system, with hostile input.

import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import { externalUrlProgram, fileManagerPrograms } from '../../../desktop/bridge/externalPrograms.ts';

test('an address is one argument, with no shell to read it', () => {
  const url = 'https://example.com/?a=$(touch%20x)&b=`id`&c=";ls';
  for (const [system, program] of [
    ['linux', 'xdg-open'],
    ['macos', 'open'],
    ['windows', 'rundll32.exe'],
  ] as const) {
    const call = externalUrlProgram(url, system);
    assert.ok(call.ok);
    assert.equal(call.value.program, program);
    assert.equal(call.value.args.at(-1), new URL(url).href);
  }
});

test('only web and mail addresses are opened', () => {
  assert.ok(externalUrlProgram('mailto:hello@example.com', 'linux').ok);
  for (const url of ['file:///etc/passwd', 'javascript:alert(1)', 'webstudio://open?folder=%2F', '--help', '', 'smb://host/share']) {
    assert.equal(externalUrlProgram(url, 'linux').ok, false, url);
  }
});

test('a file is shown by its exact name', () => {
  const [ask, open] = fileManagerPrograms("/home/me/a, b/it's $(id).png", 'linux');
  // A comma would split the array, so it is written encoded; the file manager decodes it.
  assert.ok(ask?.args.includes("array:string:file:///home/me/a%2C%20b/it's%20$(id).png"), JSON.stringify(ask));
  assert.deepEqual(open, { program: 'xdg-open', args: ['/home/me/a, b'] });
  assert.deepEqual(fileManagerPrograms('/Users/me/-R', 'macos'), [{ program: 'open', args: ['-R', '/Users/me/-R'] }]);
});
