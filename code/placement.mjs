import { round, measure, objectiveTerms, candidateGroups } from './metrics.mjs';
import { assessCreative } from './creative.mjs';
import { creativeMatches } from './creative-match.mjs';

const usd = '(\\d+(?:\\.\\d{1,2})?)';
const ceiling = value => value == null ? Infinity : Math.floor((value + 1e-8) * 100);

export function constraints(evidence) {
  const { request, local } = evidence;
  const { question: q } = request;
  const shared = [];
  const sharedMatches = [...q.matchAll(/shared cap (?:covers|applies to)\s+((?:ad_\d+)(?:(?:,?\s+and|,)\s+ad_\d+)*)[^.]*\./gi)];
  for (const match of sharedMatches) {
    const terms = [...q.matchAll(new RegExp('shared cap published and effective on (\\d{4}-\\d{2}-\\d{2}) (?:was|is) \\$' + usd, 'gi'))]
      .filter(item => item[1] <= request.as_of).sort((a, b) => b[1].localeCompare(a[1]));
    if (terms.length) shared.push({ ads: match[1].match(/ad_\d+/g), cap: ceiling(Number(terms[0][2])), effective_on: terms[0][1] });
  }
  const indivisible = /full-budget alternatives|one complete block|no partial blocks/i.test(q)
    || local.some(row => /signed indivisible booking/.test(row.limit?.reason));
  return {
    shared,
    indivisible,
    noRollout: /(?:has|have) already assigned (?:the|all) .*spend|no new media spend|no rollout dollars|only plan the test/i.test(q),
    minimum: Number(q.match(/at least (\d+) confirmed outcomes before funding/i)?.[1] ?? 1),
  };
}

function splitAudits(evidence) {
  const heldOut = new Map();
  for (const arms of evidence.tests) {
    for (const arm of arms) {
      const assignment = arm.assignment_method;
      if (/^first treatment delivery/i.test(assignment) &&
        /earlier treatment delivery contains only households that responded to the opt-in|retained part of the treatment was also paced to the high-intent/i.test(assignment)) {
        heldOut.set(arm.delivery_id, 'First treatment delivery also changed audience selection');
      }
      if (/^refill delivery|^supplemental delivery|^supplementary delivery|^unassigned delivery/i.test(assignment)
        && /no cross-list|repeat|overlap|unapproved|different|dedup|open list|unlinked roster|never used|automatic audience expansion|legacy CRM|do not share|cannot be joined/i.test(assignment)) {
        heldOut.set(arm.delivery_id, 'Non-comparable supplemental comparison cohort');
      }
    }
  }
  return heldOut;
}

