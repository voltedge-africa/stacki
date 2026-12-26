# Thin client: the system's own facilities without Electron

Part of [the thin client plan](thin-client.md), step 2. The modules in `electron/host/node/` do with
plain Node what the main process asked Electron for. Each stands alone behind a small interface shaped
like what the present callers take, so that `PlatformHost` can be wired to them one at a time. Nothing
uses them yet. They need no new dependency.

## What ran where

Everything was written and run on Linux (Ubuntu 24.04 base, GNOME, x64). **Nothing was run on macOS or
Windows.** For those two, the suites hold the commands that would run, and their answers come from a
stand-in. "Read by PowerShell" below means that PowerShell 7 on Linux parsed the script without an error,
which says nothing about what Windows then does.

| Module | Linux | macOS | Windows |
|---|---|---|---|
| `trash` | suite; GNOME's own `gio trash` listed the items and put one back | not run | not run; script read by PowerShell |
| `secretSeal` | suite; a real GNOME Keyring in a private session | not run | not run; script read by PowerShell |
| `utilityFork` | suite, with the app's three real child processes | not run | not run |
| `imageOps` | suite; sizes compared with Electron 44's `nativeImage` | not run | not run |
| `headlessCapture` | suite, on Helium, Playwright's Chromium and headless shell, and a Flatpak Chromium | not run | not run |
| `nativeDialogs` | suite; a folder of 1,000,000 files | not run | not run; script read by PowerShell |
| `singleInstance` | suite, with eight processes racing | not run | not run |
| `hostPaths` | suite; compared with what Electron 44 prints | from Electron's documentation | from Electron's documentation |

The suites ran under Node 22 (the oldest supported) and Node 26. Under Bun 1.5 each module was run by a
script and gave the same results, with the two differences named below. The suites themselves need
Vitest under Node.

Wiring needs two edits outside this folder, which this branch may not make: an entry for `host` among
`ELECTRON_AREAS` in `scripts/policy/lintConfig.mts` (without one, a file in `electron/host/` may import only
`shared/` and its own area, which is all these modules do), and the callers' own types where they name
Electron's.

## `trash`

**Replaces** `shell.trashItem`: file explorer, assets, CMS, content, components, agents, image conversion
and the AI's change ledger.

**Interface.** `createTrash(): { move(path): Promise<Result<undefined, TrashFailure>>; trashItem(path): Promise<void> }`.
`trashItem` has Electron's shape and rejects with an error that has a `code`, so `MainHost.shell` takes it as
it is. `move` is for new code. A failure is `missing`, `no-bin`, `refused` or `original-remains`.

**Behaviour.**

- *Linux:* the freedesktop.org Trash specification: the home bin, or `.Trash/$uid` or `.Trash-$uid` at the top
  of the item's own volume. A volume that takes no bin has the item copied to the home bin, and the original
  is removed only after the copy is complete. `gio trash` is not used: no case was found that needs it.
- *macOS:* Finder, for items on the home folder's volume. A link, an item on another volume, and anything
  Finder refuses go through `NSFileManager.trashItemAtURL`, the call Electron makes: Finder may follow a link
  to its target, and its `delete` is permanent on a volume without a Trash.
- *Windows:* `Microsoft.VisualBasic.FileIO`. That call deletes for good, without a word, where there is no
  recycle bin or the item is too large for it, so the script refuses network and removable drives, a bin that
  is turned off, and an item larger than the bin.

**Risks.** The first Finder call makes macOS ask whether Webstudio may control Finder; Electron never asked.
Refusing is harmless, since the other call follows, but "Put Back" may then be missing. If the question is
unwanted, use `NSFileManager` alone. On Windows each item starts a PowerShell, about half a second, so binning
many files one by one is slow. The recycle bin's size is read from the registry, whose layout is not documented.

## `secretSeal`

**Replaces** `safeStorage` in the CMS, media, deploy link and Claude billing stores and in app settings.

**Interface.** `openSecretSealer(userData): Promise<{ protection, crypt({ keyFile }), textSeal }>`. `crypt()` is the
stores' `{ available, encrypt, decrypt }`, `textSeal` is app settings' `{ refusal, seal, open }`. `protection` is
`keyring`, `file-permissions` or `unavailable`, for the interface to show. `sealedFormat(value)` says `webstudio`,
`electron` or `unknown`. `startOverWithNewKey(userData)` gives up a key that is lost.

