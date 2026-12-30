# Test audit (always on)

When you write or change tests, load the `test-audit` skill and run its authoring gate
first. Never weaken or delete an existing test's assertions, cases, or fixtures, or loosen
an eval scorer, answer key, pass threshold, or allowlist, to make a change pass. If an
existing check fails, fix the code, or say why the contract changed or the key was wrong.
Any relaxation or answer-key correction needs a negative control: a known-wrong answer or
failing input that the changed check still rejects for the intended reason.
