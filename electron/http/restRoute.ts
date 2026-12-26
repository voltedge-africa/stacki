// The editor's resting page (src/features/pageRest): what stands in the window while the editor's own page process is
// gone. It is a still of the editor — plain blocks for the chrome, the canvas's picture where the canvas was — and one
// small script that goes back to the editor at the first sign it is wanted: a pointer that moves, a key, a wheel, the
// window coming back, or the server's word (a changed file, a second launch, a link), which it hears by holding one
// request open. It has no framework and no bridge, because every byte of it is what a resting window costs.
//
// `isolate`: a stock shell cannot be told to start a fresh process, but its engine starts one for a document that
// isolates itself (Cross-Origin-Opener-Policy). Not sent otherwise: coming back from an isolated document leaves a
// spare process behind.
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { IpcEventChannel } from '../../shared/ipc/ipcEvents';
import { PAGE_ROUTES, REST_QUERY } from '../../shared/ipc/wireProtocol';
import { parseRestId, type RestStill } from '../../shared/ipc/restRecord';
import type { RestKeeper } from '../app/restKeeper';
import { sendStatus } from './fileResponse';

/**
 * The server's events that bring a resting editor back: what changes what the canvas shows, and a question only a page
 * can answer. A log line or a terminal's text is not among them.
 */
const WAKING_EVENTS: ReadonlySet<IpcEventChannel> = new Set<IpcEventChannel>([
  'assets:changed',
  'css:changed',
  'cms:changed',
  'page:maybe-changed',
  'dev:exit',
  'dev:restart',
  'dev:projectChange',
  'fs:changed',
  'files:changed',
  'host:ask',
]);

export function isWakingEvent(channel: IpcEventChannel): boolean {
  return WAKING_EVENTS.has(channel);
}

/** `/rest?id=…` and `/rest/wake?id=…`, for a caller that holds the session. */
export function answerRest(request: IncomingMessage, response: ServerResponse, url: URL, keeper: RestKeeper): void {
  let id: string;
  try {
    id = parseRestId(url.searchParams.get('id'));
  } catch {
    sendStatus(response, 400);
    return;
  }
  if (url.pathname === PAGE_ROUTES.restWake) {
    const leave = keeper.onWake(id, () => {
      response.writeHead(204, { 'Cache-Control': 'no-store' }).end();
    });
    request.on('close', leave);
    response.on('close', leave);
    return;
  }
  const record = keeper.peek(id);
  if (record === undefined) {
    // Nothing to stand in for: on to the editor.
    response.writeHead(303, { Location: '/', 'Cache-Control': 'no-store', 'Content-Length': '0' }).end();
    return;
  }
  const page = Buffer.from(restingDocument(id, record.still), 'utf8');
  response.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': String(page.length),
    'Cache-Control': 'no-store',
    ...(url.searchParams.has('isolate') ? { 'Cross-Origin-Opener-Policy': 'same-origin' } : {}),
  });
  response.end(request.method === 'HEAD' ? undefined : page);
}

function restingDocument(id: string, still: RestStill): string {
  const blocks = still.blocks.map((block) => `<i style="${placed(block)};background:${colour(block.color)}"></i>`).join('');
  const canvas = still.canvas;
  const picture =
    canvas?.picture !== undefined && canvas.picture.startsWith('data:image/')
      ? `<img alt="" src="${attribute(canvas.picture)}" style="${placed(canvas)}">`
      : '';
  return `<!doctype html><html><meta charset="utf-8"><title>Voltedge Webstudio</title><style>html,body{margin:0;overflow:hidden;background:${colour(
    still.background,
  )}}i,img{position:fixed;display:block}</style><body>${blocks}${picture}<script>${restingScript(id)}</script>`;
}

function placed(box: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }): string {
  return `left:${String(box.x)}px;top:${String(box.y)}px;width:${String(box.width)}px;height:${String(box.height)}px`;
}

/** A computed colour and nothing that could end the declaration or the attribute. */
function colour(value: string): string {
  return /^[\w#(),.%/ -]*$/.test(value) ? value : 'transparent';
}

function attribute(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
}

// A press is kept in the window's session storage, and the editor presses there again once it stands
// (src/features/pageRest/restReturn.ts REST_PRESS_KEY). A pointer that only rests over the window sends one move as the
// page loads, so it takes a second, different place to count as a move.
function restingScript(id: string): string {
  const back = `/?${REST_QUERY}=${id}`;
  return `(()=>{let gone=false,at;const back=()=>{if(!gone){gone=true;location.replace(${JSON.stringify(back)})}};
addEventListener('pointermove',e=>{const here=e.screenX+','+e.screenY;if(at!==undefined&&at!==here)back();at=here});
addEventListener('pointerdown',e=>{try{sessionStorage.setItem('webstudio.rest.press',JSON.stringify({x:e.clientX,y:e.clientY}))}catch{}back()});
for(const name of ['keydown','wheel','touchstart','dragenter'])addEventListener(name,back,{passive:true});
let left=false;addEventListener('blur',()=>{left=true});addEventListener('focus',()=>{if(left)back()});
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')back()});
const listen=()=>fetch(${JSON.stringify(`${PAGE_ROUTES.restWake}?id=${id}`)},{cache:'no-store'}).then(a=>{if(a.status===204)back();else setTimeout(listen,2000)},()=>setTimeout(listen,2000));listen()})()`;
}
