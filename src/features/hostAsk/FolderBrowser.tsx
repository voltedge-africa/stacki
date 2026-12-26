// The app's own file and folder picker, over the server's disk: what a browser shows where the desktop has the
// system's. Choosing a project, a place for a new one, and every picker the services open when the page is not in the
// desktop shell's window.
//
// A folder of any size: the server lists it a page at a time, only the rows in view are drawn, and the scroll bar is
// the whole folder's from the first page on. Everything works from the keyboard: the arrows, Home and End and the page
// keys move, Enter opens a folder or takes a file, Backspace goes up, typing finds a name, and `/` or `~` starts a
// typed path. Files of a kind that was not asked for are shown faint and cannot be chosen, so the person still sees
// where they are.
//
// The files may be on the person's own device instead of the server's disk. "Upload from this device" sends them, and
// the server's copies are the answer, as for a dropped file.
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import type { FolderEntry, FolderPlace, HostAnswer, PickQuestion } from '../../../shared/ipc/hostAsks';
import { droppedFilePaths, fileSender } from '../../ipc/droppedFiles';
import { failureText } from '../../lib/failureText';
import type { MessageKey } from '../../lib/i18n/localeContext';
import { useFormat, useTranslate } from '../../lib/i18n/useTranslate';
import { Button } from '../../ui/Button';
import { FileTypeIcon } from '../../ui/ElementIcons';
import { reportErrorToast } from '../../ui/errorNotices';
import { folderFailureKey } from '../../ui/hostQuestions';
import { ChevronRightIcon, ChevronUpIcon, FolderIcon, FolderPlusIcon, UploadIcon } from '../../ui/Icons';
import { Input } from '../../ui/Input';
import Popup from '../../ui/Popup';
import { SwitchRow } from '../../ui/Switch';
import { useElement, useWindowedList } from '../../ui/useWindowedList';
import { fileMatches, pathSteps, useFolderListing, type FolderScope } from './folderListing';
import { createFolder, folderPlaces } from './hostAskBridge';
import './folderBrowser.css';

const ROW_PX = 28;
const LIST_PX = 336;
const OVERSCAN_ROWS = 10;
/** A pause this long between two letters starts a new name to look for. */
const TYPE_AHEAD_MS = 800;
/** Where the browser was left, so the next one starts there: kept with the other preferences. */
const LAST_FOLDER_KEY = 'webstudio.folderBrowser.folder';
const HIDDEN_KEY = 'webstudio.folderBrowser.hidden';

const PLACE_NAMES = {
  home: 'host.folder.place.home',
  root: 'host.folder.place.root',
  volume: 'host.folder.place.volume',
  drive: 'host.folder.place.volume',
  documents: 'host.folder.place.documents',
  desktop: 'host.folder.place.desktop',
  downloads: 'host.folder.place.downloads',
} as const satisfies Record<FolderPlace['kind'], MessageKey>;

function remembered(key: string): string | undefined {
  try {
    return localStorage.getItem(key) ?? undefined;
  } catch {
    return undefined;
  }
}

function remember(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* the next one starts in the home folder */
  }
}

