# sessions: mistakes agents keep repeating

What agents get wrong across this project's sessions over weeks. A look back at one feature is a
retro.

The retro skill owns both the reader and the rules for judging what it prints. Find
`read-sessions.mjs` (SKILL.md, "Scripts from sibling plugins"), then read the retro instructions in the
same skill folder: "Read the sessions", "Classify" and "Choose the highest level that works". Follow
them here with these differences:

- **Start it first,** in the background, before the other areas: on a busy machine it reads for many
  minutes. `--cwd` takes the repository's name, plus the other names its worktrees use. It matches
  part of a path, so check the folder list for other projects.
- **Window:** the last 14 days unless the person names one. The file limit counts before the folder
  filter: when it leaves files out, don't raise it. Run again with an empty `HOME` and one `--root` per
  folder of this project's sessions. Say what that misses, and which harnesses had no sessions.
- **Output:** no `retro.md` and no `/team` requests. Each class that happened in two or more
  sessions is one numbered finding: how often, in how many sessions, one short quote the script
  printed with nothing private in it, the cause, and the fix at the highest level that works.
- **Verify the cause in the repository.** A log shows that something went wrong, not why. Read the
  rule, script or check the finding blames before you list it, and drop classes already fixed since.

No sessions for this project, or no reader: say so under "not covered". Never read raw logs instead.

# Changes

Each approved finding is an ordinary change in the repository that owns the cause: one class per pull
request, with a check that fails on the past mistake.
