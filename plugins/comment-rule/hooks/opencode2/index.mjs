import { openCodeFeedback } from '../../lib/opencode-feedback-core.mjs';

// OpenCode normally derives visible content from output when no content was supplied.
function contentParts({ content, output }) {
  if (typeof content === 'string') return [{ type: 'text', text: content }];
  if (content?.length) return content;
  if (output === undefined) return [];
  return [{ type: 'text', text: typeof output === 'string' ? output : JSON.stringify(output) }];
}

export default {
  id: 'comment-rule',
  async setup(ctx) {
    const feedback = openCodeFeedback(ctx.location.directory);
    await ctx.tool.hook('execute.after', (event) => {
      if (event.status !== 'completed') return;
      try {
        const message = feedback(event.tool, event.input, event.sessionID);
        if (!message) return;
        const content = [...contentParts(event.result), { type: 'text', text: message }];
        event.result = { ...event.result, content };
      } catch (error) {
        // A rejected after hook can interrupt the turn after the edit already succeeded.
        console.warn('[comment-rule] OpenCode feedback failed', error);
      }
    });
  },
};
