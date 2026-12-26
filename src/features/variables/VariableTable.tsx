import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Input } from '../../ui/Input';
import { useElement, useWindowedList } from '../../ui/useWindowedList';
import type { VariableBlock, VariableCell, VariableGroup, VariableRow } from '../../ipc/variablesBridge';
import type { WireColumn } from '../../../shared/ipc/ipcResults';
import type { VariableCellProps } from './VariableCell';
import type { VariableSlot, VariableRename, SlotOffset } from './variableRows';
import { assert } from '../../../shared/core/assert';
import { LIMITS } from '../../../shared/core/limits';
import { buildSheetSlots, stemOf, sectionPrefix, rowRenames } from './variableRows';
import type { ScrollLanes } from './variableScroll';
import { useVariableSheetScroll, VariableScrollBar } from './VariableSheetScroll';
import Cell from './VariableCell';
import useListReorder from '../../ui/useListReorder';
import MoreMenu from '../../ui/MoreMenu';
import VariableTypeIcon from './VariableTypeIcon';
import VariableNameCell, { VariableVisibilityButton, type VariableVisibilityControl } from './VariableNameCell';
import { useTranslate } from '../../lib/i18n/useTranslate';
import { PencilIcon, CopyIcon, TrashIcon, DragIcon, PlusIcon } from '../../ui/Icons';
import { CodeInline } from '../../ui/CodeBlock';
import { labelParts, labelPlainText } from '../../../shared/page/commentLabel';
import { reportFailureToast } from '../../ui/errorNotices';

type EditName = (name: string) => boolean | void | Promise<boolean | void>;
type AddVariable = (block: VariableBlock, columns: readonly WireColumn[], word: string) => void | Promise<void>;
export interface SheetActions {
  readonly onSave: VariableCellProps['onSave'];
  readonly onMove?: (slots: readonly VariableSlot[], from: number, to: number) => void | Promise<void>;
  readonly onAdd?: AddVariable | undefined;
  readonly onRename?: ((renames: readonly VariableRename[]) => boolean | void | Promise<boolean | void>) | undefined;
  readonly onRetitle?: ((block: VariableBlock, title: string) => boolean | Promise<boolean>) | undefined;
  readonly onDuplicateSection?: ((block: VariableBlock) => void | Promise<void>) | undefined;
  readonly onDeleteSection?: ((block: VariableBlock) => void | Promise<void>) | undefined;
  readonly fluidOf?: VariableCellProps['fluidOf'];
  readonly onDraft?: VariableCellProps['onDraft'];
  /** Which variables are hidden from suggestions, and the settings menu that changes it; absent, rows have no settings. */
  readonly visibility?: VariableVisibilityControl | undefined;
}
export interface SheetProps extends SheetActions {
  readonly blocks: readonly VariableBlock[];
  readonly group: VariableGroup;
}
interface SectionMenuProps {
  readonly onRename: () => void;
  readonly onDuplicate: () => void;
  readonly onDelete: () => void;
}
interface EditableNameProps {
  readonly value: string;
  readonly onRename?: EditName | undefined;
  readonly className?: string;
  readonly title?: string;
  readonly openSignal?: number;
  readonly children?: React.ReactNode;
}
type Reorder = ReturnType<typeof useListReorder>;
interface NewVariableProps {
  readonly block: VariableBlock;
  readonly columns: readonly WireColumn[];
  readonly onAdd?: AddVariable | undefined;
  readonly template: string;
  readonly slotProps?: ReturnType<Reorder['slotProps']>;
  readonly dropping: boolean;
}
interface TableProps extends SheetActions {
  readonly block: VariableBlock;
  readonly group: VariableGroup;
  readonly sectionDrag: {
    readonly props: React.HTMLAttributes<HTMLElement>;
    readonly className: string;
  };
  readonly scrollLanes: ScrollLanes;
  readonly rowsDrag: Reorder;
  /** The slots drawn (buildSheetSlots): this table's rows among them are drawn, the others stand as space. */
  readonly drawn: ReadonlySet<number>;
  /** Told the name of a row the person presses or focuses: it may hold something typed, so it stays drawn. */
  readonly onTouch: (name: string) => void;
  readonly slotOffset?: number;
  readonly showHead?: boolean;
}
const SAVE_ON = ['Enter', 'Tab'];
// What the sheet's lines measure (styles.css): a row, a group's title, a matrix's column heads and a group's "New
// variable" line with the space under the group. Only which rows to draw is worked out from these; the sheet is laid
// out by the stylesheet, and every group keeps its heading and last line.
const SHEET_ROW_PX = 30;
const SHEET_TITLE_PX = 30;
const SHEET_COLUMN_HEAD_PX = 34;
const SHEET_END_PX = 52;
// A sheet of no more lines than this draws whole.
const SHEET_WHOLE_UP_TO_LINES = 150;
const SHEET_OVERSCAN_LINES = 12;
const SHEET_FALLBACK_VIEW_PX = 800;

