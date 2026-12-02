// Freeplay Launch thin client: the account's token, the build packed from ONE folder (or one archive), the site's own answers
// put into plain words. Shared by the Freeplay Launch MCP server and GitHub Action.
// Everything that decides anything about a game happens on freeplays.site; this file only uploads, waits and formats.
import fs from 'node:fs';
import path from 'node:path';
import { zipSync, type Zippable } from 'fflate';

export const VERSION = '0.1.2';
export const BUILD_MAX = 60 * 1024 * 1024;          // the site's upload limit
const RAW_MAX = 400 * 1024 * 1024;                 // a folder bigger than this is not a web build: refused before reading it all
const FILES_MAX = 5000;
const SKIP_DIRS = new Set(['.git', 'node_modules', '.svn', '.hg', '__MACOSX']);
const SKIP_FILES = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini']);
const STORED = /\.(png|jpe?g|webp|gif|avif|mp3|ogg|m4a|aac|mp4|webm|woff2?|zip|gz|br|glb|ktx2|basis|wasm)$/i;   // already compressed

export class LaunchClientError extends Error { constructor(msg: string, public code = 'error') { super(msg); } }

export type Config = { base: string; token: string; ref: string; agent: string };
export function config(ref: string, agent: string): Config {
  const base = (process.env.FREEPLAY_URL || 'https://freeplays.site').replace(/\/+$/, '');
  if (!/^https:\/\//.test(base) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(base)) throw new LaunchClientError('FREEPLAY_URL must be an https address.', 'config');
  return { base, token: (process.env.FREEPLAY_TOKEN || '').trim(), ref, agent };
}
export const withRef = (c: Config, url: string) => { const u = new URL(url, c.base); if (u.origin === new URL(c.base).origin) u.searchParams.set('ref', c.ref); return u.toString(); };

export function signInHelp(c: Config) {
  return [
    'Freeplay Launch needs your account token in FREEPLAY_TOKEN.',
    `1. Open ${withRef(c, '/me/launch')} and sign in with your email (a link, no password).`,
    '2. Press "Create a token" under "Your agent\'s token" and copy it (it starts with fp_ and is shown once).',
    '3. Put it in this server\'s settings as FREEPLAY_TOKEN, then restart the agent. For example, in Claude Code:',
    '   claude mcp add freeplay-launch -e FREEPLAY_TOKEN=fp_... -- npx -y freeplay-launch-mcp',
    'Anyone holding the token can use your reports, so keep it out of your code and your repository.',
  ].join('\n');
}

// ------------------------------------------------------------------------------------------------------------ the site
async function api(c: Config, method: 'GET' | 'POST', p: string, body?: { json?: unknown; form?: FormData }, timeoutMs = 30000): Promise<any> {
  if (!c.token) throw new LaunchClientError('FREEPLAY_TOKEN is not set.\n\n' + signInHelp(c), 'no_token');
  const headers: Record<string, string> = { Authorization: `Bearer ${c.token}`, 'User-Agent': `${c.agent}/${VERSION}`, Accept: 'application/json' };
  let payload: BodyInit | undefined;
  if (body?.json !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body.json); }
  else if (body?.form) payload = body.form;
  const host = new URL(c.base).host;
  let res: Response;
  try { res = await fetch(c.base + p, { method, headers, body: payload, signal: AbortSignal.timeout(timeoutMs) }); }
  catch (e: any) { throw new LaunchClientError(e?.name === 'TimeoutError' ? `${host} did not answer in time. Try again in a minute.` : `Could not reach ${host}. Check the connection and try again.`, 'network'); }
  let j: any = null; try { j = await res.json(); } catch { j = null; }
  if (res.status === 401) throw new LaunchClientError('The token was refused (wrong, or deleted).\n\n' + signInHelp(c), 'bad_token');
  if (res.status === 429 && !j?.error) throw new LaunchClientError('Too many requests just now. Wait a minute and try again.', 'rate_limited');
  if (res.status === 413) throw new LaunchClientError('The upload is over the 60 MB limit. Upload the built game only (no source, no videos).', 'too_big');
  if (!j || j.ok === false || !res.ok) throw new LaunchClientError(j?.error || `${host} answered ${res.status}. Try again later.`, j?.code || 'refused');
  return j;
}

