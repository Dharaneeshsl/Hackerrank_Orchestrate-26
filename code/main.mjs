import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { defaultDataset, EvidenceStore, formatCsv } from './store.mjs';
import { runAgent } from './agent.mjs';
import { createNarrator, usageReport } from './narrator.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const { values: options } = parseArgs({ options: {
  dataset: { type: 'string', default: defaultDataset(root) },
  requests: { type: 'string', default: 'marketing_requests.csv' },
  output: { type: 'string', default: resolve(root, 'output.csv') },
  traces: { type: 'string', default: resolve(here, 'evaluation', 'scored_traces.jsonl') },
  usage: { type: 'string', default: resolve(here, 'evaluation', 'usage_report.md') },
  model: { type: 'boolean', default: false },
} });
const store = new EvidenceStore(options.dataset);
const requests = store.requests(options.requests);
if (new Set(requests.map(request => request.case_id)).size !== requests.length) throw new Error('Duplicate request IDs');
const narrator = options.model ? createNarrator() : null;
const plans = [];
const traces = [];
for (const request of requests) {
  const { plan, trace } = await runAgent(store, request, narrator);
  plans.push(plan);
  traces.push(trace);
}
for (const path of [options.output, options.traces, options.usage]) mkdirSync(dirname(resolve(path)), { recursive: true });
writeFileSync(options.output, formatCsv(plans), 'utf8');
writeFileSync(options.traces, traces.map(trace => JSON.stringify(trace)).join('\n') + '\n', 'utf8');
writeFileSync(options.usage, usageReport(traces), 'utf8');
console.log('Generated ' + plans.length + ' plans and ' + traces.length + ' traces.');

