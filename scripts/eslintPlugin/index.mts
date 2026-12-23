// The stacki lint plugin: AGENTS.md rules that Oxlint does not ship. Each rule
// cites the section it enforces; docs/enforcement.md maps every AGENTS.md rule
// to the mechanism that checks it. The rules are written to ESLint's plugin
// API, which Oxlint loads (scripts/policy/lintConfig.mts) and which Studio's
// ESLint shares three of them through (studio/scripts/shared-source.json).
// Node's type stripping runs them, so there is no build step between editing a
// rule and running it.

import { boundInitializers } from './boundDeclarations.mts';
import { boundedRecursion } from './boundedRecursion.mts';
import { commentSentence, requireDisableReason } from './comments.mts';
import { naming } from './naming.mts';
import { noBooleanParameter } from './noBooleanParameter.mts';
import { fixedUserContentCapRule } from './noFixedUserContentCap.mts';
import { noNativeSelect } from './noNativeSelect.mts';
import { noNativeTitle } from './noNativeTitle.mts';
import { noNull } from './noNull.mts';
import { noRestrictedSyntax } from './noRestrictedSyntax.mts';
import { sourceLayers } from './sourceLayers.mts';
import { callbackLast, catchUnknown, divisionIntent, noCompoundAssert, noEnum, noOverloads, noPartialParameter, noUnboundedLoop } from './statements.mts';

export const rules = {
  'bounded-recursion': boundedRecursion,
  'callback-last': callbackLast,
  'catch-unknown': catchUnknown,
  'comment-sentence': commentSentence,
  'division-intent': divisionIntent,
  naming,
  'no-boolean-parameter': noBooleanParameter,
  'no-compound-assert': noCompoundAssert,
  'no-enum': noEnum,
  'no-fixed-user-content-cap': fixedUserContentCapRule(boundInitializers),
  'no-native-select': noNativeSelect,
  'no-native-title': noNativeTitle,
  'no-null': noNull,
  'no-overloads': noOverloads,
  'no-partial-parameter': noPartialParameter,
  'no-restricted-syntax': noRestrictedSyntax,
  'no-unbounded-loop': noUnboundedLoop,
  'require-disable-reason': requireDisableReason,
  'source-layers': sourceLayers,
} as const;

export default {
  meta: { name: 'eslint-plugin-stacki', version: '1.0.0' },
  rules,
};
