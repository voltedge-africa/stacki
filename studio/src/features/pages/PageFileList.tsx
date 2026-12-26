import { PageRenameButton } from '../../../vendor/webstudio/src/features/pages/PageRenameButton';
import { PageSettingsButton } from '../../../vendor/webstudio/src/features/pages/PageSettingsButton';
import { PageOrderGap } from '../../../vendor/webstudio/src/features/pages/PageOrderGap';
import { PageSearchPath } from '../../../vendor/webstudio/src/features/pages/PageSearchPath';
import { PageNameLine } from '../../../vendor/webstudio/src/features/pages/rendering/ServerPageMark';
import { Fragment, useCallback, useMemo, useState, type ReactNode } from 'react';
import { useElement, useWindowedList } from '../../../vendor/webstudio/src/ui/useWindowedList';
import { useTranslate } from '../../../vendor/webstudio/src/lib/i18n/useTranslate';
import { buildPageTree, type PageTreeNode } from '../../../vendor/webstudio/src/features/pages/pageTree';
import { pageDisplayLabel, pageFolderDisplayName, stripPageExtension } from '../../../vendor/webstudio/src/lib/pageName';
import { orderedPageTree } from '../../../vendor/webstudio/src/features/pages/pageTreeOrder';
import { type PageOrderDrag } from '../../../vendor/webstudio/src/features/pages/usePageOrderDrag';
import type { PageOrder } from '../../../vendor/webstudio/shared/properties/pageOrder';
import type { ScanPage } from '../../../vendor/webstudio/shared/properties/projectScan';
import { comparePageNames, isCollectionRoute } from '../../../vendor/webstudio/src/features/pages/pageOrder';
import { FileIcon, CollectionIcon, FolderIcon, FolderOpenIcon } from '../../../vendor/webstudio/src/ui/Icons';
import type { Peer } from '../collaboration/presence';
import { routeFor } from '../project/projectClient';
import { PagePresence } from './PagePresence';

// A list of no more rows than this is drawn whole, as it always was: find in the page reaches every page.
const WHOLE_UP_TO_ROWS = 200;
const OVERSCAN_ROWS = 10;
const FALLBACK_VIEW_PX = 800;
// A row's height until it is measured: a page or folder has its address on a second line, a collection's file does not.
const PAGE_ROW_PX = 44;
const FILE_ROW_PX = 30;

