import { group } from './store.mjs';
import { copyLanguage, playedFacts, playedWindow } from './creative.mjs';
import { measure, metricLabel, money, objectiveTerms, region, round } from './metrics.mjs';

const list = items => [...new Set(items.filter(Boolean))];
const confounded = /not random|nonrandom|non-random|sequential|open countertop|repeat shoppers|repeat household|non-exclusive|no cross-list|overlap|no cross-arm|assignment.*changed|opt-in|self-select|unlinked roster|never used the.*roster|automatic audience expansion|legacy CRM|cannot be joined back|high-intent.*after assignment/i;

export function analyzeComparisons(evidence) {
  return evidence.tests.map(records => {
    const { request, deliveries } = evidence;
    const arms = [...group(records, 'arm_id')];
    const assignments = list(records.map(row => row.assignment_method));
    const poolingBlocked = assignments.some(text => confounded.test(text));
    const readouts = arms.map(([arm, rows]) => {
      const joined = rows.map(row => deliveries.get(row.delivery_id)).filter(Boolean);
      const eligibleRows = joined.filter(row => !/^refill delivery|^supplemental delivery|^supplementary delivery/i
        .test(rows.find(assignment => assignment.delivery_id === row.delivery_id).assignment_method));
      const deduplicated = rows.some(row => /disjoint subjects|passed deduplication|mutually exclusive assignment roster|unique eligible keys/i.test(row.assignment_method + ' ' + row.held_fixed));
      const canPool = joined.length === 1 || (!poolingBlocked && (deduplicated || joined.every(row =>
        row.scope.audience === joined[0].scope.audience && row.scope.channel === joined[0].scope.channel)));

      const baseline = canPool ? joined : eligibleRows.length === 1 ? eligibleRows : [];
      return {
        arm_id: arm, delivery_ids: rows.map(row => row.delivery_id),
        pooled: canPool && baseline.length > 1,
        result: baseline.length ? armMetrics(request, baseline, objectiveTerms(request, joined)) : null,
        deliveries: joined.map(row => armMetrics(request, [row], objectiveTerms(request, [row]))),
        assignment: list(rows.map(row => row.assignment_method)),
      };
    });
    const campaignRows = records.map(record => deliveries.get(record.delivery_id)).filter(Boolean);
    const varied = list(records.map(row => row.changed_element));
    const held = list(records.map(row => row.held_fixed));
    const changed = actualChanges(campaignRows);
    const unchanged = stableSettings(campaignRows);
    const random = assignments.every(text => /random|assigned panel|mutually exclusive|disjoint subjects/i.test(text));
    const creativeAttribution = poolingBlocked ? 'Assignment comparability is compromised. Use separate delivery results, and rerun with mutually exclusive, randomized eligible cohorts and audited de-duplication.'
      : changed.length > 1 ? 'The change is bundled. Attribute the result to the full arm package and isolate one element before replicating it.'
        : !random ? 'The arms describe observed delivery results. Treat the estimated effect as directional until random assignment and balance are established.'
          : 'The result applies to these assigned arms and their observed audience. Confirm it in a new scope before transferring the effect.';
    const finding = readouts.map(arm => {
      const results = arm.result ? [arm.result] : arm.deliveries;
      return arm.arm_id + ' ' + results.map(result => {
        const primary = result.primary.value == null ? result.outcome_status + ' outcome'
          : result.primary.status + ' ' + metricLabel(result.primary.name) + ' ' + result.primary.value + ' ' + result.primary.unit;
        const secondary = result.secondary.meets_limit == null ? result.secondary.status + ' ' + metricLabel(result.secondary.name)
          : result.secondary.value + '% (' + result.secondary.numerator + '/' + result.secondary.denominator +
            ', ' + (result.secondary.meets_limit ? 'passes' : 'fails') + ' ' +
            result.secondary.operator + ' ' + result.secondary.limit + '%)';
        return result.delivery_ids.join(' + ') + ': ' + money(result.spend_usd) + ', ' +
          (result.qualifying_outcomes ?? result.outcome_status) + ' qualifying outcomes, ' +
          primary + ', ' + secondary;
      }).join(' / ') + (arm.result && arm.deliveries.length > 1 && !arm.pooled ? '; supplemental delivery reported separately below' : '');
    }).join('. ') + '. ' + creativeAttribution;
    return {
      status: 'analyzed', comparison_id: records[0].comparison_id, arms: readouts.map(row => row.arm_id),
      varied: list([...changed, ...varied]), held_fixed: list([...unchanged, ...held]), finding,
      attribution: creativeAttribution, assignment_audit: assignments, arm_results: readouts,
    };
  });
}

