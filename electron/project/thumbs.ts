import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { toRecord } from '../../shared/core/record';
import type { PagePhotograph } from '../host/platformHost';

// The picture of a project on the start screen.
//
// It used to be a photograph of the app: capturePage over the region where the
// canvas iframe sat. That takes a picture of whatever the editor happened to be
// showing — the page you left off on, scrolled to wherever you left it, with
// any panel that was open over the canvas in the shot. A thumbnail is supposed
// to say "this is the site", and that one said "this is what you were doing".
//
// So nothing is photographed through the app any more. The project's home page
// is loaded into a window of its own, off screen, at a fixed desktop size, and
// the top of it is captured: the hero, at the top of the page, at a size that
// matches what the site is designed for, with no editor chrome in the frame
// because there is no editor in the window.
//
// The window is the platform's (PlatformCapture.photographPage: electron/host/electronCapture.ts in Electron).
// This module decides what is photographed, at what size, and what is kept of it.

const VIEWPORT = { width: 1440, height: 900 } as const;
const THUMB_WIDTH = 720;
const thumbsDirectory = (userDataPath: string): string => path.join(userDataPath, 'thumbs');
const keyFor = (projectPath: string): string => crypto.createHash('sha1').update(projectPath).digest('hex').slice(0, 16);
const thumbPathFor = (userDataPath: string, projectPath: string): string => path.join(thumbsDirectory(userDataPath), `${keyFor(projectPath)}.png`);
const metaPathFor = (userDataPath: string, projectPath: string): string => path.join(thumbsDirectory(userDataPath), `${keyFor(projectPath)}.json`);

// What the site is made of, as one number that changes when any of it does.
// Only the directories a page can be built from — a thumbnail does not go stale
// because node_modules changed, and walking it would cost more than the
// screenshot.
const SOURCE_DIRECTORIES = ['src', 'public'] as const;
// A site's own folders rarely nest past four or five; deeper trees are left
// out of the fingerprint rather than walked.
const THUMB_LIMITS = { walkDepthMax: 8 } as const;
const SKIP = new Set(['node_modules', 'dist', '.git', '.astro', '.stacki', '.vercel', '.netlify']);

function fingerprint(projectPath: string): string {
  const hash = crypto.createHash('sha1');
  const include = (full: string): void => {
    try {
      const stat = fs.statSync(full);
      // Count + newest timestamp misses changes to every older file whenever
      // another file has a future timestamp. Include each path and its own
      // metadata so renames and edits both invalidate the thumbnail.
      hash.update(JSON.stringify([path.relative(projectPath, full), stat.size, stat.mtimeMs, stat.ctimeMs]));
    } catch {
      /* raced with a write */
    }
  };
  const walk = (directory: string, depth: number): void => {
    if (depth > THUMB_LIMITS.walkDepthMax) {
      return;
    }
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(directory, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      if (entry.name.startsWith('.') || SKIP.has(entry.name)) {
        continue;
      }
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        walk(full, depth + 1);
      } else {
        include(full);
      }
    }
  };
  for (const directory of SOURCE_DIRECTORIES) {
    walk(path.join(projectPath, directory), 0);
  }
  for (const name of ['astro.config.mjs', 'astro.config.ts', 'astro.config.js', 'astro.config.mts', 'astro.config.cjs', 'package.json']) {
    include(path.join(projectPath, name));
  }
  return hash.digest('hex');
}

function readMeta(userDataPath: string, projectPath: string): Record<string, unknown> | undefined {
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(metaPathFor(userDataPath, projectPath), 'utf8'));
    return toRecord(raw);
  } catch {
    return undefined;
  }
}

/**
 * True when the site has changed since its picture was taken — including
 * changes made with the app closed, which is most of them.
 */
function isStale(userDataPath: string, projectPath: string): boolean {
  const meta = readMeta(userDataPath, projectPath);
  if (!meta || !fs.existsSync(thumbPathFor(userDataPath, projectPath))) {
    return true;
  }
  return meta['fingerprint'] !== fingerprint(projectPath);
}

function readThumb(userDataPath: string, projectPath: string): string | undefined {
  try {
    const data = fs.readFileSync(thumbPathFor(userDataPath, projectPath));
    return 'data:image/png;base64,' + data.toString('base64');
  } catch {
    return undefined;
  }
}

function forget(userDataPath: string, projectPath: string): void {
  try {
    fs.rmSync(thumbPathFor(userDataPath, projectPath), { force: true });
    fs.rmSync(metaPathFor(userDataPath, projectPath), { force: true });
  } catch {
    /* non-fatal */
  }
}

type CaptureResult = { readonly ok: true } | { readonly ok: false; readonly error: string };

/** Loads a page in a window of its own and photographs the top of it; absent where the platform has no page to load one in. */
export type PagePhotographer = (url: string, viewport: { readonly width: number; readonly height: number }) => Promise<PagePhotograph>;

/**
 * Renders `url` and stores the top of the page as this project's thumbnail.
 * A thumbnail is never worth throwing over, so every failure comes back as a
 * value and the old picture stays.
 */
async function capture(userDataPath: string, projectPath: string, url: string, photograph: PagePhotographer): Promise<CaptureResult> {
  try {
    const capturedFingerprint = fingerprint(projectPath);
    const captured = await photograph(url, VIEWPORT);
    if (!captured.ok) {
      return captured;
    }
    const image = captured.image;
    if (image.isEmpty()) {
      // i18n-ignore: log detail for a failed thumbnail capture; the thumbnail simply stays missing.
      return { ok: false, error: 'the capture came back empty' };
    }

    fs.mkdirSync(thumbsDirectory(userDataPath), { recursive: true });
    fs.writeFileSync(thumbPathFor(userDataPath, projectPath), image.resize({ width: THUMB_WIDTH }).toPNG());
    fs.writeFileSync(metaPathFor(userDataPath, projectPath), JSON.stringify({ fingerprint: capturedFingerprint, capturedAt: Date.now(), url }, null, 2));
    return { ok: true };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, error: message || String(error) };
  }
}

export { capture, fingerprint, isStale, readMeta, readThumb, forget, thumbPathFor, VIEWPORT };
