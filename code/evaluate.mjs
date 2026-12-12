import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { defaultDataset, EvidenceStore, header, parseCsv } from './store.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const { values: options } = parseArgs({ options: {
  dataset: { type: 'string', default: defaultDataset(root) },
  requests: { type: 'string', default: 'marketing_requests.csv' },
  output: { type: 'string', default: resolve(root, 'output.csv') },
  traces: { type: 'string', default: resolve(here, 'evaluation/scored_traces.jsonl') },
  report: { type: 'string', default: resolve(here, 'evaluation/evaluation.md') },
  compare: { type: 'string' },
} });
const store = new EvidenceStore(options.dataset);
const requests = store.requests(options.requests);
const source = readFileSync(options.output, 'utf8');
if (source.split('\n', 1)[0] !== header.join(',') || source.includes('\r')) throw Error('Unexpected CSV header or line endings');
const records = parseCsv(source);
const traces = readFileSync(options.traces, 'utf8').trim().split('\n').map(JSON.parse);
const byId = new Map(records.map(row => [row.case_id, row]));
const traceById = new Map(traces.map(row => [row.case_id, row]));
if ([records.length, traces.length, byId.size, traceById.size].some(count => count !== requests.length)
  || requests.some(req => !byId.has(req.case_id) || !traceById.has(req.case_id))) throw Error('Incorrect case coverage');
const snapshots = new Map();
for (const [table, id] of [
  ['outcome_reports','report_id'], ['secondary_reports','report_id'],
  ['ad_limits','limit_id'], ['video_segment_metrics','segment_report_id'],
]) for (const row of store.data[table]) snapshots.set(row[id], row);

const expected = new Map(options.compare ? store.requests(options.compare).map(row => [row.case_id, row]) : []);
const verdicts = requests.map(req => audit(req, byId.get(req.case_id), traceById.get(req.case_id)));
const failures = verdicts.filter(row => row.errors.length).length;
const sampleMatches = verdicts.filter(row => row.sample === true).length;
const report = [
  '# Campaign agent evaluation', '',
  requests.length + ' cases reviewed. ' + (requests.length - failures) + ' passed the executable checks and ' + failures + ' failed.',
  ...(expected.size ? [sampleMatches + ' of ' + expected.size + ' worked samples matched the exact placement and allocation amounts.'] : []),
  '',
  'The evaluator checks evidence and timestamps against the raw SQLite records, verifies comparison arm assignments and metrics, and checks the funded plan against campaign, scope, ad, inventory, and reporting constraints. Creative interpretation remains qualitative. A passing verdict covers these checks.',
  '', '| Case | Verdict | Retrieved evidence and decision | Findings |', '| --- | --- | --- | --- |',
  ...verdicts.map(row => [row.id, row.errors.length ? 'FAIL' : 'PASS', row.context,
    [...row.errors, ...row.notes].join(' ') || 'Evidence, metrics, comparison and allocation checks passed.']
    .map(cell => cell.replaceAll('|','\\|').replace(/\s+/g,' ')).join(' | ')).map(row => '| ' + row + ' |'), '',
].join('\n');
writeFileSync(options.report, report, 'utf8');
console.log('Evaluated ' + requests.length + ' cases, ' + failures + ' failures.');
if (expected.size) console.log(sampleMatches + '/' + expected.size + ' exact worked-sample allocation matches.');
if (failures) process.exitCode = 1;

