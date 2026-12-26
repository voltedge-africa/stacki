// Goal: the request role gate fails closed. Only a request that carries no
// identity is left to its route; a roles file that cannot be read, or a garbled
// identity, refuses the write instead of allowing it.
// Method: call the gate integration.ts runs (requestGate.ts) over temporary
// projects with STUDIO_CONTAINER_TOKEN set as in a deployed Studio. A directory
// where `.webstudio/roles.json` belongs is a file that exists but cannot be read,
// on every platform and for every user.
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { assertRequestAllowed } from '../src/features/roles/requestGate';
import { RoleRefusal } from '../src/features/roles/serverAccess';

// One write with no rule of its own, and one with a rule.
const UNGATED = '/studio/api/apps/storage/set';
const GATED = '/studio/api/upload';

const roles = {
  version: 1,
  defaultRole: 'viewer',
  roles: [
    { id: 'admin', name: 'Admin', members: ['owner'] },
    { id: 'client', name: 'Client', members: [] },
    { id: 'viewer', name: 'Viewer', members: ['acme'], editorOff: ['content', 'style', 'structure'] },
  ],
};

function send(root: string, headers: Record<string, string>, pathname: string, method = 'POST') {
  return assertRequestAllowed(root, { method, headers }, pathname, async () => '{}');
}

test('the request gate allows only when the role check completes', async (context) => {
  const previous = process.env['STUDIO_CONTAINER_TOKEN'];
  process.env['STUDIO_CONTAINER_TOKEN'] = 'test-token';
  const readable = await mkdtemp(path.join(tmpdir(), 'studio-gate-'));
  const unreadable = await mkdtemp(path.join(tmpdir(), 'studio-gate-'));
  context.after(async () => {
    if (previous === undefined) {
      delete process.env['STUDIO_CONTAINER_TOKEN'];
    } else {
      process.env['STUDIO_CONTAINER_TOKEN'] = previous;
    }
    await rm(readable, { recursive: true, force: true });
    await rm(unreadable, { recursive: true, force: true });
  });
  await mkdir(path.join(readable, '.webstudio'));
  await writeFile(path.join(readable, '.webstudio/roles.json'), JSON.stringify(roles));
  await mkdir(path.join(unreadable, '.webstudio/roles.json'), { recursive: true });

  // No identity: an ungated write is left to its route, a gated one is refused, as before.
  await send(readable, {}, UNGATED);
  await send(unreadable, {}, UNGATED);
  await assert.rejects(send(readable, {}, GATED));

  // A roles file that cannot be read refuses every write, and never as a success.
  for (const pathname of [UNGATED, GATED]) {
    await assert.rejects(send(unreadable, { 'x-studio-user': 'acme' }, pathname));
    await assert.rejects(send(unreadable, { 'x-studio-identity': 'github:owner' }, pathname));
  }
  // Reads change nothing and stay open.
  await send(unreadable, { 'x-studio-user': 'acme' }, UNGATED, 'GET');

  // An identity that is present but invalid is not "no identity".
  await assert.rejects(send(readable, { 'x-studio-identity': 'nonsense' }, UNGATED));
  await assert.rejects(send(readable, { 'x-studio-user': 'not a login' }, UNGATED));

  await assert.rejects(send(readable, { 'x-studio-user': 'acme' }, UNGATED), RoleRefusal);
  await assert.rejects(send(readable, { 'x-studio-user': 'acme' }, GATED), RoleRefusal);
  await send(readable, { 'x-studio-user': 'owner' }, UNGATED);
  await send(readable, { 'x-studio-user': 'owner' }, GATED);
});