// The sheet's handlers report a refused edit themselves (a toast, then a
// reload); what reaches here is an edit that could not be attempted at all.
function reportEditFailure(error: unknown): void {
  console.error('[webstudio] variable edit failed:', error);
  reportFailureToast(error);
}
const LABEL_TRACKS = 'calc(var(--vars-inset) + 18px) var(--vars-name-col)';
// --vars-col-fit is the widest heading on the page, set by the sheet: every
// value column grows to it together, so tables with the same count still line up.
const valueTracks = (count: number) =>
  `repeat(${count}, minmax(max(var(--vars-col-min), var(--vars-col-fit, 0px)), max(var(--vars-col), var(--vars-col-fit, 0px))))`;
function sheetOffset(offsets: readonly SlotOffset[], index: number): SlotOffset {
  const offset = offsets[index];
  assert(offset !== undefined, 'Variable table: missing block offset');
  assert(offset.rows >= offset.head, 'Variable table: rows precede their heading');
  return offset;
}

function SectionMenu({ onRename, onDuplicate, onDelete }: SectionMenuProps) {
  const translate = useTranslate();
  return (
    <MoreMenu
      className="vars-section-menu"
      title={translate('variables.group.options')}
      items={[
        { label: translate('variables.menu.rename'), icon: <PencilIcon size={13} />, onSelect: onRename },
        { label: translate('variables.menu.duplicate'), icon: <CopyIcon size={13} />, onSelect: onDuplicate },
        { label: translate('variables.menu.delete'), icon: <TrashIcon size={13} />, danger: true, onSelect: onDelete },
      ]}
    />
  );
}

function useEditableName(props: EditableNameProps) {
  const { value, onRename, openSignal } = props;

  const [editing, setEditing] = useState(false);
  // The menu's Rename opens the same field the label does: it bumps a counter,
  // and the field takes that as "open now" rather than owning a second way in.
  const seen = useRef(openSignal);
  useEffect(() => {
    if (openSignal === seen.current) {
      return;
    }
    seen.current = openSignal;
    setText(value);
    setEditing(true);
  }, [openSignal, value]);
  const [text, setText] = useState(value);
  const inputRef = useRef<HTMLInputElement>(null);
  const done = useRef(false);

  useEffect(() => {
    if (!editing) {
      return undefined;
    }
    done.current = false;
    const input = inputRef.current;
    input?.focus();
    input?.select();
    return undefined;
  }, [editing]);

  const rename = async () => {
    if (done.current) {
      return;
    }
    done.current = true;
    const next = text.trim();
    setEditing(false);
    if (!next || next === value) {
      setText(value);
      return;
    }
    // Put the old name back if the rename is refused — the sheet reloads from
    // the file either way, but the field would otherwise sit there showing a
    // name the project does not have.
    const ok = await onRename?.(next);
    if (!ok) {
      setText(value);
    }
  };
  const commit = (): void => {
    void rename().catch(reportEditFailure);
  };
  const cancel = () => {
    done.current = true;
    setEditing(false);
    setText(value);
  };

  return { ...props, editing, setEditing, text, setText, inputRef, commit, cancel };
}
function EditableName(props: EditableNameProps) {
  const state = useEditableName(props);
  return <EditableNameView state={state} />;
}
function EditableNameView({ state }: { readonly state: ReturnType<typeof useEditableName> }) {
  const translate = useTranslate();
  const { value, className, title, children } = state;
  const { editing, setEditing, text, setText, inputRef, commit, cancel } = state;
  if (!editing) {
    return (
      <button
        type="button"
        className={`vars-rename ${className || ''}`}
        // The name fills the row, so it is also where a drag starts. Press and
        // move to drag the row; press and release to rename it.
        data-drag-through=""
        data-tooltip={title ? translate('variables.name.dragOrRename', { name: title }) : translate('variables.name.clickToRename')}
        onClick={() => {
          setText(value);
          setEditing(true);
        }}
      >
        {children ?? value}
      </button>
    );
  }
  return (
    <Input
      ref={inputRef}
      className={`vars-rename-input ${className || ''}`}
      value={text}
      spellCheck={false}
      onChange={(event) => setText(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (SAVE_ON.includes(event.key)) {
          event.preventDefault();
          commit();
        }
        if (event.key === 'Escape') {
          event.preventDefault();
          cancel();
        }
      }}
    />
  );
}