function armMetrics(request, rows, terms) {
  const metric = measure(request, rows, terms.unit, terms.incentive);
  return {
    delivery_ids: rows.map(row => row.delivery_id), ad_variant_ids: list(rows.map(row => row.ad_id)),
    scope_ids: list(rows.map(row => row.scope_id)), spend_usd: round(metric.spend),
    qualifying_outcomes: metric.outcomes, outcome_status: metric.outcomeStatus,
    primary: metric.primary, secondary: metric.secondary, cost_per_qualifying_outcome_usd: round(metric.cpo, 4),
    qualifying_outcome_report_ids: list(metric.events.map(report => report?.report_id)),
    secondary_report_ids: list(metric.reviews.map(report => report?.report_id)),
    delivered_creatives: rows.map(row => ({ ad_id: row.ad_id, media_path: row.ad.media_path || null,
      served_window_ms: playedWindow(row), copy_language: copyLanguage(row.ad.ad_copy),
      audience_language: row.scope.language, cta: row.ad.cta || null,
      observed_elements: playedFacts(row).map(fact => fact.description) })),
  };
}

const fields = [
  ['caption', row => row.ad.ad_copy], ['CTA', row => row.ad.cta], ['attached art or video', row => row.ad.media_path],
  ['market', row => region(row.scope)], ['audience', row => row.scope.audience], ['placement', row => row.scope.channel],
  ['device OS', row => row.scope.os], ['audience language', row => row.scope.language],
  ['body copy language', row => copyLanguage(row.ad.ad_copy)],
  ['served video playback window', row => playedWindow(row)?.join('–')],
];

function actualChanges(rows) {
  return fields.filter(([, get]) => new Set(rows.map(get)).size > 1).map(([name]) => name);
}

function stableSettings(rows) {
  return fields.filter(([, get]) => rows.length > 1 && get(rows[0]) && rows.every(row => get(row) === get(rows[0])))
    .map(([name]) => name);
}

export function futureComparison(evidence, base, creative, quote) {
  const { request } = evidence;
  const scope = base?.scope;
  const primaryRule = {
    cost_per_outcome: 'lowers media cost per ' + metricLabel(request.success_event),
    max_confirmed_outcomes: 'raises confirmed ' + metricLabel(request.success_event) + ' at equal media spend',
    net_value: 'increases net contribution per media dollar after media and any per-outcome incentive',
  }[request.objective];
  const fixed = ['randomly split eligible audience with mutually exclusive assignment', 'offer', 'destination',
    'CTA', 'measurement definitions and maturation window', 'delivery dates and equal media per arm'];
  if (scope) fixed.push(region(scope) + ' ' + scope.channel + ' ' + (scope.language ?? '') + ' ' + (scope.os ?? ''));
  if (!/copy|sentence|caption|headline|overlay/i.test(creative.element)) fixed.push('caption');
  if (!/image|opening|shot|frame|crop|video|scene|still|overlay|artwork/i.test(creative.element)) fixed.push('visual asset');
  if (creative.keep_visible) fixed.push('approved cue: ' + creative.keep_visible);
  return {
    status: 'proposed', comparison_id: null,
    arms: [base ? 'A — ' + base.ad.ad_id + ' as currently approved' : 'A — Current approved creative',
      'B — ' + creative.proposed_change],
    varied: [creative.element],
    held_fixed: fixed,
    decision_rule: 'Switch to B only if the mature result reliably ' + primaryRule + ' and ' +
      metricLabel(request.secondary_metric) + ' is ' + request.secondary_operator + ' ' +
      request.secondary_limit_pct + '%. If either arm is still pending or the result is inconclusive, retain A and finish review.',
    ...(quote ?? {}),
  };
}

const months = ['January','February','March','April','May','June','July','August','September','October','November','December'];
const monthDay = '(' + months.join('|') + ')\\s+(\\d{1,2})';
const numeric = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const number = value => numeric[value?.toLowerCase()] ?? (value ? Number(value) : null);

function dateMatch(text, prefix, anchor) {
  const matches = text.match(new RegExp(prefix + '(?:(\\d{4}-\\d{2}-\\d{2})|' + monthDay + ')', 'i'));
  if (!matches) return null;
  if (matches[1]) return matches[1];
  const month = months.findIndex(item => item.toLowerCase() === matches[2].toLowerCase()) + 1;
  let year = Number(anchor.slice(0, 4));
  if (+anchor.slice(5, 7) === 12 && month === 1) year++;
  return [year, String(month).padStart(2, '0'), matches[3].padStart(2, '0')].join('-');
}

