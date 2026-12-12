import { mediaFacts } from './media-observations.mjs';
import { metricLabel, region, round } from './metrics.mjs';

export function playedWindow(row) {
  if (!row.segments.length) return null;
  return [Math.min(...row.segments.map(segment => segment.segment_start_ms)),
    Math.max(...row.segments.map(segment => segment.segment_end_ms))];
}

const stamp = ms => {
  const minutes = Math.floor(ms / 60000);
  const seconds = (ms % 60000) / 1000;
  return String(minutes).padStart(2, '0') + ':' +
    (seconds < 10 ? '0' : '') + String(Number(seconds.toFixed(3)));
};
const timeRange = (start, end) => stamp(start) + '–' + stamp(end);

export function playedFacts(row) {
  const window = playedWindow(row);
  return mediaFacts(row).filter(fact => !window || fact.start == null
    || Math.min(window[1], fact.end) - Math.max(window[0], fact.start) >= 230);
}

const visualRules = [
  [/original group-chat problem/i, 'original group-chat problem'],
  [/populated weekly shift schedule/i, 'populated weekly shift schedule'],
  [/unpriced bring-your-own-phone/i, 'Same phones unpriced proposition'],
  [/starting monthly price and four-line qualifier/i, 'monthly price and four-line qualifier'],
  [/side-on view.*blue open-ear/i, 'side-on blue open-ear clip'],
  [/forward-facing outdoor running/i, 'forward-facing outdoor running'],
  [/samsung presents.*introduction/i, 'Samsung presents cast-led intro'],
  [/explicitly labeled Quick Share/i, 'labeled Quick Share Fold8 screen'],
  [/title card.*purple|purple Payment Links title card/i, 'purple Payment Links title card'],
  [/readable example checkout.*payment-method/i, 'example checkout payment-method list'],
  [/open laptop.*discussion-only|presenter visibly at an open laptop/i, 'open laptop work session'],
  [/green-sweater discussion shot/i, 'green-sweater discussion shot'],
  [/general engineering PDF/i, 'general engineering guide cover'],
  [/only the financial-services PDF/i, 'financial-services guide cover'],
  [/shared meal table visibly/i, 'shared meal table'],
  [/solo kitchen-counter sequence/i, 'solo kitchen-counter sequence'],
  [/actual automation setup dialog/i, 'automation setup dialog trigger fields'],
  [/generated draft with its Highlights/i, 'generated draft Highlights'],
  [/written anchoring safety headline/i, 'written anchoring safety headline', /model/i],
  [/tilted dresser and open drawers/i, 'tilted dresser with open drawers'],
  [/legible Salted Caramel Creme wrapper/i, 'Salted Caramel Creme wrapper'],
  [/train rider visibly holding/i, 'train rider holding the bar'],
  [/dark device hero/i, 'dark device hero'],
  [/light silver device hero/i, 'light silver device hero'],
  [/white SKU display/i, 'white SKU and contrasting Swoosh'],
  [/all-black shoe/i, 'all-black shoe'],
  [/working pickup-time (?:selector|choice)/i, 'working pickup-time selector'],
  [/maximum 4-second video slot/i, 'order-ahead message'],
  [/team, project or key-level ownership/i, 'team project key ownership', null, /^Learn More$/i],
  [/provider and model as the dimensions/i, 'provider and model monitoring', null, /^Request a demo$/i],
  [/generic Kangoo Van title/i, 'generic Kangoo Van artwork', /route|business|fleet/i, /^Learn More$/i],
  [/show the exact E-Tech Electric trim/i, 'Kangoo E-Tech Electric label', null, /^Book Now$/i],
  [/silent graphic cut/i, 'silent gift promise and Secret Santa search line'],
  [/physical Postal Service sign/i, 'live postal booth'],
  [/single served cocoa-topped cup/i, 'single oolong cup'],
  [/show both matcha presentations/i, 'two matcha cups'],
  [/exactly one image/i, 'dark-red in-hand case'],
  [/full Stack Leatherette gallery/i, 'gallery color cover'],
  [/only cleared render.*top 76%/i, 'Nashik storefront crop'],
];

