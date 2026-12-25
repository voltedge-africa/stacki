// Goal: the small pure pieces of a launch are right on every system, including the two this repository cannot run here.
// Method: the functions themselves; the bundle is read back the way Neutralino reads it.

import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'vite-plus/test';
import { defaultDataFolder } from '../../../desktop/bridge/appFolder.ts';
import { formatReadyLine, parseLaunchRequest, parseReadyLine } from '../../../desktop/bridge/launchProtocol.ts';
import { ALLOCATOR_NOTE_VARIABLE, allocatorSettings, allocatorVariables, forgetAllocatorVariables } from '../../../desktop/bridge/serverAllocator.ts';
import { isRecord } from '../../../desktop/bridge/shellResult.ts';
import { desktopEntry, windowsRegistryCalls, withoutHandler } from '../../../desktop/launcher/integration.mts';
import { graphicsDriverVariables, namesNvidiaLibrary, type GraphicsFacts } from '../../../desktop/launcher/graphicsDriver.mts';
import { parseLauncherArguments } from '../../../desktop/launcher/launchArguments.mts';
import { messagePrograms } from '../../../desktop/launcher/message.mts';
import { parseScreenList, parseXrandrMonitors } from '../../../desktop/launcher/screens.mts';
import { scriptEngineVariables } from '../../../desktop/launcher/scriptEngine.mts';
import { bundleOf, inspectorPort, shellConfiguration } from '../../../desktop/launcher/shellBundle.mts';
import { launcherScript } from '../../../desktop/scripts/macBundle.mts';
import { readBundled } from '../../helpers/fakeNeutralino.mts';
import { repoPath } from '../../helpers/sources.ts';

const requestOf = (...args: readonly string[]): unknown => {
  const { task } = parseLauncherArguments(args, repoPath('test'));
  return task.kind === 'launch' ? task.request : task;
};

test('the command line says what to open', () => {
  assert.deepEqual(requestOf(), { kind: 'focus' });
  assert.deepEqual(requestOf(''), { kind: 'focus' }, 'macOS passes an empty argument for a plain start');
  assert.deepEqual(requestOf('helpers'), { kind: 'folder', folder: repoPath('test/helpers') });
  assert.deepEqual(requestOf(`file://${repoPath('test/helpers')}`), { kind: 'folder', folder: repoPath('test/helpers') });
  assert.deepEqual(requestOf('README.md', 'no-such-folder'), { kind: 'focus' }, 'a file is not a project');
  // Not judged here, whatever it holds: the server refuses a bad link with a reason the person can read.
  assert.deepEqual(requestOf('STACKI://$(id)'), { kind: 'link', link: 'STACKI://$(id)' });
  assert.deepEqual(requestOf('--integrate'), { kind: 'integrate', change: 'add' });
});

test('the ready line is found among other output, and only for this computer', () => {
  const ready = { url: 'http://127.0.0.1:4321/?token=a', handOffToken: 'b' };
  assert.deepEqual(parseReadyLine(formatReadyLine(ready).trim()), ready);
  assert.equal(parseReadyLine('Server listening'), undefined);
  assert.equal(parseReadyLine(JSON.stringify({ type: 'stacki-ready', ...ready, url: 'http://127.0.0.1.evil.example/' })), undefined);
});

test('a request with an unknown kind is refused', () => {
  assert.deepEqual(parseLaunchRequest('{"kind":"folder","folder":"/site"}'), { kind: 'folder', folder: '/site' });
  assert.equal(parseLaunchRequest('{"kind":"run","command":"id"}'), undefined);
  assert.equal(parseLaunchRequest('{"kind":"link"}'), undefined);
});

test('screens are read with the main one first', () => {
  const text = 'Monitors: 2\n 0: +HDMI-1 2560/597x1440/336-2560+0  HDMI-1\n 1: +*DP-4 1920/521x1080/293+0+120  DP-4\n';
  assert.deepEqual(parseXrandrMonitors(text), [
    { x: 0, y: 120, width: 1920, height: 1080 },
    { x: -2560, y: 0, width: 2560, height: 1440 },
  ]);
  assert.deepEqual(parseScreenList('[{"x":0,"y":0,"width":1440,"height":900},{"x":0}]'), [{ x: 0, y: 0, width: 1440, height: 900 }]);
  assert.deepEqual(parseScreenList(''), []);
});

