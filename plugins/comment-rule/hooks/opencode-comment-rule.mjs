import { openCodeFeedback } from '../lib/opencode-feedback-core.mjs';

export const CommentRuleFeedback = async (context) => {
  const feedback = openCodeFeedback(context?.directory || process.cwd());
  return {
    'tool.execute.after': async (input, output) => {
      try {
        if (typeof output?.output !== 'string') return;
        const message = feedback(input?.tool, input?.args, input?.sessionID);
        if (message) output.output = `${output.output}\n\n${message}`;
      } catch (error) {
        console.warn('[comment-rule] OpenCode feedback failed', error);
      }
    },
  };
};
