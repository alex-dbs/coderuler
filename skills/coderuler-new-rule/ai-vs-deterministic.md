# AI versus deterministic checks

Use code to select inputs, establish applicability, and collect evidence for either evaluator.

## Choose the evaluator

If the user explicitly requests AI or a deterministic check, follow that choice. Otherwise, apply these defaults:

1. Use a deterministic check if one or two queries can decide the policy. Count ast-grep and LSP queries together.
2. Also use a deterministic check if straightforward custom code can decide the policy.
3. Otherwise, use AI to evaluate the evidence.

## Deterministic checks

Write the condition in one sentence. Try it on the closest passing and violating examples, including any exceptions.

- Use [`regex()`](reference.md#regex-matching-means-passing) for an allowed text pattern. A match passes.
- Use a custom `check` for comparisons, counts, or relationships between records.
- Use syntax and resolved symbols to distinguish a function from a method with the same name.

## A required call or a completed process?

If the policy requires a specific function call, prefer a deterministic check. For example, does the handler call `authorize(request)`? One ast-grep query finds the handler. One LSP query lists its callees. That is two queries regardless of the [call depth](reference.md#code-entry-points-and-navigation).

If the policy requires a completed process, use AI to judge whether the code carries it out. For example, does the handler enforce authorization before returning protected data? Include the handler and any middleware or helpers that make or enforce the decision.

A handler that calls `authorize(request)` but returns protected data after a denial passes the first check and fails the second.

## Go example: `go-slice-append`

Use `scopes.astGrep` to select each Go function or method with an `append` inside a `for` loop. That query finds the call but cannot tell whether the final slice length is known. Prefer AI to judge how the function uses the slice. Give it the whole declaration at call depth 0.

```go
func double(values []int) []int {
    out := make([]int, 0, len(values))
    for _, v := range values {
        out = append(out, 2*v)
    }
    return out
}
```

Here the loop adds exactly one element per input to a fresh slice. Flag the `append`: allocate `make([]int, len(values))` and fill `out[i]` by index.

With `if v > 0` around the same `append`, the final count is unknown. Allow `append` in that case, or when the slice already contains a deliberate prefix.

## Use AI when the evidence needs interpretation

Name the question that still requires judgment. Show where a proposed shortcut gives the wrong verdict. Consider two messages for an invalid date:

1. `E101: Invalid date.`
2. `E101: Enter the date as YYYY-MM-DD.`

If the policy requires an error code at the start, `^E[0-9]{3}: ` accepts both. Use a deterministic check.

If the policy requires the message to explain how to correct the input, only the second passes. The code prefix tells you nothing about the advice. If the project allows free wording, use `ai()` to judge whether the message gives a concrete correction. If the project prescribes exact text for each error, compare against that text instead.

Send only the evidence needed for that judgment. AI results can vary, and live calls send data to a provider and can cost money. If the project requires offline or repeatable results, agree on an exact condition before proceeding.

## When neither can decide

If a required fact is unavailable, return to [evidence collection](SKILL.md#1-collect-the-evidence). For example, an unresolved call does not prove that the called function omits a required action. Find the missing definition or ask which boundary to enforce. AI cannot supply missing code or decide an unspecified policy.