export function FolderBrowser({ question, answer }: { readonly question: PickQuestion; readonly answer: (answer: HostAnswer) => void }) {
  const translate = useTranslate();
  const { choose, filters } = question;
  const [places, setPlaces] = useState<readonly FolderPlace[]>([]);
  const [folder, setFolder] = useState<string | undefined>(question.startAt ?? remembered(LAST_FOLDER_KEY));
  const [hidden, setHidden] = useState<FolderScope['hidden']>(remembered(HIDDEN_KEY) === 'included' ? 'included' : 'left-out');
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [at, setAt] = useState(0);
  const [typing, setTyping] = useState<string | undefined>(undefined);
  const [naming, setNaming] = useState<string | undefined>(undefined);
  const [sending, setSending] = useState(false);
  const [box, attachBox] = useElement<HTMLDivElement>();
  const report = useCallback((error: unknown) => reportErrorToast(failureText(error)), []);
  // The list is what the person came for, so the keys work at once.
  useEffect(() => box?.focus(), [box]);

  useEffect(() => {
    folderPlaces().then((reply) => {
      if (reply.ok) {
        setPlaces(reply.value);
        setFolder((current) => current ?? reply.value[0]?.path);
      }
    }, report);
  }, [report]);

  const scope = useMemo<FolderScope | undefined>(
    () => (folder === undefined ? undefined : { folder, show: choose === 'folder' ? 'folders' : 'everything', hidden }),
    [folder, choose, hidden],
  );
  const { listing, reach, refresh } = useFolderListing(scope, report);
  const open = listing.kind === 'open' ? listing : undefined;
  const entries = open?.entries ?? [];

  const go = useCallback((next: string): void => {
    setFolder(next);
    setChosen(new Set());
    setAt(0);
    setTyping(undefined);
    setNaming(undefined);
  }, []);
  // A folder left on a disk that is not there any more: the places are still offered, and home is where to begin again.
  const home = places[0]?.path;
  const startedAt = useRef(folder);
  useEffect(() => {
    if (listing.kind === 'failed' && listing.folder === startedAt.current && home !== undefined && listing.folder !== home) {
      startedAt.current = undefined;
      go(home);
    }
  }, [listing, home, go]);

  const selectable = (entry: FolderEntry): boolean =>
    choose === 'folder' ? entry.kind === 'folder' : entry.kind === 'file' && fileMatches(entry.name, filters);
  /** Whether a row does anything: a folder opens even where only files are chosen. */
  const usable = (entry: FolderEntry | undefined): boolean => entry !== undefined && (entry.kind === 'folder' || selectable(entry));
  const select = (index: number, how: 'only' | 'toggle' | 'through'): void => {
    const entry = entries[index];
    if (entry === undefined) {
      return;
    }
    if (how === 'through' && choose === 'files') {
      const [from, to] = at < index ? [at, index] : [index, at];
      setChosen(
        new Set(
          entries
            .slice(from, to + 1)
            .filter(selectable)
            .map((each) => each.path),
        ),
      );
      return;
    }
    setAt(index);
    if (!selectable(entry)) {
      setChosen(new Set());
    } else if (how === 'toggle' && choose === 'files') {
      const next = new Set(chosen);
      if (!next.delete(entry.path)) {
        next.add(entry.path);
      }
      setChosen(next);
    } else {
      setChosen(new Set([entry.path]));
    }
  };

  // What the button takes: what is chosen, or for a folder the one that is open.
  const taken = chosen.size > 0 ? [...chosen] : choose === 'folder' && open !== undefined ? [open.folder] : [];
  const accept = (paths: readonly string[]): void => {
    if (open !== undefined) {
      remember(LAST_FOLDER_KEY, choose === 'folder' ? (open.parent !== undefined && paths[0] === open.folder ? open.parent : open.folder) : open.folder);
    }
    answer({ kind: 'paths', paths });
  };
  const activate = (index: number, finish: (after: () => void) => void): void => {
    const entry = entries[index];
    if (entry?.kind === 'folder') {
      go(entry.path);
    } else if (entry !== undefined && selectable(entry)) {
      finish(() => accept(chosen.has(entry.path) && chosen.size > 1 ? [...chosen] : [entry.path]));
    }
  };

  const windowed = useWindowedList({
    count: open?.entryCount ?? 0,
    rowSizePx: ROW_PX,
    rowKey: rowKeyOf,
    scroller: box,
    list: undefined,
    overscan: OVERSCAN_ROWS,
    wholeUpTo: 0,
    fallbackViewPx: LIST_PX,
    pinned: [at],
  });
  // The last row drawn for the view itself: the row the keyboard is on may be drawn from far away.
  const lastSeen = windowed.rows.reduce((last, row) => (row.heldOnly ? last : Math.max(last, row.index)), 0);
  useEffect(() => reach(Math.max(lastSeen, at)), [reach, lastSeen, at, open?.entries.length, open?.folder]);

  const typed = useRef({ text: '', at: 0 });
  const findTyped = (letter: string): void => {
    const now = performance.now();
    const text = now - typed.current.at > TYPE_AHEAD_MS ? letter : typed.current.text + letter;
    typed.current = { text, at: now };
    const wanted = text.toLocaleLowerCase();
    // The one the person is on stays while more letters still fit it; a new name is looked for after it, then from the top.
    const from = text.length === 1 ? at + 1 : at;
    const fits = (entry: FolderEntry): boolean => entry.name.toLocaleLowerCase().startsWith(wanted);
    const after = entries.findIndex((entry, index) => index >= from && fits(entry));
    const found = after >= 0 ? after : entries.findIndex(fits);
    if (found >= 0) {
      select(found, 'only');
      windowed.scrollToIndex(found, 'auto');
    }
  };
  const onListKey = (event: KeyboardEvent<HTMLDivElement>, finish: (after: () => void) => void): void => {
    const count = open?.entryCount ?? 0;
    const page = Math.max(1, Math.floor((box?.clientHeight ?? LIST_PX) / ROW_PX) - 1);
    const moves: Readonly<Record<string, number>> = {
      ArrowDown: at + 1,
      ArrowUp: at - 1,
      PageDown: at + page,
      PageUp: at - page,
      Home: 0,
      End: count - 1,
    };
    const target = moves[event.key];
    const modified = event.ctrlKey || event.metaKey || event.altKey;
    if (target !== undefined && count > 0 && !modified) {
      event.preventDefault();
      // Only among what has arrived: the rest is on its way (`reach`), and the next press goes on.
      const next = Math.min(Math.max(target, 0), Math.max(0, entries.length - 1));
      reach(Math.min(target, count - 1));
      select(chosen.size === 0 && event.key === 'ArrowDown' && at === 0 ? 0 : next, event.shiftKey ? 'through' : 'only');
      windowed.scrollToIndex(next, 'auto');
    } else if (event.key === 'Enter') {
      event.preventDefault();
      activate(at, finish);
    } else if (event.key === 'Backspace' && open?.parent !== undefined) {
      event.preventDefault();
      go(open.parent);
    } else if (event.key === ' ' && choose === 'files') {
      event.preventDefault();
      select(at, 'toggle');
    } else if ((event.key === '/' || event.key === '~') && !modified) {
      event.preventDefault();
      setTyping(event.key === '~' ? `${home ?? ''}/` : '/');
    } else if (event.key.length === 1 && !modified) {
      event.preventDefault();
      findTyped(event.key);
    }
  };

  const make = async (name: string): Promise<void> => {
    if (open === undefined) {
      return;
    }
    const made = await createFolder(open.folder, name);
    if (made.ok) {
      go(made.value);
    } else {
      reportErrorToast(translate(folderFailureKey(made.reason)));
    }
  };
  const upload = async (files: readonly File[], finish: (after: () => void) => void): Promise<void> => {
    if (files.length === 0) {
      return;
    }
    setSending(true);
    try {
      const paths = await droppedFilePaths(files);
      finish(() => answer({ kind: 'paths', paths }));
    } catch (error: unknown) {
      report(error);
    } finally {
      setSending(false);
    }
  };
  const kinds = filters.flatMap((filter) => filter.extensions).filter((extension) => extension !== '*');

  return (
    <Popup className="modal folder-browser" label={question.title} onClose={() => answer({ kind: 'dismissed' })}>
      {({ close, finish }) => (
        <>
          <div className="modal-header folder-browser-header">
            <span className="folder-browser-title">{question.title}</span>
            <SwitchRow
              label={translate('host.folder.showHidden')}
              checked={hidden === 'included'}
              onToggle={() => {
                const next = hidden === 'included' ? 'left-out' : 'included';
                remember(HIDDEN_KEY, next);
                setHidden(next);
              }}
            />
          </div>
          <div className="folder-browser-bar">
            <button
              type="button"
              className="folder-browser-up"
              aria-label={translate('host.folder.up')}
              data-tooltip={translate('host.folder.up')}
              disabled={open?.parent === undefined}
              onClick={() => open?.parent !== undefined && go(open.parent)}
            >
              <ChevronUpIcon size={14} />
            </button>
            {typing === undefined ? (
              <Steps folder={open?.folder ?? folder} go={go} onType={() => setTyping(open?.folder ?? '')} />
            ) : (
              <Input
                className="folder-browser-path"
                aria-label={translate('host.folder.path')}
                spellCheck={false}
                autoFocus
                value={typing}
                onChange={(event) => setTyping(event.target.value)}
                onBlur={() => setTyping(undefined)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    go(typing.trim());
                    box?.focus();
                  } else if (event.key === 'Escape') {
                    event.preventDefault();
                    event.stopPropagation();
                    setTyping(undefined);
                    box?.focus();
                  }
                }}
              />
            )}
            <Button variant="ghost" disabled={open === undefined} onClick={() => setNaming('')}>
              <FolderPlusIcon size={13} />
              {translate('host.folder.new')}
            </Button>
          </div>
          <div className="folder-browser-main">
            <nav className="folder-browser-places" aria-label={translate('host.folder.places')}>
              {places.map((place) => (
                <button
                  key={`${place.kind}:${place.path}`}
                  type="button"
                  className="folder-browser-place"
                  aria-current={place.path === open?.folder}
                  data-tooltip={place.path}
                  onClick={() => go(place.path)}
                >
                  <FolderIcon size={13} />
                  <span>{place.label ?? translate(PLACE_NAMES[place.kind])}</span>
                </button>
              ))}
            </nav>
            <div className="folder-browser-files">
              {naming !== undefined && (
                <Input
                  className="folder-browser-name"
                  aria-label={translate('host.folder.newName')}
                  placeholder={translate('host.folder.newName')}
                  autoFocus
                  value={naming}
                  onChange={(event) => setNaming(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && naming.trim() !== '') {
                      event.preventDefault();
                      void make(naming.trim()).catch(report);
                    } else if (event.key === 'Escape') {
                      event.preventDefault();
                      event.stopPropagation();
                      setNaming(undefined);
                      box?.focus();
                    }
                  }}
                />
              )}
              <div
                ref={attachBox}
                className="folder-browser-list"
                role="listbox"
                aria-label={open?.folder ?? question.title}
                aria-multiselectable={choose === 'files'}
                aria-busy={listing.kind === 'opening'}
                aria-activedescendant={entries[at] === undefined ? undefined : `folder-entry-${String(at)}`}
                tabIndex={0}
                onKeyDown={(event) => onListKey(event, finish)}
              >
                {listing.kind === 'failed' && (
                  <div className="folder-browser-note" role="status">
                    <span>{translate(folderFailureKey(listing.reason))}</span>
                    <Button onClick={refresh}>{translate('ui.retry')}</Button>
                  </div>
                )}
                {open?.entryCount === 0 && (
                  <div className="folder-browser-note" role="status">
                    {translate(choose === 'folder' ? 'host.folder.noFolders' : 'host.folder.empty')}
                  </div>
                )}
                <div className="folder-browser-rows" style={{ height: windowed.totalPx }}>
                  {windowed.rows.map((row) => (
                    <Row
                      key={row.key}
                      index={row.index}
                      topPx={row.startPx}
                      entry={entries[row.index]}
                      chosen={chosen.has(entries[row.index]?.path ?? '')}
                      current={row.index === at}
                      able={usable(entries[row.index])}
                      onPress={(event) => select(row.index, event.shiftKey ? 'through' : event.ctrlKey || event.metaKey ? 'toggle' : 'only')}
                      onOpen={() => activate(row.index, finish)}
                    />
                  ))}
                </div>
              </div>
            </div>
          </div>
          <div className="modal-footer folder-browser-footer">
            {choose !== 'folder' && fileSender() !== undefined && (
              <UploadButton
                choose={choose}
                extensions={kinds}
                busy={sending}
                onFiles={(files) => void upload(files, finish)}
                label={translate(sending ? 'host.folder.uploading' : 'host.folder.upload')}
              />
            )}
            <span className="folder-browser-chosen">
              {taken.length > 1 ? translate('host.folder.chosenCount', { count: taken.length }) : (taken[0] ?? translate('host.folder.nothing'))}
            </span>
            <Button onClick={close}>{translate('ui.cancel')}</Button>
            <Button variant="primary" disabled={taken.length === 0 || sending} onClick={() => finish(() => accept(taken))}>
              {question.buttonLabel ?? translate(choose === 'folder' ? 'host.folder.choose' : 'ui.open')}
            </Button>
          </div>
        </>
      )}
    </Popup>
  );
}

