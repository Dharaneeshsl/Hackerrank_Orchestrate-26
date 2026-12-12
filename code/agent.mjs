import { group } from './store.mjs';
import { allocate, constraints, scorePlacements } from './placement.mjs';
import { analyzeComparisons, futureComparison, priceTest } from './comparisons.mjs';
import { copyLanguage, creativePlan, playedFacts, playedWindow } from './creative.mjs';
import { measure, metricLabel, money, region, round, serializeMetric, sum, scopeDetails } from './metrics.mjs';

export async function runAgent(store, request, narrator = null) {
  const evidence = store.fetch(request);
  const rules = constraints(evidence);
  const candidates = scorePlacements(evidence, rules);
  const budget = Number(request.budget_usd);
  const { allocations, remaining } = allocate(candidates, rules, budget);
  const creative = creativePlan(evidence, candidates, allocations);
  const comparisons = analyzeComparisons(evidence);
  const quote = creative.experiment ? priceTest(evidence, remaining) : null;
  if (creative.experiment) comparisons.push(futureComparison(evidence, creative.base, creative.experiment, quote));
  const peer = evidence.peers.map(row => benchmark(evidence, row, candidates));
  const rationale = explain(evidence, candidates, allocations, remaining, comparisons, peer, quote);
  const references = collectReferences(evidence, creative.recommendations);
  const decisionMetrics = candidates.map(serializeMetric);
  for (const item of peer) decisionMetrics.push(item);
  const additional = analyticalViews(evidence, candidates, allocations);
  if (additional) decisionMetrics.push(additional);
  const plan = {
    case_id: request.case_id,
    allocations_json: allocations.map(item => item.allocation),
    unallocated_budget_usd: remaining,
    decision_metrics_json: decisionMetrics,
    creative_recommendations_json: creative.recommendations,
    comparisons_json: comparisons,
    evidence_refs_json: references,
    rationale,
  };
  const synthesis = narrator ? await narrator(evidence, plan) : null;
  if (synthesis?.rationale) plan.rationale = synthesis.rationale;
  const trace = {
    case_id: request.case_id, as_of: request.as_of, success_event: request.success_event, budget_usd: budget,
    tool_calls: [
      { tool: 'retrieve_brief', input: request.campaign_id, output: evidence.brief.name },
      { tool: 'query_scoped_delivery', input: { case_id: request.case_id, as_of: request.as_of },
        output: evidence.scopes.map(scope => scope.scope_id) },
      { tool: 'query_report_snapshots', input: request.as_of,
        output: [...evidence.deliveries.values()].map(row => ({
          delivery_id: row.delivery_id, as_served_ad: row.ad_id, scope_id: row.scope_id,
          outcome_reports: row.outcomes.map(report => report.report_id),
          secondary_reports: row.secondary.map(report => report.report_id), limit_id: row.limit?.limit_id ?? null,
          prior_limit_ids: row.prior_limits.map(limit => limit.limit_id),
        })) },
      { tool: 'inspect_creative', output: [...evidence.deliveries.values()].map(row => ({
        ad_id: row.ad_id, delivery_id: row.delivery_id, copy_language: copyLanguage(row.ad.ad_copy),
        audience_language: row.scope.language, files: row.assets, served_window_ms: playedWindow(row),
        observations: playedFacts(row), segment_ids: row.segments.map(segment => segment.segment_report_id),
      })) },
      { tool: 'analyze_comparisons', output: comparisons },
      { tool: 'verify_rollout_constraints', output: candidates.map(candidate => ({
        scope_id: candidate.scope.scope_id, ad_id: candidate.ad.ad_id, exclusions: candidate.reasons,
        artwork_clearance: candidate.artwork.eligible, held_out_deliveries: candidate.heldOut,
      })) },
    ],
    rollout: { allocations: plan.allocations_json, remaining, rules },
    model: synthesis?.usage ?? null,
  };
  return { plan, trace };
}