interface Props {
  readonly rename?: (kind: 'page' | 'folder', from: string) => void;
  readonly folders?: readonly string[] | undefined;
  readonly items: readonly string[];
  readonly pageMetadata?: readonly ScanPage[] | undefined;
  readonly query: string;
  readonly file: string;
  readonly peers: readonly Peer[];
  readonly open: (file: string) => void;
  readonly collection: boolean;
  readonly order: PageOrder;
  readonly reorder: PageOrderDrag;
}
export function PageFileList(props: Props) {
  const translate = useTranslate();
  const pages = useMemo(() => {
    const metadata = new Map(props.pageMetadata?.map((page) => [page.path, page]));
    return props.items.map((path) => ({
      ...metadata.get(path),
      path,
      name: path.replace(/^src\/(pages|content|data)\//, ''),
      route: routeFor(path),
    }));
  }, [props.items, props.pageMetadata]);
  const tree = useMemo(() => buildPageTree(pages, props.folders ?? []), [pages, props.folders]);
  const query = props.query.trim().toLowerCase();
  const results = pages
    .filter((page) => [page.name, pageDisplayLabel(page, translate)].some((name) => name.toLowerCase().includes(query)))
    .sort((a, b) => comparePageNames(a.name, b.name));
  // Which folders are closed, by their key. A search draws no tree, so the tree comes back open after one, and closing
  // a folder forgets what was closed inside it: it opens with everything in it open.
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  if (query && collapsed.size > 0) {
    setCollapsed(new Set());
  }
  const toggle = (key: string): void => {
    const next = new Set([...collapsed].filter((each) => !each.startsWith(key)));
    if (!collapsed.has(key)) {
      next.add(key);
    }
    setCollapsed(next);
  };
  const lines: PageLines = query
    ? { rows: results.map((page) => ({ kind: 'page', key: page.path, page, depth: 0, siblings: [], before: undefined, after: [] })), alone: [] }
    : treeLines(tree, { order: props.order, collapsed, gaps: !props.collection });
  const rows = lines.rows;
  const [scroller, scrollerRef] = useElement<HTMLDivElement>();
  const [start, startRef] = useElement<HTMLDivElement>();
  // The rows kept wherever the list is scrolled: the one with the focus, the one being dragged and the open page's.
  const [focused, setFocused] = useState<string | undefined>(undefined);
  const [dragged, setDragged] = useState<string | undefined>(undefined);
  const rowKey = useCallback((index: number) => rows[index]?.key ?? index, [rows]);
  const rowSizePx = useCallback(() => (props.collection ? FILE_ROW_PX : PAGE_ROW_PX), [props.collection]);
  const at = (match: (line: PageLine) => boolean): number | undefined => {
    const index = rows.findIndex(match);
    return index < 0 ? undefined : index;
  };
  const windowing = rows.length > WHOLE_UP_TO_ROWS;
  const windowed = useWindowedList({
    count: rows.length,
    rowSizePx,
    rowKey,
    scroller,
    list: windowing ? start : undefined,
    overscan: OVERSCAN_ROWS,
    wholeUpTo: WHOLE_UP_TO_ROWS,
    fallbackViewPx: FALLBACK_VIEW_PX,
    pinned: [at((line) => line.key === focused), at((line) => line.key === dragged), at((line) => line.kind === 'page' && line.page.path === props.file)],
  });
  return (
    <div ref={scrollerRef} className="panel-body studio-page-list">
      {windowing && <div ref={startRef} aria-hidden="true" style={{ height: windowed.rows[0]?.gapBeforePx ?? 0 }} />}
      {windowed.rows.map((drawn, place) => {
        const line = rows[drawn.index];
        if (line === undefined) {
          return undefined;
        }
        const slot: RowSlot = {
          ...(windowing ? { 'data-index': drawn.index, ref: windowed.measureRow } : {}),
          onFocus: () => setFocused(line.key),
          onDragged: setDragged,
        };
        return (
          <Fragment key={line.key}>
            {place > 0 && drawn.gapBeforePx > 0 && <div aria-hidden="true" style={{ height: drawn.gapBeforePx }} />}
            {line.before !== undefined && <Gap gap={line.before} reorder={props.reorder} />}
            {line.kind === 'page' ? (
              <FileRow page={line.page} depth={line.depth} props={props} siblings={line.siblings} slot={slot} />
            ) : (
              <FolderRow line={line} collapsed={collapsed.has(line.key)} toggle={toggle} props={props} slot={slot} />
            )}
            {line.after.map((gap) => (
              <Gap key={gap.parent} gap={gap} reorder={props.reorder} />
            ))}
          </Fragment>
        );
      })}
      {windowed.afterPx > 0 && <div aria-hidden="true" style={{ height: windowed.afterPx }} />}
      {lines.alone.map((gap) => (
        <Gap key={gap.parent} gap={gap} reorder={props.reorder} />
      ))}
      {query && !results.length && <div className="props-empty">{translate(props.collection ? 'pages.studio.noMatchItems' : 'pages.studio.noMatchPages')}</div>}
    </div>
  );
}

// A place a dragged page or folder can be dropped, between two siblings or after the last.
interface PageGap {
  readonly parent: string;
  readonly depth: number;
  readonly siblings: readonly string[];
  readonly index: number;
}

// One row of the list with the drop places drawn around it, so a long tree is one flat list to window.
type PageLine = { readonly key: string; readonly depth: number; readonly before: PageGap | undefined; readonly after: PageGap[] } & (
  | { readonly kind: 'page'; readonly page: ScanPage; readonly siblings: readonly string[] }
  | { readonly kind: 'folder'; readonly name: string; readonly relative: string }
);

interface PageLines {
  readonly rows: readonly PageLine[];
  /** Drop places with no row to be drawn beside: an empty tree's. */
  readonly alone: readonly PageGap[];
}

interface Branch {
  readonly relative: string;
  readonly depth: number;
  readonly entries: ReturnType<typeof orderedPageTree>;
  readonly siblings: readonly string[];
  next: number;
}

// The tree in drawn order. An explicit stack rather than recursion: a deep folder tree cannot exhaust the call stack,
// and each step draws one entry or closes one branch, so the walk ends with the tree.
function treeLines(tree: PageTreeNode, options: { readonly order: PageOrder; readonly collapsed: ReadonlySet<string>; readonly gaps: boolean }): PageLines {
  const rows: PageLine[] = [];
  const alone: PageGap[] = [];
  const branch = (node: PageTreeNode, relative: string, depth: number): Branch => {
    const entries = orderedPageTree(node, relative, options.order);
    return { relative, depth, entries, siblings: entries.map((entry) => entry.key), next: 0 };
  };
  const stack: Branch[] = [branch(tree, '', 0)];
  for (let open = stack.at(-1); open !== undefined; open = stack.at(-1)) {
    const { relative: parent, depth, siblings } = open;
    const gap = options.gaps ? { parent, depth, siblings, index: open.next } : undefined;
    const entry = open.entries[open.next];
    if (entry === undefined) {
      stack.pop();
      if (gap !== undefined) {
        (rows.at(-1)?.after ?? alone).push(gap);
      }
      continue;
    }
    open.next += 1;
    if (entry.kind === 'page') {
      rows.push({ kind: 'page', key: entry.page.path, page: entry.page, depth, siblings, before: gap, after: [] });
    } else {
      rows.push({ kind: 'folder', key: entry.key, name: entry.name, relative: entry.key.slice(0, -1), depth, before: gap, after: [] });
      if (!options.collapsed.has(entry.key)) {
        stack.push(branch(entry.node, entry.key.slice(0, -1), depth + 1));
      }
    }
  }
  return { rows, alone };
}

function Gap({ gap, reorder }: { readonly gap: PageGap; readonly reorder: PageOrderDrag }) {
  return <PageOrderGap reorder={reorder} parent={gap.parent} depth={gap.depth} siblings={gap.siblings} index={gap.index} />;
}

// What a row is handed to take part in the window.
interface RowSlot {
  readonly 'data-index'?: number;
  readonly ref?: (element: HTMLElement | null) => void;
  readonly onFocus: () => void;
  readonly onDragged: (key: string | undefined) => void;
}

function FolderRow({
  line,
  collapsed,
  toggle,
  props,
  slot,
}: {
  readonly line: PageLine & { readonly kind: 'folder' };
  readonly collapsed: boolean;
  readonly toggle: (key: string) => void;
  readonly props: Props;
  readonly slot: RowSlot;
}): ReactNode {
  const { key, name, relative, depth } = line;
  const { onDragged, ...windowRow } = slot;
  return (
    <div
      {...windowRow}
      role="button"
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.target === event.currentTarget && event.key === 'Enter') {
          toggle(key);
        }
      }}
      className="list-item folder"
      aria-expanded={!collapsed}
      data-order-key={key}
      style={{ paddingInlineStart: 8 + depth * 14 }}
      onClick={() => toggle(key)}
      draggable={props.reorder.enabled}
      onDragStart={(event) => {
        onDragged(key);
        props.reorder.start(event, key);
      }}
      onDragEnd={() => {
        onDragged(undefined);
        props.reorder.finish();
      }}
    >
      <span className="icon">{collapsed ? <FolderIcon size={13} /> : <FolderOpenIcon size={13} />}</span>
      <span className="page-list-copy">
        <span className="label">{pageFolderDisplayName(name)}</span>
        <span className="sub">/{relative}</span>
      </span>
      {!props.collection && props.rename && <PageRenameButton kind="folder" rename={() => props.rename?.('folder', relative)} />}
    </div>
  );
}