export type Verdict = { portal: string; verdict: string; reasons?: string[]; blockers?: number; fixes?: number; minor?: number; access?: string; access_label?: string; access_how?: string };
export type Finding = { severity?: string; portals?: Record<string, string>; title?: string; what?: string; fix?: string };
export type ReportRow = { id: string; game: string | null; tier: 'free' | 'full'; status: string; created_at: string | null; updated_at: string | null; verdicts: Record<string, string> | null; problem?: string; rechecks?: { left: number; own_left: number; own_until: string | null; pack_credits: number; today_left: number | null; account_today_left: number | null; studio: boolean }; link: string };
export type Account = { free: { month_left: number; day_left: number; per_month: number; per_day: number; refusal: { code: string; message: string } | null; human_check: boolean; start_link: string }; studio: { active: boolean; reports_left?: number; rechecks_left?: number; renews?: string | null }; pack_credits: number; buy_link: string };

export const listReports = async (c: Config): Promise<{ account: Account; reports: ReportRow[] }> => { const j = await api(c, 'GET', '/api/launch/reports'); return { account: j.account, reports: j.reports || [] }; };
export const getReport = (c: Config, id: string) => api(c, 'GET', `/api/launch/report?id=${encodeURIComponent(id)}`);
const status = (c: Config, id: string) => api(c, 'GET', `/api/launch/status?id=${encodeURIComponent(id)}`);

// ------------------------------------------------------------------------------------------------------------ the build
export type Packed = { bytes: Uint8Array; name: string; files: number | null; rawBytes: number | null; from: 'folder' | 'archive' };

