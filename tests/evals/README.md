# Lu's evals

Standard suites for Lu, the in-app assistant, run on the real model against synthetic books
(never real data). They spend money, so they run only when asked: `pnpm eval` here, or the
**Eval** workflow on GitHub (started by hand; it needs the `ANTHROPIC_API_KEY` secret).

```sh
pnpm eval                  # the smoke suite, 3 runs each: says what it'll cost, then asks
pnpm eval full --runs 1    # every case, once
pnpm eval smoke --only spending-question
pnpm eval plumbing         # the harness itself, on the fake provider: free
pnpm eval smoke --baseline # and write baseline.json from this run (commit it)
```

The key is `ANTHROPIC_API_KEY`, or the file `.private/anthropic-key` (ignored by git). The run
builds the images and starts a stack of its own (`luminous-money-eval`), then takes it down.

**When they're worth running:** when what the model sees changes. `pnpm --filter
@luminous-money/evals fingerprint --check` (CI runs it on every push, as a notice, never a
failure) hashes Lu's system prompt, its tools as sent, and the request `ai` makes, and compares
with `baseline.json`'s. A change that leaves the fingerprint alone can't change how Lu behaves.

**Cases** (`src/cases.ts`) grade the book afterwards (what should change did, nothing else did),
the tools called, the answer, and, only where nothing exact will do, a rubric a model judges.
Results go to `results/` (ignored), compared with the baseline: each case's pass share, cost
and steps.
