// A Webstudio of a test's own: the real launcher as a program, with a stub server that uses the real session
// (desktop/scripts/stubServer.mts) and a stub shell that speaks Neutralino's protocol (fakeNeutralino.mts), in data folders
// that nothing else uses. The program that would show a message writes it down instead. No window opens.

import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { onTestFinished } from 'vite-plus/test';
import { lockFileIn, parseInstanceRecord, type InstanceRecord } from '../../desktop/bridge/instanceRecord.ts';
import { alive } from './processTree.ts';
import { repoPath } from './sources.ts';
import { untilState } from './untilState.ts';
import { waitFor } from './waitFor.mts';

type Running = Extract<InstanceRecord, { state: 'running' }>;

export class DesktopRun {
  readonly folder = fs.mkdtempSync(path.join(os.tmpdir(), 'webstudio-launch-'));
  readonly data = path.join(this.folder, 'data');
  readonly app = path.join(this.folder, 'app');
  private readonly message = path.join(this.folder, 'message.txt');

  private readonly environment: Readonly<Record<string, string>>;

  constructor(environment: Readonly<Record<string, string>> = {}) {
    this.environment = environment;
    const programs = path.join(this.folder, 'programs');
    fs.mkdirSync(programs);
    this.writeApp(this.app, '1.0.0');
    const record = `require('node:fs').writeFileSync(${JSON.stringify(this.message)}, process.argv.slice(2).join(' '));`;
    const program = (file: string, code: string): void => fs.writeFileSync(file, `#!${process.execPath}\n${code}\n`, { mode: 0o755 });
    // `ZENITY_FAILS` is a desktop where it is installed and cannot open a window.
    program(path.join(programs, 'zenity'), `if (process.env.ZENITY_FAILS !== undefined) process.exit(1); ${record}`);
    program(path.join(programs, 'kdialog'), record);
    program(path.join(programs, 'osascript'), `if (process.argv.includes('-l')) process.exit(1); ${record}`);
    onTestFinished(async () => {
      const instance = this.instance();
      for (const reference of instance === undefined ? [] : [instance.server, instance.shell]) {
        try {
          process.kill(-reference.pid, 'SIGKILL');
        } catch {
          // It has ended, as it should have.
        }
      }
      // A hook has its own time limit and cannot wait for the test's end.
      await waitFor({ what: 'every process of this launch to end', read: () => this.processLines(), until: (lines) => lines.length === 0 });
      fs.rmSync(this.folder, { recursive: true, force: true });
    });
  }

  /** An app folder whose server and shell are the stubs; `server` names another server's command in the stub's place. */
  writeApp(folder: string, version: string, server: readonly string[] = [process.execPath, repoPath('desktop/scripts/stubServer.mts'), '--shell']): void {
    fs.mkdirSync(folder, { recursive: true });
    const code = `process.env.WEBSTUDIO_FAKE_SHELL = 'run'; import(${JSON.stringify(repoPath('test/helpers/fakeNeutralino.mts'))});`;
    fs.writeFileSync(path.join(folder, 'shell'), `#!${process.execPath}\n${code}\n`, { mode: 0o755 });
    const manifest = {
      version,
      server,
      launcher: [process.execPath, repoPath('desktop/launcher/launcher.mts')],
      shell: './shell',
      shellConfig: repoPath('desktop/neutralino.config.json'),
      icon: repoPath('resources/icon.png'),
    };
    fs.writeFileSync(path.join(folder, 'app.json'), JSON.stringify(manifest));
  }

  start(...args: readonly string[]): ChildProcess {
    return spawn(process.execPath, [repoPath('desktop/launcher/launcher.mts'), `--app-folder=${this.app}`, `--data-folder=${this.data}`, ...args], {
      env: { ...process.env, ...this.environment, PATH: `${path.join(this.folder, 'programs')}${path.delimiter}${process.env['PATH'] ?? ''}` },
      stdio: 'ignore',
    });
  }

  /** Runs a launch to its end and returns its exit code. */
  async launch(...args: readonly string[]): Promise<number | undefined> {
    const child = this.start(...args);
    return await new Promise((resolve) => child.once('exit', (code) => resolve(code ?? undefined)));
  }

  instance(): Running | undefined {
    const file = lockFileIn(this.data);
    const record = fs.existsSync(file) ? parseInstanceRecord(fs.readFileSync(file, 'utf8')) : undefined;
    return record?.state === 'running' ? record : undefined;
  }

  running(): Running {
    const instance = this.instance();
    assert.ok(instance !== undefined, 'an instance is running');
    return instance;
  }

  log(): string {
    const file = path.join(this.data, 'logs', 'server.log');
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  }

  shownMessage(): string {
    return fs.existsSync(this.message) ? fs.readFileSync(this.message, 'utf8') : '';
  }

  async attached(): Promise<void> {
    await this.logged('the server to reach the window', (log) => log.includes('"kind":"focus"'));
  }

  async helperPid(): Promise<number> {
    const log = await this.logged('the helper', (text) => text.includes('"helper"'));
    return Number(/"helper","detail":\{"pid":(\d+)/.exec(log)?.[1]);
  }

  /** The server's log once it says what `until` looks for. */
  async logged(what: string, until: (log: string) => boolean): Promise<string> {
    return await untilState({ what, read: () => this.log(), until, every: 'interval' });
  }

  private processLines(): readonly string[] {
    return spawnSync('ps', ['-e', '-o', 'args='], { encoding: 'utf8' })
      .stdout.split('\n')
      .filter((line) => line.includes(this.data));
  }

  /** The guard and what it starts are found by the data folder on their command line. */
  async guardEnded(): Promise<void> {
    await untilState({ what: 'every process of this launch to end', read: () => this.processLines(), until: (lines) => lines.length === 0, every: 'interval' });
  }

  async everythingEnded(...pids: readonly number[]): Promise<void> {
    await untilState({ what: 'the processes to end', read: () => pids.filter(alive), until: (left) => left.length === 0, every: 'interval' });
    await this.guardEnded();
    assert.equal(fs.existsSync(lockFileIn(this.data)), false, 'the lock is given back');
  }
}
