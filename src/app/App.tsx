// What the window shows: the start screen, or the project it opened. This file is in the first chunk the page
// evaluates, so it knows nothing of editing: that is ProjectApp.tsx, which loads when a project is chosen
// (docs/startup.md; scripts/reports/clientWeight.mts holds the start screen to a budget).
import { restReturn } from '../lib/restState';
import { useCallback, useEffect, useRef, useState, type ComponentType } from 'react';
import { bootSeed } from '../lib/bootSeed';
import { pendingProject } from '../ipc/startScreenBridge';
import PanelBoundary from '../ui/PanelBoundary';
import type { ProjectAppProps } from './ProjectApp';
import { loadShell, loadedShell, startProject } from './shell/lazyShell';
import { StartScreen } from './shell/StartScreen';
import { useOpenProjectMenu } from './state/openProjectMenu';
import { projectIdentityOf } from './state/projectIdentity';
import type { ProjectOpening } from './state/projectOpening';
import { useToasts, type Toasts } from './state/useToasts';

export type { AppView, ShellView } from './ProjectApp';

type Shown = { readonly kind: 'start' } | { readonly kind: 'project'; readonly opening: ProjectOpening; readonly ProjectApp: ComponentType<ProjectAppProps> };

/** The project this page load owes (src/lib/bootSeed.ts), when there is one. */
function owedOpening(): ProjectOpening | undefined {
  // A page back from rest owes the project its record was made in.
  const rested = restReturn()?.projectPath;
  const project = rested === undefined ? bootSeed().project : projectIdentityOf(rested);
  return project === undefined ? undefined : { project, kind: 'resume' };
}

// A window that owes a project awaited the project's code before its first render (src/main.tsx), so its first frame is
// the real shell. When that code failed to load, it starts on the start screen, which asks for it again.
function shownFirst(): Shown {
  const opening = owedOpening();
  const shell = loadedShell();
  return opening === undefined || shell === undefined ? { kind: 'start' } : { kind: 'project', opening, ProjectApp: shell.default };
}

export default function App() {
  const toasts = useToasts();
  const [shown, setShown] = useState(shownFirst);
  const show = useCallback((opening: ProjectOpening, ProjectApp: ComponentType<ProjectAppProps>) => setShown({ kind: 'project', opening, ProjectApp }), []);
  return (
    <PanelBoundary name="Webstudio" resetKey={shown.kind === 'project' ? shown.opening.project.path : undefined}>
      {shown.kind === 'project' ? <shown.ProjectApp opening={shown.opening} toasts={toasts} /> : <Start toasts={toasts} show={show} />}
    </PanelBoundary>
  );
}

// The press that ends in the click opening a project. A press lasts about a tenth of a second, which is a good part of what
// the code takes to load. Hovering is no such sign: a pointer may rest on the start screen all day. A failure is left for
// the click, which asks again and reports it.
function prepareProject(): void {
  loadShell().catch(() => undefined);
}

// The start screen until a project's code is here: it is real and stays up, with nothing drawn in the project's place.
function Start({ toasts, show }: { readonly toasts: Toasts; readonly show: (opening: ProjectOpening, ProjectApp: ComponentType<ProjectAppProps>) => void }) {
  const { reportFailure } = toasts;
  // The project being opened: the first one chosen is the one that opens, whatever is clicked while its code arrives.
  const openingRef = useRef<ProjectOpening | undefined>(undefined);
  const open = useCallback(
    (opening: ProjectOpening) => {
      if (openingRef.current !== undefined) {
        return;
      }
      openingRef.current = opening;
      // Code and project together: main starts the watch, the dev server and the scan while the shell's chunk loads.
      Promise.all([loadShell(), startProject(opening.project.path)]).then(
        ([shell]) => show(opening, shell.default),
        (error: unknown) => {
          openingRef.current = undefined;
          reportFailure(error);
        },
      );
    },
    [reportFailure, show],
  );
  const openChosen = useCallback((projectPath: string) => open({ project: projectIdentityOf(projectPath), kind: 'fresh' }), [open]);
  useOpenProjectMenu(openChosen, reportFailure);
  // The project the window owes: the seed's, whose code did not load the first time, or one only main knows of (the
  // seed is absent where the page was not given one). Nothing on a cold start, which belongs here.
  useEffect(() => {
    const owed = owedOpening();
    if (owed !== undefined) {
      open(owed);
      return;
    }
    if (!window.avb.pendingProject) {
      return;
    }
    pendingProject().then(
      (projectPath) => {
        if (projectPath) {
          open({ project: projectIdentityOf(projectPath), kind: 'resume' });
        }
      },
      () => undefined,
    );
  }, [open]);
  return <StartScreen toasts={toasts} openProject={openChosen} prepareProject={prepareProject} />;
}