function collectReferences(evidence, recommendations) {
  const { request } = evidence;
  const refs = new Map();
  const add = (id, detail) => {
    if (!id) return;
    if (!refs.has(id)) refs.set(id, new Set());
    refs.get(id).add(detail);
  };
  add(evidence.brief.name, 'Campaign brief: audience, success definition, budget and timing.');
  for (const scope of evidence.scopes) {
    add(scope.scope_id, [region(scope), scope.audience, scope.channel, scope.language,
      scope.eligible ? 'eligible' : 'ineligible', scope.max_spend_usd == null ? null : 'scope cap ' + money(scope.max_spend_usd)]
      .filter(Boolean).join(' / '));
  }
  for (const row of evidence.deliveries.values()) {
    add(row.delivery_id, row.ad_id + ' in ' + row.scope_id + ' on ' + row.delivery_date + ': ' + money(row.spend_usd) +
      ', ' + row.impressions + ' impressions, ' + row.clicks + ' clicks.');
    for (const report of row.outcomes) {
      const detail = report.event + ': ' + (report.count == null ? 'pending or unavailable' : report.count)
        + (report.settles_on ? ', expected ' + report.settles_on : '') + ' for ' + row.delivery_id
        + (report.measurement_definition ? '. ' + report.measurement_definition : '');
      add(report.report_id, detail);
    }
    for (const report of row.secondary) {
      add(report.report_id, report.metric + ' for ' + row.delivery_id + ': ' +
        (report.numerator == null ? 'not settled' : report.numerator + '/' + report.denominator) +
        ' in ' + report.window_days + ' days' + (report.settles_on ? ', expected ' + report.settles_on : '') + '.');
    }
    if (row.limit) add(row.limit.limit_id, 'Effective ' + row.limit.effective_on + ' for ' + row.ad_id + ' / ' + row.scope_id + ': ' + row.limit.reason);
    add(row.ad_id, row.ad.brand + ' ' + row.ad.ad_source + ' copy: “' + (row.ad.ad_copy ?? '').trim() +
      '”. CTA: ' + (row.ad.cta || 'no label') + '. Copy language: ' + (copyLanguage(row.ad.ad_copy) ?? 'unavailable') + '.');
    for (const asset of row.assets) {
      const facts = playedFacts(row).filter(fact => fact.path === asset.path);
      add(asset.path, (facts.length ? facts.map(fact => fact.description).join(' ') : 'Read the attached local ' + asset.type + '.')
        + ' Linked to ' + row.ad_id + ' in ' + row.delivery_id + '.');
    }
    if (/segment|timestamp|frame|clip|video|opening|edit|footage/i.test(request.question) || row.limit?.reason?.includes('trafficking')) {
      for (const segment of row.segments) add(segment.segment_report_id, row.delivery_id + ' original asset ' + segment.segment_start_ms
        + '–' + segment.segment_end_ms + ' ms: ' + segment.cta_clicks + ' CTA clicks on ' + segment.playbacks_at_start + ' playbacks at start.');
    }
  }
  for (const test of evidence.tests) add(test[0].comparison_id, 'Assignment, arm membership and design reported on ' + test[0].reported_on + '.');
  for (const item of recommendations) add(item.source_id, item.reference);
  return [...refs].map(([source_id, details]) => ({ source_id, detail: [...details].join(' ') }));
}

