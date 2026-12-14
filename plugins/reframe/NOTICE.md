# Notice

Both skills in this plugin are copied from pstack.

- Upstream repository: https://github.com/cursor/plugins
- Upstream paths: `pstack/skills/reframe/SKILL.md` and `pstack/skills/sharpen/SKILL.md`
- Upstream commit: `0a7e681e52d45436846fd182ca728e7d5b5f7435`
- Copyright (c) 2026 Lauren Tan, licensed under the MIT License. The full
  license text is in [LICENSE-PSTACK](LICENSE-PSTACK), copied from the upstream
  `pstack/LICENSE` at that commit.

## Changes

The two SKILL.md files are unchanged. This plugin adds a Codex
`agents/openai.yaml` for each skill that turns off implicit invocation. That
matches upstream's `disable-model-invocation: true`, so both run only when the
user names them.
