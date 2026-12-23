# Infrastructure, deploys and monitoring

Easy to miss:

- **Alerts on machines only,** none on errors or latency a person would notice; alerts that always fire
  and nobody reads.
- **No way back.** A rollback that needs an unwritten manual step; a feature flag with no off path.
- **CI caches** keyed so a stale one is reused.
- **Over-built.** A cluster, service mesh or second region for one small app; a hand-written deploy script
  or secret sync beside the platform's own.

`terraform plan` reads real state with real credentials: don't run it, name it as the check that would
settle the finding. `terraform validate` needs `init`, which writes and downloads: only in a copy.

Not a finding: actions pinned by tag where the team's policy allows it. Rights and secrets belong to a
security audit.