function benchmark(evidence, row, candidates) {
  const { request } = evidence;
  const base = candidates.find(candidate => candidate.scope.eligible && candidate.metric.outcomes > 0);
  const outcome = row.outcomes.find(report => report.stage === 'outcome');
  const engagement = row.outcomes.filter(report => report.stage === 'funnel');
  const sameEvent = outcome?.event === request.success_event;
  const sameAudience = base && base.scope.audience.toLowerCase() === row.scope.audience.toLowerCase();
  const samePlacement = base && base.scope.channel === row.scope.channel && base.scope.country === row.scope.country;
  const baseDay = base?.rows[0]?.delivery_date;
  const sameWindow = baseDay === row.delivery_date && !engagement.some(report => /partial|incomplete/i.test(report.measurement_definition));
  const latest = outcome?.measurement_definition ?? '';
  const settled = outcome?.count != null && !outcome.settles_on && !/partial|provisional|placeholder|pending|incomplete/i.test(latest);
  const compatible = sameEvent && Boolean(sameAudience && samePlacement && sameWindow && settled);
  const compare = [!sameEvent && 'qualifying event differs or is unavailable',
    !sameAudience && 'audience differs', !samePlacement && 'delivery context differs',
    !sameWindow && 'window differs or is partial', !settled && 'qualifying baseline is unsettled or unavailable'].filter(Boolean);
  return {
    analysis: 'reference_delivery_review', brand: row.ad.brand, ad_variant_id: row.ad_id,
    scope: scopeDetails(row.scope), delivery_id: row.delivery_id, delivery_date: row.delivery_date, client_reference_delivery_date: baseDay ?? null,
    spend_usd: row.spend_usd, impressions: row.impressions, clicks: row.clicks,
    ctr_pct: row.impressions ? round(100 * row.clicks / row.impressions, 4) : null,
    outcome_event: outcome?.event ?? null, outcome_count: settled ? outcome.count : null,
    outcome_definition: outcome?.measurement_definition ?? null, outcome_report_id: outcome?.report_id ?? null,
    engagement_reports: engagement.map(report => ({ report_id: report.report_id, event: report.event,
      count: report.count, measurement_definition: report.measurement_definition })),
    usable_as_performance_benchmark: compatible, comparability_findings: compare,
    creative_reference: playedFacts(row)[0]?.description ?? row.ad.ad_copy?.split('\n')[0] ?? null,
  };
}

function analyticalViews(evidence, candidates, allocations) {
  const { request } = evidence;
  const q = request.question;
  const funded = allocations.map(item => item.candidate);
  const detail = {};
  const filter = funded.length ? funded : candidates.filter(candidate => candidate.scope.eligible);
  if (/combined|pool|together|one cost.per/i.test(q) && funded.length > 1) {
    const metric = measure(request, funded.flatMap(item => item.rows));
    detail.combined_funded_history = { spend_usd: round(metric.spend), qualifying_outcomes: metric.outcomes,
      cost_per_outcome_usd: round(metric.cpo, 4), secondary: metric.secondary };
  }
  if (/stress|cushion|gap|additional|one (?:more|fewer)|tolerate|ceiling|floor/i.test(q)) {
    detail.secondary_sensitivity = filter.filter(c => c.metric.secondary.status === 'confirmed').map(c => {
      const { numerator, denominator, value, operator, limit } = c.metric.secondary;
      const bound = (operator === '>=' ? Math.ceil(limit * denominator / 100) : Math.floor(limit * denominator / 100));
      const adverse = numerator + (operator === '>=' ? -1 : 1);
      return { ad_variant_id: c.ad.ad_id, scope_id: c.scope.scope_id, reviewed: denominator, limit_count: bound,
        margin_percentage_points: round((value - limit) * (operator === '>=' ? 1 : -1), 4),
        adverse_count: adverse < 0 || adverse > denominator ? null : adverse,
        adverse_rate_pct: adverse < 0 || adverse > denominator ? null : round(100 * adverse / denominator, 4) };
    });
  }
  if (/leader|deck|breakdown|most clicks|topline|aggregate|volume|funnel|starts|dashboard/i.test(q)) {
    detail.by_variant_across_local_scopes = [...group(candidates, c => c.ad.ad_id)].map(([adId, items]) => {
      const rows = items.flatMap(item => item.rows);
      const metric = measure(request, rows);
      return { ad_variant_id: adId, spend_usd: round(metric.spend), clicks: metric.clicks,
        confirmed_outcomes_where_settled: sum(items.filter(item => item.metric.outcomes != null), item => item.metric.outcomes),
        outcome_status: metric.outcomeStatus, market_specific_decisions_required: true };
    });
  }
  return Object.keys(detail).length ? { analysis: 'requested_diagnostics', ...detail } : null;
}

