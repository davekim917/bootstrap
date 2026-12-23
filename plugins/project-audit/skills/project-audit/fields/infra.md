# Infrastructure, deploys and monitoring

Easy to miss:

- **Alerts on machines only,** none on errors or latency a person would notice; alerts that always fire
  and nobody reads.
- **No way back.** A rollback that needs an unwritten manual step; a feature flag with no off path.
- **Credentials.** Long-lived cloud keys where OIDC works; CI tokens that can write everywhere; wildcards
  in IAM policies, multi-line lists and `NotAction` included; secrets echoed in CI logs.
- **CI caches** keyed so a stale one is reused.
- **Over-built.** A cluster, service mesh or second region for one small app; a hand-written deploy script
  or secret sync beside the platform's own.

The quoted policy proves the grant, not that it was used or that nothing narrows it.

`terraform plan` reads real state with real credentials: don't run it, name it as the check that would
settle the finding. `terraform validate` needs `init`, which writes and downloads: only in a copy.

Not a finding: broad rights on an isolated sandbox account documented as one; actions pinned by tag where
the team's policy allows it.
