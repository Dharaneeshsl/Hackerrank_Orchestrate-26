# Are the Campaigns Working?

HackerRank Orchestrate campaign agent and evaluator. The agent plans campaign spend using cutoff-aware performance, placement constraints, and creative evidence.

## Run locally

Use Node.js 24 or newer. The project uses built-in Node modules and requires no dependency install.

In a fresh clone, fetch the official starter checkout from the project root to get the challenge dataset.

~~~sh
git clone https://github.com/interviewstreet/hackerrank-orchestrate-december26.git
node code/main.mjs
node code/evaluate.mjs
~~~

When a root dataset/ directory exists, the commands use it first. Both entry points also accept --dataset with an explicit path.

The agent generates output.csv at the project root. The scored traces, evaluation verdicts, and usage report are generated under code/evaluation/.

- [Implementation and sample runs](code/README.md)
- [Challenge contract](problem_statement.md)
- [Submission and trace instructions](SUBMISSION.md)
