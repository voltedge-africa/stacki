// A project as the window names it: its folder, and the folder's own name.
import { assert } from '../../../shared/core/assert';
import type { ProjectIdentity } from '../appTypes';

export function projectIdentityOf(projectPath: string): ProjectIdentity {
  assert(projectPath.length > 0, 'projectIdentityOf: a project has a folder');
  return { path: projectPath, name: projectPath.split(/[\\/]/).filter(Boolean).pop() ?? projectPath };
}
