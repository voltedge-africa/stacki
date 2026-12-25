// The fixture behind the browser suite of the Apps API (test/electron/http/browserApps.test.ts): asked by its parent's
// message, it makes one call and says what came back; it also says which events it heard.
const heard = [];
for (const name of ['selection.change', 'project.change', 'command.run', 'overlay.click', 'canvas.change', 'overlay.message']) {
  stacki.on(name, (data) => heard.push({ name, data }));
}

const say = (value) => window.parent.postMessage({ suiteAnswer: value }, '*');

/** What the kit drew: its elements are real controls in Stacki's own style, not the browser's. */
const kit = () => {
  const button = document.querySelector('#again button');
  return {
    tabs: document.querySelectorAll('stacki-tabs [role]').length,
    dropdown: document.querySelector('stacki-dropdown')?.textContent.includes('Second') ?? false,
    switched: document.querySelector('stacki-switch [role="switch"], stacki-switch input') !== null,
    buttonFill: button === null ? 'missing' : getComputedStyle(button).backgroundColor,
    panelToken: getComputedStyle(document.documentElement).getPropertyValue('--stacki-bg-panel').trim(),
  };
};

window.addEventListener('message', async (event) => {
  const ask = event.data?.suiteCall;
  if (ask === undefined) {
    return;
  }
  try {
    const value =
      ask.method === 'suite.heard'
        ? heard
        : ask.method === 'suite.kit'
          ? kit()
          : ask.method === 'suite.file'
            ? await (await fetch(ask.params.path)).text()
            : ask.method === 'suite.answerPick'
              ? // The SDK's own helper: it registers, hears Stacki's request and resolves it with what the handler gives.
                await stacki.overrides.register('assets.pick', () => ({ kind: 'picked', url: ask.params.url }))
              : await stacki.request(ask.method, ask.params);
    say({ id: ask.id, ok: true, value });
  } catch (error) {
    say({ id: ask.id, ok: false, code: error.code, message: error.message });
  }
});
document.getElementById('state').textContent = 'Ready';
say({ id: 'ready', ok: true });
