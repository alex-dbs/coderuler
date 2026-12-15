---
title: Configuration
description: Rule locations, member defaults, grouping, and file selection boundaries.
section: Reference
order: 9
---

# Configuration

Configure each rule through its class members. Select rule files through the CLI. AI defaults also accept [environment variables](/docs/ai-checks/).

## Rule locations and names

Discovery searches the project's `.coderuler/` first, then `~/.coderuler/`. Rules can live directly in either directory or in subfolders. Supported suffixes are `.rule.ts`, `.rule.mts`, `.rule.js`, and `.rule.mjs`.

The filename without its rule suffix is the exact rule name. For example, `policies/internal-url.rule.ts` is named `internal-url`. A selected name must match exactly one discovered rule file across both discovery roots.

Discovery does not follow symlinks. It skips `old`, `node_modules`, and CodeRuler's temporary installation directories. Ordinary hidden rule folders are not excluded merely because their names start with a dot.

Use `validate [rule]`, `test [rule]`, or `check --rules <rule>` to select a rule name, module path, or directory. A name filters discovered rules; an explicit path or directory replaces discovery. `check --rules` also accepts an HTTPS or SSH Git URL with optional `#revision`; this loads the whole repository like a directory. The check target stays in the current project. `inspect` takes one module path or exact discovered name, not a rule directory.

A shared Git repository is a good way to distribute company-wide rules across projects and maintain them in one place.

## Rule members

| Member | Default | Purpose |
| --- | --- | --- |
| `enabled: boolean` | `true` | Disable evaluation without bypassing structural validation |
| `ignoreDiff: boolean` | `false` | Bypass `--diff` and `--pr` filtering to evaluate all matching code |
| `customDiff: boolean` | `false` | Bypass engine `--diff` and `--pr` pre-filtering while keeping diff context; cannot be `true` with `ignoreDiff: true` |
| `files: readonly string[]` | `['**/*']` | Nonempty root-relative glob list |
| `exclude: readonly string[]` | `[]` | Remove matching paths, even if included by `files` |
| `tags?: readonly string[]` | Absent | Labels used by `check --tags` and `--exclude-tags` |
| `scope?: ScopeSelector<T>` | Absent | Select parts of a file instead of its whole source |
| `settings: RuleSettings` | `{}` | AI backend, model, threshold, and token prices |
| `group: Grouping` | `'scope'` | Decide which scopes a check sees together |
| `comment?: string or callback` | Absent | Nonblank Markdown override for GitHub finding bodies |
| `when(context)` | Returns `true` | Whole-rule applicability before file selection |
| `select(context)` | Built-in selection | Return selected scope subjects |
| `filter(subject, context)` | Returns `true` | Per-scope applicability before grouping |
| `check: Evaluator<T>` | Required | Decide pass or violation |

Hooks and checks receive the rule instance as `this`. Additional class fields and methods are allowed. `check` must be a function-valued property rather than a method.

`when` and `filter` return `boolean` or `{ applies: boolean, reason?: string }`, directly or through a promise. A false result skips the rule or scope. Invalid results and thrown errors fail execution.

`files` and `exclude` must be dense arrays of nonempty strings, including on disabled rules. `tags`, when present, must be a dense array of nonempty strings. An empty `tags` array is valid.
Use class field syntax such as `tags = ['go', 'security'];`.

## File boundaries

Paths and globs are relative to the project root, with `/` separators. Globs use Node.js `path.matchesGlob` semantics. `exclude` always wins.

Target traversal excludes symbolic links and directories named `.git`, `node_modules`, `.coderuler`, or `old`. Root-level `dist` and `coverage` are also excluded. Nested `dist` and `coverage` directories and regular files with reserved directory names remain eligible.

An explicit target inside an excluded directory fails. Custom selectors and project readers cannot use parent escapes or symlink traversal to bypass these boundaries. Loaded rule modules are excluded from check targets.

For `check` and `validate`, run the command from the intended project root. A `check` target narrows files without redefining that root. For `inspect`, the resolved folder argument becomes the inspected root.

## Violation suppressions

Add accepted exceptions to `.coderuler/suppressions.yml` in the execution project's root:

```yaml
suppressions:
  field-naming:
    - files: ["api/orders.proto"]
      scope: "acme.Order.legacy_id"
      reason: "Existing public contract"
  no-console:
    - files: ["src/legacy.js"]
      lines: { start: 42, end: 45 }
      reason: "Required diagnostic output"
    - files: ["generated/**"]
      reason: "Generated source"
```

Rule keys are exact filename stems. Each entry needs nonblank file globs and a reason. It can cover a whole matching file, one exact scope ID, or a line range. A line range must inclusively contain the full finding range. The first matching entry supplies the reason.

Scope IDs stay stable when unrelated lines or array items move. Prefer a named ID over line numbers or array indexes. For Avro fields, use a JSON selector such as `scopes.json({ path: '$.fields[*]', key: '$.name' })` so each field ID comes from its name.

The globs use the same project-relative `path.matchesGlob` rules as file selection. Suppressions apply after evaluation, so they do not avoid AI calls.

## Grouping

```ts
import type { Grouping } from '@alex-dbs/coderuler';

// Inside a Rule subclass:
group: Grouping = 'project';
```

| Value | One check receives |
| --- | --- |
| `'scope'` | One selected scope |
| `'file'` | All surviving scopes from one filepath |
| `'folder'` | All surviving scopes in the same containing folder |
| `{ by: 'folder', level: 0 }` | Same as `'folder'` |
| `{ by: 'folder', level: -1 }` | Scopes grouped one containing-folder level higher |
| `'project'` | All surviving scopes, with group path `.` |

Folder levels must be nonpositive integers. Negative levels climb toward the root and stop at `.`. Member order is preserved. Empty groups never reach the check.

Choose the smallest group with all evidence needed for the decision. A project-wide uniqueness policy needs a project group. A rule about one value needs only a scope.

Group checks receive `subject.kind === 'group'` and `subject.members`. One group produces one decision. Return explicit offending-member locations when you need precise findings.

## AI settings and GitHub comments

`RuleSettings` supports `backend: 'jev'`, `model`, `threshold`, `inputCostPerMillion`, and `outputCostPerMillion`. See [AI checks](/docs/ai-checks/) for defaults and precedence.

`comment` can be a nonblank Markdown string or a callback. The callback receives the evaluated subject and normalized check result. It returns a string or a promise for a string, and runs once for each violating evaluation. A normal function receives the rule instance as `this`.

The comment replaces the generated finding body during `check --diff --auto-comment` or `check --pr ... --auto-comment`. It does not change decisions or inline locations. Omit it to keep generated text. CodeRuler strips terminal controls and redacts credentials from comments.

Inline PR comments use `comment` verbatim. Global PR comments, which cover findings without an added line in the diff, also include the rule name and file/line locations. When line locations are absent, they add a collapsible `<details>` block with the scope or group members instead.

The class contracts are defined in [rule.ts](https://github.com/alex-dbs/coderuler/blob/main/src/app/rule.ts). The [CLI reference](/docs/cli/) lists command-level options.