function audit(req, csv, trace) {
  const result = { id: req.case_id, errors: [], notes: [], context: '' };
  const check = (condition, message) => { if (!condition) result.errors.push(message); };
  const output = { ...csv };
  for (const field of header.filter(key => key.endsWith('_json'))) {
    try { output[field] = JSON.parse(csv[field]); } catch { output[field] = null; }
    check(Array.isArray(output[field]) && output[field].every(value => value && typeof value === 'object' && !Array.isArray(value)),
      'Malformed ' + field + '.');
    check(!csv[field].includes('\n'), 'Multiline JSON in ' + field + '.');
  }
  if (result.errors.length) return result;
  const tool = name => trace.tool_calls.find(call => call.tool === name)?.output;
  const rows = tool('query_report_snapshots') ?? [];
  const media = new Set((tool('inspect_creative') ?? []).flatMap(row => row.files.map(file => file.path)));
  const local = new Set((store.byCase.get(req.case_id) ?? []).map(scope => scope.scope_id));
  const ids = new Set(output.evidence_refs_json.map(row => row.source_id));
  const brief = store.briefs.get(req.campaign_id)?.name;
  check(tool('retrieve_brief') === brief && ids.has(brief) && trace.as_of === req.as_of &&
    trace.success_event === req.success_event, 'Incorrect brief, goal or cutoff.');
  check(local.size === tool('query_scoped_delivery')?.length && [...local].every(id => tool('query_scoped_delivery').includes(id)),
    'Case scope query is incomplete.');
  check(JSON.stringify(trace.rollout.allocations) === JSON.stringify(output.allocations_json), 'Trace and CSV allocations differ.');
  for (const row of rows) {
    const delivery = store.deliveries.get(row.delivery_id);
    check(delivery?.scope_id === row.scope_id && delivery?.ad_id === row.as_served_ad &&
      delivery?.delivery_date <= req.as_of && store.ads.get(delivery.ad_id)?.campaign_id === req.campaign_id,
    'Incorrect delivery join ' + row.delivery_id + '.');
    for (const id of [...row.outcome_reports, ...row.secondary_reports, row.limit_id, ...row.prior_limit_ids].filter(Boolean)) {
      const snapshot = snapshots.get(id);
      check(snapshot?.reported_on <= req.as_of && (!snapshot.effective_on || snapshot.effective_on <= req.as_of) &&
        (snapshot.delivery_id ? snapshot.delivery_id === row.delivery_id
          : snapshot.scope_id === row.scope_id && snapshot.ad_id === row.as_served_ad), 'Wrong record or future evidence ' + id + '.');
    }
  }
  for (const ref of output.evidence_refs_json) {
    const id = ref.source_id;
    const snapshot = snapshots.get(id);
    check(ref.detail && (id === brief || snapshot || media.has(id) || store.byTest.has(id) ||
      store.ads.has(id) || store.scopes.has(id) || store.deliveries.has(id)), 'Unresolved source ' + id + '.');
    if (snapshot) check(snapshot.reported_on <= req.as_of, 'Citation released after cutoff ' + id + '.');
  }

  const scopeSpend = new Map();
  const bookingKeys = new Set();
  const available = Number(csv.unallocated_budget_usd);
  const total = output.allocations_json.reduce((sum, row) => sum + row.allocation_usd, 0);
  check(available >= 0 && near(total + available, Number(req.budget_usd)), 'Campaign budget does not reconcile.');
  for (const booking of output.allocations_json) {
    const id = booking.ad_variant_id;
    const scopeId = booking.scope?.scope_id;
    const key = scopeId + '/' + id;
    const spend = booking.allocation_usd;
    const scope = store.scopes.get(scopeId);
    const ad = store.ads.get(id);
    const metric = output.decision_metrics_json.find(item => item.ad_variant_id === id && item.scope?.scope_id === scopeId
      && item.qualifying_outcome_status);
    check(!bookingKeys.has(key) && Number.isFinite(spend) && spend > 0, 'Repeated or invalid booking ' + key + '.');
    bookingKeys.add(key);
    check(local.has(scopeId) && scope?.eligible === 1 && ad?.ad_source === 'campaign' && ad?.campaign_id === req.campaign_id,
      'Ineligible funded placement ' + key + '.');
    check(metric?.delivery_ids?.every(id => store.deliveries.get(id)?.scope_id === scopeId && store.deliveries.get(id)?.ad_id === ad.ad_id
      && ids.has(id)), 'Funded decision lacks linked delivery evidence ' + key + '.');
    if (!metric) continue;
    const history = recompute(req, metric.delivery_ids);
    check(history?.outcomes > 0 && near(history.outcomes, metric.qualifying_outcomes) && near(history.spend, metric.spend_usd)
      && near(history.spend / history.outcomes, metric.cost_per_qualifying_outcome_usd), 'Incorrect primary metric ' + key + '.');
    check(history?.pass === true && metric.secondary.meets_limit === true && near(history.pct, metric.secondary.value)
      && near(history.numerator, metric.secondary.numerator) && near(history.denominator, metric.secondary.denominator),
    'Funded guardrail is unsupported ' + key + '.');
    if (/zero live-mode misroutes|zero live.mode routing|clean live-mode audit/i.test(req.question)) {
      const extra = recompute({ ...req, secondary_metric: 'live_mode_misrouting_rate',
        secondary_limit_pct: '0', secondary_operator: '<=' }, metric.delivery_ids);
      check(extra.pass === true && metric.additional_guardrails?.[0]?.meets_limit === true, 'Live-mode audit is not clean for ' + key + '.');
    }
    const terms = (store.byLimit.get(key) ?? []).filter(row => row.effective_on <= req.as_of && row.reported_on <= req.as_of)
      .sort((a,b) => b.effective_on.localeCompare(a.effective_on) || b.reported_on.localeCompare(a.reported_on))[0];
    if (terms) {
      check(ids.has(terms.limit_id), 'Current signed terms missing ' + key + '.');
      if (terms.max_spend_usd != null) check(spend <= terms.max_spend_usd, 'Ad cap exceeded ' + key + '.');
      if (terms.remaining_capacity != null) check(spend * history.outcomes / history.spend <= terms.remaining_capacity + .00001,
        'Local capacity exceeded ' + key + '.');
    }
    if (metric.forecast) {
      check(near(spend, metric.forecast.quoted_booking_usd) && output.allocations_json.length === 1,
        'Indivisible booking violated ' + key + '.');
      check(metric.forecast.projected_whole_qualifying_outcomes === Math.floor(spend * history.outcomes / history.spend + 1e-9),
        'Projected count differs from historical yield ' + key + '.');
    }
    if (req.objective === 'net_value') {
      const contribution = metric.contribution_per_qualifying_outcome_usd - metric.incentive_per_outcome_usd;
      check(near(metric.primary.value, contribution * history.outcomes - history.spend), 'Net value formula differs ' + key + '.');
      if (metric.forecast) check(metric.forecast.projected_net_value_usd > 0 && near(metric.forecast.projected_net_value_usd,
        metric.forecast.projected_whole_qualifying_outcomes * contribution - spend), 'Projected net value differs ' + key + '.');
    }
    const audit = tool('verify_rollout_constraints')?.find(item => item.scope_id === scopeId && item.ad_id === id);
    check(audit?.artwork_clearance !== false && audit?.exclusions.length === 0, 'Funded placement fails stated constraints ' + key + '.');
    scopeSpend.set(scopeId, (scopeSpend.get(scopeId) ?? 0) + spend);
  }
  for (const [id, dollars] of scopeSpend) {
    const cap = store.scopes.get(id)?.max_spend_usd;
    check(cap == null || dollars <= cap + .00001, 'Scope cap exceeded ' + id + '.');
  }
  for (const rule of trace.rollout.rules.shared) {
    const sharedSpend = output.allocations_json.filter(item => rule.ads.includes(item.ad_variant_id))
      .reduce((sum, item) => sum + item.allocation_usd, 0);
    check(rule.effective_on <= req.as_of && sharedSpend * 100 <= rule.cap + .0001, 'Shared cap exceeded or future terms applied.');
  }

  const completed = output.comparisons_json.filter(test => test.status === 'analyzed');
  const needed = [...store.byTest].filter(([, rows]) => rows.some(row => local.has(store.deliveries.get(row.delivery_id)?.scope_id))
    && rows.every(row => row.reported_on <= req.as_of));
  for (const [id, design] of needed) {
    const comparison = completed.find(test => test.comparison_id === id);
    check(comparison && ids.has(id) && design.every(arm => comparison.arms.includes(arm.arm_id)),
      'Incomplete completed comparison ' + id + '.');
    if (!comparison) continue;
    for (const arm of comparison.arm_results) {
      check(design.filter(row => row.arm_id === arm.arm_id).every(row => arm.delivery_ids.includes(row.delivery_id)),
        'Incorrect assignment ' + id + ' ' + arm.arm_id + '.');
      for (const measure of [...arm.deliveries, arm.result].filter(Boolean)) {
        const history = recompute(req, measure.delivery_ids);
        if (history?.outcomes != null) check(near(history.outcomes, measure.qualifying_outcomes)
          && near(history.spend, measure.spend_usd), 'Incorrect historical comparison outcome ' + id + '.');
        if (history?.pct != null) check(near(history.pct, measure.secondary.value)
          && history.pass === measure.secondary.meets_limit, 'Incorrect comparison guardrail ' + id + '.');
      }
    }
  }
  for (const test of output.comparisons_json.filter(item => item.status === 'proposed')) {
    check(test.arms.length === 2 && test.varied.length === 1 && test.held_fixed.length >= 4
      && test.decision_rule.includes(req.secondary_limit_pct + '%'), 'Incomplete future test design.');
    for (const quote of test.options ?? [test]) {
      if (quote.estimated_cost_usd != null) check(near(quote.available_for_test_usd, available)
        && quote.fits_budget === (quote.estimated_cost_usd <= available), 'Test estimate does not reconcile with rollout.');
      if (quote.minimum_media_per_arm_usd != null) check(near(quote.estimated_cost_usd,
        2 * quote.minimum_media_per_arm_usd + quote.one_time_fee_usd), 'Test cost omitted media or setup.');
      if (quote.result_on && quote.results_due_on) check(quote.fits_deadline === (quote.result_on <= quote.results_due_on),
        'Test result schedule is inconsistent.');
      if (quote.results_due_on && quote.fits_deadline == null) result.notes.push('Exact test result timing requires additional confirmation.');
    }
  }
  for (const creative of output.creative_recommendations_json) {
    check(ids.has(creative.source_id) && creative.reference && creative.element && creative.proposed_change, 'Creative claim is uncited.');
  }
  if (output.creative_recommendations_json.length) result.notes.push('Creative references resolved. Assess interpretation qualitatively.');
  if (!output.allocations_json.length) result.notes.push('Rollout held based on the cited requirements.');
  if (expected.has(req.case_id)) {
    result.sample = signature(output.allocations_json) === signature(JSON.parse(expected.get(req.case_id).allocations_json));
    if (!result.sample) result.notes.push('Worked sample allocation differs.');
  }
  result.context = rows.length + ' deliveries, ' + media.size + ' assets, ' + completed.length +
    ' completed tests, $' + total.toFixed(2) + ' booked, $' + available.toFixed(2) + ' open.';
  return result;
}