function useSheet(props: SheetProps) {
  const { blocks, group, onMove: moveSlots } = props;

  // Dragging a variable is one gesture across the whole sheet rather than one
  // per group. A group is a run of lines between two comments in the same rule,
  // so moving a variable INTO a group is the same file edit as moving it within
  // one — but a drag confined to its own table could only ever land in the table
  // it started in, and a drop anywhere else fell through to "the end".
  //
  // Each group contributes its rows plus one slot at its end (the "New variable"
  // line), so a group with no rows of its own is still somewhere you can drop.
  // A heading is in the list too, and drags on its own: moving a comment up
  // past three variables is how those three come to be under it. So the slots
  // are, per group: its heading, its rows, and one at its end.
  const { slots, offsets: slotOffsets } = useMemo(() => buildSheetSlots(blocks), [blocks]);
  const rowsDrag = useListReorder({
    count: slots.length,
    onMove: (from, to) => {
      void Promise.resolve(moveSlots?.(slots, from, to)).catch(reportEditFailure);
    },
  });
  // Owned here rather than by any one table, for the same reason the section
  // drag is: what it coordinates is the tables against each other.
  const scroll = useVariableSheetScroll(blocks, group.columns.length);
  const scrollSync = scroll.sync;
  const scrollLanes = scroll.lanes;
  const sheetWindow = useSheetWindow(scroll.bodyRef, slots, rowsDrag.dragIndex);

  // The column headings name the selector's modes, not any one group's rows, so
  // they are the sheet's rather than the first table's. Written here, they stay
  // in view over every group under them instead of leaving with the group that
  // happened to be carrying them.
  const headRef = useRef<HTMLDivElement>(null);
  const headStripRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => scrollSync.register(headStripRef.current ?? undefined), [scrollSync]);
  // The group titles come to rest under this, so its height has to be known
  // rather than guessed — a row's height is set in CSS and read here.
  useLayoutEffect(() => {
    const head = headRef.current;
    if (!head || typeof ResizeObserver !== 'function') {
      return undefined;
    }
    // Set on the scroller, not on the head itself: the group titles that read
    // it are siblings, and a custom property travels down rather than across.
    const host = head.parentElement;
    if (!host) {
      return undefined;
    }
    const apply = () => host.style.setProperty('--vars-head-h', `${head.offsetHeight}px`);
    apply();
    const observer = new ResizeObserver(apply);
    observer.observe(head);
    return () => observer.disconnect();
  }, []);

  const single = group.columns.length === 1;

  return {
    ...props,
    slots,
    slotOffsets,
    rowsDrag,
    sheetWindow,
    scroll,
    scrollSync,
    scrollLanes,
    headRef,
    headStripRef,
    single,
  };
}
export default function Sheet(props: SheetProps) {
  const state = useSheet(props);
  return <SheetView state={state} />;
}
function SheetView({ state }: { readonly state: ReturnType<typeof useSheet> }) {
  const translate = useTranslate();
  const { blocks, group, onSave, onAdd, onRename, onRetitle, onDuplicateSection, onDeleteSection, fluidOf, onDraft, visibility } = state;
  const { slotOffsets, rowsDrag, scrollLanes, sheetWindow } = state;
  return (
    <div className="vars-sheet">
      <div className="cms-detail-body vars-body" ref={state.scroll.bodyRef}>
        <SheetHeader state={state} />
        {/* Where the groups start under the column headings. */}
        <div ref={sheetWindow.startRef} aria-hidden="true" />
        {blocks.map((block, index) => (
          <Table
            key={index}
            block={block}
            group={group}
            onSave={onSave}
            sectionDrag={{
              props: block.title !== undefined ? rowsDrag.rowProps(sheetOffset(slotOffsets, index).head) : {},
              className: block.title !== undefined ? rowsDrag.rowClass(sheetOffset(slotOffsets, index).head) : '',
            }}
            onAdd={onAdd}
            onRename={onRename}
            onRetitle={onRetitle}
            onDuplicateSection={onDuplicateSection}
            onDeleteSection={onDeleteSection}
            rowsDrag={rowsDrag}
            drawn={sheetWindow.drawn}
            onTouch={sheetWindow.touch}
            slotOffset={sheetOffset(slotOffsets, index).rows}
            fluidOf={fluidOf}
            onDraft={onDraft}
            visibility={visibility}
            scrollLanes={scrollLanes}
            // The group's headings are the sheet's now; only a matrix, whose
            // columns are its own, still writes its own.
            showHead={block.kind === 'matrix'}
          />
        ))}
        {!blocks.length && <div className="props-empty">{translate('variables.noMatches')}</div>}
      </div>
      <VariableScrollBar scroll={state.scroll} />
    </div>
  );
}

