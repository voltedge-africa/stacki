// What the log keeps of a publish's unexpected fault: its name, the first line of its message and its stack frames,
// with anything that could be a secret taken out. A failed command's message goes on to repeat its arguments and
// output, so only the first line is kept.

const MESSAGE_CHARS_MAX = 500;
const SECRET_NAME = /TOKEN|SECRET|PASSWORD|PASSWD|_KEY$|APIKEY|CREDENTIAL|AUTH/i;
// Shorter values than this are flags and names ("1", "true"), and replacing them would shred the message.
const SECRET_VALUE_CHARS_MIN = 8;

const PATTERNS: readonly (readonly [RegExp, string])[] = [
  // Any web address: a deploy link is one, and others can carry a credential.
  [/\b(?:https?|wss?|ssh|git):\/\/[^\s'"`)]+/gi, '[address]'],
  [/\b(?:ghp_|gho_|ghu_|ghs_|github_pat_|sk-|xox[bap]-|nfp_)[A-Za-z0-9_-]{8,}/g, '[token]'],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [token]'],
  [/(--(?:token|auth)[= ])\S+/gi, '$1[token]'],
  [/((?:token|secret|password|authorization|api[_-]?key)["']?\s*[:=]\s*["']?)[^\s"',}]{8,}/gi, '$1[token]'],
  // A long run of letters and digits with no spaces is how provider tokens look.
  [/\b(?=[A-Za-z0-9_-]*[0-9])(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{24,}\b/g, '[token]'],
];

export function redactSecrets(text: string, environment: NodeJS.ProcessEnv = process.env): string {
  let cleaned = text;
  for (const [name, value] of Object.entries(environment)) {
    if (value !== undefined && value.length >= SECRET_VALUE_CHARS_MIN && SECRET_NAME.test(name)) {
      cleaned = cleaned.split(value).join('[token]');
    }
  }
  for (const [pattern, replacement] of PATTERNS) {
    cleaned = cleaned.replace(pattern, replacement);
  }
  return cleaned;
}

export function faultForLog(error: unknown): string {
  if (!(error instanceof Error)) {
    return redactSecrets(firstLine(String(error)));
  }
  // Stack frames name this app's own files and functions. The stack opens with the message, whose own lines can read
  // like frames, so only what follows it counts; a stack without the message as it is now gives none.
  const stack = error.stack ?? '';
  const messageStart = stack.indexOf(error.message);
  const after = messageStart === -1 ? '' : stack.slice(messageStart + error.message.length);
  const frames = after.split('\n').filter((line) => /^\s+at /.test(line));
  return [`${error.name}: ${redactSecrets(firstLine(error.message))}`, ...frames].join('\n');
}

function firstLine(text: string): string {
  return (text.split('\n')[0] ?? '').slice(0, MESSAGE_CHARS_MAX);
}
