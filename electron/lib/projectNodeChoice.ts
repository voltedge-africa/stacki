// Which Node a site's own programs run on: the one the app is packaged with, or the site's.
//
// Why the app's own when it can: the kernel holds the code and read-only data of one binary file once, however many
// processes run it, and two files of the very same Node twice. So a dev server on the server's own binary costs the
// computer about 25 MB less than one on an identical Node installed elsewhere.
//
// The rule that matters more: a site builds with the Node its owner chose. The app's is used only when it is the same
// major version (the same native-module interface) as the computer's and nothing the project says points elsewhere.
// Whatever cannot be read is taken to point elsewhere.

export interface NodeBinary {
  readonly bin: string;
  /** `process.versions.node`; absent when the binary would not say. */
  readonly version: string | undefined;
}

export interface ProjectNodeFacts {
  /** The binary this server runs on, when it is a plain Node that can be given to others. */
  readonly bundled: (NodeBinary & { readonly version: string }) | undefined;
  /** The Node the site would run on otherwise: the computer's, as asked from the project's folder. */
  readonly found: NodeBinary | undefined;
  /** Versions the project names one by one: `.nvmrc`, `.node-version`, Volta's, an installed `node` package. */
  readonly pins: readonly { readonly source: string; readonly version: string }[];
  /** `engines.node` of the project's package.json. */
  readonly engines: string | undefined;
}

export type ProjectNodeChoice =
  | { readonly kind: 'bundled'; readonly bin: string; readonly reason: string }
  | { readonly kind: 'project'; readonly bin: string; readonly reason: string }
  | { readonly kind: 'none' };

export function chooseProjectNode(facts: ProjectNodeFacts): ProjectNodeChoice {
  const { bundled, found, pins, engines } = facts;
  const keep = (reason: string): ProjectNodeChoice => (found === undefined ? { kind: 'none' } : { kind: 'project', bin: found.bin, reason });
  if (bundled === undefined) {
    return keep('the app has no Node of its own to lend');
  }
  const major = majorOf(bundled.version);
  if (found !== undefined && (found.version === undefined || majorOf(found.version) !== major)) {
    return keep(`the computer's Node is ${found.version ?? 'of a version it would not say'}, the app's is ${bundled.version}`);
  }
  const otherPin = pins.find((pin) => majorOf(pin.version) !== major);
  if (otherPin !== undefined) {
    return keep(`${otherPin.source} asks for ${otherPin.version}, the app's Node is ${bundled.version}`);
  }
  if (engines !== undefined && !rangeAllows(engines, bundled.version)) {
    return keep(`engines.node is "${engines}", the app's Node is ${bundled.version}`);
  }
  const beside = found === undefined ? 'the computer has none' : `the computer's is ${found.version ?? ''}, the same major version`;
  return { kind: 'bundled', bin: bundled.bin, reason: `the app's Node ${bundled.version}: ${beside}` };
}

/** The major number a version or a pin starts with; a word (`lts/iron`, `latest`) has none. */
function majorOf(version: string): number | undefined {
  const match = /^\s*v?(\d+)(?:\.|\s*$)/.exec(version);
  return match === null ? undefined : Number(match[1]);
}

type Version = readonly [number, number, number];

/** Whether an `engines.node` range surely admits the version. A form not read here answers no. */
export function rangeAllows(range: string, version: string): boolean {
  const current = partsOf(version);
  if (current === undefined) {
    return false;
  }
  return range.split('||').some((alternative) => {
    const comparators = alternative
      .replace(/(>=|<=|>|<|=|\^|~)\s+/g, '$1')
      .trim()
      .split(/\s+/)
      .filter((each) => each !== '');
    return comparators.every((comparator) => admits(comparator, current.numbers));
  });
}

function admits(comparator: string, current: Version): boolean {
  if (comparator === '*') {
    return true;
  }
  const [, operator = '', rest = ''] = /^(>=|<=|>|<|=|\^|~)?v?(.*)$/.exec(comparator) ?? [];
  const bound = partsOf(rest);
  if (bound === undefined) {
    return false;
  }
  const { numbers, written } = bound;
  // How the version stands against the bound, in the places the bound names: `22` speaks for every 22.
  let order = 0;
  for (let place = 0; place < written && order === 0; place += 1) {
    order = Math.sign((current[place] ?? 0) - (numbers[place] ?? 0));
  }
  switch (operator) {
    case '>=': {
      return order >= 0;
    }
    case '>': {
      return order > 0;
    }
    case '<=': {
      return order <= 0;
    }
    case '<': {
      return order < 0;
    }
    case '^': {
      return current[0] === numbers[0] && order >= 0;
    }
    case '~': {
      return current[0] === numbers[0] && (written < 2 || current[1] === numbers[1]) && order >= 0;
    }
    default: {
      return order === 0;
    }
  }
}

/** `22`, `22.x`, `22.1.0`: the numbers, and how many of the three were written. */
function partsOf(text: string): { readonly numbers: Version; readonly written: number } | undefined {
  const match = /^v?(\d+)(?:\.(\d+|x|X|\*))?(?:\.(\d+|x|X|\*))?$/.exec(text.trim());
  if (match === null) {
    return undefined;
  }
  const numbers: number[] = [];
  for (const part of [match[1], match[2], match[3]]) {
    if (part === undefined || !/^\d+$/.test(part)) {
      break;
    }
    numbers.push(Number(part));
  }
  return { numbers: [numbers[0] ?? 0, numbers[1] ?? 0, numbers[2] ?? 0], written: numbers.length };
}
