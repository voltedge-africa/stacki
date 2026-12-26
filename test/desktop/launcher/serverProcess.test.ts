// Goal: the server is started with the runtime settings chosen for it, and what it is told to run is left as it was.
// Method: the launcher's real start, with a stand-in server that writes its own arguments and then says it is ready.

import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'vite-plus/test';
import { formatReadyLine } from '../../../desktop/bridge/launchProtocol.ts';
import { SERVER_RUNTIME_FLAGS, startServer } from '../../../desktop/launcher/serverProcess.mts';

test('the server starts with its runtime settings ahead of its script and arguments', async (context) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'webstudio-server-start-'));
  context.onTestFinished(() => fs.rmSync(folder, { recursive: true, force: true }));
  const script = path.join(folder, 'server.js');
  const ready = formatReadyLine({ url: 'http://127.0.0.1:4321/?token=a', handOffToken: 'b' });
  fs.writeFileSync(
    script,
    `process.stdout.write(JSON.stringify({ flags: process.execArgv, args: process.argv.slice(2) }) + '\\n' + ${JSON.stringify(ready)});`,
  );

  const started = await startServer([process.execPath, script, '--shell'], folder, process.stderr, 'mark');
  assert.ok(started.ok, started.ok ? '' : started.error);
  const readiness = await started.value.ready;
  assert.ok(readiness.ok, readiness.ok ? '' : readiness.error);

  const [said = ''] = fs.readFileSync(started.value.logFile, 'utf8').split('\n');
  assert.deepEqual(JSON.parse(said), { flags: [...SERVER_RUNTIME_FLAGS], args: ['--shell'] });
});
