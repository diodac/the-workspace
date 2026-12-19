# Accept evidence, not status

For each criterion record the tested version, source, check, observed result and verdict. “Done” starts this process.

1. Open the artifact and primary evidence. Match revisions, input coverage, environment and method to the assignment. Reproduce the decisive check when possible. Mark anything you cannot verify explicitly.
2. Look for consequential errors, not just successful examples. On a safe copy, try a known bad case: remove a required record and confirm the checker rejects the result. If it passes, the check cannot support acceptance.
3. Inspect failures, skipped cases, exclusions and changed assumptions. Quantify their effect where possible. Do not relax criteria to fit a result.
4. For costly mistakes or competing proposals, obtain an authorized independent assessment. Compare alternatives on the same unseen cases under the same conditions. If reports disagree, align versions and definitions, then reproduce the smallest disputed case. Resolve from sources, not votes. If unresolved, hold that claim and identify the missing evidence or policy decision.
5. Accept only the demonstrated scope. Return defects or incomplete reports to the author with evidence and a retest condition. Hold blocked criteria. Do not release a consumer that needs more than the accepted scope.
6. Have the designated owner integrate accepted outputs. Check their interfaces and the end-to-end goal on the combined version. Record the verdict and notify affected owners of changed assumptions and required reruns.

## Example: routing requests

After accepting a baseline and anonymized inputs, assign two routing approaches in parallel. A separate reviewer tests both on held-out requests. The faster option drops requests with no department. Return that case to its author if the procedure defines a destination. Otherwise ask the user for the missing rule. Version the rule and rerun both options before comparing speed.