test('Neutralino finds each file of the bundle, whatever the length of its header', () => {
  for (const name of ['a', 'ab', 'abc', 'abcd']) {
    const bundle = bundleOf([
      { name, bytes: Buffer.from('first') },
      { name: 'icon.png', bytes: Buffer.from([0, 1, 2, 255]) },
    ]);
    assert.equal(readBundled(bundle, name).toString(), 'first');
    assert.deepEqual([...readBundled(bundle, 'icon.png')], [0, 1, 2, 255]);
  }
});

test('the window’s configuration opens no door that is not needed', () => {
  const template: unknown = JSON.parse(fs.readFileSync(repoPath('desktop/neutralino.config.json'), 'utf8'));
  const window = { bounds: { x: 5, y: 6, width: 1100, height: 700 }, maximized: false };
  const config = shellConfiguration(template, { url: 'http://127.0.0.1:1/?token=t', port: 2, window, version: '1.2.3', inspector: 'off' });
  assert.equal(config['url'], 'http://127.0.0.1:1/?token=t');
  assert.equal(config['tokenSecurity'], 'one-time', 'the token is given out once');
  assert.equal(config['exportAuthInfo'], false, 'and never written to disk');
  const methods = config['nativeAllowList'];
  assert.ok(Array.isArray(methods));
  // Running commands and reading files are what a stolen token would be worth stealing for.
  assert.deepEqual(
    methods.filter((method) => /exec|spawn|filesystem|\*|os\.open|storage|server\./.test(String(method))),
    [],
  );
  const modes = config['modes'];
  const mode = isRecord(modes) ? modes['window'] : undefined;
  assert.ok(isRecord(mode));
  assert.deepEqual([mode['x'], mode['y'], mode['width'], mode['height']], [5, 6, 1100, 700]);
  assert.equal(mode['enableInspector'], false);
  assert.equal(mode['newWindowPolicy'], 'custom', '"browser" runs the address through a shell');
  if (process.platform === 'linux') {
    assert.equal(mode['hidden'], false, 'a window that starts hidden stays invisible on GNOME');
    assert.equal(mode['transparent'], true);
  }
});

test('the page can be inspected only when the launch was asked for a port, and the inspector never opens by itself', () => {
  const template: unknown = JSON.parse(fs.readFileSync(repoPath('desktop/neutralino.config.json'), 'utf8'));
  const window = { bounds: undefined, maximized: false };
  const modeOf = (inspector: 'on' | 'off'): unknown => {
    const modes = shellConfiguration(template, { url: 'http://127.0.0.1:1/', port: 2, window, version: '1.2.3', inspector })['modes'];
    return isRecord(modes) ? modes['window'] : undefined;
  };
  const asked = modeOf('on');
  assert.ok(isRecord(asked));
  assert.deepEqual([asked['enableInspector'], asked['openInspectorOnStartup']], [true, false]);
  assert.equal(inspectorPort({}), undefined);
  assert.equal(inspectorPort({ STACKI_INSPECT_PORT: '9333' }), 9333);
  for (const refused of ['', '0', '-1', '70000', 'abc', '1.5']) {
    assert.equal(inspectorPort({ STACKI_INSPECT_PORT: refused }), undefined, refused);
  }
});

test('the Linux menu entry quotes its command', () => {
  const entry = desktopEntry({ launcherCommand: ['/opt/My "Apps"/100%/node', '/opt/$x/launcher.mjs'], iconFile: '/opt/icon.png' });
  // Written with the two layers of the specification: the quoting of an argument, then the escaping of a value.
  assert.ok(entry.includes('Exec="/opt/My \\\\"Apps\\\\"/100%%/node" "/opt/\\\\$x/launcher.mjs" %u\n'), entry);
  assert.ok(entry.includes('MimeType=x-scheme-handler/stacki;'));
});