function quoteOption(label, media, fee, total, required, available, daily, start, review, deadline, balance) {
  const estimate = total ?? (media == null ? null : media * 2 + fee);
  const sampleFits = required != null && available != null ? available >= required : null;
  const deliveryDays = required != null && daily > 0 ? Math.ceil(required / daily) : null;
  const resultDate = start && deliveryDays != null && review != null && sampleFits !== false
    ? new Date(Date.parse(start) + (deliveryDays + review) * 86400000).toISOString().slice(0, 10) : null;
  return {
    ...(label ? { slot: label } : {}),
    estimated_cost_usd: round(estimate), available_for_test_usd: balance,
    fits_budget: estimate == null ? null : estimate <= balance,
    ...(estimate == null ? {} : { budget_surplus_usd: round(balance - estimate), minimum_media_per_arm_usd: media,
      one_time_fee_usd: fee, affordable_media_per_arm_usd: round(Math.max(0, balance - fee) / 2) }),
    required_per_arm: required, approved_available_per_arm: available, approved_daily_per_arm: daily,
    fits_sample: sampleFits, delivery_days: deliveryDays, reporting_days: review, start_on: start,
    result_on: resultDate, ...(deadline ? { results_due_on: deadline, fits_deadline: sampleFits === false ? false : resultDate ? resultDate <= deadline : null } : {}),
  };
}

export function priceTest(evidence, remaining) {
  const { request, local } = evidence;
  const q = request.question;
  const quoteRows = local.filter(row => /per arm|signed.*test slot/i.test(row.limit?.reason));
  const quote = list(quoteRows.map(row => row.limit.reason)).join(' ');
  const prefix = String.raw;
  const start = dateMatch(quote, prefix`(?:begins|start(?:s)?(?: on)?|slot is)\s+`, request.as_of)
    ?? dateMatch(q, prefix`(?:starts?|opens?|starts? on)\s+`, request.as_of);
  const deadline = /result|settle|report|readout|deadline/i.test(q)
    ? dateMatch(q, prefix`(?:\bby|\bbefore|\breview is on)\s+`, request.as_of)
      ?? dateMatch(q, prefix`\b(?=(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2}\s+(?:test )?(?:result|readout|report))`, request.as_of)
    : null;
  const review = number((quote + ' ' + q).match(/(?:allow|requires?|takes?)\s+(\w+)\s+(?:more\s+)?(?:days|day)\s+(?:after delivery|for (?:settlement|reporting|review))/i)?.[1]);
  const media = number((quote + ' ' + q).match(/\$(\d+(?:\.\d+)?)(?:\s+(?:of\s+)?media|\s+minimum)?\s+(?:for\s+each|per)\s+arm/i)?.[1])
    ?? number(q.match(/\$(\d+(?:\.\d+)?)\s+of\s+media\s+for\s+each\s+arm/i)?.[1]);
  const fee = number((quote + ' ' + q).match(/setup(?: is| fee of| costs)?\s+\$(\d+(?:\.\d+)?)/i)?.[1]) ?? 0;
  const optionMatches = [...quote.matchAll(/(Standard|Accelerated)\s+costs\s+\$(\d+(?:\.\d+)?)\s+total,?\s+([^.;]+)/gi)];
  if (optionMatches.length) {
    const options = optionMatches.map(item => {
      const terms = item[3];
      return quoteOption(item[1], null, 0, +item[2], number(terms.match(/needs\s+(\d+)/i)?.[1]),
        number(terms.match(/(?:has|with)\s+(\d+)/i)?.[1]),
        number(terms.match(/(?:deliver|delivers)\s+(\d+)/i)?.[1]), start, review, deadline, remaining);
    });
    const supported = options.filter(item => item.fits_budget && item.fits_sample === true
      && (!deadline || item.fits_deadline === true)).sort((a,b) => b.required_per_arm - a.required_per_arm || a.estimated_cost_usd - b.estimated_cost_usd)[0];
    return {
      available_for_test_usd: remaining, options, recommended_slot: supported?.slot ?? null,
      recommendation: supported ? 'Reserve only the ' + supported.slot + ' test if approved.'
        : 'Defer the test until a signed slot can meet the roster and deadline.',
      quote_ids: list(quoteRows.map(row => row.limit.limit_id)),
    };
  }
  const data = quote + ' ' + q;
  const required = number(data.match(/(?:book|takes|needs|requires|minimum of)\s+(\d+)\s+(?:distinct |unique |approved |assigned |eligible )*(?:people|recipients|users|participants)?\s*per arm/i)?.[1]
    ?? data.match(/each arm (?:must |will )?(?:book|receive|need)\s+(\d+)/i)?.[1]);
  const available = number(data.match(/(\d+)\s+(?:unique\s+|approved\s+)?available per arm|(?:only|has|with)\s+(\d+)\s+available per arm/i)?.slice(1).find(Boolean));
  const daily = number(data.match(/(\d+)\s+(?:assigned\s+)?per arm (?:per day|each day)/i)?.[1]);
  if (media != null || deadline || quote) return {
    ...quoteOption(null, media, fee, null, required, available, daily, start, review, deadline, remaining),
    quote_ids: list(quoteRows.map(row => row.limit.limit_id)),
  };
  return null;
}
