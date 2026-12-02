// Freeplay Launch MCP server: lets an AI coding agent check the browser game it is building against CrazyGames, Poki, Playgama and
// freeplays.site, and read the reports. A thin client over the site's customer API (src/client.ts): no rules or checks live here.
//   claude mcp add freeplay-launch -e FREEPLAY_TOKEN=fp_... -- npx -y freeplay-launch-mcp
// Tools: check_game, get_report, list_reports, credits, sign_in_help. The token comes from https://freeplays.site/me/launch.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { checkGame, config, formatCredits, formatList, formatReport, formatResult, getReport, LaunchClientError, listReports, signInHelp, VERSION, withRef } from './client.js';

const c = config(process.env.FREEPLAY_REF || 'mcp', 'freeplay-launch-mcp');
const text = (s: string, isError = false) => ({ content: [{ type: 'text' as const, text: s }], ...(isError ? { isError: true } : {}) });
const guard = async (fn: () => Promise<string>) => {
  try { return text(await fn()); }
  catch (e) { return text(e instanceof LaunchClientError ? e.message : 'Something went wrong on our side. Please try again in a minute.', true); }
};

const server = new McpServer({ name: 'freeplay-launch', title: 'Freeplay Launch', version: VERSION }, {
  instructions: 'Freeplay Launch checks a built browser (HTML5) game the way portal review would look at it: it is played on a phone and a desktop, and you get a verdict for CrazyGames, Playgama, Poki and freeplays.site plus the problems to fix. Use check_game on the folder that holds the built index.html (or a .zip of it). Results are guidance, not a portal decision. Needs FREEPLAY_TOKEN; sign_in_help explains how to get one.',
});

server.registerTool('check_game', {
  title: 'Check a game build',
  description: 'Upload a built browser game and run Freeplay Launch on it, then wait for the result: the verdict per portal (CrazyGames, Playgama, Poki, freeplays.site), the top problems with how to fix each, and the report link. Give the folder that holds index.html (it is zipped; only files inside that folder are sent, links are not followed) or a .zip/.tar.gz of it, up to 60 MB. Uses, in order: a paid report waiting for this game, a recheck of this game\'s full report (one recheck credit; the same file again is free), then a free check (3 a month, 1 a day: the top 3 problems). A free check is started once by a person in the browser (an "I am human" box); if that is needed, this returns the link to give the user, then run check_game again. Usually takes 3 to 6 minutes.',
  inputSchema: {
    path: z.string().describe('The built game folder holding index.html (for example ./dist), or a .zip / .tar.gz of it'),
    game: z.string().max(60).optional().describe('The game\'s name (defaults to the folder name). Matches the report it goes to'),
    report_id: z.string().max(40).optional().describe('Send the build to this report (from list_reports) instead of choosing one'),
    mode: z.enum(['auto', 'free', 'paid']).optional().describe('auto (default): a paid report or recheck for this game if there is one, else a free check. free: only a free check. paid: only paid (may start a new Studio report)'),
    wait_minutes: z.number().min(0).max(20).optional().describe('How long to wait for the result (default 10). 0 returns right after the upload'),
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
}, async (a, extra) => guard(async () => {
  const token = extra._meta?.progressToken;
  const onProgress = async (message: string, done?: number, total?: number) => {
    if (token === undefined) return;
    try { await extra.sendNotification({ method: 'notifications/progress', params: { progressToken: token, progress: done ?? 0, ...(total ? { total } : {}), message } }); } catch { /* the client stopped listening */ }
  };
  const r = await checkGame(c, { path: a.path, game: a.game, reportId: a.report_id, mode: a.mode, waitS: Math.round((a.wait_minutes ?? 10) * 60), onProgress });
  return formatResult(c, r);
}));

server.registerTool('get_report', {
  title: 'Read a report',
  description: 'Read one Freeplay Launch report by id: the verdict per portal, the problems to fix (every one for a full report, the top 3 for a free check) and the link; or where the check stands if it is still running.',
  inputSchema: { report_id: z.string().max(40).describe('The report id (from check_game or list_reports)'), max_problems: z.number().int().min(1).max(50).optional().describe('How many problems to list for a full report (default 8)') },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
}, async (a) => guard(async () => {
  const r = await getReport(c, a.report_id);
  const link = withRef(c, `/me/launch/report/${r.id}`);
  if (r.status === 'ready' && r.report) return formatReport(r.report, { game: r.game, link, max: a.max_problems, buyLink: withRef(c, '/create#buy') });
  const words: Record<string, string> = { pending: 'waiting for the build: run check_game with this report_id', queued: 'in line to be checked', running: 'being checked now', failed: `could not be checked. ${r.problem || 'A test machine failed on our side; we have been told.'}` };
  return `"${r.game || 'Your game'}" is ${words[r.status] || r.status}.\n${link}`;
}));

server.registerTool('list_reports', {
  title: 'List reports',
  description: 'List this account\'s Freeplay Launch reports and free checks, newest first: game, kind, status, verdicts, rechecks left, id and link.',
  inputSchema: {},
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
}, async () => guard(async () => formatList(c, (await listReports(c)).reports)));

server.registerTool('credits', {
  title: 'What can I run',
  description: 'What this account can run now: free checks left this month and today (and why not, if not), paid reports waiting for a build, rechecks left per game, Studio and recheck pack credits.',
  inputSchema: {},
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
}, async () => guard(async () => { const { account, reports } = await listReports(c); return formatCredits(c, account, reports); }));

server.registerTool('sign_in_help', {
  title: 'How to connect',
  description: 'How to get the Freeplay Launch token (FREEPLAY_TOKEN) this server needs, and whether one is set.',
  inputSchema: {},
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
}, async () => text((c.token ? 'A token is set (FREEPLAY_TOKEN). If it is refused, make a new one:\n\n' : '') + signInHelp(c)));

await server.connect(new StdioServerTransport());