function explain(evidence, candidates, allocations, remaining, comparisons, peers, quote) {
  const { request } = evidence;
  const metric = metricLabel(request.secondary_metric);
  const goal = metricLabel(request.success_event);
  const results = allocations.map(({ allocation, candidate }) => {
    const { ad, scope, metric: m, artwork, forecast } = candidate;
    const where = region(scope) + ' ' + scope.channel.replaceAll('_', ' ') + (scope.language ? ' ' + scope.language : '');
    const history = m.outcomes + ' ' + goal + ' on ' + money(m.spend) + ' (' + money(m.cpo) + ' per outcome)';
    const primary = forecast
      ? 'the signed full booking projects ' + forecast.projected_whole_qualifying_outcomes + ' ' + goal
        + (forecast.projected_net_value_usd != null ? ' and ' + money(forecast.projected_net_value_usd) + ' net' : '')
      : history + (m.value != null ? ' and ' + money(m.value) + ' historical net' : '');
    return 'Fund ' + ad.ad_id + ' in ' + where + ' [' + scope.scope_id + '] with ' + money(allocation.allocation_usd) +
      '. ' + primary[0].toUpperCase() + primary.slice(1) + '. ' + metric + ' was ' + m.secondary.numerator +
      '/' + m.secondary.denominator + ' (' + round(m.secondary.value) + '%), satisfying ' +
      m.secondary.operator + ' ' + m.secondary.limit + '%.' +
      candidate.extraGuardrails.map(guard => ' The separate ' + metricLabel(guard.name) + ' review recorded '
        + guard.numerator + '/' + guard.denominator + ', meeting the zero-event condition.').join('') +
      (artwork.keep_visible ? ' Authorized cue: ' + artwork.reference + '.' : '');
  }).join(' ');
  let reason = results || 'Hold rollout at the ' + request.as_of + ' cutoff.';
  const rejected = candidates.filter(candidate => candidate.reasons.length).slice(0, 3);
  for (const c of rejected) {
    const m = c.metric;
    const cpo = m.cpo != null ? ' at ' + money(m.cpo) + ' per qualifying outcome' : '';
    const secondary = m.secondary.status === 'confirmed' ? ', ' + m.secondary.numerator + '/' + m.secondary.denominator
      + ' (' + round(m.secondary.value) + '%) on the guardrail' : '';
    const due = m.secondary.settles_on ?? m.events.find(report => report?.settles_on)?.settles_on;
    reason += ' ' + c.ad.ad_id + ' [' + c.scope.scope_id + '] ' + (m.outcomes == null ? 'has ' + m.outcomeStatus + ' outcomes'
      : 'had ' + m.outcomes + ' qualifying outcomes' + cpo) + secondary + '. ' + c.reasons.join(', ') + '.';
    if (due) reason += ' Its report is scheduled for ' + due + (due > request.decision_deadline ? ', after the booking deadline.' : '. Revisit only if the settled result meets the guardrail and improves the supported allocation.');
  }
  reason += ' Leave ' + money(remaining) + ' unallocated' + (remaining > 0 && allocations.length
    ? ' until additional eligible, cleared inventory or stronger settled evidence is available.' : '.');
  const analyzed = comparisons.find(test => test.status === 'analyzed');
  if (analyzed) reason += ' Use ' + analyzed.comparison_id + ' within its observed assignment and scope. ' + analyzed.attribution;
  if (peers.length) {
    const p = peers[0];
    reason += ' ' + p.delivery_id + ' (' + p.brand + ') has ' + p.clicks + ' clicks on ' + p.impressions +
      ' impressions' + (p.usable_as_performance_benchmark ? ' and meets the comparator checks.'
        : '. Use it for creative inspiration only because ' + p.comparability_findings.join(', ') + '.');
  }
  if (quote?.estimated_cost_usd != null) reason += ' The separate test costs ' + money(quote.estimated_cost_usd) +
    ' against ' + money(remaining) + ' remaining.' + (quote.result_on ? ' Its full result date is ' + quote.result_on + '.' : '') +
    (quote.fits_budget === false || quote.fits_deadline === false || quote.fits_sample === false ? ' Defer until the feasibility requirement clears.' : '');
  if (quote?.options) reason += ' ' + quote.recommendation;
  return reason.replace(/\s+/g, ' ').trim();
}
