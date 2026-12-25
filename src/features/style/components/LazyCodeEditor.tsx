// The Style panel's code field, fetched when a card first shows one. The editor under it (CodeMirror and the value
// chips) is most of a megabyte, and the panel is on screen from the moment a project opens with no code field in it.
import { lazyPanel } from '../../../ui/lazyPanel';

export const LazyCodeEditor = lazyPanel(async () => ({ default: (await import('./CssCodeEditor')).CodeEditor }));
