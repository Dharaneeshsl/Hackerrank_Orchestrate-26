import { group } from './store.mjs';

export const round = (value, digits = 2) => value == null ? null
  : Number.isFinite(value) ? Number(value.toFixed(digits)) : null;
export const sum = (rows, fn) => rows.reduce((acc, row) => acc + fn(row), 0);
export const metricLabel = name => name?.replaceAll('_', ' ') ?? '';
export const region = scope => scope.region ? scope.region + ' (' + scope.country + ')' : scope.country;
export const money = value => '$' + round(value).toLocaleString('en-US', { maximumFractionDigits: 2 });

const provisional = /dashboard placeholder|qualification review still open|provisional browser-session|migration reconciliation pending/i;
const partial = /partial|incomplete|first \d+ days only/i;

function status(rows, complete) {
  if (rows.some(row => row?.settles_on || provisional.test(row?.measurement_definition))) return 'pending';
  if (rows.some(row => partial.test(row?.measurement_definition))) return 'partial_window';
  return rows.every(row => row && complete(row)) ? 'confirmed' : 'unavailable';
}

export function measure(request, deliveries, unitValue = null, incentive = 0) {
  const events = deliveries.map(delivery =>
    delivery.outcomes.find(report => report.event === request.success_event && report.stage === 'outcome'));
  const reviews = deliveries.map(delivery => delivery.secondary.find(report => report.metric === request.secondary_metric));
  const outcomeStatus = status(events, report => report.count != null);
  const reviewStatus = status(reviews, report => report.numerator != null && report.denominator > 0);
  const spend = sum(deliveries, delivery => delivery.spend_usd);
  const outcomes = outcomeStatus === 'confirmed' ? sum(events, row => row.count) : null;
  const numerator = reviews.every(row => row?.numerator != null) ? sum(reviews, row => row.numerator) : null;
  const denominator = reviews.every(row => row?.denominator != null) ? sum(reviews, row => row.denominator) : null;
  const pct = numerator != null && denominator > 0 ? 100 * numerator / denominator : null;
  const limit = Number(request.secondary_limit_pct);
  const operator = request.secondary_operator;
  const meets = reviewStatus === 'confirmed' ? (operator === '>=' ? 100 * numerator >= limit * denominator
    : 100 * numerator <= limit * denominator) : null;
  const cpo = spend > 0 && outcomes > 0 ? spend / outcomes : null;
  const value = unitValue != null && outcomes != null ? (unitValue - incentive) * outcomes - spend : null;
  const primaryValue = { cost_per_outcome: cpo, max_confirmed_outcomes: outcomes, net_value: value }[request.objective];
  const primary = {
    name: request.objective,
    value: round(primaryValue, 4),
    unit: request.objective === 'max_confirmed_outcomes' ? 'outcomes' : 'USD',
    status: outcomeStatus === 'confirmed' && primaryValue == null ? 'unavailable' : outcomeStatus,
  };
  const secondary = {
    name: request.secondary_metric, value: round(pct, 4), unit: 'percent',
    status: reviewStatus, operator, limit, meets_limit: meets, numerator, denominator,
    window_days: reviews.length && reviews.every(row => row?.window_days === reviews[0]?.window_days)
      ? reviews[0]?.window_days ?? null : null,
    settles_on: reviews.map(row => row?.settles_on).filter(Boolean).sort().at(-1) ?? null,
  };
  if (reviewStatus !== 'confirmed') secondary.value = null;
  const funnel = deliveries.flatMap(delivery => delivery.outcomes.filter(report => report.stage === 'funnel')
    .map(report => ({ delivery_id: delivery.delivery_id, report_id: report.report_id, event: report.event,
      count: provisional.test(report.measurement_definition) ? null : report.count,
      status: status([report], row => row.count != null), measurement_definition: report.measurement_definition })));
  return { events, reviews, outcomes, outcomeStatus, spend, cpo, value, primary, secondary, funnel,
    impressions: sum(deliveries, row => row.impressions), clicks: sum(deliveries, row => row.clicks) };
}