function rowKeyOf(index: number): number {
  return index;
}

// The folders from the top of the disk down to the open one, each a step back to it.
function Steps(props: { readonly folder: string | undefined; readonly go: (folder: string) => void; readonly onType: () => void }) {
  const translate = useTranslate();
  const [row, attachRow] = useElement<HTMLDivElement>();
  // The end of a long path is the part that tells folders apart.
  useEffect(() => {
    if (row !== undefined) {
      row.scrollLeft = row.scrollWidth;
    }
  }, [row, props.folder]);
  return (
    <div className="folder-browser-steps" role="group" aria-label={translate('host.folder.path')} ref={attachRow} onDoubleClick={props.onType}>
      {pathSteps(props.folder ?? '/').map((step, index) => (
        <span key={step.path} className="folder-browser-step">
          {index > 0 && <ChevronRightIcon size={10} />}
          <button type="button" onClick={() => props.go(step.path)}>
            {step.name}
          </button>
        </span>
      ))}
    </div>
  );
}

function Row(props: {
  readonly index: number;
  readonly topPx: number;
  /** Undefined while the page it is on has not arrived. */
  readonly entry: FolderEntry | undefined;
  readonly chosen: boolean;
  readonly current: boolean;
  readonly able: boolean;
  readonly onPress: (event: MouseEvent) => void;
  readonly onOpen: () => void;
}) {
  const { formatBytes, formatDate } = useFormat();
  const { entry } = props;
  return (
    <div
      id={`folder-entry-${String(props.index)}`}
      className="folder-browser-row"
      role="option"
      aria-selected={props.chosen}
      aria-disabled={!props.able}
      data-current={props.current ? '' : undefined}
      data-index={props.index}
      style={{ transform: `translateY(${String(props.topPx)}px)` }}
      onClick={props.onPress}
      onDoubleClick={props.onOpen}
    >
      {entry === undefined ? undefined : (
        <>
          {entry.kind === 'folder' ? <FolderIcon size={14} /> : <FileTypeIcon name={entry.name} size={14} />}
          <span className="folder-browser-row-name">{entry.name}</span>
          <span className="folder-browser-row-size">{entry.kind === 'file' && entry.details !== undefined ? formatBytes(entry.details.sizeBytes) : ''}</span>
          <span className="folder-browser-row-date">{entry.details === undefined ? '' : formatDate(entry.details.modifiedMs, { dateStyle: 'medium' })}</span>
        </>
      )}
    </div>
  );
}

function UploadButton(props: {
  readonly choose: PickQuestion['choose'];
  readonly extensions: readonly string[];
  readonly busy: boolean;
  readonly label: string;
  readonly onFiles: (files: readonly File[]) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={input}
        type="file"
        hidden
        multiple={props.choose === 'files'}
        accept={props.extensions.map((extension) => `.${extension}`).join(',')}
        onChange={(event) => props.onFiles([...(event.target.files ?? [])])}
      />
      <Button variant="ghost" className="folder-browser-upload" disabled={props.busy} onClick={() => input.current?.click()}>
        <UploadIcon size={13} />
        {props.label}
      </Button>
    </>
  );
}