test('taking the integration away leaves the rest of the person’s defaults as they were', () => {
  const other = '[Default Applications]\ntext/html=firefox.desktop\nx-scheme-handler/mailto=mail.desktop;\n';
  assert.equal(withoutHandler(`${other}x-scheme-handler/stacki=stacki.desktop\n`), other);
  assert.equal(withoutHandler(`${other}x-scheme-handler/stacki=stacki.desktop;mine.desktop;\n`), `${other}x-scheme-handler/stacki=mine.desktop;\n`);
  assert.equal(withoutHandler(other), other);
});

test('Windows gets the keys of a link scheme', () => {
  const calls = windowsRegistryCalls({ launcherCommand: ['C:\\Stacki\\node.exe', 'C:\\Stacki\\launcher.mjs'], iconFile: '' }, 'add');
  assert.deepEqual(calls.at(-1)?.args, [
    'add',
    'HKCU\\Software\\Classes\\stacki\\shell\\open\\command',
    '/ve',
    '/d',
    '"C:\\Stacki\\node.exe" "C:\\Stacki\\launcher.mjs" "%1"',
    '/f',
  ]);
  assert.ok(calls.some((call) => call.args.includes('URL Protocol')));
});

test('macOS passes a link on as a quoted argument', () => {
  const script = launcherScript('runtime/node', 'launcher/launcher.mjs');
  assert.match(script, /on open location theLink\n\s+startStacki\(theLink\)/);
  assert.match(script, /quoted form of theTarget/);
});

test('a message is an argument on every system', () => {
  for (const system of ['linux', 'macos', 'windows'] as const) {
    for (const call of messagePrograms('a "b" $(c)', system)) {
      assert.ok(
        call.args.some((argument) => argument === 'a "b" $(c)' || argument === '--text=a "b" $(c)'),
        call.program,
      );
    }
  }
});

test('settings stay in the folder they have always been in', () => {
  assert.equal(defaultDataFolder({ XDG_CONFIG_HOME: '/config' }, 'linux'), path.join('/config', 'Stacki'));
  assert.match(defaultDataFolder({ XDG_CONFIG_HOME: 'relative' }, 'linux'), /\.config.Stacki$/);
  assert.match(defaultDataFolder({}, 'macos'), /Application Support.Stacki$/);
  assert.equal(defaultDataFolder({ APPDATA: '/roaming' }, 'windows'), path.join('/roaming', 'Stacki'));
});

test('only the driver that draws is named, and only when no other could be the answer', () => {
  const nvidiaOnly: GraphicsFacts = {
    platform: 'linux',
    cardVendors: ['0x10de'],
    nvidiaDriverLoaded: true,
    nvidiaVendorFile: '/usr/share/glvnd/egl_vendor.d/10_nvidia.json',
  };
  const named = { __EGL_VENDOR_LIBRARY_FILENAMES: '/usr/share/glvnd/egl_vendor.d/10_nvidia.json' };
  assert.deepEqual(graphicsDriverVariables(nvidiaOnly, {}), named);
  assert.deepEqual(graphicsDriverVariables({ ...nvidiaOnly, cardVendors: ['0x10de', '0x10de'] }, {}), named, 'two cards of the same maker');

  assert.deepEqual(graphicsDriverVariables({ ...nvidiaOnly, cardVendors: ['0x8086', '0x10de'] }, {}), {}, 'a second card needs its own driver');
  assert.deepEqual(graphicsDriverVariables({ ...nvidiaOnly, cardVendors: [] }, {}), {}, 'no card that could be read');
  assert.deepEqual(graphicsDriverVariables({ ...nvidiaOnly, nvidiaDriverLoaded: false }, {}), {}, "the open driver is Mesa's");
  assert.deepEqual(graphicsDriverVariables({ ...nvidiaOnly, nvidiaVendorFile: undefined }, {}), {});
  assert.deepEqual(graphicsDriverVariables({ ...nvidiaOnly, platform: 'darwin' }, {}), {});
  assert.deepEqual(graphicsDriverVariables(nvidiaOnly, { __EGL_VENDOR_LIBRARY_FILENAMES: '/a.json' }), {}, 'the person chose a driver');
  assert.deepEqual(graphicsDriverVariables(nvidiaOnly, { __EGL_VENDOR_LIBRARY_DIRS: '/vendors' }), {}, 'the person chose a folder of drivers');

  assert.equal(namesNvidiaLibrary({ file_format_version: '1.0.0', ICD: { library_path: 'libEGL_nvidia.so.0' } }), true);
  assert.equal(namesNvidiaLibrary({ ICD: { library_path: '/usr/lib/x86_64-linux-gnu/libEGL_nvidia.so.0' } }), true);
  assert.equal(namesNvidiaLibrary({ ICD: { library_path: 'libEGL_mesa.so.0' } }), false);
  assert.equal(namesNvidiaLibrary({ ICD: 'libEGL_nvidia.so.0' }), false);
  assert.equal(namesNvidiaLibrary('libEGL_nvidia.so.0'), false);
});

