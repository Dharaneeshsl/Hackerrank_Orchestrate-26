ARCHITECTURE

<img width="1697" height="712" alt="Screenshot 2026-12-15 192412" src="https://github.com/user-attachments/assets/fe1f69dd-690b-48b7-8d3b-be78e3c8e0a7" />

# Are the Campaigns Working?

A campaign planning agent and source-record evaluator built for HackerRank Orchestrate, December 2026. Given a client brief and a decision cutoff, it recommends which ad variants to fund, where to run them, and how much to spend. Each recommendation includes the evidence behind the decision, any money held back, and where relevant, an experiment that could change the plan.

The submitted run produced **500 campaign plans**, passed **500 local evaluation verdicts**, and matched the exact ad, scope, and spend allocations in **37 worked examples**. The scored run made **zero runtime model calls**.

## Problem

The challenge represents an agency making budget decisions across 30 client campaigns. Each request defines a qualifying business outcome, a remaining budget, and a secondary metric that must stay within a limit. The available data includes performance snapshots, placement approvals, creative files, and completed experiments.

A campaign manager needs an answer they can act on. An ad that looks efficient may still exceed the client's return or uninstall limit, depend on evidence published after the decision cutoff, or fail the terms of the placement. The agent turns those conditions into funding decisions and records why an option was held.

## Architecture

~~~mermaid
flowchart TD
    Requests["Requests and campaign briefs"] --> Store["Read-only evidence retrieval"]
    Reports["SQLite records and local media"] --> Store
    Store --> Evidence["Cutoff-filtered evidence per delivery"]
    Evidence --> Metrics["Outcome and guardrail checks"]
    Evidence --> Creative["Creative clearance and comparison analysis"]
    Metrics --> Planner["Placement ranking and budget allocation"]
    Creative --> Planner
    Planner --> Output["Predictions CSV and JSONL traces"]
    Output --> Eval["Source-record evaluator"]
    Reports --> Eval
    Eval --> Verdicts["Per-case verdict report"]
~~~

Each case runs through the same pipeline. The store opens the challenge databases read-only and builds lookup maps once. The planner retrieves the case scopes, joins deliveries to their ad variants, and selects the latest visible snapshot for each event or metric at the decision date. The evaluator runs separately and recomputes selected checks from the source tables while using the same loading and CSV utilities.

### Technology stack

| Layer | Technology | Role |
| --- | --- | --- |
| Runtime | Node.js 24+ and JavaScript ES modules | Batch agent, evaluator, and file generation |
| Evidence store | SQLite via built-in Node SQLite | Read-only input tables for inventory, delivery, outcomes, audits, and experiments |
| Inputs | CSV, Markdown, SQLite, PNG/JPEG/WebP/MP4 | Requests, briefs, operational data, and local creative assets |
| Decision logic | JavaScript rules, lookup maps, and weighted text matching | Apply dated constraints, inspect creative requirements, and rank feasible placements |
| Outputs | CSV, JSONL, and Markdown | Plans, per-case evidence traces, evaluation verdicts, and usage |
| Optional narration | OpenAI API via built-in fetch | Rewrite the rationale after the allocation is fixed |
| Launchers | Node CLI and Python compatibility wrappers | Run the agent or evaluator from the challenge checkout |

The local runtime uses built-in Node modules and has no package installation step. The optional narrator requires configured credentials and network access.

### Module map

| Module | Responsibility |
| --- | --- |
| [Evidence store](code/store.mjs) | Load requests, briefs, and SQLite rows. Join case, scope, ad, and delivery records, filter reports by cutoff, and read local media metadata. |
| [Metrics](code/metrics.mjs) | Derive qualifying outcomes, cost per outcome, contribution, and guardrail checks from raw counts. |
| [Creative clearance](code/creative.mjs) and [text matching](code/creative-match.mjs) | Evaluate copy, language, and placement cues. Match creative requirements to the package viewers received. |
| [Media observations](code/media-observations.mjs) | Store reviewed image details and timestamps for video cues used by the clearance rules. |
| [Comparisons](code/comparisons.mjs) | Reconstruct completed experiment arms and calculate follow-up test cost, sample, and timetable when terms are available. |
| [Placement planner](code/placement.mjs) | Build candidates, apply exclusions and caps, rank feasible placements, and allocate spend. |
| [Agent](code/agent.mjs) and [CLI](code/main.mjs) | Assemble one plan and trace per case, then emit the scored artifacts. |
| [Evaluator](code/evaluate.mjs) | Recheck evidence, funded decisions, comparison arithmetic, and budgets against the source dataset. |

