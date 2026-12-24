// The Apps panel in Desktop's rail, with the avatar and the sign-in Desktop gives it. Loaded when it opens (appPanels.ts).
import type { ReactNode } from 'react';
import type { ShellView } from '../App';
import AppsPanel from '../../features/apps/AppsPanel';
import CommitAvatar from '../../features/history/CommitAvatar';
import { AddPublishAccount } from '../../features/publishing/PublishAccount';
import { githubLoginAvatar } from '../../../shared/ipc/commitAvatars';
import { useCurrentRole } from '../../lib/useCurrentRole';

/** A GitHub user's picture, the history panel's avatar: the initial shows until it loads, and if it fails. */
export function appAuthorAvatar(login: string | undefined, name: string): ReactNode {
  return <CommitAvatar name={login ?? name} email="" url={login === undefined ? undefined : githubLoginAvatar(login)} />;
}

export function AppsTab({ app }: { readonly app: ShellView }) {
  const role = useCurrentRole();
  const projectPath = app.project.path;
  return (
    <AppsPanel
      projectPath={projectPath}
      role={role}
      notify={app.showToast}
      renderAvatar={appAuthorAvatar}
      // The publish flow's GitHub sign-in, reused: the same account lists repositories and reads private releases.
      renderSignIn={(done, cancel) => <AddPublishAccount projectPath={projectPath} provider="github" connected={done} close={cancel} />}
    />
  );
}
