---
title: CI and GitHub
description: Run offline rules in GitHub Actions and choose diff, PR, and comment modes deliberately.
section: Reference
order: 11
---

# CI and GitHub

Continuous integration (CI) runs saved rules on each change. Separate deterministic checks from live AI work so credentials, data transfer, and cost stay explicit.

## Install the CLI

If you run the CLI directly, install CodeRuler globally. The GitHub action installs the published npm package.

```sh
npm install -g @alex-dbs/coderuler
```

Commit your rules and any `.coderuler/coderuler.lock`. `coderuler check` restores missing locked dependencies.

Dependency installs and missing-package restoration run install scripts covered in [Install scripts](/docs/dependencies/#install-scripts).

## Run rules in GitHub Actions

Save this workflow under `.github/workflows/coderuler.yml` in your project:

```yaml
name: CodeRuler
on:
  pull_request:
  push:
    branches: [main]

permissions:
  contents: read

jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v6
        with:
          fetch-depth: 0
          persist-credentials: false
      - uses: alex-dbs/coderuler@main
```

The `uses:` ref selects the action. To pin it, replace `@main` with a release tag or commit SHA that contains `action.yml`. The action installs the CLI from npm with the `latest` tag by default. To pin the CLI, set `coderuler-version: '1.14.1'`, for example.

`node-version` accepts a version range such as `^24.15.0`. For a basic version such as the default `26`, the action runs `actions/setup-node` only when the runner lacks npm or a Node.js version with that major version. Otherwise, it uses the installed Node.js.

By default, CodeRuler checks changes (`diff: true`) with rules from the checkout's `.coderuler/` directory. `fetch-depth: 0` fetches the history for the comparison.

On pull requests (PRs), the action compares against the PR base commit. If the event omits that commit, the action compares against `origin/<base branch>` and takes the branch name from `pull_request.base.ref` or `GITHUB_BASE_REF`. On pushes, it uses the event's nonzero `before` SHA. Without a base, the check fails. Set `base` to a fetched ref or SHA, or set `diff: false` to check the full project.

To comment on trusted PRs, set `auto-comment: true` and add `pull-requests: write` under `permissions`. The CodeRuler step also accepts these optional inputs:

```yaml
with:
  node-version: '26'
  coderuler-version: 'latest'
  path: src
  rules: .coderuler                 # Or .coderuler/no-debug.rule.ts
  tags: 'quality security'
  exclude-tags: 'experimental slow'
  diff: true
  base: ''                          # Override with a fetched ref or SHA.
  pr: ''                            # PR number or URL. With pr, use a branch name for base.
  auto-comment: true
  github-token: ${{ github.token }}
  fail-on-violation: false
  concurrency: 8
  threshold: 0.4
  format: text                      # text, json, or jsonl
  output-all: true
  debug: false
  verbose: false
  report: true                      # true, a path, or false
  upload-report: true
  artifact-name: coderuler-report
```

If you set `pr`, CodeRuler uses that PR's base branch unless you name another branch in `base`. It reads rules from that base branch unless you specify a `rules` path. See the [CLI reference](/docs/cli/) for flag details.

If you set `pr` for a private repository, configure Git credentials so CodeRuler can fetch the PR. The `github-token` input authenticates GitHub API calls only.

When you set `pr` or post comments on a PR, the action uses the job token unless you set `github-token`. On fork and Dependabot PRs, it runs checks without the token and skips comments. Rules and dependency scripts execute code. Pass live provider credentials through `env` only in trusted jobs.

By default, the action writes `coderuler-report.json` in the workspace and uploads it as the `coderuler-report` artifact. Set `report` to a workspace-relative path to save the copy there, or to `false` to skip the copy. To skip only the upload, set `upload-report: false`.

By default, violations fail the job with exit `1`. Set `fail-on-violation: false` to let the step succeed when violations exist. Command errors (exit `2`), comment failures, and upload failures still fail the job.

## Check only changed files

```sh
coderuler check . --diff
coderuler check . --diff --base origin/main
```

Diff mode requires Git. Its default base is `HEAD`. It includes changed files and untracked nonignored files. Deleted files cannot produce scopes because they are absent from the working tree.

In CI, choose a base that represents the comparison you intend. After checkout, `HEAD` alone can leave no working-tree changes. Fetch the base ref before using it. A full checkout history helps make base references available.

Setting `ignoreDiff = true` on a rule makes it scan all matching code, even during `--diff` or `--pr` runs.

Setting `customDiff = true` skips automatic diff pre-filtering while keeping `changedFiles` and `changedLines` in `context` so the rule can decide which scopes apply across files.

By default, diff mode checks a scope only when it overlaps a changed line. A grouped check runs when a member overlaps a changed line, or when a changed path inside the group has no added lines (for example, a deleted file). The group keeps all its members. With `customDiff = true`, the engine does not apply these automatic filters, so the rule must filter scopes and groups itself.

## Analyze a GitHub pull request

```sh
coderuler check . --pr 123
coderuler check . --pr https://github.com/owner/repository/pull/123
coderuler check . --pr 123 --base main
```

PR mode fetches the head and selected or default base branch into temporary checkouts. It compares the head with their merge base and uses rules from the base branch. `--pr` implies diff mode.

This means a proposed rule change is not automatically used as the trusted PR policy. Dependencies and their install scripts come from the selected base policy and lock, not from the proposed HEAD dependency lock. Test proposed rule edits separately in a job with appropriate permissions. CodeRuler cleans up the temporary checkout after the command.

Normal PR discovery also includes home rules. An explicit `--rules` path replaces discovery, so review that selection rather than assuming base-branch rules always apply.

PR metadata reads can run without a token for accessible public repositories. Set `GITHUB_TOKEN` when repository access or API limits require authentication. These code paths do not read `GH_TOKEN`.

## Post findings deliberately

```sh
export GITHUB_TOKEN='your-token'
coderuler check . --pr 123 --auto-comment
```

`--auto-comment` requires diff mode or `--pr`. It contacts GitHub for comments only when violations exist. The token needs pull-request read/write permission, and the repository or organization must allow the operation.

If you run the CLI directly in GitHub Actions, request `pull-requests: write` and pass the token as `GITHUB_TOKEN`.

With `--diff --auto-comment` and no explicit `--pr`, CodeRuler first uses `GITHUB_REF` and `GITHUB_REPOSITORY` to identify the PR. Next, it tries `GITHUB_EVENT_PATH`. Finally, it uses the current Git branch and origin. The branch fallback requires exactly one open PR. A detached checkout needs PR context from the environment or an explicit PR selection.

Do not switch to a privileged event that executes untrusted PR code merely to obtain write access. Separate trusted comment handling from untrusted evaluation according to your repository's security model.

CodeRuler posts inline review comments only on added lines. Findings without an added-line anchor go into an ordinary PR comment. Global PR comments include the rule name and file/line locations. When line locations are absent, they add a collapsible `<details>` block with the scope or group members.

Repeated runs skip findings already marked by CodeRuler in inline or ordinary PR comments. Only new findings are posted.

If the PR head changes during analysis or comment planning, CodeRuler refuses to post stale findings. Re-run against the current head rather than forcing an outdated review.

## Enable live AI separately

A live job needs `TYPESAFE_API_KEY` and deliberate selection of AI rules or `test --ai`. Selected content leaves the runner for the configured service. Calls can incur charges.

Use repository secrets only in workflows that can safely receive them. Do not assume ordinary tests, raw machine-readable output, or GitHub comments make sensitive rule content safe to share.

See the [CLI reference](/docs/cli/) for all flags. Source details are in [Git changes](https://github.com/alex-dbs/coderuler/blob/main/src/adapter/git/changes.ts), [PR checkout](https://github.com/alex-dbs/coderuler/blob/main/src/adapter/github/pull-request.ts), and [comments](https://github.com/alex-dbs/coderuler/blob/main/src/adapter/github/comments.ts).
