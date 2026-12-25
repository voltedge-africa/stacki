import type { IpcPayloads } from '../../../shared/ipc/ipcPayloads';
import type { IpcResults } from '../../../shared/ipc/ipcResults';
import type { Parser } from '../../../shared/core/boundary';
import { boolean, count, pathText, record, text } from '../../../shared/core/boundary';
import { parseIpcPayload } from '../../../shared/ipc/ipcPayloads';
import type { Result } from '../../../shared/core/result';
import { failureOf } from '../../lib/cleanError';
import type { TerminalChunk } from '../../../shared/ipc/terminalView';

export interface TerminalDataEvent extends TerminalChunk {
  readonly id: string;
}
export interface TerminalProcessEvent {
  readonly id: string;
  readonly name: string;
}

export function startTerminal(options: IpcPayloads['terminal:start']) {
  const payload = parseIpcPayload('terminal:start', options);
  return terminalRequest(parseStartResult, () => window.avb.startTerminal(payload));
}

export function resizeTerminal(id: string, cols: number, rows: number) {
  const payload = parseIpcPayload('terminal:resize', { id, cols, rows });
  return terminalRequest(parseBooleanResult, () => window.avb.resizeTerminal(payload));
}

export function closeTerminal(id: string) {
  const payload = parseIpcPayload('terminal:close', { id });
  return terminalRequest(parseBooleanResult, () => window.avb.closeTerminal(payload));
}

export function holdTerminal(id: string) {
  const payload = parseIpcPayload('terminal:hold', { id });
  return terminalRequest(parseBooleanResult, () => window.avb.holdTerminal(payload));
}

export function keepTerminal(id: string, linesAboveCursor: number) {
  const payload = parseIpcPayload('terminal:keep', { id, linesAboveCursor });
  return terminalRequest(parseBooleanResult, () => window.avb.keepTerminal(payload));
}

/** With `from`, only what was printed since that number; without it, the screen too (shared/ipc/terminalView.ts). */
export function showTerminal(id: string, from?: number) {
  const payload = parseIpcPayload('terminal:show', from === undefined ? { id } : { id, from });
  return terminalRequest(parseShowResult, () => window.avb.showTerminal(payload));
}

/** One page of what the shell printed, from `from` (shared/ipc/terminalView.ts). */
export function readTerminal(id: string, from: number) {
  const payload = parseIpcPayload('terminal:read', { id, from });
  return terminalRequest(parseReadResult, () => window.avb.readTerminal(payload));
}

export function saveTerminalClipboardImage(bytes: Uint8Array, mime: string) {
  return terminalRequest(parseClipboardResult, () => window.avb.terminalClipboardImage(bytes, text(mime)));
}

export function sendTerminalInput(id: string, data: string): void {
  window.avb.terminalInput(text(id), text(data));
}

export function acknowledgeTerminalData(id: string, characters: number): void {
  window.avb.terminalAck(text(id), count(characters));
}

export function requestNativePaste(): void {
  const payload = parseIpcPayload('native:paste', undefined);
  void terminalRequest(parseSuccess, () => window.avb.nativePaste(payload));
}

export function terminalFilePath(file: File): string {
  const value = window.avb.getFilePath(file);
  return value === undefined ? '' : pathText(value);
}

export function onTerminalData(callback: (event: TerminalDataEvent) => void): () => void {
  return window.avb.onTerminalData((input) => callback(parseTerminalData(input)));
}

export function onTerminalProcess(callback: (event: TerminalProcessEvent) => void): () => void {
  return window.avb.onTerminalProcess((input) => callback(parseTerminalProcess(input)));
}

export function onTerminalTitle(callback: (event: { readonly id: string; readonly title: string }) => void): () => void {
  return window.avb.onTerminalTitle((input) => {
    const value = record(input);
    callback({ id: text(value['id']), title: text(value['title']) });
  });
}

export function parseTerminalData(input: unknown): TerminalDataEvent {
  const value = record(input);
  return { id: text(value['id']), data: text(value['data']), at: count(value['at']) };
}

export function parseTerminalProcess(input: unknown): TerminalProcessEvent {
  const value = record(input);
  return { id: text(value['id']), name: text(value['name']) };
}

function parseStartResult(input: unknown): IpcResults['terminal:start'] {
  const value = record(input);
  if (boolean(value['ok'])) {
    return { ok: true, id: text(value['id']) };
  }
  return { ok: false, error: text(value['error']) };
}

function parseShowResult(input: unknown): IpcResults['terminal:show'] {
  const value = record(input);
  if (!boolean(value['ok'])) {
    return { ok: false };
  }
  return {
    ok: true,
    screen: value['screen'] === undefined ? undefined : parseScreen(value['screen']),
    after: output(value['after']),
    at: count(value['at']),
    ...(value['title'] === undefined ? {} : { title: output(value['title']) }),
  };
}

function parseReadResult(input: unknown): IpcResults['terminal:read'] {
  const value = record(input);
  if (!boolean(value['ok'])) {
    return { ok: false };
  }
  return { ok: true, data: output(value['data']), next: count(value['next']), end: count(value['end']) };
}

function parseScreen(input: unknown) {
  const value = record(input);
  return {
    text: output(value['text']),
    cols: count(value['cols']),
    rows: count(value['rows']),
    ...(value['viewportLine'] === undefined ? {} : { viewportLine: count(value['viewportLine']) }),
  };
}

// A terminal's output is the user's content: as long as it is (AGENTS.md rule 11).
function output(input: unknown): string {
  if (typeof input !== 'string') {
    throw new Error('Terminal output: expected a string');
  }
  return input;
}

function parseBooleanResult(input: unknown): { readonly ok: boolean } {
  return { ok: boolean(record(input)['ok']) };
}

function parseClipboardResult(input: unknown): IpcResults['terminal:clipboardImage'] {
  const value = record(input);
  if (boolean(value['ok'])) {
    return { ok: true, path: pathText(value['path']) };
  }
  return { ok: false, error: text(value['error']) };
}

function parseSuccess(input: unknown): { readonly ok: true } {
  if (!boolean(record(input)['ok'])) {
    throw new Error('Terminal operation: expected success');
  }
  return { ok: true };
}

async function terminalRequest<Value>(parse: Parser<Value>, invoke: () => Promise<unknown>): Promise<Result<Value, string>> {
  let response: unknown;
  try {
    response = await invoke();
  } catch (error: unknown) {
    return failureOf(error);
  }
  return { ok: true, value: parse(response) };
}