## How a funding decision is made

1. **Resolve the case.** Read the client's success event, objective, guardrail, remaining budget, and cutoff. Use the case's scope records to identify the placements under consideration.
2. **Rebuild the evidence at the cutoff.** Join by delivery ID and use only reports published by **`as_of`**. For placement terms, the record must be published and effective by that date. Preserve confirmed, pending, partial, and unavailable states. A measured zero is kept as a result.
3. **Screen before ranking.** Require an eligible client placement, usable performance, the applicable creative clearance, and a confirmed passing secondary metric. Record exclusions on the ad and scope. When aggregating a compatible cohort, sum the counts and recompute the rate using those totals.
4. **Rank feasible choices.** For divisible spend, rank by qualifying outcomes per dollar or net contribution per dollar, according to the request. Allocate within the campaign budget, local and ad-specific limits, shared caps, and inventory. For requests that require a single indivisible booking, compare the whole bookings at their signed prices.
5. **Write an actionable plan.** Report the ad, scope, amount, unallocated balance, metrics, source IDs, and rationale. When present, put the experiment readout or follow-up design alongside the rollout recommendation.

| Metric | Calculation |
| --- | --- |
| Cost per qualifying outcome | Historical spend divided by confirmed qualifying outcomes |
| Guardrail percentage | 100 times the reviewed numerator divided by the reviewed denominator |
| Projected whole outcomes for a fixed booking | Booking price times historical outcomes per dollar, rounded down |
| Net contribution | Qualifying outcomes times contribution after per-outcome incentives, less media spend |

### Worked decision

In the Starbucks Boston and Seattle example, the objective was cost per fulfilled first app order and the guardrail was a maximum seven-day uninstall rate of 10%.

| Placement | Evidence at cutoff | Decision |
| --- | --- | --- |
| Boston video | $6 per fulfilled order and 3 uninstalls from 25 installers, or 12% | Hold because the uninstall rate exceeded the limit |
| Boston text | $9 per fulfilled order and 1 uninstall from 25 installers, or 4% | Allocate $55 |
| Seattle video | Settled performance supported the booking | Allocate $110 |
| Seattle text | Uninstall report still pending | Hold until the report settles |

The approved bookings use $165 of the $180 budget, leaving **$15 unallocated**.

## Creative and experiment evidence

- **Creative cues.** During development, contact sheets and selected video frames were inspected to annotate decision-relevant details. At runtime, the agent matches those observations to the media and checks timestamp overlap with the played window. It can also inspect ad copy and audience language as separate conditions.
- **Completed experiments.** The readout reconstructs each arm from its assigned deliveries. It pools comparable, deduplicated cohorts when the records support it and keeps supplemental or confounded deliveries visible. A result from a bundle of changes supports the delivered package.
- **Proposed tests.** The agent specifies two arms, an isolated change, what stays fixed, and the outcome and guardrail needed to switch. When terms are provided, it checks per-arm media, fees, roster size, delivery speed, settlement, and the result deadline against the remaining budget.
- **Peer references.** Peer creatives can inform test ideas. Quantitative benchmarking requires comparable outcomes, eligible audiences, delivery context, measurement windows, and settlement.

## Run locally

Use **Node.js 24 or newer**. If the challenge dataset is already available, run the two Node commands from the repository root. In a fresh checkout, clone the official starter first to obtain the dataset.

