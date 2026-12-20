# WW*D Family Routing Eval Rubric

Evaluates whether the WW*D family's frontmatter descriptions route each request to one
owner. A router agent reads only the descriptions of `wwed`, `wwpd`, `wwdd`,
`analytics-verify` and `team-plan`, then names the owner of each prompt.

## What the case covers

- **Positives** for every skill: subtraction (`wwed`), app engineering (`wwpd`), data trust
  (`wwdd`), outbound-figure verification (`analytics-verify`), a multi-package technical
  plan (`team-plan`), and an off-topic prompt (`none`).
- **Decoys** that a loose description would misroute: `wwpd`'s generic phrases ("what's
  next?", "what does this mean?") asked about a model or a cohort curve must go to `wwdd`;
  an app's own database migration stays with `wwpd`; data words in a "should this exist?"
  question must go to `wwed`.

## Gates

Every prompt is a deterministic `output_matches` gate on its `P<n>: <skill>` line; no judge
runs. `evals/harness/wwd-routing.test.mjs` checks, without a model, that this case covers
every skill with positives and decoys, and that the descriptions keep their trigger
hygiene: no bare "data" in `wwpd`, generic triggers scoped to building software, mutual
negative boundaries, one shared Boundaries block, and aligned manifests and marketplaces.
