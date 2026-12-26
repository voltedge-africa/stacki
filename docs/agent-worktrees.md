# One worktree per agent

The owner's ruling of 2026-12-24: every agent works in a git worktree of its own. Agents that
shared one checkout raced on files and on `dist/`, and one session's hooks refused another
session's half-done files.

## The rule

- **One worktree per agent.** Each agent works in its own git worktree, on its own branch, and
  nowhere else.
- **Outside the repository.** The worktree's folder is outside the main checkout's folder. Never
  create a worktree under the repository, `.claude/worktrees` included, and never copy the
  checkout (AGENTS.md, "Never copy the whole checkout").
- **Its own install.** Each worktree has a real install of `node_modules` (and `studio/node_modules`)
  made from the frozen lockfiles. Never hardlink or symlink another checkout's `node_modules`: linked
  installs share writable caches, and one install already rewrote main's lockfile through a link.
- **Only the merger writes to `main`.** An agent hands over its branch when it is done. It does not
  merge into `main`, rebase `main`, or push `main`; the person or agent that merges does.

## Making a worktree

```sh
bun run worktree:create --branch <new-branch> [--base <ref>] [--target <folder>] [--install-only]
```

(the same as `node scripts/worktree/createWorktree.mts …`). It:

1. checks before it writes anything: the branch name is a valid one, the base exists (default
   `main`), the branch does not exist yet and is not checked out anywhere, and the target is outside
   every worktree of the repository and does not exist yet;
2. runs `git worktree add -b <branch> <target> <base>`;
3. runs `bun install --frozen-lockfile` in the new worktree, whose postinstall builds the Desktop
   runtime (`bun run build:runtime`) and points git at the tracked hooks;
4. runs `npm ci` in `<target>/studio` (Studio keeps npm);
5. builds Studio (`npm run build` in `<target>/studio`), unless `--install-only` is given.

It runs no tests or gates. The default target sits beside the main checkout: for a checkout at
`~/code/webstudio` and the branch `agent/fix-menu`, it is `~/code/webstudio-worktrees/agent-fix-menu`.

If a step after `git worktree add` fails, the worktree and the branch are left as they are and the
message names them, with the command to remove them by hand
(`git worktree remove --force <target> && git branch -D <branch>`). The script never deletes or
changes an existing worktree.
