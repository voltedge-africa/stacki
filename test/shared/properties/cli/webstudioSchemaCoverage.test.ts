// Goal: the Webstudio CLI's `.webstudio` key registry describes documents the app itself accepts, and the commands it names exist,
// so what the registry says can be set really can be.
// Method: (1) the registry has one entry per project metadata kind and each entry's empty document passes the app's own
// parser and the registry's own check; (2) a registry key or domain folder naming a command names a command that exists;
// (3) files with rules across files are also edited by their domain commands.
import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import { METADATA_FILES } from '#dist/shared/properties/projectMetadata.js';
import {
  WEBSTUDIO_DOMAIN_FOLDERS,
  WEBSTUDIO_FILES,
  WEBSTUDIO_UNSETTABLE,
  refusalOfSource,
  serializeDocument,
} from '#dist/shared/properties/cli/webstudioFiles.js';
import { checkValue } from '#dist/shared/properties/cli/webstudioSchema.js';
import { COMMANDS } from '#dist/shared/properties/cli/webstudioCommands.js';

const TEST_LIMITS = { depthMax: 12 } as const;

function asRecord(value: unknown): Record<string, unknown> {
  assert.ok(typeof value === 'object' && !!value && !Array.isArray(value), 'expected an object');
  return Object.fromEntries(Object.entries(value ?? {}));
}

// Collects every key and every command named anywhere under a schema, variants and list items included.
function keysOf(type: unknown, into: Set<string>, commands: Set<string>, depth: number): void {
  assert.ok(depth <= TEST_LIMITS.depthMax, 'a registry nests at most 12 levels');
  const node = asRecord(type);
  const groups: unknown[] = [];
  if (node['fields'] !== undefined) {
    groups.push(node['fields']);
  }
  for (const variant of Object.values(asRecord(node['variants'] ?? {}))) {
    groups.push(variant);
  }
  if (typeof node['tag'] === 'string') {
    into.add(node['tag']);
  }
  for (const group of groups) {
    for (const [key, entry] of Object.entries(asRecord(group))) {
      const field = asRecord(entry);
      into.add(key);
      const named = field['commands'];
      for (const command of Array.isArray(named) ? named : []) {
        commands.add(String(command));
      }
      keysOf(field['type'], into, commands, depth + 1);
    }
  }
  for (const inner of [node['item'], node['kind'] === 'map' ? node['value'] : undefined]) {
    if (inner !== undefined) {
      keysOf(inner, into, commands, depth + 1);
    }
  }
}

test('each project metadata kind has exactly one registry entry at its own path', () => {
  const kinds = Object.keys(METADATA_FILES).sort();
  const covered = WEBSTUDIO_FILES.flatMap((file) => (file.metadataKind === undefined ? [] : [file.metadataKind])).sort();
  assert.deepEqual(covered, kinds);
  for (const file of WEBSTUDIO_FILES) {
    if (file.metadataKind !== undefined) {
      assert.equal(file.file, asRecord(METADATA_FILES)[file.metadataKind], `${file.id} path`);
    }
    assert.ok(file.file.startsWith('.webstudio/'), `${file.id} lives under .webstudio`);
  }
  assert.equal(new Set(WEBSTUDIO_FILES.map((file) => file.id)).size, WEBSTUDIO_FILES.length, 'ids are unique');
  assert.equal(new Set(WEBSTUDIO_FILES.map((file) => file.file)).size, WEBSTUDIO_FILES.length, 'paths are unique');
});

test('each file registry describes a document the app accepts, and its own check agrees', () => {
  for (const file of WEBSTUDIO_FILES) {
    assert.ok(Object.keys(file.fields).length > 0, `${file.id} lists keys`);
    assert.equal(refusalOfSource(file, serializeDocument(file, { ...file.empty })), undefined, `${file.id}: the empty document passes the app's parser`);
    assert.equal(checkValue({ kind: 'object', fields: file.fields }, file.empty, file.id), undefined, `${file.id}: the empty document passes the registry`);
    const keys = new Set<string>();
    const commands = new Set<string>();
    keysOf({ kind: 'object', fields: file.fields }, keys, commands, 0);
    for (const [key, entry] of Object.entries(file.fields)) {
      assert.ok(entry.description.length > 0, `${file.id}.${key} says what it is`);
    }
    const known = new Set(COMMANDS.map((spec) => spec.words.join(' ')));
    for (const command of [...commands, ...file.commands]) {
      assert.ok(known.has(command) || file.appId !== undefined, `${file.id} names the command "${command}", which is not in the command table`);
    }
  }
});

test('a domain folder is changed by commands that exist, is never also unsettable, and names the access its panel asks', () => {
  const known = new Set(COMMANDS.map((spec) => spec.words.join(' ')));
  for (const entry of WEBSTUDIO_DOMAIN_FOLDERS) {
    assert.ok(entry.path.startsWith('.webstudio/') && entry.path.endsWith('/'), `${entry.path} is a .webstudio folder`);
    assert.ok(entry.commands.length > 0, `${entry.path} names its commands`);
    for (const command of entry.commands) {
      assert.ok(known.has(command), `${entry.path} names "${command}", which is not in the command table`);
      assert.equal(COMMANDS.find((spec) => spec.words.join(' ') === command)?.access, 'write', `${command} writes`);
    }
    assert.ok(entry.description.length > 20, `${entry.path} says what it holds`);
    assert.ok(entry.requires.includes(':'), `${entry.path} names an access feature`);
    assert.ok(!WEBSTUDIO_UNSETTABLE.some((unsettable) => unsettable.path === entry.path), `${entry.path} is not also listed as not settable`);
    assert.ok(!WEBSTUDIO_FILES.some((file) => file.file.startsWith(entry.path)), `${entry.path} holds no registry file a config write could reach`);
  }
  assert.deepEqual(
    WEBSTUDIO_DOMAIN_FOLDERS.map((entry) => entry.path),
    ['.webstudio/agents/'],
    'the paired agents folder is covered by the agents commands',
  );
});

test('the files with rules across files are edited by domain commands, not only by config', () => {
  const byId = (id: string) => WEBSTUDIO_FILES.find((file) => file.id === id);
  assert.deepEqual(
    ['components rename', 'components move', 'components duplicate', 'components delete'].filter(
      (command) => !(byId('components')?.commands ?? []).includes(command),
    ),
    [],
    'components.json keeps its recipe keys and references in step through the components commands',
  );
  assert.deepEqual(
    ['apps add', 'apps remove'].filter((command) => !(byId('apps')?.commands ?? []).includes(command)),
    [],
    'apps/apps.json is changed through apps add and apps remove',
  );
});
