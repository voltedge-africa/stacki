// How the server's memory allocator is told to give back what the server frees, on Linux.
//
// Why: opening a project is a burst of large, short-lived allocations outside the runtime's own heap (file contents,
// the compiler's working memory). The C library keeps what is freed for the next burst: after the first large blocks
// it stops asking the system for them one by one and carves them from its own pools, which then never shrink. Measured
// with the reference project open and untouched, the server held 179 to 197 MB as it comes, and 150 to 156 MB with the
// two pools and blocks of 64 KB and larger left to the system (docs/plans/thin-client.md, "Measured results"). At
// 32 KB and larger it holds about 7 MB less again (122 to 126 MB against 129 to 133), for no measured processor time: such a
// block is given back the moment it is freed, and the pools are two, not one per thread.
//
// The settings are read by the C library once, when the process starts, so they are variables in the server's
// environment and the launcher sets them. A variable the person has set themselves is left as it is. The server then
// forgets the ones it was given (`forgetAllocatorVariables`), so that nothing it starts inherits them: a terminal's
// shell, the site's dev server and an agent's program are the person's own programs with their own allocators.
//
// The server's own helper processes are the exception, and are given the settings by name
// (`allocatorSettings`, in electron/host/node/utilityFork.ts): they are the same runtime doing the same kind of work.
// Code intelligence, the largest of them, held 399 MB as it comes and 366 MB with the settings.

/** glibc's names. The trailing underscore is theirs. */
const ALLOCATOR_SETTINGS = { MALLOC_ARENA_MAX: '2', MALLOC_MMAP_THRESHOLD_: '32768' } as const;
/** Names the variables the launcher added, so the server knows which to forget and which were the person's. */
export const ALLOCATOR_NOTE_VARIABLE = 'WEBSTUDIO_SERVER_ALLOCATOR';

/**
 * The settings for a process of Webstudio's own that is about to be started with `environment`: those the environment
 * does not set already, on Linux. Nothing elsewhere: the names are glibc's.
 */
export function allocatorSettings(platform: NodeJS.Platform, environment: object): Readonly<Record<string, string>> {
  if (platform !== 'linux') {
    return {};
  }
  return Object.fromEntries(
    Object.entries(ALLOCATOR_SETTINGS).filter(([name]) => {
      const theirs: unknown = Reflect.get(environment, name);
      return typeof theirs !== 'string' || theirs === '';
    }),
  );
}

/** The variables the launcher adds to the server's environment: the settings not already set, and the note of them. */
export function allocatorVariables(platform: NodeJS.Platform, environment: NodeJS.ProcessEnv): Readonly<Record<string, string>> {
  const added = allocatorSettings(platform, environment);
  const names = Object.keys(added);
  if (names.length === 0) {
    return {};
  }
  return { ...added, [ALLOCATOR_NOTE_VARIABLE]: names.join(',') };
}

/** Removes from the server's own environment what the launcher added for it, and the note. Called once, at the start. */
export function forgetAllocatorVariables(environment: NodeJS.ProcessEnv): void {
  const note = environment[ALLOCATOR_NOTE_VARIABLE];
  if (note === undefined) {
    return;
  }
  for (const name of note.split(',')) {
    // Only the library's own settings: the note is a variable anybody could set.
    if (name in ALLOCATOR_SETTINGS) {
      Reflect.deleteProperty(environment, name);
    }
  }
  Reflect.deleteProperty(environment, ALLOCATOR_NOTE_VARIABLE);
}
