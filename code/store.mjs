import { existsSync, readFileSync, readdirSync, statSync, openSync, readSync, closeSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { extname, join, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const header = [
  'case_id', 'allocations_json', 'unallocated_budget_usd', 'decision_metrics_json',
  'creative_recommendations_json', 'comparisons_json', 'evidence_refs_json', 'rationale',
];

export function parseCsv(input) {
  const cells = /(?:^|,|\r?\n)(?:"((?:[^"]|"")*)"|([^",\r\n]*))/gy;
  const data = input.replace(/^\uFEFF/, '').replace(/\r?\n$/, '');
  const rows = [[]];
  let match;
  while ((match = cells.exec(data))) {
    if (/^[\r\n]/.test(match[0])) rows.push([]);
    rows.at(-1).push(match[1]?.replaceAll('""', '"') ?? match[2]);
    if (cells.lastIndex === data.length) break;
  }
  const keys = rows.shift();
  if (rows.some(row => row.length !== keys.length)) throw new Error('Malformed CSV record');
  return rows.map(row => Object.fromEntries(keys.map((key, i) => [key, row[i]])));
}

export function formatCsv(rows) {
  return [header.join(','), ...rows.map(row => header.map(key => {
    const value = typeof row[key] === 'object' ? JSON.stringify(row[key]) : String(row[key]);
    return /[",\r\n]/.test(value) ? '"' + value.replaceAll('"', '""') + '"' : value;
  }).join(','))].join('\n') + '\n';
}

export function group(rows, key) {
  const groups = new Map();
  for (const row of rows) {
    const value = typeof key === 'function' ? key(row) : row[key];
    if (!groups.has(value)) groups.set(value, []);
    groups.get(value).push(row);
  }
  return groups;
}

const tables = [
  'case_scopes', 'delivery_report', 'ads', 'outcome_reports', 'secondary_reports',
  'ad_limits', 'ab_tests', 'video_segment_metrics',
];

export class EvidenceStore {
  constructor(dataset) {
    this.root = resolve(dataset);
    if (!existsSync(join(this.root, 'case_scopes.sqlite'))) {
      throw new Error('Challenge dataset not found at ' + this.root + '. See README.md or pass --dataset with the dataset path.');
    }
    this.data = {};
    for (const table of tables) {
      const db = new DatabaseSync(join(this.root, table + '.sqlite'), { readOnly: true });
      try {
        this.data[table] = db.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').all();
      } finally {
        db.close();
      }
    }
    const d = this.data;
    this.byCase = group(d.case_scopes, 'case_id');
    this.byScope = group(d.delivery_report, 'scope_id');
    this.byOutcome = group(d.outcome_reports, 'delivery_id');
    this.bySecondary = group(d.secondary_reports, 'delivery_id');
    this.byLimit = group(d.ad_limits, row => row.scope_id + '/' + row.ad_id);
    this.bySegment = group(d.video_segment_metrics, 'delivery_id');
    this.byTest = group(d.ab_tests, 'comparison_id');
    this.ads = new Map(d.ads.map(ad => [ad.ad_id, ad]));
    this.scopes = new Map(d.case_scopes.map(scope => [scope.scope_id, scope]));
    this.deliveries = new Map(d.delivery_report.map(row => [row.delivery_id, row]));
    this.briefs = new Map();
    this.assets = new Map();
    const briefDir = join(this.root, 'campaign_briefs');
    for (const name of readdirSync(briefDir).filter(name => name.endsWith('.md'))) {
      const text = readFileSync(join(briefDir, name), 'utf8');
      const id = text.match(/Campaign ID[^\n]*?(campaign_\d+)/i)?.[1];
      if (id) this.briefs.set(id, { name: 'campaign_briefs/' + name, text });
    }
  }

  requests(file) {
    return parseCsv(readFileSync(resolve(this.root, file), 'utf8'));
  }

  inspectMedia(ad) {
    if (!ad.media_path) return [];
    if (this.assets.has(ad.media_path)) return this.assets.get(ad.media_path);
    const listed = ad.media_path.match(/media\/[^;|,\n]+?\.(?:jpe?g|png|mp4|webp)/gi) ?? [];
    const files = new Set(listed);

    const assets = [];
    for (const name of files) {
      const path = resolve(this.root, name);
      if (!path.startsWith(this.root + sep)) throw new Error('Media outside dataset');
      try {
        const bytes = statSync(path).size;
        const descriptor = openSync(path, 'r');
        const contents = Buffer.alloc(Math.min(bytes, 512 * 1024));
        try { readSync(descriptor, contents); } finally { closeSync(descriptor); }
        const type = extname(name).toLowerCase() === '.mp4' ? 'video' : 'image';
        const duration = type === 'video' ? mp4Duration(contents) : null;
        assets.push({ path: name, type, bytes, duration_seconds: duration,
          fingerprint: createHash('sha256').update(contents).digest('hex') });
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
    this.assets.set(ad.media_path, assets);
    return assets;
  }

  fetch(request, inspect = true) {
    const cutoff = request.as_of;
    const scopes = this.byCase.get(request.case_id) ?? [];
    const brief = this.briefs.get(request.campaign_id);
    if (!brief) throw new Error('Missing campaign brief for ' + request.campaign_id);
    const local = scopes.flatMap(scope => this.byScope.get(scope.scope_id) ?? [])
      .filter(row => this.ads.get(row.ad_id)?.campaign_id === request.campaign_id && row.delivery_date <= cutoff);
    const ids = new Set(local.map(row => row.delivery_id));
    const tests = [...this.byTest.values()].filter(arms => arms.some(arm => ids.has(arm.delivery_id))
      && arms.every(arm => arm.reported_on <= cutoff));
    const requestedIds = [...request.question.matchAll(/\bdelivery_\d+\b/g)].map(match => match[0]);
    const peers = requestedIds.map(id => this.deliveries.get(id)).filter(row =>
      row && row.delivery_date <= cutoff && this.ads.get(row.ad_id)?.campaign_id === request.campaign_id && !ids.has(row.delivery_id));
    if (!requestedIds.length && /\bpeer\b|benchmark|competing creative|similar compan/i.test(request.question)) {
      for (const row of this.data.delivery_report) {
        const ad = this.ads.get(row.ad_id);
        if (ad?.campaign_id === request.campaign_id && ad.ad_source === 'peer' && row.delivery_date <= cutoff) {
          peers.push(row);
        }
      }
    }
    const deliveries = new Map();
    for (const row of [...local, ...peers, ...tests.flatMap(arms => arms.map(arm => this.deliveries.get(arm.delivery_id)))]) {
      if (!row || row.delivery_date > cutoff || deliveries.has(row.delivery_id)) continue;
      const ad = this.ads.get(row.ad_id);
      const scope = this.scopes.get(row.scope_id);
      if (!ad || !scope || ad.campaign_id !== request.campaign_id) continue;
      const outcomes = latest(this.byOutcome.get(row.delivery_id), 'event', cutoff);
      const secondary = latest(this.bySecondary.get(row.delivery_id), 'metric', cutoff);
      const limits = (this.byLimit.get(row.scope_id + '/' + row.ad_id) ?? [])
        .filter(limit => limit.reported_on <= cutoff && limit.effective_on <= cutoff)
        .sort((a, b) => b.effective_on.localeCompare(a.effective_on) || b.reported_on.localeCompare(a.reported_on));
      const segments = latest(this.bySegment.get(row.delivery_id), segment =>
        segment.segment_start_ms + '/' + segment.segment_end_ms, cutoff);
      deliveries.set(row.delivery_id, { ...row, ad, scope, outcomes, secondary,
        limit: limits[0] ?? null, prior_limits: limits.slice(1), segments, assets: inspect ? this.inspectMedia(ad) : [] });
    }
    return { request, brief, scopes, deliveries, local: local.map(row => deliveries.get(row.delivery_id)).filter(Boolean),
      peers: peers.map(row => deliveries.get(row.delivery_id)).filter(Boolean), tests };
  }
}

function latest(rows, key, cutoff) {
  return [...group((rows ?? []).filter(row => row.reported_on <= cutoff)
    .sort((a, b) => b.reported_on.localeCompare(a.reported_on)), key).values()].map(list => list[0]);
}

function mp4Duration(contents) {
  const index = contents.indexOf('mvhd');
  if (index < 4 || index + 38 > contents.length) return null;
  const v1 = contents[index + 4] === 1;
  const scale = contents.readUInt32BE(index + (v1 ? 24 : 16));
  const duration = v1 ? Number(contents.readBigUInt64BE(index + 28)) : contents.readUInt32BE(index + 20);
  return scale ? Math.round(duration * 1000 / scale) / 1000 : null;
}

export function defaultDataset(root) {
  const direct = resolve(root, 'dataset');
  if (existsSync(join(direct, 'marketing_requests.csv'))) return direct;
  return resolve(root, 'hackerrank-orchestrate-december26', 'dataset');
}
