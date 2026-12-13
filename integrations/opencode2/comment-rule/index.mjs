import { createRequire } from 'node:module';
import { loadTypeScript } from '../../../plugins/comment-rule/lib/lang/typescript.mjs';
import { checkFileAgainstHead } from '../../../plugins/comment-rule/lib/check.mjs';
import { editedFiles, feedbackMessage } from '../../../plugins/comment-rule/lib/feedback.mjs';

function changedFiles(event, cwd) {
  // Nested calls return structured output to the program. Only the outer result reaches the model.
  if (event.tool === 'execute') {
    const changes = event.result.metadata?.files ?? [];
    return [
      ...new Set(
        changes.flatMap(({ file, status }) =>
          status !== 'deleted' && typeof file === 'string' ? editedFiles({ path: file }, cwd) : [],
        ),
      ),
    ];
  }
  if (event.codemode) return [];
  if (event.tool === 'patch') return editedFiles({ patchText: event.input?.patchText }, cwd);
  if (event.tool === 'edit' || event.tool === 'write') return editedFiles({ path: event.input?.path }, cwd);
  return [];
}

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
    // The shared checker caches its first parser. Pin that cache before any workspace path reaches it.
    const bundled = createRequire(import.meta.url)('../../../plugins/comment-rule/node_modules/typescript');
    if (typeof bundled.createSourceFile !== 'function' || loadTypeScript(null) !== bundled) {
      throw new Error('OpenCode comment feedback requires the bundled TypeScript parser');
    }
    const reportedBySession = new Map();
    await ctx.tool.hook('execute.after', (event) => {
      if (event.status !== 'completed') return;
      try {
        const files = changedFiles(event, ctx.location.directory);
        if (!files.length) return;
        const prior = contentParts(event.result);
        const seen = reportedBySession.get(event.sessionID) ?? new Map();
        const message = feedbackMessage(files.map(checkFileAgainstHead), seen);
        if (!message) return;
        event.result = { ...event.result, content: [...prior, { type: 'text', text: message }] };
        reportedBySession.set(event.sessionID, seen);
      } catch (error) {
        // A rejected after hook can interrupt the turn after the edit already succeeded.
        console.warn('[comment-rule] OpenCode feedback failed', error);
      }
    });
  },
};
