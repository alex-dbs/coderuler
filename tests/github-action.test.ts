import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { isAbsolute, join, sep } from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';

import { parse } from 'yaml';

import {
  BASE_MESSAGE, PR_NUMBER, PR_REPOSITORY, PR_TOKEN, commit, createPrFixture, git, policy, startGithubFixture,
} from './pr-support.ts';
import {
  CLI, ROOT, createSandbox, makeSymlink, parseCheckOutput, reportNamed, scopeSubjects, writeFile,
  type CliResult, type Sandbox,
} from './support.ts';

const sandbox = createSandbox('coderuler-action-', Object.fromEntries(
  Object.keys(process.env).filter(key => /^(GIT_|GITHUB_|GH_)/.test(key)).map(key => [key, undefined]),
));
after(() => sandbox.cleanup());

const action = parse(readFileSync(join(ROOT, 'action.yml'), 'utf8')) as {
  inputs: Record<string, { default?: string | boolean | number }>;
};
const defaults = Object.fromEntries(Object.entries(action.inputs).map(([name, input]) => [name, input.default ?? '']));
const rejectBad = `subject => subject.source.includes('BAD') ? violation('Found BAD') : pass()`;

type Inputs = Record<string, string | boolean | number>;
type Run = CliResult & { report: string | undefined; runner: string };
interface RunOptions {
  readonly origin?: string;
  readonly baseRef?: string;
}

function pullRequest(base: { sha?: string; ref?: string }, repo = PR_REPOSITORY, login = 'author') {
  return { pull_request: { number: PR_NUMBER, base, head: { repo: { full_name: repo } }, user: { login } } };
}

async function run(target: Sandbox, inputs: Inputs = {}, event: object = {}, options: RunOptions = {}): Promise<Run> {
  const values = Object.fromEntries(
    Object.entries({ ...defaults, ...inputs }).map(([name, value]) => [name, String(value)]),
  );
  const output = writeFile(join(target.root, 'output'), '');
  const runner = mkdtempSync(join(target.root, 'runner-'));
  const prInput = values['pr'] ?? '';
  const token = prInput !== '' || values['auto-comment'] === 'true'
    ? (values['github-token'] || PR_TOKEN)
    : '';
  const env: NodeJS.ProcessEnv = {
    ...target.env,
    CODERULER_INPUTS: JSON.stringify(values),
    RUNNER_TEMP: runner,
    GITHUB_WORKSPACE: target.cwd,
    GITHUB_REPOSITORY: PR_REPOSITORY,
    GITHUB_EVENT_NAME: 'pull_request' in event ? 'pull_request' : 'push',
    GITHUB_BASE_REF: options.baseRef,
    GITHUB_EVENT_PATH: writeFile(join(target.root, 'event.json'), JSON.stringify(event)),
    GITHUB_OUTPUT: output,
    GITHUB_TOKEN: token,
  };
  const origin = options.origin;
  if (origin) {
    const preload = writeFile(join(target.root, 'transport.mjs'), `
const originalFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input.toString());
  if (url.origin !== 'https://api.github.com') throw new Error('Unexpected origin: ' + url.origin);
  return originalFetch(${JSON.stringify(origin)} + url.pathname + url.search, init);
};
`);
    env['NODE_OPTIONS'] = `--import=${pathToFileURL(preload).href}`;
  }
  const { promise, resolve, reject } = Promise.withResolvers<CliResult>();
  execFile(process.execPath, [join(ROOT, '.github/check.mjs'), CLI], { cwd: target.cwd, env }, (error, stdout, stderr) => {
    if (error && typeof error.code !== 'number') return reject(error);
    resolve({ status: error ? Number(error.code) : 0, stdout, stderr });
  });
  const result = await promise;
  assert.ok(!result.stdout.includes(PR_TOKEN) && !result.stderr.includes(PR_TOKEN), 'the token must stay private');
  const report = /^report=(.+)$/m.exec(readFileSync(output, 'utf8'))?.[1];
  return { ...result, report, runner };
}

