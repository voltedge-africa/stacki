/**
 * Something a module keeps for the project that is open (openspec client-weight 5.2): how many entries it holds, for
 * diagnostics, and how it lets them go when the project is closed. core/projectCaches.ts lists them all.
 */
export interface ProjectCache {
  readonly size: () => number;
  readonly release: () => void;
}
