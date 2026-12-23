// @ts-check
// Type checking is opt-in per file (checkJs is off), so this rule is what keeps new files opted in.

/** @type {import('eslint').Rule.RuleModule} */
export default {
  meta: {
    type: 'problem',
    docs: { description: 'require // @ts-check as the first comment of a file' },
    schema: [],
    messages: { missing: 'Start the file with // @ts-check, as its first comment.' },
  },
  create: (context) => ({
    Program(node) {
      const first = context.sourceCode.getAllComments().find((comment) => String(comment.type) !== 'Shebang');
      if (first?.type !== 'Line' || first.value.trim() !== '@ts-check') context.report({ node, messageId: 'missing' });
    },
  }),
};
