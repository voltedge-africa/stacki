// Goal: Design mode's fence stays shut. Its list of channels that may run on the sandbox names only real channels, and
// none of those that act outside a copy of the project: git, publishing, the terminal, the AI agent, Webstudio apps,
// secrets, settings, recents, MCP writes, remote content writes.
//
// Method: the built IPC payload table and the built fence list are imported and compared. The deny patterns are also
// checked against a known-bad channel, so a pattern that matches nothing cannot pass vacuously.
import { test } from 'vite-plus/test';
import assert from 'node:assert/strict';
import { IPC_PAYLOADS } from '#dist/shared/ipc/ipcPayloads.js';
import { DESIGN_CHANNELS } from '#dist/electron/lib/designMode/designFence.js';

/** Channel families that act outside a copy of the project: never on the fence's list. */
const NEVER = [
  /^git:/,
  /^github:/,
  // Seeing, stopping and dismissing a publish started before Design mode writes nothing to the project (designFence.ts).
  /^publish:(?!state$|availability$|background$|stop$|dismiss$)/,
  /^terminal:/,
  /^apps:(?!list$|folders$|checkUpdates$|storageWatch$)/,
  /^secrets:(?!list$)/,
  /^preview:(atCommit|stop)$/,
  /^studio:(?!status$)/,
  /^emdash:install/,
  /^ai:(prompt|steer|setup|prewarm|compact|installAgent|trust|remember|review|permission|diff|billing)$/,
  /^settings:set$/,
  /^recents:(add|remove|refreshThumb)$/,
  /^mcp:(apply|applyCodex|saveText|reveal|revealCodex)$/,
  /^cmsRemote:(create|delete|move|write|act|restore|upload)$/,
  /^cmsConnections:(save|remove|sanityLogin)$/,
  /^mediaHosting:(?!connections$|list$)/,
  /^content:remoteEdit$/,
  /^project:(setEnv|openDialog|openSiteDialog|parentDialog|pickFolder|createAstro|createAstroCopy|createStarter)$/,
  /^dev:setNetwork$/,
  // The project's own settings (insertion defaults, the column guide) are not for a design to change.
  /^project:(writeMetadata|createDefaultsCanvas)$/,
  /^update:act$/,
];

test("the fence's channels are real channels, and none of them acts outside the copy", () => {
  const real = new Set(Object.keys(IPC_PAYLOADS));
  assert.ok(real.has('git:commit') && real.has('page:edit'), 'the payload table is read');
  assert.ok(
    NEVER.some((pattern) => pattern.test('git:push')),
    'the deny patterns see git',
  );
  for (const channel of DESIGN_CHANNELS) {
    assert.ok(real.has(channel), `${channel} is a channel`);
    for (const pattern of NEVER) {
      assert.ok(!pattern.test(channel), `${channel} may not run in Design mode`);
    }
  }
  // Every channel the app has is either let through or refused: a new one is refused until it is listed here.
  const refused = [...real].filter((channel) => !DESIGN_CHANNELS.has(channel));
  assert.ok(refused.length > 100, 'most of what reaches past the project is refused');
});