// Which of the sheet's lines are drawn. A row that was pressed or focused stays drawn until the sheet closes, however
// far it is scrolled away: its field, its open editor or its rename box may hold what is not yet written, and unmounting
// it would lose that. A dragged row stays too.
function useSheetWindow(bodyRef: React.RefObject<HTMLDivElement>, slots: readonly VariableSlot[], dragIndex: number | undefined) {
  const [body, attachBody] = useElement<HTMLDivElement>();
  useLayoutEffect(() => attachBody(bodyRef.current), [attachBody, bodyRef]);
  const [start, startRef] = useElement<HTMLDivElement>();
  const [touched, setTouched] = useState<ReadonlySet<string>>(() => new Set());
  const touch = useCallback((name: string) => setTouched((current) => (current.has(name) ? current : new Set(current).add(name))), []);
  const slotSizePx = useCallback((index: number) => slotHeightPx(slots, index), [slots]);
  const pinned = useMemo(
    () => slots.flatMap((slot, index) => (slot.kind === 'row' && touched.has(slot.row.name || slot.row.label) ? [index] : [])),
    [slots, touched],
  );
  const windowed = useWindowedList({
    count: slots.length,
    rowSizePx: slotSizePx,
    rowKey: slotKey,
    scroller: body,
    list: start,
    overscan: SHEET_OVERSCAN_LINES,
    wholeUpTo: SHEET_WHOLE_UP_TO_LINES,
    fallbackViewPx: SHEET_FALLBACK_VIEW_PX,
    pinned: [...pinned, dragIndex],
  });
  const drawn = new Set(windowed.rows.map((row) => row.index));
  return { drawn, touch, startRef };
}

// Every line's height is known, so a slot is known by its place.
function slotKey(index: number): number {
  return index;
}

// A slot's height: a matrix's column heads are counted with its first slot.
function slotHeightPx(slots: readonly VariableSlot[], index: number): number {
  const slot = slots[index];
  assert(slot !== undefined, 'Variable table: a slot to size');
  const first = slots[index - 1]?.bi !== slot.bi;
  const columnHeadPx = first && slot.block.kind === 'matrix' ? SHEET_COLUMN_HEAD_PX : 0;
  const { kind } = slot;
  switch (kind) {
    case 'heading':
      return SHEET_TITLE_PX + columnHeadPx;
    case 'row':
      return SHEET_ROW_PX + columnHeadPx;
    case 'end':
      return SHEET_END_PX + columnHeadPx;
    default: {
      const exhaustive: never = kind;
      return exhaustive;
    }
  }
}