export function scorePlacements(evidence, rules) {
  const { request } = evidence;
  const heldOut = splitAudits(evidence);
  const artworkMatches = creativeMatches(request, evidence.local);
  return candidateGroups(evidence).map(group => {
    const { ad, scope, limit } = group[0];
    const rows = group.filter(row => !heldOut.has(row.delivery_id));
    const primaryRows = rows.length ? rows : group;
    const terms = objectiveTerms(request, primaryRows);
    const metric = measure(request, primaryRows, terms.unit, terms.incentive);
    const reasons = [];
    const artwork = assessCreative(primaryRows[0]);
    const match = artworkMatches?.get(scope.scope_id + '/' + ad.ad_id);
    if (match && !artwork.required) {
      Object.assign(artwork, { required: true, eligible: match.eligible,
        reason: match.eligible ? null : 'Delivered creative does not match the requested package',
        reference: 'Requested package “' + match.requirement + '”. Delivered copy “' + (ad.ad_copy ?? '') + '”',
        keep_visible: match.eligible ? match.requirement : null, source_id: ad.ad_id });
    }
    const extraGuardrails = [];
    if (/zero live-mode misroutes|zero live.mode routing|clean live-mode audit/i.test(request.question)) {
      const misroute = measure({ ...request, secondary_metric: 'live_mode_misrouting_rate',
        secondary_operator: '<=', secondary_limit_pct: '0' }, primaryRows).secondary;
      extraGuardrails.push(misroute);
      if (misroute.meets_limit !== true) reasons.push('Separate live-mode misroute review does not establish zero misroutes');
    }
    const capacityCap = limit?.remaining_capacity != null && metric.cpo != null
      ? limit.remaining_capacity * metric.cpo : Infinity;
    const cap = Math.min(scope.max_spend_usd ?? Infinity, limit?.max_spend_usd ?? Infinity, capacityCap);
    if (rules.noRollout) reasons.push('Request reserves this decision for a future test');
    if (!rows.length) reasons.push(heldOut.get(group[0].delivery_id));
    if (scope.eligible !== 1 || ad.ad_source !== 'campaign') reasons.push('Scope or variant is ineligible');
    if (ceiling(cap) <= 0) reasons.push('No additional inventory or spend clearance');
    if (metric.outcomes === null) reasons.push('Qualifying outcome ' + metric.outcomeStatus);
    else if (metric.outcomes < rules.minimum) reasons.push('Fewer than ' + rules.minimum + ' confirmed qualifying outcomes');
    if (metric.spend <= 0) reasons.push('No usable spend baseline');
    if (metric.secondary.meets_limit !== true) reasons.push(metric.secondary.meets_limit === false
      ? 'Secondary limit failed' : 'Secondary ' + metric.secondary.status);
    if (artwork.eligible === false) reasons.push(artwork.reason);
    if (artwork.eligible === null && artwork.required) reasons.push(artwork.reason);
    const valueObjective = request.objective === 'net_value';
    const yieldPerDollar = metric.spend > 0 && metric.outcomes != null ? metric.outcomes / metric.spend : null;
    let score = yieldPerDollar;
    if (valueObjective) {
      score = terms.unit != null && yieldPerDollar != null ? yieldPerDollar * (terms.unit - terms.incentive) - 1 : null;
      if (terms.unit == null) reasons.push('Signed unit contribution unavailable at cutoff');
      else if (score <= 0 && score != null) reasons.push('Historical net contribution per media dollar is nonpositive');
    }
    let forecast = null;
    if (rules.indivisible) {
      const booking = limit?.max_spend_usd ?? (/full-budget alternatives/i.test(request.question) ? +request.budget_usd : null);
      const projected = yieldPerDollar != null && booking != null ? Math.floor(booking * yieldPerDollar + 1e-9) : null;
      const projectedValue = projected != null && terms.unit != null ? projected * (terms.unit - terms.incentive) - booking : null;
      forecast = { status: 'projected', quoted_booking_usd: booking, projected_whole_qualifying_outcomes: projected,
        projected_net_value_usd: round(projectedValue), historical_yield_per_usd: round(yieldPerDollar, 6) };
      score = valueObjective ? projectedValue : projected;
      if (booking == null || booking > cap || booking > +request.budget_usd) reasons.push('No affordable full booking at signed price');
      if (!(score > 0)) reasons.push('No positive supported full-booking result');
    }
    return { rows: primaryRows, successEvent: request.success_event, metric, ad, scope, cap, terms, artwork,
      reasons, forecast, score, extraGuardrails, heldOut: group.filter(row => heldOut.has(row.delivery_id)).map(row => row.delivery_id) };
  }).sort((a, b) => (b.score ?? -Infinity) - (a.score ?? -Infinity)
    || (b.metric.outcomes ?? -1) - (a.metric.outcomes ?? -1) || a.ad.ad_id.localeCompare(b.ad.ad_id));
}

export function allocate(candidates, rules, budget) {
  let balance = ceiling(budget);
  const scopes = new Map();
  const shared = rules.shared.map(rule => ({ ...rule, remaining: rule.cap }));
  const allocations = [];
  for (const candidate of candidates) {
    if (balance <= 0 || (rules.indivisible && allocations.length)) break;
    if (candidate.reasons.length) continue;
    const { ad, scope, cap, forecast } = candidate;
    const room = scopes.get(scope.scope_id) ?? ceiling(scope.max_spend_usd);
    const common = shared.filter(rule => rule.ads.includes(ad.ad_id));
    const max = Math.min(balance, room, ceiling(cap), ...common.map(rule => rule.remaining));
    const cents = rules.indivisible ? ceiling(forecast.quoted_booking_usd) : max;
    if (!Number.isFinite(cents) || cents <= 0 || cents > max) continue;
    const allocation = { ad_variant_id: ad.ad_id, scope: { scope_id: scope.scope_id }, allocation_usd: cents / 100 };
    allocations.push({ allocation, candidate });
    scopes.set(scope.scope_id, room - cents);
    for (const rule of common) rule.remaining -= cents;
    balance -= cents;
  }
  return { allocations, remaining: balance / 100 };
}
