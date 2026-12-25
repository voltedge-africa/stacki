// Where each scrolled region stands (the panels, the Navigator, a chat's transcript), named by its place in the
// document, which the same editor in the same state builds again.

export interface KeptScroll {
  readonly path: string;
  readonly top: number;
  readonly left: number;
}

function pathOf(element: Element): string {
  const steps: string[] = [];
  for (let at: Element = element; at.parentElement !== null && at !== at.ownerDocument.body; at = at.parentElement) {
    steps.push(`${at.localName}:nth-child(${String([...at.parentElement.children].indexOf(at) + 1)})`);
  }
  return ['body', ...steps.reverse()].join('>');
}

export function readScrolls(page: Document): KeptScroll[] {
  return [...page.body.querySelectorAll('*')]
    .filter((element) => element.scrollTop !== 0 || element.scrollLeft !== 0)
    .map((element) => ({ path: pathOf(element), top: element.scrollTop, left: element.scrollLeft }));
}

/** Puts each region back where it can be by now. Returns those still to do (not drawn yet, or not as long yet). */
export function writeScrolls(page: Document, scrolls: readonly KeptScroll[]): readonly KeptScroll[] {
  return scrolls.filter(({ path, top, left }) => {
    const element = page.querySelector(path);
    if (element === null) {
      return true;
    }
    element.scrollTop = top;
    element.scrollLeft = left;
    return Math.abs(element.scrollTop - top) > 1 || Math.abs(element.scrollLeft - left) > 1;
  });
}
