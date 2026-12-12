# Campaign evidence agent

Use Node.js 24 or newer. The solution uses Node's built-in SQLite, filesystem, and HTTP modules. It has no install step.

From the challenge checkout, run:

~~~sh
node code/main.mjs
node code/evaluate.mjs
~~~

The first command reads the supplied dataset and writes the exact submission CSV to output.csv. It also writes one JSONL tool trace per case and a usage report in code/evaluation/. The second command checks the same run and writes one verdict per scored request. The commands use a root dataset/ directory when present and otherwise read the supplied dataset from the starter checkout. Use an explicit --dataset path for other locations. Use --output, --traces and, on the evaluator, --report to direct outputs elsewhere.

For a sample run:

~~~sh
node code/main.mjs --requests sample_marketing_requests.csv --output sample-predictions.csv --traces sample-traces.jsonl --usage sample-usage.md
node code/evaluate.mjs --requests sample_marketing_requests.csv --output sample-predictions.csv --traces sample-traces.jsonl --report sample-evaluation.md --compare sample_output.csv
~~~

## Decision flow

1. Load the campaign brief and join the request's case scopes, deliveries, and delivered ad variants. Read the creative copy and local media. Select the most recent visible outcome and secondary report for each delivery, and the newest reported and effective placement limit.
2. Use qualifying outcomes and underlying secondary counts. Preserve pending, missing, partial, and measured-zero states. Read multi-delivery comparison assignments, only pool compatible cohorts, and keep supplemental or confounded deliveries visible in the readout. Peer evidence remains separate from client spending decisions.
3. Read media bytes and reconcile visible cues against the signed placement conditions. The local creative observations describe inspected frames and stills, independently of case IDs, counts, caps, and recommended allocations. Match exact served playback windows where available. Natural-language package requirements use corpus-weighted creative and copy matching.
4. Rank eligible placements by settled qualifying yield or contribution per media dollar. Track eligible spend caps, shared caps, and fulfillment capacity across placements. For an indivisible signed reservation, compare whole projected outcomes or net value at the quoted booking price.
5. Keep proposed tests separate from rollout. Where the request gives approved prices, eligible sample, delivery speed or timing, calculate the two-arm cost, feasibility and readout from the same quote. Use the request's outcome definition and guardrail as the switch conditions.

The evaluator reloads the raw input tables to check trace coverage and cutoff dates, recompute funded and comparison metrics, and verify scope eligibility, caps, costs, and experiment fields. The worked sample comparison checks exact allocation triples. Per-case verdicts cover the executable checks. Open-ended creative judgment and the validity of extrapolation at a new spend level still warrant review.

## Optional model-assisted rationale

The shipped scored run uses the local evidence and creative analysis path. To test an OpenAI rationale editor, set the following environment variables in your own shell and add --model to the agent command:

- OPENAI_API_KEY
- CAMPAIGN_OPENAI_MODEL
- CAMPAIGN_INPUT_USD_PER_MILLION
- CAMPAIGN_OUTPUT_USD_PER_MILLION

This explicitly enabled mode sends a case brief, question, and corresponding plan to OpenAI. The model can edit the rationale only. An answer that fails the ID and allocation checks falls back to the local rationale. Model calls and token counts come from the returned usage fields, and costs use the configured list prices. Model prose can vary between runs. The local path is reproducible for the same dataset and runtime.