function statisticsFrom(file: string) {
  const stats = JSON.parse(readFileSync(file, 'utf8')) as {
    rules: { name: string; skipped: boolean; verifications: { status: string }[] }[];
  };
  return Object.fromEntries(stats.rules.map(({ name, skipped, verifications }) => {
    if (skipped) assert.deepEqual(verifications, []);
    return [name, skipped ? 'skipped' : verifications.map(item => item.status)];
  }));
}

function statistics(result: Run) {
  assert.ok(result.report && isAbsolute(result.report), result.stderr);
  return statisticsFrom(result.report);
}

function files(result: Run) {
  return parseCheckOutput(result, 'action').flatMap(rule => scopeSubjects(rule, rule.name).map(file => file.filepath)).sort();
}

function project() {
  const target = sandbox.isolated('local');
  git(target, 'init', '--initial-branch=main');
  git(target, 'config', 'user.name', 'CodeRuler tests');
  git(target, 'config', 'user.email', 'tests@example.invalid');
  writeFile(join(target.cwd, '.gitignore'), 'node_modules/\n');
  writeFile(join(target.cwd, '.coderuler/check.rule.ts'), policy(rejectBad));
  writeFile(join(target.cwd, 'src/unchanged.txt'), 'BAD\n');
  const changed = writeFile(join(target.cwd, 'src/changed.txt'), 'clean\n');
  const base = commit(target, 'initial policy and files');
  return { target, changed, base };
}

test('PR diffs check changes while explicit full scans check the whole project', async () => {
  const { target, changed, base } = project();
  const event = pullRequest({ sha: base });
  writeFile(changed, 'still clean\n');
  commit(target, 'clean change');
  const clean = await run(target, {}, event);
  assert.equal(clean.status, 0, clean.stderr);
  assert.deepEqual(statistics(clean), { check: ['pass'] });

  for (const full of [
    await run(target, { format: 'json', diff: false }, { before: base }),
    await run(target, { format: 'json', diff: false }, event),
    await run(target, { format: 'json', diff: false }, { before: '0'.repeat(40) }),
  ]) {
    assert.equal(full.status, 1, full.stderr);
    assert.deepEqual(files(full), ['src/changed.txt', 'src/unchanged.txt']);
    assert.deepEqual(statistics(full), { check: ['pass', 'violation'] });
  }

  writeFile(changed, 'BAD change\n');
  commit(target, 'introduce a violation');
  const failed = await run(target, { format: 'json' }, event);
  assert.equal(failed.status, 1, failed.stderr);
  assert.deepEqual(files(failed), ['src/changed.txt']);
  assert.deepEqual(statistics(failed), { check: ['violation'] });
  const allowed = await run(target, { format: 'json', 'fail-on-violation': false }, event);
  assert.equal(allowed.status, 0, allowed.stderr);
  assert.deepEqual(parseCheckOutput(allowed, 'allowed')[0]?.evaluations, parseCheckOutput(failed, 'failed')[0]?.evaluations);
  assert.deepEqual(statistics(allowed), statistics(failed));
});