export function objectiveTerms(request, rows) {
  const q = request.question;
  const applicable = q.split(/(?<=\.)\s+/).filter(sentence => {
    const date = sentence.match(/\d{4}-\d{2}-\d{2}/)?.[0];
    return !date || date <= request.as_of;
  }).join(' ');
  const contributions = new Map();
  for (const match of applicable.matchAll(/\$([\d.]+)\s+per qualifying (?:unit|order|outcome)\s+for\s+(ad_\d+)/gi)) {
    contributions.set(match[2], Number(match[1]));
  }
  for (const match of applicable.matchAll(/\b(ad_\d+)\s+(?:at |is |has |earns )?\$([\d.]+)\s+per qualifying/gi)) {
    contributions.set(match[1], Number(match[2]));
  }
  const quote = rows.map(row => row.limit?.reason?.match(/contribution is \$([\d.]+)\s+per qualifying/i)?.[1]).find(Boolean);
  const included = /already reflect(?:s)? returns and offer credits|already (?:includes|nets out) (?:the )?incentive/i.test(applicable);
  return {
    unit: quote ? Number(quote) : contributions.get(rows[0].ad_id)
      ?? (request.outcome_value_usd ? Number(request.outcome_value_usd) : null),
    incentive: included ? 0 : Number(request.incentive_cost_usd || 0),
  };
}

export function candidateGroups(evidence) {
  return [...group(evidence.local, row => row.scope_id + '/' + row.ad_id).values()];
}

export function serializeMetric(candidate) {
  const { rows, metric, cap, scope, ad, reasons, terms, forecast, score, heldOut } = candidate;
  return {
    ad_variant_id: ad.ad_id,
    scope: scopeDetails(scope),
    delivery_ids: rows.map(row => row.delivery_id),
    spend_usd: round(metric.spend),
    impressions: metric.impressions,
    clicks: metric.clicks,
    ctr_pct: metric.impressions > 0 ? round(100 * metric.clicks / metric.impressions, 4) : null,
    success_event: candidate.successEvent,
    qualifying_outcomes: metric.outcomes,
    qualifying_outcome_status: metric.outcomeStatus,
    outcome_settles_on: metric.events.map(row => row?.settles_on).filter(Boolean).sort().at(-1) ?? null,
    primary: metric.primary,
    secondary: metric.secondary,
    ...(candidate.extraGuardrails?.length ? { additional_guardrails: candidate.extraGuardrails } : {}),
    cost_per_qualifying_outcome_usd: round(metric.cpo, 4),
    qualifying_outcomes_per_100_usd: metric.outcomes != null && metric.spend > 0 ? round(100 * metric.outcomes / metric.spend, 4) : null,
    funnel: metric.funnel,
    placement_cap_usd: scope.max_spend_usd,
    ad_cap_usd: rows[0].limit?.max_spend_usd ?? null,
    remaining_capacity: rows[0].limit?.remaining_capacity ?? null,
    supported_cap_usd: Number.isFinite(cap) ? round(cap) : null,
    exclusions: reasons,
    excluded_from_placement_comparison: heldOut,
    ...(terms.unit != null ? { contribution_per_qualifying_outcome_usd: terms.unit, incentive_per_outcome_usd: terms.incentive,
      net_value_per_media_dollar_usd: round(metric.value / metric.spend, 4) } : {}),
    ...(forecast ? { forecast } : {}),
    ...(Number.isFinite(score) ? { relative_objective_score: round(score, 6) } : {}),
  };
}

export function scopeDetails(scope) {
  const { scope_id, country, region, audience, platform, channel, device, os, language, age_band, eligible } = scope;
  return { scope_id, country, region, audience, platform, channel, device, os, language, age_band,
    eligible: eligible === null ? null : Boolean(eligible) };
}