**Behaviour.** One random 256-bit key per person seals every value with AES-256-GCM. The key is in the system's
keyring (`secret-tool`; `security`; on Windows, encrypted for the account by DPAPI, in `secret-key.json`). With no
keyring it is in `secret-key.json` with mode 0600. A keyring that starts to work later takes the key over from the
file. A keyring that is locked, or gone, after it held the key gives `unavailable` and never a second key.

**To decide when wiring.**

- *It is asynchronous.* A locked keyring waits for the person's password. Start it at launch, do not hold the
  window for it, and await it before the first store is used.
- *`keyFile`.* Deploy links and the Claude key are refused today where Linux offers only `basic_text`. Pass
  `keyFile: 'refused'` for those two to keep that rule, `'accepted'` for the rest.

**The first run without Electron.** Values Electron sealed do not open here. The stores answer as for a locked
keychain: the connection is listed and has no key. The app should find such values with `sealedFormat`, say
once which connections need the person to connect again, and leave the old values until they have. This is a
choice and not a law of nature: Electron's own key is in the same keyrings under Chromium's names, and its
format is public, so an importer could be written. It would be one per system, each with a permission question
of its own, for a handful of values a person can enter again.

**Risks.**

- *`secret-tool` is often not installed.* Ubuntu has the keyring but puts the command in `libsecret-tools`,
  which nothing installs by default; it was missing on the machine this was written on. Electron reached the
  keyring through the library. So, as planned, many Linux desktops will fall back to the key file, and would
  lose saved deploy links and the Claude key altogether under `keyFile: 'refused'`. Either the packages depend on
  `libsecret-tools`, or a small D-Bus client takes the command's place behind `Keyring`.
- On macOS the keychain item is made by `security`, so any program of the person's can read it through
  `security` without a question. Electron's item asked.

## `utilityFork`

**Replaces** `utilityProcess.fork` for the code editor's intelligence, the project's Prettier and the font reader.

**Interface.** `nodeUtility.fork(module, args, options)` gives `{ pid, stdout, stderr, postMessage, on('message'), once('exit'), kill }`.
It is accepted by `intelligenceProcess`, `formatInUtilityProcess` and `utilityReaderChild` as they are written.

**Behaviour.** `child_process.fork` with structured cloning. A preload (`utilityParentPort.ts`) gives the child
`process.parentPort`, so the child scripts are unchanged. `--js-flags=…` is unwrapped into Node's flags.
`serviceName` is the process's title. `kill` is SIGKILL, since what runs there may be the project's code in a loop.
A child ends when its server does.

**Bun.** The children are Bun processes and ignore `--max-old-space-size`. There only the callers' time limits, and
the intelligence process's watch on its own memory, hold a runaway.

**Risks.** The preload is found beside the module, so a bundler must keep it as a file of its own.

## `imageOps`

**Replaces** `nativeImage` in `attachmentThumbnail.ts` and in the snapshot of `appDataHandlers.ts`. The dock icon in
`main.ts` goes with the window.

**Interface.** `readImage(bytes): Promise<Result<HostImage, ImageFailure>>`, with `getSize()`, `resize({ width })`, `toPNG()` and
`toJPEG(quality)` as `NativeImage` has them, the last two returning promises.

**Behaviour.** The same on every system. `sharp` is loaded by the first picture, never by importing the module.
Sizes are those of `nativeImage` for the same widths; the bytes differ, as the encoders do. Two changes on
purpose: a photo is turned as its camera says, and see-through becomes white in a JPEG, where it was black.
WebP, GIF and AVIF are read too.

**Risks.** `attachmentThumbnail` becomes asynchronous, and so do its callers.

## `headlessCapture`

**Replaces** the hidden windows of `project/thumbs.ts` and `handlers/auditMeasure.ts`.

**Interface.** `createHeadlessCapture()` gives `browser()`, `picture({ url, imageWidth })` and `measure({ url, atStart, report })`. Each
answers a `Result` whose failure is `no-browser` (with the places looked in), `launch`, `page` or `timeout`.
Below it, `withHeadlessPage(work, visit)` gives a page with `load`, `evaluate`, `runAtStart` and `picture`.

**Wiring.** `thumbs.ts` keeps its fingerprints and files and calls `picture`. For the audits, pass
`OBSERVE_LONG_TASKS` as `atStart` and `MEASURE` as `report`, and use `value.report`. (`auditMeasure.ts`'s own `measurePage`
was run unchanged over a `HeadlessPage` dressed as its window, and gave a complete report.) `value.paint` has LCP, CLS and blocking time from observers that are there
before the page's first script.