test('spaced selectors and targets preserve default output-all, tag filters, and JSON output modes', async () => {
  const target = sandbox.isolated('tags');
  const path = 'src/my file.txt';
  const rules = 'team rules';
  writeFile(join(target.cwd, path), 'BAD');
  writeFile(join(target.cwd, 'src/other.txt'), 'BAD');
  writeFile(join(target.cwd, rules, 'quality.rule.ts'), policy(rejectBad, '', `tags = ['quality'];`));
  writeFile(join(target.cwd, rules, 'security.rule.ts'), policy('() => pass()', '', `tags = ['security'];`));
  writeFile(join(target.cwd, rules, 'slow.rule.ts'), policy(rejectBad, '', `tags = ['security', 'slow'];`));
  writeFile(join(target.cwd, rules, 'trial.rule.ts'), policy(rejectBad, '', `tags = ['quality', 'experimental'];`));
  const options = {
    path, rules, tags: 'quality\nsecurity', 'exclude-tags': 'experimental slow', diff: false, debug: false, verbose: false,
  };
  for (const format of ['json', 'jsonl'] as const) {
    for (const [outputAll, names] of [
      [undefined, ['quality', 'security']],
      [true, ['quality', 'security']],
      [false, ['quality']],
    ] as const) {
      const inputs = outputAll === undefined ? { ...options, format } : { ...options, format, 'output-all': outputAll };
      const result = await run(target, inputs);
      assert.equal(result.status, 1, result.stderr);
      assert.equal(result.stderr, '');
      const reports = parseCheckOutput(result, format, `--${format}`);
      assert.deepEqual(reports.map(rule => rule.name).sort(), [...names]);
      assert.deepEqual(scopeSubjects(reportNamed(reports, 'quality', format), format).map(file => file.filepath), [path]);
      assert.deepEqual(statistics(result), { quality: ['violation'], security: ['pass'], slow: 'skipped', trial: 'skipped' });
    }
  }
  const single = { ...options, rules: `${rules}/quality.rule.ts`, format: 'json' };
  const selected = await run(target, single);
  assert.deepEqual(files(selected), [path]);
  assert.deepEqual(statistics(selected), { quality: ['violation'] });
  const unmatched = await run(target, { ...single, tags: 'unmatched' });
  assert.equal(unmatched.status, 0, unmatched.stderr);
  assert.deepEqual(files(unmatched), []);
  assert.deepEqual(statistics(unmatched), { quality: 'skipped' });
});

test('explicit bases and default push diffs take precedence over event refs', async () => {
  const { target, changed, base } = project();
  writeFile(changed, 'BAD\n');
  const before = commit(target, 'first change');
  git(target, 'branch', 'recent');
  writeFile(join(target.cwd, 'src/new.txt'), 'BAD\n');
  commit(target, 'second change');
  const both = ['src/changed.txt', 'src/new.txt'];
  assert.deepEqual(files(await run(target, { format: 'json', base }, { before })), both);
  assert.deepEqual(files(await run(target, { format: 'json', base: 'recent' }, pullRequest({ sha: base }))), ['src/new.txt']);
  assert.deepEqual(files(await run(target, { format: 'json' }, { before })), ['src/new.txt']);
  assert.deepEqual(files(await run(target, { format: 'json', base }, { before: '0'.repeat(40) })), both);
});

test('pull request diffs auto-fill the base from the event SHA, base.ref, or GITHUB_BASE_REF', async () => {
  const { target, changed, base } = project();
  writeFile(changed, 'BAD\n');
  const release = commit(target, 'release change');
  git(target, 'update-ref', 'refs/remotes/origin/release', release);
  git(target, 'update-ref', 'refs/remotes/origin/main', base);
  writeFile(join(target.cwd, 'src/new.txt'), 'BAD\n');
  commit(target, 'feature change');

  const snapshot = await run(target, { format: 'json' }, pullRequest({ sha: base, ref: 'release' }));
  assert.equal(snapshot.status, 1, snapshot.stderr);
  assert.deepEqual(files(snapshot), ['src/changed.txt', 'src/new.txt']);

  const refLookup = await run(target, { format: 'json' }, pullRequest({ ref: 'release' }), { baseRef: 'main' });
  assert.equal(refLookup.status, 1, refLookup.stderr);
  assert.deepEqual(files(refLookup), ['src/new.txt']);
  assert.deepEqual(statistics(refLookup), { check: ['violation'] });

  const envLookup = await run(target, { format: 'json' }, pullRequest({}), { baseRef: 'release' });
  assert.equal(envLookup.status, 1, envLookup.stderr);
  assert.deepEqual(files(envLookup), ['src/new.txt']);

  const explicit = await run(target, { format: 'json', base }, pullRequest({ ref: 'release' }));
  assert.equal(explicit.status, 1, explicit.stderr);
  assert.deepEqual(files(explicit), ['src/changed.txt', 'src/new.txt']);
});

