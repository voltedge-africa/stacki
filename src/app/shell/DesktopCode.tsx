// The code editors of the project window, with what Desktop gives them: the CSS chips and the Style panel's pickers
// behind them, the project's code intelligence, its formatter and git's change marks. Loaded when the first of them
// opens (appPanels.ts), and with them CodeMirror's languages and the grammar an `.astro` file is colored by.

import { useCodeIntel } from '../../features/codeIntel/useCodeIntel';
import CodePanel from '../../features/code/CodePanel';
import CodeWindow from '../../features/code/CodeWindow';
import type { CodeReveal, SourceRange } from '../../features/code/codePanelModel';
import { useRawBlockDraft } from '../../features/code/rawBlockDraft';
import { FileChangePanelPortal } from '../../features/files/FileChangePanel';
import { useFileChanges } from '../../features/files/useFileChanges';
import { codeChipTextOf, useCodeChips } from '../../features/style/codeChips/CodeChips';
import { parseExplorerPath, type ExplorerPath } from '../../../shared/ipc/fileExplorer';
import type { SourceEditorProps } from '../../features/structure/StructurePanel';
import CodeEditor from '../../ui/CodeEditor';
import { useTranslate } from '../../lib/i18n/useTranslate';
import { snippetTarget, useFieldFormat } from '../../ui/codeFormat/fieldFormat';
import type { ShellView } from '../App';
import { addCodeToChat } from './aiAddToChat';
import { useAiAvailable } from './DesktopAi';

/** The floating code window: page frontmatter, a raw node's inner content, or a text file. */
export function CodeWindowEditor({ app }: { readonly app: ShellView }) {
  const { codeWin, codeWinValue, isFileWin } = app;
  // A stylesheet or a `<style>` node draws CSS chips throughout, a page in its `<style>` blocks, a script none.
  const codeChips = useCodeChips(codeChipTextOf(codeWin?.language));
  // A window on a whole project file knows the project; one on a block of a page (its frontmatter, a script or a style)
  // is a piece of a file, with nothing to ask about on its own.
  const wholeFile = codeWin?.kind === 'file' && codeWin.area === 'src' ? codeWin.rel : undefined;
  const intelligence = useCodeIntel(app.project.path, wholeFile);
  // Format (Shift+Alt+F) with the project's formatter (docs/formatting.md): a whole file as itself, a page's frontmatter,
  // script or style as a piece of its language.
  const language = codeWin?.language;
  const formatExtension = useFieldFormat(() => {
    if (wholeFile !== undefined) {
      return { path: wholeFile, fragment: 'file' };
    }
    return language === 'css' ? snippetTarget('css', 'css') : snippetTarget('script', 'typescript');
  });
  const translate = useTranslate();
  const targetId = codeWin?.targetId;
  const inBlock = codeWin !== undefined && !isFileWin && targetId !== 'frontmatter';
  const draft = useRawBlockDraft(
    {
      tag: inBlock ? (language === 'css' ? 'style' : 'script') : undefined,
      key: `${app.currentPage?.path}:${targetId}`,
      saved: codeWinValue ?? '',
    },
    (value) => {
      if (isFileWin) {
        app.setAssetFileText(value);
      } else if (targetId === 'frontmatter') {
        app.setFrontmatter(value);
      } else if (targetId) {
        app.setNodeText(targetId, value);
      }
    },
    (tag) => app.showToast(translate('shell.codeWindow.closingTag', { tag: `</${tag}>` }), 'error'),
  );
  if (!codeWin || codeWinValue === undefined) {
    return undefined;
  }
  return (
    <CodeWindow
      title={codeWin.title}
      language={codeWin.language}
      indentation={codeWin.indentation}
      value={draft.value}
      editorKey={isFileWin ? `file:${codeWin.rel}` : targetId}
      revealLine={codeWin.revealLine}
      revealLineLast={codeWin.revealLineLast}
      revealColumn={codeWin.revealColumn}
      revealSpots={codeWin.revealSpots}
      revealSerial={codeWin.revealSerial}
      extensions={wholeFile === undefined ? [codeChips.extension ?? [], formatExtension] : [codeChips.extension ?? [], intelligence, formatExtension]}
      overlay={codeChips.overlay}
      onChange={draft.change}
      onClose={() => {
        draft.drop();
        app.setCodeWin(undefined);
      }}
    />
  );
}

/** The source of a page that does not parse, in the Navigator's place, with what the project knows of its code. */
export function PageSourceEditor({ projectPath, path, ...source }: SourceEditorProps & { readonly projectPath: string; readonly path: string | undefined }) {
  return <CodeEditor language="astro" extensions={useCodeIntel(projectPath, path)} {...source} />;
}

/** The Code panel's editor, in its rail tab and in the Files tab for the file the canvas has open (DesktopFiles.tsx). */
export function CodeTabEditor({ app }: { readonly app: ShellView }) {
  const page = app.currentPage;
  const state = app.pageState;
  // The page's `<style>` blocks draw CSS chips; the markup around them is left as it is.
  const codeChips = useCodeChips('markup');
  const intelligence = useCodeIntel(app.project.path, app.openRel);
  // The lines changed since the last commit, as the Files editor marks them. CodePanel draws its file as `astro` text
  // in the default indentation, so the committed text is shown the same way before it is compared.
  const changedFile = projectFileOf(app.openRel);
  const changes = useFileChanges(app.project.path, changedFile, { language: 'astro', indentation: undefined });
  const aiAvailable = useAiAvailable();
  const translate = useTranslate();
  if (!page || page.kind === 'route' || !state) {
    return undefined;
  }
  return (
    <>
      <CodePanel
        source={state.source}
        relativePath={app.openRel ?? page.name}
        model={app.model}
        selectedId={app.selectedId}
        revealRange={revealedCode(app.codeReveal, app.selectedId, state.source)}
        onChange={app.onCodeChange}
        onSelect={app.setSelectedId}
        onOpenComponent={(name, id) => {
          void app.openComponent(name, app.pathFor(id)).catch(app.reportFailure);
        }}
        extensions={[codeChips.extension ?? [], intelligence, changes.extension]}
        overlay={codeChips.overlay}
        onAddToChat={aiAvailable ? (request) => addCodeToChat(app, request, translate) : undefined}
        format={changedFile === undefined ? undefined : { projectPath: app.project.path, path: changedFile, notify: app.showToast }}
      />
      {changedFile === undefined ? undefined : <FileChangePanelPortal bridge={changes} path={changedFile} />}
    </>
  );
}

// The open file as a path of the project's Files, or undefined for one outside it, whose relative path comes back
// absolute (lib/projectPath.ts) and which git's markers cannot speak for.
function projectFileOf(relative: string | undefined): ExplorerPath | undefined {
  if (relative === undefined || relative === '') {
    return undefined;
  }
  if (relative.startsWith('/') || /^[A-Za-z]:\//.test(relative)) {
    return undefined;
  }
  return parseExplorerPath(relative);
}

// The code a refusal pointed at, while it still applies: its element is the one
// selected and the source still holds that code there. Anything else shows the element.
function revealedCode(reveal: CodeReveal | undefined, selectedId: string | undefined, source: string): SourceRange | undefined {
  if (reveal === undefined || reveal.nodeId !== selectedId) {
    return undefined;
  }
  return source.slice(reveal.from, reveal.to) === reveal.code ? { from: reveal.from, to: reveal.to } : undefined;
}
