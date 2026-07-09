---
description: Run DeepWork Reviews on the current changes using .deepreview rules
argument-hint: "[files...] [--pr]"
---
# DeepWork Review

Run focused code reviews from `.deepreview` rules and DeepSchema-generated review rules.

Arguments: $ARGUMENTS

Interpret arguments as an optional list of files to review. If `--pr` or `--pull-request` is present, use the `pull_request` review cadence; otherwise use the default `change_cycle` cadence over changed files detected by DeepWork.

## Flow

1. Call the `deepwork_get_review_instructions` tool with the requested `files` (omit for changed-file detection) and `review_cadence`.
2. If no review tasks are returned, report that there is nothing to review and stop.
3. For each returned review task, run it in a fresh-context subagent when subagent tools (for example the Task tool) are available; otherwise run the tasks sequentially in this session:
   - Read the task's `prompt_file` and follow its instructions exactly.
   - Report findings with file and line references.
   - Do not edit files unless the review instructions explicitly permit it.
4. When a review completes with no actionable findings, call `deepwork_mark_review_as_passed` with its `review_id` so it is not re-run until its inputs change.
5. After findings are reported, apply obviously correct low-risk fixes (typos, unused imports). Ask the user before applying subjective findings, architectural trade-offs, or risky changes.
6. After fixes are made, re-run this command for the same scope and repeat until no actionable findings remain or the user explicitly stops.

Running reviews can be expensive because it may generate multiple focused review tasks. Run reviews after a material set of changes is complete, when the user explicitly asks, or to confirm a PR is in good form.

To configure review rules instead of running them, create or edit `.deepreview` files following `docs/README_REVIEWS.md` in this plugin, then validate with `deepwork_get_configured_reviews`.