// A table's rows: those drawn, and for each run of the others one space as tall as they are.
function rowsAndSpaces(
  block: VariableBlock,
  { drawn, slotOffset }: { readonly drawn: ReadonlySet<number>; readonly slotOffset: number },
  render: { readonly row: (row: VariableRow, index: number) => React.ReactNode; readonly space: (key: string, heightPx: number) => React.ReactNode },
): React.ReactNode[] {
  const lines: React.ReactNode[] = [];
  let left = 0;
  const space = (before: number): void => {
    if (left > 0) {
      lines.push(render.space(`space:${before}`, left * SHEET_ROW_PX));
      left = 0;
    }
  };
  block.rows.forEach((row, index) => {
    if (drawn.has(slotOffset + index)) {
      space(index);
      lines.push(render.row(row, index));
    } else {
      left += 1;
    }
  });
  space(block.rows.length);
  return lines;
}

function useNewVariable(props: NewVariableProps) {
  const { block, columns, onAdd } = props;

  const [typing, setTyping] = useState(false);
  const [word, setWord] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (typing) {
      inputRef.current?.focus();
    }
  }, [typing]);

  const add = async () => {
    const next = word.trim();
    setTyping(false);
    setWord('');
    if (next) {
      await onAdd?.(block, columns, next);
    }
  };
  const commit = (): void => {
    void add().catch(reportEditFailure);
  };

  return { ...props, typing, setTyping, word, setWord, inputRef, commit };
}
function NewVariable(props: NewVariableProps) {
  const state = useNewVariable(props);
  return <NewVariableView state={state} />;
}
function NewVariableView({ state }: { readonly state: ReturnType<typeof useNewVariable> }) {
  const translate = useTranslate();
  const { block, template, slotProps, dropping } = state;
  const { typing, setTyping, word, setWord, inputRef, commit } = state;
  if (!typing) {
    return (
      <div className={`vars-row vars-add ${dropping ? 'drop-before' : ''}`} style={{ gridTemplateColumns: template }} {...(slotProps || {})}>
        <span />
        <button className="vars-add-btn" onClick={() => setTyping(true)}>
          <PlusIcon size={11} /> {translate('variables.new')}
        </button>
      </div>
    );
  }

  return (
    <div className={`vars-row vars-add ${dropping ? 'drop-before' : ''}`} style={{ gridTemplateColumns: template }} {...(slotProps || {})}>
      <span />
      <span className="vars-add-field">
        <span className="vars-add-stem">{block.kind === 'matrix' ? '…-' : stemOf(block)}</span>
        <Input
          maxLength={LIMITS.attrCharsMax}
          ref={inputRef}
          value={word}
          placeholder="name"
          spellCheck={false}
          onChange={(event) => setWord(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              commit();
            }
            if (event.key === 'Escape') {
              event.preventDefault();
              setTyping(false);
              setWord('');
            }
          }}
        />
      </span>
    </div>
  );
}

