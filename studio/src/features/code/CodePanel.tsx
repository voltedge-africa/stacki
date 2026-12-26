import { useMemo } from 'react';
import WebstudioCodePanel from '../../../vendor/webstudio/src/features/code/CodePanel';
import CodeEditor from '../../../vendor/webstudio/src/ui/CodeEditor';
import { languageFor } from '../../../vendor/webstudio/src/ui/codeLines';
import { useTranslate } from '../../../vendor/webstudio/src/lib/i18n/useTranslate';
import { parsePageModel } from '../../../vendor/webstudio/shared/page/pageNode';
import { parsePage } from '../source/source';
import type { SharedDocument } from '../collaboration/useDocument';

interface Props {
  readonly document: SharedDocument | undefined;
  readonly selected: string;
  readonly select: (id: string) => void;
  readonly openComponent: (name: string, id: string) => void;
}
export function CodePanel({ document, selected, select, openComponent }: Props) {
  const translate = useTranslate();
  const source = document?.text.toString() ?? '';
  const astro = document?.file.endsWith('.astro') ?? false;
  const model = useMemo(() => {
    if (!astro) {
      return undefined;
    }
    const parsed = parsePage(source, { locs: true });
    return parsed.editable ? parsePageModel(parsed.model) : undefined;
  }, [source, astro]);
  if (!document) {
    return null;
  }
  return (
    <div className="studio-code-panel code-panel">
      {astro ? (
        <WebstudioCodePanel
          source={source}
          relativePath={document.file}
          model={model}
          selectedId={selected}
          onSelect={select}
          onOpenComponent={openComponent}
          onChange={(source) => document.replaceSource(source)}
        />
      ) : (
        <>
          <div className="panel-header">
            <h2>{translate('workspace.code.title')}</h2>
            <span className="muted">{document.file.split('/').at(-1)}</span>
          </div>
          <div className="code-panel-editor">
            <CodeEditor language={languageFor(document.file)} value={source} onChange={(source) => document.replaceSource(source)} />
          </div>
        </>
      )}
    </div>
  );
}