test('command and input errors never reuse an old report or succeed with fail-on-violation: false', async () => {
  const { target, base } = project();
  const report = 'old.json';
  const previous = await run(target, { report, diff: false });
  assert.deepEqual(statistics(previous), { check: ['pass', 'violation'] });
  const local = writeFile(join(target.cwd, report), 'old copy');
  const defaultCopy = writeFile(join(target.cwd, 'coderuler-report.json'), 'stale default copy');
  const missing = /Set base to a fetched Git ref or commit SHA for this diff\./;
  const cases: [Inputs, RegExp, object?][] = [
    [{ diff: true }, missing, { before: '0'.repeat(40) }],
    [{ diff: true }, missing],
    [{}, missing],
    [{}, missing, pullRequest({})],
    [{ base: 'missing-ref' }, /missing-ref/],
    [{ diff: false, base }, /diff/i],
    [{ diff: false, pr: '42' }, /diff/i],
    [{ diff: false, 'auto-comment': true }, /auto-comment/, pullRequest({ sha: base })],
    [{ diff: 'auto' }, /diff/],
    [{ 'auto-comment': 'yes' }, /auto-comment/],
    [{ 'output-all': 'yes' }, /output-all/],
    [{ debug: 'yes' }, /debug/],
    [{ verbose: 'yes' }, /verbose/],
    [{ 'upload-report': 'yes' }, /upload-report/],
    [{ format: 'xml' }, /format/],
    [{ diff: false, concurrency: 0 }, /concurrency/],
    [{ diff: false, threshold: 2 }, /threshold/],
  ];
  for (const [inputs, expectedError, event] of cases) {
    const result = await run(target, { ...inputs, report, 'fail-on-violation': false }, event);
    assert.notEqual(result.status, 0, JSON.stringify(inputs));
    assert.match(result.stderr, expectedError);
    assert.equal(result.report, undefined);
    assert.equal(readFileSync(local, 'utf8'), 'old copy');
    assert.equal(readFileSync(defaultCopy, 'utf8'), 'stale default copy');
  }
  const staleDefault = await run(target, { diff: false, concurrency: 0, 'fail-on-violation': false });
  assert.notEqual(staleDefault.status, 0);
  assert.match(staleDefault.stderr, /concurrency/);
  assert.equal(staleDefault.report, undefined);
  assert.equal(readFileSync(defaultCopy, 'utf8'), 'stale default copy');
});

test('reports copy to the workspace by default and upload independently', async () => {
  const { target } = project();
  const options = { diff: false, 'fail-on-violation': false };
  const workspaceReport = join(target.cwd, 'coderuler-report.json');
  const defaultsRun = await run(target, options);
  assert.equal(defaultsRun.status, 0, defaultsRun.stderr);
  assert.ok(defaultsRun.report && isAbsolute(defaultsRun.report), defaultsRun.stderr);
  assert.ok(defaultsRun.report.startsWith(`${defaultsRun.runner}${sep}`));
  assert.deepEqual(statistics(defaultsRun), { check: ['pass', 'violation'] });
  assert.deepEqual(statisticsFrom(workspaceReport), { check: ['pass', 'violation'] });
  assert.equal(readFileSync(workspaceReport, 'utf8'), readFileSync(defaultsRun.report, 'utf8'));

  rmSync(workspaceReport);
  for (const report of [false, ''] as const) {
    const detached = await run(target, { ...options, report });
    assert.equal(detached.status, 0, detached.stderr);
    assert.ok(detached.report && existsSync(detached.report));
    assert.deepEqual(statistics(detached), { check: ['pass', 'violation'] });
    assert.equal(existsSync(workspaceReport), false);
  }

  const disabled = await run(target, { ...options, report: false, 'upload-report': false });
  assert.equal(disabled.status, 0, disabled.stderr);
  assert.equal(disabled.report, undefined);
  assert.deepEqual(readdirSync(disabled.runner), []);
  assert.equal(existsSync(workspaceReport), false);

  const nested = 'reports/nested/check.json';
  const copied = await run(target, { ...options, report: nested, 'upload-report': false });
  assert.equal(copied.status, 0, copied.stderr);
  assert.ok(copied.report && isAbsolute(copied.report));
  assert.deepEqual(statisticsFrom(join(target.cwd, nested)), { check: ['pass', 'violation'] });
  assert.equal(readFileSync(join(target.cwd, nested), 'utf8'), readFileSync(copied.report, 'utf8'));
  assert.equal(existsSync(workspaceReport), false);
});