const GENERIC = new Set(['dist', 'build', 'builds', 'out', 'public', 'www', 'web', 'html5', 'release', 'export', 'game', 'site', 'docs']);
/** A game name the site accepts (letters, numbers, simple punctuation, up to 60), from what we were given. */
export function cleanName(raw: string) {
  const s = raw.normalize('NFKC').replace(/[^\p{L}\p{N} .:'&!?_-]+/gu, ' ').replace(/\s+/g, ' ').trim().replace(/^[^\p{L}\p{N}]+/u, '').slice(0, 60).trim();
  return s || 'My game';
}
export function guessName(p: string) {
  const abs = path.resolve(p);
  let base = path.basename(abs).replace(/\.(zip|tgz|tar\.gz)$/i, '');
  if (GENERIC.has(base.toLowerCase())) base = path.basename(path.dirname(abs));
  return cleanName(base.replace(/[_-]+/g, ' '));
}

/** Pack the build: a folder is zipped (only files really inside it: links are skipped, never followed); an archive is sent as is. */
export function packBuild(input: string): Packed {
  if (!input) throw new LaunchClientError('Give the path of the folder that holds your game\'s index.html (or a .zip of it).', 'no_path');
  const abs = path.resolve(input);
  let st: fs.Stats; try { st = fs.lstatSync(abs); } catch { throw new LaunchClientError(`Nothing found at ${abs}.`, 'not_found'); }
  if (st.isSymbolicLink()) return packBuild(fs.realpathSync(abs));   // the path given may itself be a link; nothing inside it is followed
  if (st.isFile()) {
    if (!/\.(zip|tgz|tar\.gz)$/i.test(abs)) throw new LaunchClientError('Give a folder, or a .zip (or .tar.gz) of the folder that holds your game\'s index.html.', 'bad_file');
    if (st.size > BUILD_MAX) throw new LaunchClientError(`${path.basename(abs)} is ${(st.size / 1048576).toFixed(1)} MB; the limit is 60 MB. Upload the built game only (no source, no videos).`, 'too_big');
    const bytes = fs.readFileSync(abs);
    const zip = bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04, gz = bytes[0] === 0x1f && bytes[1] === 0x8b;
    if (!zip && !gz) throw new LaunchClientError(`${path.basename(abs)} is not a real .zip or .tar.gz file.`, 'bad_file');
    return { bytes, name: zip ? 'build.zip' : 'build.tar.gz', files: null, rawBytes: null, from: 'archive' };
  }
  if (!st.isDirectory()) throw new LaunchClientError(`${abs} is not a folder or a file.`, 'not_found');
  const root = fs.realpathSync(abs);
  if (!fs.existsSync(path.join(root, 'index.html'))) {
    const subs = fs.readdirSync(root, { withFileTypes: true }).filter(d => d.isDirectory() && !SKIP_DIRS.has(d.name) && fs.existsSync(path.join(root, d.name, 'index.html'))).map(d => d.name);
    throw new LaunchClientError(`There is no index.html directly in ${root}.${subs.length ? ` Did you mean ${subs.map(s => path.join(root, s)).join(' or ')}?` : ' Point at the built game folder (often dist/ or build/), the one that holds index.html.'}`, 'no_index');
  }
  const files: Zippable = {}; let count = 0, raw = 0;
  const walk = (dir: string, rel: string) => {
    for (const d of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const full = path.join(dir, d.name), r = rel ? `${rel}/${d.name}` : d.name;
      if (d.isSymbolicLink()) continue;                                        // never follow a link out of the folder
      if (d.isDirectory()) { if (!SKIP_DIRS.has(d.name)) walk(full, r); continue; }
      if (!d.isFile() || SKIP_FILES.has(d.name)) continue;
      const real = fs.realpathSync(full);
      if (real !== root && !real.startsWith(root + path.sep)) continue;      // belt and braces: only files inside the folder
      const size = fs.statSync(real).size;
      count++; raw += size;
      if (count > FILES_MAX) throw new LaunchClientError(`${root} holds more than ${FILES_MAX} files. Point at the built game folder only.`, 'too_many_files');
      if (raw > RAW_MAX) throw new LaunchClientError(`${root} holds more than ${RAW_MAX / 1048576} MB. Point at the built game folder only (no source, no videos).`, 'too_big');
      files[r] = [fs.readFileSync(real), { level: STORED.test(d.name) ? 0 : 6 }];
    }
  };
  walk(root, '');
  const bytes = zipSync(files, { mtime: new Date('2026-01-01T00:00:00Z') });    // fixed time and order: the same build zips to the same bytes
  if (bytes.length > BUILD_MAX) throw new LaunchClientError(`The zipped build is ${(bytes.length / 1048576).toFixed(1)} MB; the limit is 60 MB. Upload the built game only (no source, no videos).`, 'too_big');
  return { bytes, name: 'build.zip', files: count, rawBytes: raw, from: 'folder' };
}

// ------------------------------------------------------------------------------------------------------------ the check
export type Mode = 'auto' | 'free' | 'paid';
export type Progress = (message: string, done?: number, total?: number) => void | Promise<void>;
export type CheckResult =
  | { kind: 'done'; report: any; row: { id: string; game: string | null; tier: string; status: string }; via: string; link: string; problem?: string }
  | { kind: 'waiting'; id: string; via: string; link: string; message: string }
  | { kind: 'needs_human'; link: string; message: string }
  | { kind: 'refused'; message: string; link?: string };

const lower = (s: string | null | undefined) => (s || '').trim().toLowerCase();
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const STAGE_WORDS: Record<string, string> = { starting: 'starting a test machine', phone: 'playing it on a phone', desktop: 'playing it on a desktop', writing: 'writing the report' };

/** Upload the build to the right report and wait for the result. The order: a report given by id; a paid report waiting for this
 *  game; a recheck of this game's full report; (mode paid) a new Studio report; then the free check. */
export async function checkGame(c: Config, o: { path: string; game?: string; reportId?: string; mode?: Mode; waitS?: number; humanHint?: string; onProgress?: Progress }): Promise<CheckResult> {
  const mode = o.mode || 'auto', say = o.onProgress || (() => {});
  const packed = packBuild(o.path);                                                          // refuse a bad path before any request
  const game = cleanName(o.game || guessName(o.path));
  await say(`Packed ${packed.from === 'folder' ? `${packed.files} files` : 'the archive'} (${(packed.bytes.length / 1048576).toFixed(1)} MB).`);
  const { account, reports } = await listReports(c);
  const same = (r: ReportRow) => lower(r.game) === lower(game);
  let target: ReportRow | undefined, via = '';

  if (o.reportId) {
    target = reports.find(r => r.id === o.reportId);
    if (!target) return { kind: 'refused', message: `No report ${o.reportId} on this account. list_reports shows yours.` };
    via = target.status === 'pending' ? (target.tier === 'free' ? 'free check' : 'paid report') : 'recheck';
  }
  if (!target && mode !== 'free') {
    target = reports.find(r => r.tier === 'full' && r.status === 'pending' && same(r)); if (target) via = 'paid report';
    if (!target) { target = reports.find(r => r.tier === 'full' && (r.status === 'ready' || r.status === 'failed') && same(r) && (r.rechecks?.left || 0) > 0); if (target) via = 'recheck'; }
    if (!target && mode === 'paid' && account.studio.active && (account.studio.reports_left || 0) > 0) {
      const j = await api(c, 'POST', '/api/launch/report', { json: { action: 'request', game_label: game } });
      target = { id: j.report.id, game: j.report.game_label, tier: 'full', status: 'pending', created_at: null, updated_at: null, verdicts: null, link: `${c.base}/me/launch/report/${j.report.id}` }; via = 'Studio report';
    }
    if (!target && mode === 'paid') {
      const other = reports.find(r => r.tier === 'full' && r.status === 'pending');
      return { kind: 'refused', message: `No paid report or recheck is available for "${game}".${other ? ` A paid report is waiting for "${other.game}": pass report_id ${other.id} to use it for this build.` : ''} A full report can be bought here:`, link: withRef(c, account.buy_link) };
    }
  }
  if (!target) {
    target = reports.find(r => r.tier === 'free' && r.status === 'pending' && same(r)) || reports.find(r => r.tier === 'free' && r.status === 'pending');
    if (target) via = 'free check';
  }
  if (!target) {
    if (account.free.refusal) return { kind: 'refused', message: account.free.refusal.message + ' The full report has its own rechecks:', link: withRef(c, account.buy_link) };
    const startLink = withRef(c, `/create/check?name=${encodeURIComponent(game)}`);
    const humanMsg = `A free check is started by a person, once per check: open the link, sign in with the same account if asked, check the game name, tick the "I am human" box and press "Next: upload your build". Nothing needs uploading there. ${o.humanHint || 'Then run check_game again: it sends this build to that check.'} (${account.free.month_left} of ${account.free.per_month} free checks left this month, one a day.)`;
    if (account.free.human_check) return { kind: 'needs_human', link: startLink, message: humanMsg };
    try {
      const j = await api(c, 'POST', '/api/launch/free', { json: { game_label: game, ref: c.ref } });
      target = { id: j.report.id, game, tier: 'free', status: 'pending', created_at: null, updated_at: null, verdicts: null, link: `${c.base}/me/launch/report/${j.report.id}` }; via = 'free check';
    } catch (e) {
      if (e instanceof LaunchClientError && e.code === 'human_check') return { kind: 'needs_human', link: startLink, message: humanMsg };
      if (e instanceof LaunchClientError && !['error', 'network', 'bad_token', 'no_token', 'rate_limited'].includes(e.code)) return { kind: 'refused', message: e.message, link: withRef(c, account.buy_link) };
      throw e;
    }
  }

  await say(via === 'recheck' ? `Uploading a new build of "${target.game}" (one recheck; the same file again is free)...` : `Uploading to the ${via} for "${target.game || game}"...`);
  const form = new FormData();
  form.set('report_id', target.id);
  form.set('build', new Blob([packed.bytes as BlobPart], { type: packed.name.endsWith('.zip') ? 'application/zip' : 'application/gzip' }), packed.name);
  const up = await api(c, 'POST', '/api/launch/build', { form }, 180000);
  const link = withRef(c, `/me/launch/report/${target.id}`);
  if (up.report?.status !== 'ready') {
    const until = Date.now() + Math.max(0, o.waitS ?? 600) * 1000;
    let last = '';
    for (;;) {
      const s = await status(c, target.id);
      if (s.status === 'ready' || s.status === 'failed') break;
      const eta = s.eta_s ? `, about ${Math.max(1, Math.ceil(s.eta_s / 60))} min to go` : '';
      const line = s.stage === 'waiting' ? `In line${s.position ? ` (place ${s.position})` : ''}${eta}.` : `Checking: ${STAGE_WORDS[s.stage] || s.stage}${eta}.`;
      if (line !== last) { await say(line, s.elapsed_s || 0, (s.elapsed_s || 0) + (s.eta_s || 60)); last = line; }
      if (Date.now() > until) return { kind: 'waiting', id: target.id, via, link, message: `Still being checked (${line.replace(/\.$/, '')}). Read it with get_report ${target.id} in a few minutes, or open the link.` };
      await sleep(5000);
    }
  }
  const r = await getReport(c, target.id);
  return { kind: 'done', report: r.report || null, row: { id: target.id, game: r.game, tier: target.tier, status: r.status }, via, link, ...(r.problem ? { problem: r.problem } : {}) };
}

// ------------------------------------------------------------------------------------------------------------ plain words
const PORTAL_ORDER = ['crazygames', 'playgama', 'poki', 'freeplay'];
export function verdictLine(v: Verdict) {
  const counts = [v.blockers ? `${v.blockers} must-fix` : '', v.fixes ? `${v.fixes} to fix` : '', v.minor ? `${v.minor} minor` : ''].filter(Boolean).join(', ');
  const open = !v.access || v.access === 'open';
  const head = v.verdict === 'pass' ? 'Ready: our check found nothing that must change first' : 'Fix first';
  const reason = v.reasons?.[0] ? ` ${String(v.reasons[0]).replace(/\s+/g, ' ').trim()}` : '';
  return `${v.portal}${open ? '' : ` (${(v.access_label || 'by invitation').toLowerCase()})`}: ${head}.${reason}${counts ? ` (${counts})` : ''}`;
}
export function portalVerdicts(rep: any): Verdict[] {
  const vs = (rep?.verdicts || {}) as Record<string, Verdict>;
  return [...PORTAL_ORDER.filter(k => vs[k]), ...Object.keys(vs).filter(k => !PORTAL_ORDER.includes(k))].map(k => vs[k]);
}
const SEV: Record<string, number> = { blocker: 0, major: 1, fix: 1, minor: 2 };
export function topFindings(rep: any, n: number): Finding[] {
  const f = (Array.isArray(rep?.findings) ? rep.findings : []) as Finding[];
  return [...f].sort((a, b) => (SEV[a.severity || 'minor'] ?? 3) - (SEV[b.severity || 'minor'] ?? 3)).slice(0, n);
}
const SEV_WORD: Record<string, string> = { blocker: 'must fix', major: 'important', fix: 'fix', minor: 'minor' };
const lvTime = (iso: string) => new Date(iso).toLocaleString('en-US', { timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/** The finished report as plain text (markdown when asked): the verdict per portal, the top problems, the link. */
export function formatReport(rep: any, o: { game?: string | null; link: string; buyLink?: string; max?: number; markdown?: boolean }) {
  const b = (s: string) => (o.markdown ? `**${s}**` : s);
  const free = rep?.tier === 'free';
  const out: string[] = [];
  out.push(`${b(rep?.game?.title || o.game || 'Your game')}: ${free ? 'free check' : 'Launch Report'} finished${rep?.checked_at ? ` (${lvTime(rep.checked_at)}, Las Vegas time)` : ''}.`);
  out.push('', b('Verdict per portal') + ' (our check against each portal\'s published rules; each portal makes its own decision):');
  for (const v of portalVerdicts(rep)) out.push(`- ${verdictLine(v)}`);
  const top = topFindings(rep, free ? 3 : (o.max ?? 8));
  const total = Number(rep?.findings_total ?? (Array.isArray(rep?.findings) ? rep.findings.length : top.length));
  if (top.length) {
    out.push('', b(free ? `Top ${top.length} problems (of ${total} found)` : `Problems to fix (${top.length} of ${total}, most important first)`) + ':');
    top.forEach((f, i) => {
      const portals = f.portals ? Object.keys(f.portals).map(k => (rep?.verdicts?.[k]?.portal || k)).join(', ') : '';
      out.push(`${i + 1}. ${f.title || 'Problem'} (${SEV_WORD[f.severity || ''] || f.severity || 'fix'}${portals ? `; ${portals}` : ''})`);
      if (f.what) out.push(`   What: ${f.what}`);
      if (f.fix) out.push(`   Fix: ${f.fix}`);
    });
  } else out.push('', 'No problems found in this run.');
  out.push('', `Full report: ${o.link}`);
  if (free) out.push(`The free check shows the top 3. The full report lists every problem, what each portal requires, store text and rechecks${o.buyLink ? `: ${o.buyLink}` : '.'}`);
  out.push('This is guidance, not a portal\'s decision.');
  return out.join('\n');
}

export function formatResult(c: Config, r: CheckResult, markdown = false): string {
  if (r.kind === 'needs_human') return `One step for you first.\n\n${r.message}\n\nStart it here: ${r.link}`;
  if (r.kind === 'refused') return `${r.message}${r.link ? ` ${r.link}` : ''}`;
  if (r.kind === 'waiting') return `${r.message}\n${r.link}`;
  if (r.row.status === 'failed' || !r.report) return `The check of "${r.row.game || 'your game'}" could not finish. ${r.problem || 'A test machine failed on our side; we have been told (a recheck credit used for this run comes back).'}\n${r.link}`;
  return formatReport(r.report, { game: r.row.game, link: r.link, buyLink: withRef(c, '/create#buy'), markdown });
}

export function formatList(c: Config, reports: ReportRow[]) {
  if (!reports.length) return 'No reports on this account yet. Run check_game on your build folder to start one.';
  const st: Record<string, string> = { pending: 'waiting for the build', queued: 'in line', running: 'being checked', ready: 'ready', failed: 'could not be checked' };
  return reports.map(r => {
    const v = r.verdicts ? ' · ' + Object.entries(r.verdicts).map(([p, x]) => `${p}: ${x === 'pass' ? 'ready' : 'fix first'}`).join(', ') : '';
    const rc = r.tier === 'full' && r.rechecks ? ` · ${r.rechecks.left} rechecks left` : '';
    return `- ${r.game || 'Untitled'} (${r.tier === 'free' ? 'free check' : 'full report'}, ${r.created_at ? r.created_at.slice(0, 10) : ''}): ${st[r.status] || r.status}${v}${rc}\n  id ${r.id} · ${withRef(c, r.link)}`;
  }).join('\n');
}

export function formatCredits(c: Config, account: Account, reports: ReportRow[]) {
  const f = account.free, out: string[] = [];
  out.push(`Free checks: ${f.month_left} of ${f.per_month} left this month (${f.per_day} a day).${f.refusal ? ` Now: ${f.refusal.message}` : ''}`);
  const waitingFree = reports.filter(r => r.tier === 'free' && r.status === 'pending');
  if (waitingFree.length) out.push(`Free checks started and waiting for a build: ${waitingFree.map(r => `"${r.game}"`).join(', ')}.`);
  const waiting = reports.filter(r => r.tier === 'full' && r.status === 'pending');
  if (waiting.length) out.push(`Paid reports waiting for a build: ${waiting.map(r => `"${r.game}" (id ${r.id})`).join(', ')}.`);
  const full = reports.filter(r => r.tier === 'full' && r.status !== 'pending' && r.rechecks);
  for (const r of full) out.push(`Rechecks for "${r.game}": ${r.rechecks!.left} left${r.rechecks!.own_until ? ` (included ones until ${r.rechecks!.own_until.slice(0, 10)})` : ''}${r.rechecks!.today_left != null ? `, up to ${r.rechecks!.today_left} more today` : ''}.`);
  out.push(account.studio.active ? `Studio: ${account.studio.reports_left} new reports and ${account.studio.rechecks_left} rechecks left this month.` : 'Studio: not active.');
  if (account.pack_credits) out.push(`Recheck pack credits: ${account.pack_credits}.`);
  if (!waiting.length && !full.length && !account.studio.active) out.push(`No paid reports yet. The full report: ${withRef(c, account.buy_link)}`);
  if (full.length) out.push('Uploading the same file again is free; each new build uses one recheck.');
  return out.join('\n');
}