test("the page's scripts run by the interpreter on Linux, unless the person said otherwise", () => {
  const ours = { JSC_useJIT: 'false', JSC_forceRAMSize: '536870912' };
  assert.deepEqual(scriptEngineVariables('linux', {}), ours);
  assert.deepEqual(scriptEngineVariables('linux', { JSC_useJIT: '' }), ours, 'an empty value is no choice');
  assert.deepEqual(scriptEngineVariables('linux', { JSC_useJIT: 'true' }), { JSC_forceRAMSize: '536870912' }, 'the person chose the compiler');
  assert.deepEqual(scriptEngineVariables('linux', ours), {}, 'already as wanted: nothing to add');
  assert.deepEqual(scriptEngineVariables('darwin', {}), {}, "the system's WebKit does not read them");
  assert.deepEqual(scriptEngineVariables('win32', {}), {}, 'another engine');
});

test("the server's allocator settings are given on Linux, never over the person's own, and forgotten by the server", () => {
  const given = allocatorVariables('linux', { HOME: '/home/person' });
  assert.deepEqual(given, { MALLOC_ARENA_MAX: '2', MALLOC_MMAP_THRESHOLD_: '65536', [ALLOCATOR_NOTE_VARIABLE]: 'MALLOC_ARENA_MAX,MALLOC_MMAP_THRESHOLD_' });
  assert.deepEqual(allocatorVariables('darwin', {}), {});
  // A helper process of the server's gets the settings alone: it starts nothing that would have to forget them.
  assert.deepEqual(allocatorSettings('linux', { MALLOC_ARENA_MAX: '8' }), { MALLOC_MMAP_THRESHOLD_: '65536' });
  assert.deepEqual(allocatorSettings('win32', {}), {});
  assert.deepEqual(allocatorVariables('win32', {}), {});

  // The person set one of them: theirs stays, and the note names only what was added.
  const theirs = { MALLOC_ARENA_MAX: '8' };
  const beside = allocatorVariables('linux', theirs);
  assert.deepEqual(beside, { MALLOC_MMAP_THRESHOLD_: '65536', [ALLOCATOR_NOTE_VARIABLE]: 'MALLOC_MMAP_THRESHOLD_' });
  assert.deepEqual(allocatorVariables('linux', { MALLOC_ARENA_MAX: '8', MALLOC_MMAP_THRESHOLD_: '1' }), {});

  // The server's side: what was added is gone before it starts anything, and the person's own is still there.
  const environment: NodeJS.ProcessEnv = { ...theirs, ...beside, PATH: '/usr/bin' };
  forgetAllocatorVariables(environment);
  assert.deepEqual(environment, { MALLOC_ARENA_MAX: '8', PATH: '/usr/bin' });
  // A note that names anything else removes nothing else.
  const odd: NodeJS.ProcessEnv = { [ALLOCATOR_NOTE_VARIABLE]: 'PATH,MALLOC_ARENA_MAX', PATH: '/usr/bin', MALLOC_ARENA_MAX: '2' };
  forgetAllocatorVariables(odd);
  assert.deepEqual(odd, { PATH: '/usr/bin' });
  const untouched: NodeJS.ProcessEnv = { MALLOC_ARENA_MAX: '2' };
  forgetAllocatorVariables(untouched);
  assert.deepEqual(untouched, { MALLOC_ARENA_MAX: '2' }, "with no note nothing was the launcher's");
});