function signature(allocations) {
  return allocations.map(row => [row.ad_variant_id, row.scope.scope_id, row.allocation_usd].join('/')).sort().join(' ');
}

function near(a, b) {
  return a != null && b != null && Math.abs(a - b) <= .00009;
}

function recompute(req, deliveryIds) {
  let outcomes = 0;
  let spend = 0;
  let numerator = 0;
  let denominator = 0;
  let validOutcomes = true;
  let validSecondary = true;
  for (const id of deliveryIds) {
    const delivery = store.deliveries.get(id);
    if (!delivery || delivery.delivery_date > req.as_of) return null;
    spend += delivery.spend_usd;
    const sort = (a,b) => b.reported_on.localeCompare(a.reported_on);
    const outcome = (store.byOutcome.get(id) ?? []).filter(row => row.reported_on <= req.as_of
      && row.stage === 'outcome' && row.event === req.success_event).sort(sort)[0];
    const secondary = (store.bySecondary.get(id) ?? []).filter(row => row.reported_on <= req.as_of
      && row.metric === req.secondary_metric).sort(sort)[0];
    if (outcome?.count == null || outcome.settles_on || /placeholder|provisional|review still open|partial|incomplete|migration reconciliation pending/i
      .test(outcome.measurement_definition)) validOutcomes = false;
    else outcomes += outcome.count;
    if (secondary?.numerator == null || !secondary.denominator || secondary.settles_on) validSecondary = false;
    else {
      numerator += secondary.numerator;
      denominator += secondary.denominator;
    }
  }
  const pct = validSecondary && denominator > 0 ? 100 * numerator / denominator : null;
  const pass = pct == null ? null : req.secondary_operator === '>=' ? pct >= +req.secondary_limit_pct : pct <= +req.secondary_limit_pct;
  return { spend, outcomes: validOutcomes ? outcomes : null, numerator, denominator, pct, pass };
}