function FileRow({
  page,
  depth,
  props,
  siblings,
  slot,
}: {
  readonly page: ScanPage;
  readonly depth: number;
  readonly props: Props;
  readonly siblings: readonly string[];
  readonly slot: RowSlot;
}) {
  const translate = useTranslate();
  const collection = props.collection || isCollectionRoute(page.path);
  const reorder = props.reorder;
  const { onDragged, ...windowRow } = slot;
  return (
    <div
      {...windowRow}
      role="button"
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.target === event.currentTarget && event.key === 'Enter') {
          props.open(page.path);
        }
      }}
      data-file={page.path}
      data-order-key={page.name}
      aria-label={page.name}
      aria-current={props.file === page.path ? 'page' : undefined}
      className={`list-item file-row ${collection ? 'collection' : ''} ${props.file === page.path ? 'active' : ''}`}
      style={{ paddingInlineStart: 8 + depth * 14 }}
      data-tooltip={props.collection ? page.path : page.route}
      onClick={() => props.open(page.path)}
      draggable={reorder.enabled && siblings.length > 0}
      onDragStart={(event) => {
        onDragged(page.path);
        reorder.start(event, page.name);
      }}
      onDragEnd={() => {
        onDragged(undefined);
        reorder.finish();
      }}
    >
      <span className="icon">{collection ? <CollectionIcon size={13} /> : <FileIcon size={13} />}</span>
      <span className="page-list-copy">
        {/* A collection's file list shows files, not pages, so it carries no rendering mark. */}
        <PageNameLine page={props.collection ? {} : page} labelClassName="file-row-name">
          {props.collection ? stripPageExtension(page.name.split('/').at(-1) ?? page.name) : pageDisplayLabel(page, translate)}
        </PageNameLine>
        {!props.collection && <PageSearchPath path={page.route} query={props.query} />}
      </span>
      {!props.collection && <PagePresence peers={props.peers} page={page.path} />}
      {!props.collection && props.rename && <PageSettingsButton open={() => props.rename?.('page', page.name)} />}
    </div>
  );
}