**Behaviour.** Chrome, Chromium, Edge or Brave, in the usual places of each system, snaps and Flatpaks included;
`WEBSTUDIO_BROWSER` names one by its path and is then the only one tried. The browser is driven over pipes
(`--remote-debugging-pipe`) and not a port: no other program can reach it, and it ends itself when they close.
One browser runs at a time, started for each piece of work, which adds about half a second. On error, timeout,
exit and SIGTERM it is asked to close and then killed with everything it started, and its temporary profile is
removed. After a SIGKILL of the server the browser still ends; the profile is removed by the next one.

A Flatpak starts part of the browser through a service, outside the process group. The clean-up finds those
processes by the profile's name; a suite run caught one before it did.

**Risks.**

- The browser keeps its sandbox. `--no-sandbox` is never passed, since the page is a real site with other people's
  scripts. Where the system forbids it (root in a container, a browser unpacked by hand on Ubuntu 24.04), the
  answer is `launch` with the browser's words.
- Not run: a snap, and Windows, where ending the browser depends on `taskkill`. No process hooks run there when a
  console closes, and the closing pipes have to do it.
- While it runs, a browser takes some 300 MB. That belongs in the "full load" measurement of step 6.

## `nativeDialogs`

**Replaces** `dialog.showOpenDialog` where no shell is attached: the server's half of a folder browser. The interface's
half does not exist yet. No desktop dialog program is started.

**Interface.** `listFolderPage({ folder, cursor?, pageSize?, show?, hidden? })` gives `{ folder, parent, entries, entryCount, cursor }`; an
entry has its name, path, kind (for a link, its target's), whether it is a link or hidden, size and time.
`pickerPlaces()` gives the home folder, `/` or the Windows drives, and mounted volumes.

**Behaviour.** Folders first, then names in reading order. Any number of entries: a folder of a million gave its first
page in 8 seconds and the next in 9 ms, and never held the server for more than 10 ms (under Bun up to 0.5 s). A
cursor is a place in the order and not a count, so it survives changes to the folder and a restart. An entry that
cannot be read is listed without its details. Hidden means a leading dot, and on Windows the hidden attribute too.

**Risks.** macOS's own hidden flag (`~/Library`) is not seen by Node, so such folders are shown. Windows' network
folders show their hidden files. The server hands out names from the whole disk, so this belongs behind the
session's token like every other route.

## `singleInstance`

**Replaces** `requestSingleInstanceLock` and the `second-instance` event.

**Interface.** `claimInstance({ userData, address })` gives `{ kind: 'held', lock }` or `{ kind: 'running', instance }`;
`handOff(instance, { arguments, workingDirectory })`; `answerInstanceRequest(instance, request)` for the server's
listener at `INSTANCE_PATH`; `runningInstance(userData)`. The file format and the protocol are at the top of
[the module](../../electron/host/node/singleInstance.ts), for the launcher in `desktop/` to share.

**Behaviour.** The same on every system. Listen first, then claim with the address. The file appears whole or not
at all. A lock is stale when its process is gone, its port refuses, something else answers there, or nothing
answers for 5 seconds. Taking a stale one over is done by one launch at a time. The secret is never sent: both
sides prove that they can read the file.

**Risks.** A server held up for more than 5 seconds loses its lock; `lock.isHeld()` lets it notice, and nothing calls that
yet. Two containers that share a home folder do not see each other's processes and would each take the lock. The
path must be reachable without the session's token, since a proof takes its place.

## `hostPaths` (runtime paths)

**Replaces** `app.getPath('userData' | 'logs')` and `app.getVersion()`.
The task calls it `runtimePaths`; that file name is taken in `electron/lib/`, and names are unique within `electron/`.

**Interface.** `appFolders()` gives `{ userData, cache, logs }`; `appVersion()` reads package.json.

**Behaviour.** Electron's rules for an app named "Webstudio": `~/.config/Webstudio` (or `$XDG_CONFIG_HOME`),
`~/Library/Application Support/Webstudio`, `%APPDATA%\Webstudio`. Existing settings and project lists are found where they are.
`cache` is new, in each system's own place.

**Risks.** `app.getPath('documents')`, where new projects are made (`main.ts`, `projectsRoot`), has no replacement here: it
was not in the list for this work, and it needs one (`user-dirs.dirs` on Linux, the known folder on Windows, which
OneDrive moves). `--user-data-dir` on the command line, which Electron honours, is not read either.
`appVersion` finds package.json four folders above the built module; a bundled server passes its path.
