# DevOps and infrastructure

Load for infrastructure as code (Terraform, OpenTofu, Pulumi, CDK), Kubernetes and Helm,
containers, CI/CD workflows and observability config. Trace one change from merge to
production and back (commit → CI → artifact → deploy → health gate → traffic →
rollback), then one credential from storage to every place it can be read.

## Silent failures and bugs

- **Rollback that does not work.** A destructive migration before the new version is
  healthy; images tagged `latest`, so the previous version cannot be redeployed; an
  undocumented manual rollback step; feature flags with no off path.
  PROVEN: the pipeline definition, quoted, orders the destructive migration ahead of the
  health gate. Whether a past rollback failed because of it is a separate claim.
- **Over-broad permissions.** Wildcard IAM actions or resources; CI tokens with write on
  every repo or environment; `pull_request_target` checking out untrusted code with
  secrets in scope; cluster-admin service accounts; privileged or root containers with
  host mounts.
  PROVEN: the policy or workflow file, quoted with the exact grant: the file is the
  defect. That the grant was used, or that a boundary policy fails to narrow it, is SUSPECTED.
- **Secrets exposure.** Secrets in history, `.env`, Terraform state, build args or image
  layers; secrets echoed in CI logs; long-lived keys where OIDC or workload identity
  exists. PROVEN: a scanner hit, value redacted.
- **Drift and state.** Local or unlocked state; hand-changed resources drifting from
  code; `ignore_changes` hiding real drift; no `prevent_destroy` on stateful resources;
  unpinned modules. SUSPECTED until a `terraform plan` (a decision-batch item) shows it.
- **CI that passes on failure.** `continue-on-error`, `|| true`, unchecked pipes; required
  checks skipped by path filters; actions pinned by tag instead of SHA; caches keyed so a
  stale or poisoned cache is reused.
- **Probes that lie.** Health or readiness checks that only confirm the process is up;
  missing resource limits; unpinned base images.
- **Observability blind spots.** Alerts only on infrastructure, none on user-facing errors
  or latency; constantly firing alerts everyone ignores; dashboards for deleted services.

## Workslop traps

- **Over-engineering.** Kubernetes, a service mesh or multi-region for one small app that
  a managed container or app platform would run; a module wrapping a single resource;
  Helm charts templating everything for one consumer; environments nobody deploys.
- **Reinvented wheels.** Bash deploy scripts beside the platform's native deploy;
  homegrown secret sync instead of the cloud secret manager or OIDC; wrappers that
  re-implement Terraform workspaces; custom health pollers instead of managed monitors.
- **Over-testing.** Policy tests duplicating an installed scanner; snapshot tests of
  rendered manifests that churn on every version bump; real-infrastructure tests on every
  pull request where `validate` plus a policy check would catch the same class.
- **Builder toil.** Deploys needing console clicks; CI that cannot run locally; per-env
  copy-paste instead of one parameterized definition.
- **Dead weight.** Workflows for retired services, unused variables and outputs, orphaned
  DNS records, and commented-out resources (a landmine: uncommenting recreates them).

## Track 1 smells

- An agent's `terraform apply`, `kubectl` or deploy command blocked or reverted, again:
  a missing plan-only default or approval gate, not a reminder.
- CI reruns hoping for green: flaky jobs — route a dedicated sweep to `ci-audit`.
- Credentials requested or pasted into sessions: a missing secret-manager path.
- Corrections about the current environment, cluster context or account.

## Static checks (read-only)

```bash
git ls-files | grep -E '\.(tf|tfvars|hcl)$|(^|/)(Dockerfile|docker-compose[^/]*\.ya?ml)$|\.github/workflows/|charts/|k8s/' | head -60
terraform fmt -check -recursive                           # no init, no state
# Actions not pinned to a full commit SHA (local ./ actions excluded; docker:// needs a sha256 digest)
git grep -nE "^[[:space:]]*(-[[:space:]]+)?['\"]?uses['\"]?[[:space:]]*:" -- '.github/workflows/*' '*action.yml' '*action.yaml' \
  | grep -vE "@([0-9a-f]{40}|sha256:[0-9a-f]{64})['\"]?[[:space:]]*(#.*)?$" | grep -vE "uses['\"]?[[:space:]]*:[[:space:]]*['\"]?\./"
git grep -nE 'pull_request_target|continue-on-error: *true|\|\| true' -- '.github/workflows/*'
# Wildcard grants in JSON, HCL and YAML, as a string or a list on one line: "*", "s3:*"
git grep -nE "\"?([Nn]ot)?([Aa]ctions?|[Rr]esources?)\"?[[:space:]]*[:=][[:space:]]*\[?[^]]*['\"]{1}([A-Za-z0-9-]+:)?\*['\"]" -- '*.json' '*.tf' '*.hcl' '*.yaml' '*.yml' '*.ts' '*.py' | cut -c1-200 | head -40
# The same grants inside multi-line lists: read the statement around each hit
git grep -nE "^[[:space:]]*(-[[:space:]]*)?['\"]{1}([A-Za-z0-9-]+:)?\*['\"],?[[:space:]]*$" -- '*.json' '*.tf' '*.hcl' '*.yaml' '*.yml' | head -40
hadolint Dockerfile                                       # if installed
gitleaks detect --no-banner --redact                      # if installed; always --redact
```

`terraform validate` needs `terraform init`, which downloads providers and writes
`.terraform/`: run it in a copy outside the repo, or skip it. A `terraform plan` reads
real state with real credentials: list it as a decision-batch item. Never run `apply`,
`destroy`, deploys, `kubectl` mutations or secret reads to prove a bug.

## Do not flag

- Broad permissions on a sandbox account that is isolated and documented as such.
- Tag-pinned actions from the platform owner when the team's policy explicitly allows it.
- Redundant alerts on tier-one paths.
