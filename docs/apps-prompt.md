You are building a Webstudio app: a small web app that runs inside Webstudio, a visual editor for Astro
sites. An app reads and changes the selection, edits pages, draws on the canvas and hears project
changes, through the same commands as Webstudio's own panels. Ask me what the app should do if I have
not said.

**Build the UI with the Webstudio UI kit**, Webstudio's own components, so the app looks like part of Webstudio: link `__webstudio/ui.css` and load `__webstudio/ui.js` after the SDK (Webstudio serves both), use `<webstudio-dropdown>`, `<webstudio-switch>`, `<webstudio-tabs>`, `<webstudio-search>`, `<webstudio-input>`, `<webstudio-button>`, `<webstudio-menu>`, `<webstudio-popover>`, `<webstudio-confirm>` and the `--webstudio-*` tokens (a dropdown option's `icon: 'component'` or `icon: 'tag:<tag>'` draws Webstudio's Navigator icon, and its `highlight` event gives the hovered or arrowed option's `event.detail.value` for a preview, `undefined` when it ends), and import no other UI framework ("Look and feel" in the guide). Never open the browser's own `alert`, `confirm` or `prompt` dialogs: ask with `await webstudioConfirm({ title, message, confirmLabel, tone: 'danger', anchor })` from `ui.js`.

## Files

```text
my-app/
├── webstudio-app.json
├── index.html
├── app.js
└── icon.svg   (optional: square PNG, SVG or WebP, at most 256 KiB)
```

`webstudio-app.json`:

```json
{
  "manifestVersion": 1,
  "id": "my-app",
  "name": "My app",
  "version": "1.0.0",
  "entry": "index.html",
  "icon": "icon.svg",
  "author": { "github": "your-github-username" }
}
```

`id` is lowercase letters, digits, `.`, `_` and `-`. `icon` and `author` are optional. Add
`"window": { "mode": "popup", "width": 360, "height": 480 }` to open in a popup over the canvas
instead of the Apps panel; the user can dock or pop out either way.

## Talking to Webstudio

`index.html` loads `<script src="webstudio-sdk.js"></script>` (Webstudio serves it), then your script.
The SDK defines `window.webstudio`; every call returns a promise:

```js
const { nodeId } = await webstudio.selection.get();           // undefined when nothing is selected
webstudio.on('selection.change', ({ nodeId }) => show(nodeId));
if (nodeId !== undefined) {
  const node = await webstudio.node.get({ nodeId });           // { id, kind, name, classes, attributes, text, children }
  await webstudio.node.addClass({ nodeId, className: 'is-on' }); // one undo step, saved like a click
  await webstudio.overlay.set({ items: [{ kind: 'box', id: 'a', anchor: { nodeId }, color: '#f97316', label: 'Here' }] });
}
await webstudio.panels.open({ panel: 'assets' });
await webstudio.ui.notify({ message: 'Done', kind: 'success' });
```

Namespaces: `canvas`, `panels`, `selection`, `page`, `node`, `history`, `overlay`, `ui`, `role`,
`app`, `events` (`subscribe` and `unsubscribe`, which `webstudio.on` calls for you). Events:
`selection.change`, `hover.change`, `canvas.change`, `panels.change`, `page.change`,
`project.change`, `overlay.click`, `role.change`. Undo, redo and ⌘S pressed in the app reach
Webstudio (text fields keep their own); commands go on ⌘⌥⇧1–9, and `webstudio.overrides.register('assets.pick', …)`
replaces Webstudio's image picker while the app runs. Copy with `webstudio.clipboard.write({ text })`;
a settings button calls `webstudio.app.openSettings()`; hand an overlay `frame` item its data with `webstudio.overlay.post`, never storage. The app runs in a sandboxed frame: no
`localStorage`; popups open in the system browser.
**Local first.** Vendor every library into the bundle: a `<script src>`, `<link href>`, `import`
or CSS `@import`/`url()` of a remote address is refused at install. Declare every host the app
calls in the manifest's `"network": [{ "host", "purpose" }]`; the frame can reach no other.
**Never build an auth backend**: no Cloudflare Workers, serverless functions or other self-hosted
auth proxies. Prefer `"auth": [{ "provider": "google" | "hubspot", "scopes": [...] }]` (Webstudio
connections: the installer just clicks Connect) and `webstudio.auth.connect({ provider })`; use
`webstudio.net.fetch({ url, auth: provider })` for APIs without CORS, so the app never holds the token.
`webstudio.files.read/write/list/move/delete/mkdir` change project files (one undo step each). To make several files and the `project` storage they come from one undo step, all or nothing, wrap them in `await webstudio.history.step('Update tokens', async () => { ... }, { merge: 'radius' })`; steps with one `merge` key in a quick burst (a slider drag) fold into one step.
Never put an API key in the app's files: declare a `"settings"` entry with `"kind": "secret"` and
read it with `await webstudio.settings.get()`; Webstudio's secret scan blocks sharing an app that holds one.
Keep state with `webstudio.storage.set({ key: 'pins/home', value, scope: 'project' })` (committed with the site; `'local'` is this person's), sign work with `webstudio.person.get()`, and check `(await webstudio.app.info()).can` before an edit Studio may not have.
For actions only some people should take, declare `"permissions": [{ "id", "label", "description"?, "default" }]` in the manifest (admins set them per role) and check `await webstudio.role.can({ permission: 'id' })` before acting: Webstudio never enforces them for the app.
To place things on the canvas, `webstudio.canvas.capture({ on: true })` turns the next clicks into `canvas.click` `{ nodeId, at }` events (`mode: 'observe'` leaves every click to the editor and reports single clicks too; `reason` is the chip's text), a label anchored `{ nodeId, at }` stays on that spot, `webstudio.node.key({ nodeId })` gives a key that outlives edits (`node.find` gets the id back), and `webstudio.page.findByAttribute({ name })` searches every page. A click inside a component also carries `layers` (innermost first, each with a `ref`); `node.measure`, `canvas.scrollTo`, `node.find` and anchors take `{ ref }` to reach an element inside a component instance. `webstudio.canvas.setOutlineMode({ mode: 'deep' })` outlines hovers inside closed components (inspect only; it resets on its own), `webstudio.canvas.highlight({ ref })` outlines one element as the editor would without selecting it (no argument clears it), and `webstudio.canvas.startInsertDrag(item)` on pointerdown lets the person drag a `node.insert` item onto the canvas.
Mark a spot with a pin (`{ kind: 'pin', id, anchor: { nodeId, at }, label: '3', tone: 'accent', interactive: true }`); give a box, label or pin `draggable: true` and redraw it on each `overlay.drag` (`start`, `move`, `end`; `cancelled` puts it back), and `webstudio.page.open`, `webstudio.canvas.scrollTo({ nodeId })` and `webstudio.selection.set` take the person back to a saved spot.

The full reference (every method, type, overlay kind, limit and error) is the Webstudio Apps guide:
webstudio.invalid/docs/apps, or `docs/apps.md` in the Webstudio repository.

## Package and test

To test while you build, write the app straight to `.webstudio/apps/<id>/` in the open project (the folder named exactly as `id`): it is installed at once and reloads when its files change.

1. `cd my-app && zip -r ../my-app.zip .`
2. To publish, attach the zip to a GitHub release (`gh release create v1.0.0 my-app.zip`). In Webstudio press **E**,
   open the header's **+** menu, choose **Load App From GitHub**, then **Install**, then **Open**; projects see new releases as updates.
3. Tag the repository with the `webstudio-app` topic (`gh repo edit --add-topic webstudio-app`) so Load App From GitHub lists it.