function useVariableTable(props: TableProps) {
  const { block, group, scrollLanes, rowsDrag, slotOffset = 0 } = props;

  // A matrix carries its own columns (the family's prefixes); everything else
  // uses the group's (one per rule).
  const columns = block.kind === 'matrix' ? block.columns : group.columns;
  assert(columns !== undefined, 'Variable table: matrix columns are required');
  assert(columns.length <= LIMITS.scanEntriesMax, 'Variable table: column limit exceeded');
  const single = columns.length === 1;
  // Scrolls with the tables whose columns line up with its own — see
  // createScrollLanes.
  const scrollSync = scrollLanes.lane(columns.length);
  // Two stacks side by side: the labels, which never move, and a scroller
  // holding every value. One grid per row with the label cells stuck to the
  // left was the obvious shape and the wrong one — the values showed through
  // the gaps between the tracks the sticky cells covered, and a rubber-band
  // scroll past either end unsticks them, so the labels rode the bounce.
  // Outside the scroller there is nothing to come unstuck from.
  //
  // Labels stay fixed while value tracks can shrink to their readable minimum
  // before scrolling. The same template sizes headings and rows together, so
  // tables with the same column count stay aligned. The label side's first
  // track is the drag handle plus the sheet's own left inset, so the row reaches
  // the panel's edge and its rule runs edge to edge.
  const labelTemplate = LABEL_TRACKS;
  const valueTemplate = valueTracks(columns.length);
  // This table's slice of the sheet-wide drag (see Sheet).
  const reorder = {
    rowProps: (index: number) => rowsDrag.rowProps(slotOffset + index),
    rowClass: (index: number) => rowsDrag.rowClass(slotOffset + index),
  };
  // A row is two elements now, so hovering one has to light the other: :hover
  // can't reach across, and the highlight is what ties a name to its values.
  const [hovered, setHovered] = useState<number | undefined>(undefined);
  // The heading strip and the rows scroll together; see the note where they
  // are rendered for why they are two boxes rather than one.
  const headRef = useRef<HTMLDivElement>(null);
  const rowsRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const removeRows = scrollSync.register(rowsRef.current ?? undefined);
    const removeHead = scrollSync.register(headRef.current ?? undefined);
    return () => {
      removeRows?.();
      removeHead?.();
    };
  }, [scrollSync, props.showHead]);
  // Whether this table's heading is a name its rows share (renameable) or a
  // comment above them (not — see sectionPrefix).
  const prefix = sectionPrefix(block);
  // Bumped by the menu's Rename, which opens the field the heading already has.
  const [renameSignal, setRenameSignal] = useState(0);
  const rowProps = (index: number) => ({
    className: `vars-row ${reorder.rowClass(index)} ${hovered === index ? 'is-hover' : ''}`,
    onMouseEnter: () => setHovered(index),
    onMouseLeave: () => setHovered((at) => (at === index ? undefined : at)),
  });

  return {
    ...props,
    showHead: props.showHead ?? true,
    slotOffset,
    columns,
    single,
    labelTemplate,
    valueTemplate,
    reorder,
    hovered,
    setHovered,
    headRef,
    rowsRef,
    scrollSync,
    prefix,
    renameSignal,
    setRenameSignal,
    rowProps,
  };
}
function Table(props: TableProps) {
  const state = useVariableTable(props);
  return <TableView state={state} />;
}
function TableView({ state }: { readonly state: ReturnType<typeof useVariableTable> }) {
  const { block, onAdd, rowsDrag, slotOffset = 0 } = state;
  const { columns, labelTemplate } = state;
  return (
    <div className="vars-table">
      <div className="vars-fixed">
        {/* Heading and column head travel together, the same as their
            counterparts on the value side — one sticky box each, so neither
            half needs to know how tall the other's heading is. */}
        <TableFixedHead state={state} />
        <TableRowNames state={state} />
        {/* Also the drop slot for the end of this group — see Sheet. */}
        <NewVariable
          block={block}
          columns={columns}
          onAdd={onAdd}
          template={labelTemplate}
          slotProps={rowsDrag.slotProps(slotOffset + block.rows.length)}
          dropping={rowsDrag.dropIndex === slotOffset + block.rows.length}
        />
      </div>

      <div className="vars-scroll">
        {/* The headings sit outside the horizontal scroller and are kept level
            with it by hand. They have to: a box that scrolls in x is a scroll
            container in both axes, and `position: sticky` inside one resolves
            against that box rather than the sheet — so a heading in here rode
            the rows out of sight instead of staying put. Out here it sticks to
            the sheet, and its own scrollLeft is matched to the rows below so
            the columns still line up.

            Empty counterparts to the label side's heading and head rows: they
            carry the same height and the same rule, so the two stacks stay in
            step and each line runs across both. */}
        <TableScrollHead state={state} />
        <TableScrollRows state={state} />
        {/* Adding a variable is a label-side action; values need no extra row. */}
      </div>
    </div>
  );
}