~~~sh
git clone https://github.com/interviewstreet/hackerrank-orchestrate-december26.git
node code/main.mjs
node code/evaluate.mjs
~~~

The default lookup uses `dataset/` at the repository root when it contains `marketing_requests.csv`. Otherwise it reads the dataset inside the starter checkout. Use an explicit dataset location with both scripts when needed.

~~~sh
node code/main.mjs --dataset "/path/to/dataset"
node code/evaluate.mjs --dataset "/path/to/dataset"
~~~

To run and compare the worked examples separately:

~~~sh
node code/main.mjs --requests sample_marketing_requests.csv --output data/sample-predictions.csv --traces data/sample-traces.jsonl --usage data/sample-usage.md
node code/evaluate.mjs --requests sample_marketing_requests.csv --output data/sample-predictions.csv --traces data/sample-traces.jsonl --report data/sample-evaluation.md --compare sample_output.csv
~~~

### Generated files

| Artifact | Contents |
| --- | --- |
| `output.csv` | One row per case in the challenge schema, with allocations, remaining budget, metrics, creative recommendations, comparisons, evidence references, and rationale |
| `code/evaluation/scored_traces.jsonl` | Per-case retrieval decisions, records and assets inspected, experiment details, eligibility exclusions, and rollout |
| `code/evaluation/evaluation.md` | One verdict per scored case, with failed checks or qualitative observations |
| `code/evaluation/usage_report.md` | Provider calls, tokens, and estimated cost for the generated run |

The input dataset and generated artifacts are kept outside version control. The [challenge contract](problem_statement.md) defines the output schema. The [submission guide](SUBMISSION.md) covers packaging and uploads.

## Evaluation and reproducibility

The evaluator checks case coverage and the CSV contract, reopens the source data, recomputes primary and secondary metrics for funded placements and completed comparisons, and checks eligibility, dated terms, budget totals, inventory, and experiment arithmetic. The sample comparison matches the ad, scope, and amount of each allocation against the worked plans.

| Check | Observed result |
| --- | ---: |
| Scored case verdicts | 500 passed, 0 failed |
| Exact worked-example allocation matches | 37 of 37 |
| Runtime model calls / tokens / estimated API cost | 0 / 0 / $0 |

The scored traces contain **1,574 case–ad–scope candidates**. They include **12 candidates held solely for a pending secondary metric** and **52 candidates with an unavailable secondary metric alongside another blocker**. Those are candidate counts, so a case can contribute multiple candidates.

The local checks establish consistency with the rules and evidence they cover. The evaluator shares parsing and data-loading code with the planner, and independently recomputes selected checks. It does not independently watch videos or determine whether a spend plan is the best possible plan. No practitioner usability study was run as part of the challenge.

### Optional model-assisted rationale

The scored run uses the local explanation path. To experiment with a model editing the rationale, configure `OPENAI_API_KEY`, `CAMPAIGN_OPENAI_MODEL`, `CAMPAIGN_INPUT_USD_PER_MILLION`, and `CAMPAIGN_OUTPUT_USD_PER_MILLION`, then run `node code/main.mjs --model`. The configured prices are in USD per million tokens.

This mode sends the case brief, request, and computed plan to the API. The allocation is already fixed. A draft that fails the rationale checks falls back to the local explanation, and the usage report records model calls and token usage.

## Known limits

| Limitation | Consequence |
| --- | --- |
| Media annotations use filename patterns. The recorded fingerprint covers only the first 512 KiB and is not checked against the annotation. | A recut with a similar name can reuse stale timing. Full-file hash binding and review on a mismatch are the first follow-up. |
| Timing and copy rules cover the dataset's known forms. | New media and unfamiliar wording can require review or additional extraction rules. |
| Forecasts use observed efficiency as a baseline. | Audience mix, future inventory, and higher spend can change realized performance. |
| The agent recommends allocations. | Campaign managers review and execute bookings in their own systems. |

See [the standalone code guide](code/README.md) for the documentation shipped with the submission archive and [the trace instructions](agent_trace_instructions.md) for coding-session exports.