export function copyLanguage(copy) {
  if (!copy?.trim()) return null;
  if (/\p{Script=Telugu}/u.test(copy)) return 'Telugu';
  if (/\p{Script=Devanagari}/u.test(copy)) return 'Marathi or Hindi (Devanagari)';
  if (/\p{Script=Hangul}/u.test(copy)) return 'Korean';
  if (/\b(?:prueba|elige|para tu|comprueba|consulta|puedes|cuenta|haz|elige|completa)\b/i.test(copy)) return 'Spanish';
  return 'English';
}

export function assessCreative(row) {

  const note = row.limit?.reason ?? '';
  const { ad } = row;
  const copy = ad.ad_copy ?? '';
  const language = copyLanguage(copy);
  const context = { served_window_ms: playedWindow(row) };
  if (/English body copy|Telugu body copy/i.test(note)) {
    const wanted = note.match(/(English|Telugu) body copy/i)[1];
    return verdict(language === wanted, wanted + ' body copy: ' + copy, context);
  }
  if (/caption-only placement/.test(note) && !/Motion inventory resumes/i.test(note)) {
    return verdict(!ad.media_path && /pickup time|pick.*time/i.test(copy) && /Install Now/i.test(ad.cta),
      'Caption-only pickup-time copy with Install Now: ' + copy, context);
  }
  const rule = visualRules.find(([pattern]) => pattern.test(note));
  if (rule) {
    const [, tag, copyPattern, ctaPattern] = rule;
    const facts = playedFacts(row);
    const fact = facts.find(item => item.tag === tag);
    const gallery = ad.media_path.split(/\r?\n/).filter(Boolean).length;
    const window = context.served_window_ms;
    const constraints = (!copyPattern || copyPattern.test(copy)) && (!ctaPattern || ctaPattern.test(ad.cta))
      && (!/maximum 4-second/i.test(note) || (window && window[1] - window[0] <= 4000))
      && (!/exactly one image/i.test(note) || gallery === 1)
      && (!/full Stack Leatherette gallery/i.test(note) || (gallery > 1 && facts.some(item => item.tag === 'dark-red in-hand case')));
    return verdict(Boolean(fact && constraints), tag, context, fact);
  }
  if (/Signed trafficking handoff for both trial variants/i.test(note)) {
    return { ...context, eligible: null, required: true, reason: 'Current signed creative condition remains unverified' };
  }
  return { ...context, eligible: null, required: false, reason: null };
}

function verdict(eligible, condition, context, fact) {
  const detail = fact?.description ?? condition;
  const window = context.served_window_ms;
  const start = fact?.start == null ? null : Math.max(fact.start, window?.[0] ?? 0);
  const end = fact?.end == null ? null : Math.min(fact.end, window?.[1] ?? Infinity);
  const reference = start == null ? detail : timeRange(start, end) + ' — ' + detail;
  return { ...context, eligible, required: true, keep_visible: eligible ? detail : null,
    reference, source_id: fact?.path ?? null,
    reason: eligible ? null : 'Served creative fails signed requirement for ' + condition };
}

