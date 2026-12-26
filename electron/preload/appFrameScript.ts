// What a Webstudio app's document runs besides its own scripts in a browser (electron/handlers/appsHandlers.ts puts it in
// the document's head). In Electron the window can be photographed with the app in it, and the application menu has its
// keys wherever focus is. In a browser the app's frame is a document of an origin of its own, so it draws itself when
// the page asks for a picture, and passes on a menu key the app had no use for.
import { reportPageActivity } from './frameActivity';
import { installFrameDrawing } from './frameDrawing';
import { forwardMenuKeys } from './frameMenuKeys';

// Only in a frame. What the app shows comes from its bundle, which the frame can read itself.
if (window.parent !== window) {
  forwardMenuKeys('after-the-page');
  installFrameDrawing(async () => undefined);
  // A person using the app is using the editor: it stays awake (frameActivity.ts).
  reportPageActivity();
}