function SheetHeader({ state }: { readonly state: ReturnType<typeof useSheet> }) {
  const translate = useTranslate();
  const { group, headRef, headStripRef, single } = state;
  return (
    <div className="vars-table vars-sheet-head" ref={headRef}>
      <div className="vars-fixed">
        <div className="vars-row is-head" style={{ gridTemplateColumns: LABEL_TRACKS }}>
          <div />
          <div className="vars-head">{translate('variables.head.name')}</div>
        </div>
      </div>
      <div className="vars-scroll">
        <div className="vars-scroll-head" ref={headStripRef} data-scroll-lane={group.columns.length}>
          <div className="vars-row is-head" style={{ gridTemplateColumns: valueTracks(group.columns.length) }}>
            {group.columns.map((column) => (
              <div key={column.id} className="vars-head" data-tooltip={column.selector || column.label}>
                {single && group.kind === 'single' ? translate('variables.head.value') : column.label}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

// A comment heading's menu carries the two things that are not renaming.
function CommentHeading({ state, title }: { readonly state: ReturnType<typeof useVariableTable>; readonly title: string }) {
  const { block, onRetitle, onDuplicateSection, onDeleteSection } = state;
  const { renameSignal, setRenameSignal } = state;
  return (
    <>
      <EditableName
        className="vars-section-text"
        value={title}
        title={block.description ?? labelPlainText(title)}
        openSignal={renameSignal}
        onRename={(next) => onRetitle?.(block, next)}
      >
        <CommentTitle title={title} />
      </EditableName>
      <SectionMenu
        onRename={() => setRenameSignal((signal) => signal + 1)}
        onDuplicate={() => {
          void Promise.resolve(onDuplicateSection?.(block)).catch(reportEditFailure);
        }}
        onDelete={() => {
          void Promise.resolve(onDeleteSection?.(block)).catch(reportEditFailure);
        }}
      />
    </>
  );
}

// A heading read from a comment: its words, with what the author put in
// backticks drawn as code (AGENTS.md, "Code display"). The field that renames it
// edits the title as written, backticks and all.
function CommentTitle({ title }: { readonly title: string }) {
  return (
    <>
      {labelParts(title).map((part, index) =>
        part.kind === 'code' ? <CodeInline key={index} text={part.text} language="css" /> : <React.Fragment key={index}>{part.text}</React.Fragment>,
      )}
    </>
  );
}

function TableTitle({ state }: { readonly state: ReturnType<typeof useVariableTable> }) {
  const translate = useTranslate();
  const { block, onRename, sectionDrag, labelTemplate, prefix } = state;
  return (
    <>
      {block.title && (
        // The heading lines up with the names under it, and drags the same way
        // a row does — a group is a run of lines in the file like any other.
        <h3 className={`vars-row vars-section ${sectionDrag?.className || ''}`} style={{ gridTemplateColumns: labelTemplate }} {...(sectionDrag?.props || {})}>
          <span className="vars-grip" data-tooltip={translate('variables.dragToReorder')} aria-label={translate('variables.dragToReorder')}>
            <DragIcon size={11} />
          </span>
          {prefix ? (
            // A heading its rows are named after: renaming it renames them.
            <EditableName
              className="vars-section-text"
              value={prefix}
              title={prefix}
              onRename={(next) =>
                onRename?.(
                  block.rows.flatMap((row) =>
                    row.name
                      ? [
                          {
                            from: row.name,
                            to: `--${next.trim().replace(/^--/, '')}-${row.label}`,
                          },
                        ]
                      : [],
                  ),
                )
              }
            />
          ) : block.titleStart !== undefined ? (
            // A heading that is a comment above the names: renaming it writes
            // the comment, and the names underneath are its own business.
            <CommentHeading state={state} title={block.title} />
          ) : (
            <span
              className="vars-section-text"
              data-tooltip={block.description ?? labelPlainText(block.title)}
              aria-label={block.description ?? labelPlainText(block.title)}
            >
              <CommentTitle title={block.title} />
            </span>
          )}
        </h3>
      )}
    </>
  );
}

function TableFixedHead({ state }: { readonly state: ReturnType<typeof useVariableTable> }) {
  const translate = useTranslate();
  const { showHead, labelTemplate } = state;
  return (
    <div className="vars-fixed-head">
      <TableTitle state={state} />
      {showHead && (
        <div className="vars-row is-head" style={{ gridTemplateColumns: labelTemplate }}>
          <div />
          <div className="vars-head">{translate('variables.head.name')}</div>
        </div>
      )}
    </div>
  );
}

function TableRowNames({ state }: { readonly state: ReturnType<typeof useVariableTable> }) {
  const translate = useTranslate();
  const { block, onRename, labelTemplate, reorder, rowProps } = state;
  return (
    <>
      {rowsAndSpaces(block, state, {
        space: (key, heightPx) => <div key={key} aria-hidden="true" style={{ height: heightPx }} />,
        row: (row, index) => (
          <div
            key={row.name || row.label}
            style={{ gridTemplateColumns: labelTemplate }}
            // The row is what gets measured and dragged; the hook already leaves
            // fields and buttons inside it alone, so a drag can start anywhere on
            // the label that is not one.
            {...reorder.rowProps(index)}
            {...rowProps(index)}
            {...touching(state, row)}
          >
            <span className="vars-grip" data-tooltip={translate('variables.dragToReorder')} aria-label={translate('variables.dragToReorder')}>
              <DragIcon size={11} />
            </span>
            <VariableNameCell title={row.name || row.label}>
              <VariableTypeIcon kind={row.cells.find((cell) => cell !== undefined)?.kind ?? ''} />
              <EditableName
                className="vars-name-text"
                value={row.label}
                title={row.name || row.label}
                onRename={(next) => onRename?.(rowRenames(block, row, next))}
              />
            </VariableNameCell>
          </div>
        ),
      })}
    </>
  );
}

// A press or the focus anywhere in a row, a popover it opened included (React carries their events up to the row).
function touching(state: { readonly onTouch: (name: string) => void }, row: VariableRow) {
  const touch = (): void => state.onTouch(row.name || row.label);
  return { onFocusCapture: touch, onPointerDownCapture: touch };
}

function TableScrollHead({ state }: { readonly state: ReturnType<typeof useVariableTable> }) {
  const translate = useTranslate();
  const { block, group, showHead, columns, single, valueTemplate, headRef } = state;
  return (
    <div className="vars-scroll-head" ref={headRef} data-scroll-lane={columns.length}>
      {block.title && (
        // The heading's counterpart carries the same tracks as the rows
        // below it, or it measures the width of the scroller instead of the
        // width of its contents — and its rule stops at the visible edge
        // while every other line runs the full scroll.
        <div className="vars-row vars-section" style={{ gridTemplateColumns: valueTemplate }} aria-hidden="true" />
      )}
      {showHead && (
        <div className="vars-row is-head" style={{ gridTemplateColumns: valueTemplate }}>
          {columns.map((column) => (
            <div key={column.id} className="vars-head" data-tooltip={column.selector || column.label}>
              {single && group.kind === 'single' ? translate('variables.head.value') : column.label}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function TableScrollRows({ state }: { readonly state: ReturnType<typeof useVariableTable> }) {
  const { block, onSave, fluidOf, onDraft, scrollSync, columns, valueTemplate, rowsRef, rowProps, visibility } = state;
  return (
    <div
      className="vars-scroll-rows"
      ref={rowsRef}
      data-scroll-lane={columns.length}
      onScroll={(event) => {
        const { scrollLeft } = event.currentTarget;
        scrollSync.broadcast(event.currentTarget, scrollLeft);
      }}
    >
      {rowsAndSpaces(block, state, {
        // The space keeps the columns' width, so the strip stays scrolled where it was with no row drawn in it.
        space: (key, heightPx) => (
          <div
            key={key}
            className="vars-row vars-space"
            aria-hidden="true"
            style={{ gridTemplateColumns: valueTemplate, height: heightPx, minHeight: 0, paddingBlock: 0 }}
          />
        ),
        row: (row, index) => (
          <div key={row.name || row.label} style={{ gridTemplateColumns: valueTemplate }} {...rowProps(index)} {...touching(state, row)}>
            {columns.map((column, at) => (
              <ValueCellHost key={column.id} cell={row.cells[at]} visibility={visibility}>
                <Cell cell={row.cells[at]} onSave={onSave} fluidOf={fluidOf} onDraft={onDraft} />
              </ValueCellHost>
            ))}
          </div>
        ),
      })}
    </div>
  );
}

/**
 * The one place a variable's value cell is drawn with its settings gear, for every layout: a plain list, a matrix, modes,
 * nested groups, chips, swatches and curves all reach their cells through TableScrollRows, which wraps each in this.
 * The gear sits at the cell's right edge, over it, so the value does not move or shrink; a cell with no variable
 * behind it (an empty cell) has none, and nor does a sheet that cannot hide variables.
 */
function ValueCellHost(props: {
  readonly cell: VariableCell | undefined;
  readonly visibility: VariableVisibilityControl | undefined;
  readonly children: React.ReactNode;
}) {
  const { cell, visibility, children } = props;
  if (visibility === undefined || cell === undefined || cell.name.length === 0) {
    return <>{children}</>;
  }
  return (
    <div className="vars-cell-host">
      {children}
      <span className="vars-cell-tools">
        <VariableVisibilityButton name={cell.name} visibility={visibility} />
      </span>
    </div>
  );
}
