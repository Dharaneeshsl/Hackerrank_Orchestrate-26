import { playedFacts } from './creative.mjs';

const aliases = new Map(Object.entries({
  browsing: 'browse', browses: 'browse', sizing: 'capacity', consideration: 'consider',
  build: 'planning', building: 'planning', unboxing: 'gift', explainer: 'explain',
  walkthrough: 'exercise', drops: 'drop', headphones: 'headphone', earbuds: 'earbud',
  festive: 'holiday', holidays: 'holiday', retailers: 'retailer', conversions: 'conversion',
  wording: '', copy: '', video: '', still: '', visual: '', creative: '', message: '',
  close: '', up: '', and: '', with: '', the: '', or: '', use: '', shown: '', focused: '',
}));

function tokens(text) {
  return (text.toLowerCase().normalize('NFKC').match(/[\p{L}\p{N}]+/gu) ?? [])
    .map(token => aliases.get(token) ?? token).filter(token => token.length > 1);
}

// Rank delivered packages by corpus-weighted term and phrase matches.
export function creativeMatches(request, rows) {
  const requirement = request.question.match(/placement approval requires the shipped creative to use ([^.]+)/i)?.[1];
  if (!requirement) return null;
  const eligible = rows.filter(row => row.scope.eligible);
  const variants = [...new Map(eligible.map(row => [row.ad_id, row])).values()];
  const corpus = variants.map(row => {
    const assets = row.assets.map(asset => asset.path.split('/').at(-1).replace(/\d{5,}/g,''));
    const art = playedFacts(row).map(fact => fact.tag + ' ' + fact.description);
    const text = [row.ad.ad_copy ?? '', row.ad.cta ?? '', ...assets, ...art].join(' ');
    const words = tokens(text);
    return { adId: row.ad_id, terms: new Set(words), text: ' ' + words.join(' ') + ' ' };
  });
  const words = tokens(requirement);
  const query = new Set(words);
  const phrases = words.slice(1).map((word, i) => words[i] + ' ' + word);
  const excludesChecklist = /\bno checklist\b/i.test(requirement);
  const scores = corpus.map(doc => {
    let score = 0;
    for (const term of query) {
      if (term === 'checklist' && excludesChecklist) {
        if (doc.terms.has('checklist')) score -= 3;
        continue;
      }
      if (doc.terms.has(term)) {
        const others = corpus.filter(item => item.terms.has(term)).length;
        score += Math.log(1 + (corpus.length - others + 0.5) / (others + 0.5));
      }
    }
    // Product names and distinctive phrases should outweigh generic words like first or session.
    for (const [i, phrase] of phrases.entries()) if (doc.text.includes(' ' + phrase + ' ')) score += i === 0 ? 2.5 : 1.5;
    return { adId: doc.adId, score };
  }).sort((a,b) => b.score - a.score);
  const winner = scores[0]?.score > 0 && (scores.length === 1 || scores[0].score > scores[1].score + 0.01)
    ? scores[0].adId : null;
  return new Map(eligible.map(row => [row.scope_id + '/' + row.ad_id,
    { eligible: row.ad_id === winner, requirement }]));
}
