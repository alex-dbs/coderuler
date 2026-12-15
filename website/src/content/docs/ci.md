---
title: CI and GitHub
description: Run offline rules in GitHub Actions and choose diff, PR, and comment modes deliberately.
section: Reference
order: 11
---

# CI and GitHub

Continuous integration (CI) runs saved rules on each change. Separate deterministic checks from live AI work so credentials, data transfer, and cost stay explicit.

## Install the CLI

Install CodeRuler globally:

```sh
npm install -g @alex-dbs/coderuler
```

Commit your rules and any `.coderuler/coderuler.lock`. If your rules use managed npm packages, run `coderuler deps sync` before the check.

Dependency installs and missing-package restoration run install scripts covered in [Install scripts](/docs/dependencies/#install-scripts).

## Run rules in GitHub Actions

Save this workflow under `.github/workflows/coderuler.yml` in your project:

```yaml
name: CodeRuler

on:
  push:
  pull_request:

permissions:
  contents: read

jobs:
  rules:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: actions/setup-node@v4
        with:
          node-version: '24.15.0'
      - run: npm install -g @alex-dbs/coderuler
      - run: coderuler check
```

Node.js must satisfy `^24.15.0 || >=26.0.0`. `check` discovers your saved rules. Any selected AI checks run live, so keep them separate from offline rules.

A check violation fails the job with status `1`. Command failures use status `2`.

Rules and npm installation scripts are executable code. Run untrusted contributions only under your repository's security policy. Do not expose privileged secrets to untrusted changes.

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

For GitHub Actions comment jobs, request `pull-requests: write` and pass an appropriate token as `GITHUB_TOKEN`. Fork PR workflows often receive read-only tokens and no secrets. Keep rule checks independent so they still run without comment permission.

With `--diff --auto-comment` and no explicit `--pr`, CodeRuler first uses `GITHUB_REF` and `GITHUB_REPOSITORY` to identify the PR. Next, it tries `GITHUB_EVENT_PATH`. Finally, it uses the current Git branch and origin. The branch fallback requires exactly one open PR. A detached checkout needs PR context from the environment or an explicit PR selection.

Do not switch to a privileged event that executes untrusted PR code merely to obtain write access. Separate trusted comment handling from untrusted evaluation according to your repository's security model.

CodeRuler posts inline review comments only on added lines. Findings without an added-line anchor go into an ordinary PR comment. Global PR comments include the rule name and file/line locations. When line locations are absent, they add a collapsible `<details>` block with the scope or group members.

Repeated runs skip findings already marked by CodeRuler in inline or ordinary PR comments. Only new findings are posted.

If the PR head changes during analysis or comment planning, CodeRuler refuses to post stale findings. Re-run against the current head rather than forcing an outdated review.

## Enable live AI separately

A live job needs `TYPESAFE_API_KEY` and deliberate selection of AI rules or `test --ai`. Selected content leaves the runner for the configured service. Calls can incur charges.

Use repository secrets only in workflows that can safely receive them. Do not assume ordinary tests, raw machine-readable output, or GitHub comments make sensitive rule content safe to share.

See the [CLI reference](/docs/cli/) for all flags. Source details are in [Git changes](https://github.com/alex-dbs/coderuler/blob/main/src/adapter/git/changes.ts), [PR checkout](https://github.com/alex-dbs/coderuler/blob/main/src/adapter/github/pull-request.ts), and [comments](https://github.com/alex-dbs/coderuler/blob/main/src/adapter/github/comments.ts).
