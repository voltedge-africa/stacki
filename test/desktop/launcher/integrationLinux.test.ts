// Goal: registering on Linux writes the menu entry and makes Webstudio the handler of `webstudio://` links, and removing takes
// back only what was added.
// Method: `integrateLinux` over folders of the test's own, with a stand-in for the desktop's programs that records what
// it was asked to run, so the person's desktop database is never touched.
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'vite-plus/test';
import type { ProgramCall } from '../../../desktop/bridge/externalPrograms.ts';
import { integrateLinux, type LinuxDesktop } from '../../../desktop/launcher/integration.mts';

const APP = { launcherCommand: ['/opt/webstudio/runtime/node', '/opt/webstudio/launcher/launcher.mjs'], iconFile: '/opt/webstudio/icon.png' };

interface Stand {
  /** What the programs answer: absent when they work. */
  readonly refusal?: string;
  readonly environment: (home: string) => Readonly<Record<string, string>>;
}

function desktopIn({ environment, refusal }: Stand) {
  const homeFolder = fs.mkdtempSync(path.join(os.tmpdir(), 'webstudio-integrate-'));
  const calls: ProgramCall[] = [];
  const desktop: LinuxDesktop = {
    environment: environment(homeFolder),
    homeFolder,
    run: (call) => {
      calls.push(call);
      return refusal;
    },
  };
  return { desktop, calls, homeFolder };
}

test('the entry and the handler are added where the environment says, and removed again', (context) => {
  const { desktop, calls, homeFolder } = desktopIn({
    environment: (home) => ({ XDG_DATA_HOME: path.join(home, 'data'), XDG_CONFIG_HOME: path.join(home, 'config') }),
  });
  context.onTestFinished(() => fs.rmSync(homeFolder, { recursive: true, force: true }));
  const entry = path.join(homeFolder, 'data', 'applications', 'webstudio.desktop');

  assert.equal(integrateLinux(APP, 'add', desktop), undefined);
  assert.match(fs.readFileSync(entry, 'utf8'), /^Exec="\/opt\/webstudio\/runtime\/node" "\/opt\/webstudio\/launcher\/launcher\.mjs" %u$/m);
  assert.match(fs.readFileSync(entry, 'utf8'), /^MimeType=x-scheme-handler\/webstudio;/m);
  assert.deepEqual(calls[0], { program: 'xdg-mime', args: ['default', 'webstudio.desktop', 'x-scheme-handler/webstudio'] });

  // What `xdg-mime` would have written, beside another program's choice.
  const chosen = path.join(homeFolder, 'config', 'mimeapps.list');
  fs.mkdirSync(path.dirname(chosen), { recursive: true });
  fs.writeFileSync(chosen, '[Default Applications]\ntext/html=browser.desktop\nx-scheme-handler/webstudio=webstudio.desktop\n');
  assert.equal(integrateLinux(APP, 'remove', desktop), undefined);
  assert.equal(fs.existsSync(entry), false);
  assert.equal(fs.readFileSync(chosen, 'utf8'), '[Default Applications]\ntext/html=browser.desktop\n');
});

test('without the variables the entry goes under the home folder, and a refused handler is reported', (context) => {
  const { desktop, homeFolder } = desktopIn({ environment: () => ({ XDG_DATA_HOME: '' }), refusal: 'xdg-mime failed: not found' });
  context.onTestFinished(() => fs.rmSync(homeFolder, { recursive: true, force: true }));
  assert.equal(integrateLinux(APP, 'add', desktop), 'xdg-mime failed: not found');
  assert.ok(fs.existsSync(path.join(homeFolder, '.local', 'share', 'applications', 'webstudio.desktop')));
});
