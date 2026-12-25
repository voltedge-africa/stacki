// The editor's rest, mounted with the project's window (../state/appRest.ts): it draws only the still that covers the
// editor while a page that came back restores itself.
import { RestStillCover } from '../../features/pageRest/RestStillCover';
import { useGoToRest, useRestRestore } from '../state/appRest';
import type { ShellView } from '../App';

export function EditorRest({ app }: { readonly app: ShellView }) {
  useGoToRest(app);
  const still = useRestRestore(app);
  return still === undefined ? undefined : <RestStillCover still={still} />;
}