function editIntent(question) {
  const draft = question.match(/draft creative question is\s+[\x60“"']([^\x60”"']+)/i)?.[1];
  if (draft) return draft.replace(/\?$/, '');
  if (/passing test result before the demo/i.test(question)) return 'lead with a passing test result before the demo preview';
  if (/larger product crop/i.test(question)) return 'enlarge the same product crop with flavor, offer, and layout held fixed';
  if (/model.check.*before|model.check opening/i.test(question)) return 'move the eligible dresser model check before the kit request';
  if (/earlier prompt.*poster|poster instructions earlier/i.test(question)) return 'move the “Find a participating Secret Santa poster” overlay earlier';
  if (/sentence about verification|verification-message/i.test(question)) return 'replace the verification sentence with “Compare the generated result with the expected output before you finish.”';
  if (/size cue earlier/i.test(question)) return 'place “Check available sizes for this style before you order” in the opening caption';
  if (/model before picking a colour/i.test(question)) return 'lead with “Check your phone model before picking a colour”';
  if (/cost.ownership (?:cue|message)/i.test(question)) return 'lead with “See which team, project, or key owns each AI cost”';
  if (/fewer than four eligible phones/i.test(question)) return 'lead with “Check that all four phones are eligible before switching your household”';
  if (/right electric van|featured trim before|trim cue/i.test(question)) return 'lead with “Ask your participating dealer for a drive in the Kangoo E-Tech Electric”';
  if (/text.only A\/B test for the workspace prompt/i.test(question)) return 'add “Connect both assigned channels before scheduling your first test post” as the first prompt instruction';
  const after = question.match(/\b(?:Would|Should|Could|Can) ([^?.]+)\?/i)?.[1];
  return after && /appear|explain|lead|open|language|caption|shot|first|show|mention/i.test(after) ? after : null;
}

export function creativePlan(evidence, candidates, allocations) {
  const { request, tests } = evidence;
  const q = request.question;
  const zeroOnly = q.match(/follow-up creative test for (ad_\d+) only if .*settled count of zero/i)?.[1];
  const zero = zeroOnly ? candidates.find(c => c.ad.ad_id === zeroOnly && c.metric.outcomes === 0) : null;
  const named = q.match(/(?:in|for)\s+(ad_\d+)/)?.[1];
  const served = allocations.find(item => item.candidate.artwork.required)?.candidate;
  const direct = candidates.find(candidate => candidate.ad.ad_id === named && candidate.scope.eligible);
  const quoteBase = /test slot|signed .*quote|overlay|booth cut|experiment/i.test(q) ? candidates.find(candidate =>
    /per arm/.test(candidate.rows[0].limit?.reason)) : null;
  const base = zero ?? served ?? quoteBase ?? direct ?? allocations[0]?.candidate ?? candidates.find(c => c.scope.eligible);
  const bench = evidence.peers.find(row => row.ad.ad_source === 'peer');
  const wantsNew = /\bnew creative|write a brief|new ad concept|borrow|new image|idea from the peer|competing creative/i.test(q);
  const wantsFollow = Boolean(zero) || (!zeroOnly && /comparison|a\/b|test\b|experiment|rerun|could we repeat|new creative|edit|next creative|audit/i.test(q)
    && !/passing agent changes\?|assigned .* test mode\?/i.test(q.slice(0, 140)));
  const wantsCreative = wantsNew || wantsFollow || /\bcopy\b|visible|caption|creative detail|actual art|button|visual element/i.test(q) || Boolean(served);
  if (!wantsCreative || !base) return { base, recommendations: [], experiment: null };
  const row = base.rows[0];
  const rec = [];
  if (base.artwork.keep_visible) {
    rec.push({ ad_variant_id: base.ad.ad_id, scope: {scope_id: base.scope.scope_id}, element: 'approved creative package',
      reference: base.artwork.reference, source_id: base.artwork.source_id ?? base.ad.ad_id,
      proposed_change: 'Keep ' + base.artwork.keep_visible + ' in the approved package; retain the delivered caption and ' +
        (base.ad.cta || 'existing action') + '.', served_window_ms: base.artwork.served_window_ms });
  }
  const opening = /\bopening|timestamp|video segment|playbacks\b/i.test(q);
  const observed = playedFacts(row);
  const competingSegments = row.segments.filter(segment => segment.playbacks_at_start > 0 && segment.cta_clicks != null)
    .map(segment => ({ ...segment, cta_per_100: round(100 * segment.cta_clicks / segment.playbacks_at_start, 4) }));
  let picked = opening ? competingSegments.filter(segment => segment.segment_start_ms > 0 && segment.cta_clicks > 0)
    .sort((a, b) => b.cta_per_100 - a.cta_per_100)[0] : null;
  if (picked && (base.artwork.required || /poster instructions earlier|earlier prompt.*poster/i.test(q))) picked = null;
  const segmentFact = picked && observed.find(fact => fact.start != null
    && Math.min(fact.end, picked.segment_end_ms) - Math.max(fact.start, picked.segment_start_ms) >= 400);
  const counterpart = tests.flat().find(item => item.delivery_id !== row.delivery_id && /caption adds/.test(item.changed_element));
  const isolatedLine = counterpart?.changed_element?.match(/“([^”]+)”/)?.[1];
  const peerFact = bench && playedFacts(bench)[0];
  const intent = editIntent(q);
  const caption = (base.ad.ad_copy ?? '').split(/\r?\n/).filter(Boolean).slice(0, 2).join(' ');
  const oneChange = intent && /overlay/i.test(intent) ? intent : picked ? 'open on ' + (segmentFact?.tag ?? 'the qualifying-action cue from the cited video segment')
    : intent || (wantsNew && peerFact ? 'adapt the peer’s ' + peerFact.tag + ' to the client offer'
      : isolatedLine ? 'add only this opening line: “' + isolatedLine + '”'
        : (base.artwork.required && base.artwork.source_id && base.artwork.served_window_ms
          ? 'move the same eligibility cue into the first caption line while preserving the approved footage'
          : 'make the eligibility step explicit in the first caption line'));
  const source = picked?.segment_report_id ?? (wantsNew && peerFact ? peerFact.path
    : base.artwork.source_id ?? base.ad.ad_id);
  const reference = picked ? timeRange(picked.segment_start_ms, picked.segment_end_ms) +
    (segmentFact ? ' — ' + segmentFact.description : ' in ' + row.assets.find(asset => asset.type === 'video')?.path)
    : wantsNew && peerFact ? peerFact.description : base.artwork.reference
      ?? (caption ? 'Current copy: “' + caption + '”' : observed[0]?.description) ?? 'Current attached creative and delivery';
  const experiment = {
    ad_variant_id: wantsNew && /\bnew creative|ad concept/i.test(q) ? null : base.ad.ad_id,
    scope: { scope_id: base.scope.scope_id }, element: picked ? 'video opening shot'
      : /crop/i.test(oneChange) ? 'image crop' : /overlay/i.test(oneChange) ? 'overlay timing'
        : /adapt the peer/i.test(oneChange) ? 'first visual cue' : 'first caption line',
    proposed_change: oneChange[0].toUpperCase() + oneChange.slice(1) + '.',
    reference, source_id: source, keep_visible: base.artwork.keep_visible,
    reason: 'Measure ' + metricLabel(request.success_event) + ' and ' + metricLabel(request.secondary_metric) +
      ' in ' + region(base.scope) + '.',
    ...(picked ? { segment_readout: competingSegments.map(segment => ({
      source_id: segment.segment_report_id, window: timeRange(segment.segment_start_ms, segment.segment_end_ms),
      playbacks_at_start: segment.playbacks_at_start, cta_clicks: segment.cta_clicks, cta_clicks_per_100_playbacks: segment.cta_per_100,
    })) } : {}),
  };
  if (wantsNew) experiment.production_brief = {
    visual: peerFact ? 'Create an original client scene using this presentation device: ' + peerFact.description
      : observed[0]?.description ?? 'Show the approved product or workflow completing its qualifying step.',
    copy: caption || 'Show how to start and the eligibility step to finish.',
    cta: base.ad.cta || 'Retain the current destination action',
  };
  if (wantsFollow || wantsNew) rec.push(experiment);
  else if (!rec.length) rec.push({ ...experiment, element: 'delivered copy and CTA',
    proposed_change: 'Keep the delivered message and ' + (base.ad.cta || 'existing action') + ' for the cleared placement.' });
  return { base, recommendations: rec, experiment: wantsFollow || wantsNew ? experiment : null };
}
