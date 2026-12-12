import { checkFileAgainstHead } from './check.mjs';
import { editedFiles, feedbackMessage } from './feedback.mjs';

const EDIT_TOOLS = new Set(['edit', 'write', 'multiedit', 'patch', 'apply_patch']);

export function openCodeFeedback(cwd) {
  const reportedBySession = new Map();
  return (tool, args, sessionID) => {
    if (!EDIT_TOOLS.has(tool)) return;
    const results = editedFiles(args, cwd).map((file) => checkFileAgainstHead(file));
    const session = String(sessionID ?? '');
    if (!reportedBySession.has(session)) reportedBySession.set(session, new Map());
    return feedbackMessage(results, reportedBySession.get(session));
  };
}
