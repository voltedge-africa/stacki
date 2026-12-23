// What the stand-in agents (fakeAdapter.mts, fakeGeminiAgent.mts, fakeOpenCodeAgent.mts) read from the host: one
// JSON-RPC message per line, checked here once so that each stand-in handles named fields rather than raw JSON.

export type JsonObject = Readonly<Record<string, unknown>>;

export interface PromptBlock {
  readonly type: string;
  /** Empty for a block that is not text. */
  readonly text: string;
}

/** A name and a value the host hands to an MCP server: an environment variable or a header. */
interface NamedValue {
  readonly name: string;
  readonly value: string;
}

export interface McpServer {
  readonly name: string;
  readonly type: string | undefined;
  readonly values: readonly NamedValue[];
}

/** The parameters any of the stand-ins reads; a text the call did not carry is empty. */
export interface CallParams {
  readonly sessionId: string;
  readonly cwd: unknown;
  readonly cursor: unknown;
  readonly configId: string;
  readonly value: string;
  readonly modelId: string;
  readonly modeId: string;
  readonly prompt: readonly PromptBlock[];
  readonly mcpServers: readonly McpServer[];
  readonly clientCapabilities: unknown;
}

export type AgentMessage =
  | { readonly kind: 'answer'; readonly id: unknown; readonly result: JsonObject | undefined }
  | { readonly kind: 'call'; readonly id: unknown; readonly method: string; readonly params: CallParams; readonly rawParams: unknown };

export const isObject = (value: unknown): value is JsonObject => typeof value === 'object' && value !== null;

const textOf = (value: unknown): string => (typeof value === 'string' ? value : '');
const objectsOf = (value: unknown): readonly JsonObject[] => (Array.isArray(value) ? value.filter(isObject) : []);
const namedValuesOf = (value: unknown): readonly NamedValue[] => objectsOf(value).map((pair) => ({ name: textOf(pair['name']), value: textOf(pair['value']) }));

/** One line of the host's output, or undefined when it is no message. */
export function parseAgentMessage(line: string): AgentMessage | undefined {
  let message: unknown;
  try {
    message = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (!isObject(message)) {
    return undefined;
  }
  const { id, method, params, result } = message;
  if (typeof method !== 'string') {
    return { kind: 'answer', id, result: isObject(result) ? result : undefined };
  }
  const given: JsonObject = isObject(params) ? params : {};
  return {
    kind: 'call',
    id,
    method,
    rawParams: params,
    params: {
      sessionId: textOf(given['sessionId']),
      cwd: given['cwd'],
      cursor: given['cursor'],
      configId: textOf(given['configId']),
      value: textOf(given['value']),
      modelId: textOf(given['modelId']),
      modeId: textOf(given['modeId']),
      prompt: objectsOf(given['prompt']).map((block) => ({ type: textOf(block['type']), text: textOf(block['text']) })),
      mcpServers: objectsOf(given['mcpServers']).map((server) => ({
        name: textOf(server['name']),
        type: typeof server['type'] === 'string' ? server['type'] : undefined,
        values: [...namedValuesOf(server['env']), ...namedValuesOf(server['headers'])],
      })),
      clientCapabilities: given['clientCapabilities'],
    },
  };
}

/** Writes one message to the host. */
export function send(message: JsonObject): void {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
}

/** Tells the host something about a session: a chunk of text, a tool call, a changed option. */
export function update(sessionId: string, body: JsonObject): void {
  send({ method: 'session/update', params: { sessionId, update: body } });
}