test('stale report copies and missing requested reports fail without reuse', async () => {
  const { target } = project();
  const options = { diff: false, 'fail-on-violation': false };
  const workspaceReport = join(target.cwd, 'coderuler-report.json');
  writeFile(workspaceReport, 'stale report copy');
  const failed = await run(target, { ...options, diff: true });
  assert.notEqual(failed.status, 0);
  assert.match(failed.stderr, /Set base to a fetched Git ref or commit SHA for this diff\./);
  assert.equal(failed.report, undefined);
  assert.equal(readFileSync(workspaceReport, 'utf8'), 'stale report copy');

  for (const status of [0, 1] as const) {
    writeFile(join(target.cwd, '.coderuler/check.rule.ts'), policy(`() => process.exit(${status})`));
    const missing = await run(target, options);
    assert.notEqual(missing.status, 0, `exit ${status} without a report must fail`);
    assert.match(missing.stderr, /report/i);
    assert.equal(missing.report, undefined);
    assert.equal(readFileSync(workspaceReport, 'utf8'), 'stale report copy');
  }
});

test('explicit PRs use base policy and retain a fresh report if GitHub rejects the comment', async context => {
  const target = createPrFixture(sandbox, 'pr');
  makeSymlink(join(target.home, 'node_modules/@alex-dbs/coderuler'), ROOT);
  const api = await startGithubFixture(target);
  context.after(() => api.close());
  const event = pullRequest({ sha: target.release, ref: 'release' });
  const inputs = { pr: '42', format: 'json' };
  const checked = await run(target, inputs, event, { origin: api.origin });
  assert.equal(checked.status, 1, checked.stderr);
  const base = reportNamed(parseCheckOutput(checked, 'PR'), 'base', 'PR');
  assert.deepEqual(base.evaluations.map(item => item.result.message), [BASE_MESSAGE]);
  assert.deepEqual(scopeSubjects(base, 'PR').map(file => file.filepath), ['src/changed.txt']);
  assert.ok(api.requests.some(request => request.authorization === `Bearer ${PR_TOKEN}`));
  assert.ok(api.requests.every(request => request.method !== 'POST'));

  const commentPath = /\/(reviews|comments)$/;
  const comment = { ...inputs, 'auto-comment': true, 'fail-on-violation': false };
  const posted = await run(target, comment, event, { origin: api.origin });
  assert.equal(posted.status, 0, posted.stderr);
  assert.ok(api.requests.some(request => request.method === 'POST' && commentPath.test(request.url)
    && request.body.includes(BASE_MESSAGE)));

  const denied = await startGithubFixture(target, { postStatus: 403 });
  context.after(() => denied.close());
  const rejected = await run(target, comment, event, { origin: denied.origin });
  assert.equal(rejected.status, 2, rejected.stderr);
  assert.ok(denied.requests.some(request => request.method === 'POST' && commentPath.test(request.url)));
  assert.notEqual(rejected.report, posted.report);
  assert.deepEqual(statistics(rejected), { base: ['violation'], global: ['violation'] });
});

test('fork, Dependabot and push checks skip comments and keep credentials out of rules', async context => {
  const target = createPrFixture(sandbox, 'restricted');
  const api = await startGithubFixture(target);
  context.after(() => api.close());
  const rules = 'local.rule.ts';
  writeFile(join(target.cwd, rules), policy(rejectBad, `
if ('GITHUB_TOKEN' in process.env || 'CODERULER_INPUTS' in process.env) throw new Error('Exposed action credentials');`));
  const events = [
    pullRequest({ sha: target.base }, 'fork/project'),
    pullRequest({ sha: target.base }, PR_REPOSITORY, 'dependabot[bot]'),
    { before: target.base },
  ];
  const inputs = { rules, format: 'json', diff: true, 'auto-comment': true, 'github-token': PR_TOKEN };
  for (const event of events) {
    const result = await run(target, inputs, event, { origin: api.origin });
    assert.equal(result.status, 1, result.stderr);
    assert.deepEqual(files(result), ['src/changed.txt']);
    assert.match(result.stderr, /CodeRuler: skipping comments because this run has no writable PR target\./);
    assert.deepEqual(api.requests, []);
  }
});
