// ESLint's own `no-restricted-syntax`, which Oxlint does not ship: each option pairs a selector with
// the message its match reports. The policy bans type assertions, whole-file printing and
// asynchronous steps with it (scripts/policy/lintConfig.mts), so without this rule AGENTS.md
// non-negotiable 2 would hold only by review.

import type { TSESTree } from '@typescript-eslint/utils';
import type { RuleModule } from './ast.mts';

export interface RestrictedSyntax {
  readonly selector: string;
  readonly message: string;
}

export const noRestrictedSyntax: RuleModule<'restricted', readonly RestrictedSyntax[]> = {
  meta: {
    type: 'suggestion',
    docs: { description: 'Syntax a block of the lint policy bans, by selector.' },
    messages: { restricted: '{{message}}' },
    schema: {
      type: 'array',
      items: {
        type: 'object',
        properties: { selector: { type: 'string' }, message: { type: 'string' } },
        required: ['selector', 'message'],
        additionalProperties: false,
      },
    },
  },
  defaultOptions: [],
  create(context) {
    // Two bans may share a selector's text; each still reports its own message.
    const messages = new Map<string, string[]>();
    for (const { selector, message } of context.options) {
      messages.set(selector, [...(messages.get(selector) ?? []), message]);
    }
    return Object.fromEntries(
      [...messages].map(([selector, reported]) => [
        selector,
        (node: TSESTree.Node): void => {
          for (const message of reported) {
            context.report({ node, messageId: 'restricted', data: { message } });
          }
        },
      ]),
    );
  },
};
