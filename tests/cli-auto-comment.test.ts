import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { after, test, type TestContext } from 'node:test';

import { runProgram } from '../dist/adapter/cli/program.js';
import { createServices } from '../dist/infra/runtime.js';
import { createSandbox, writeFile, type Sandbox } from './support.ts';

const TOKEN = 'github-test-secret-pat';
const API_KEY = 'typesafe-test-secret-key';
const MESSAGE = `Reject **bold** <script> @someone ${TOKEN} ${API_KEY}\u001b[31m`;
const inheritedGithub = Object.fromEntries(Object.keys(process.env).filter(key => key.startsWith('GITHUB_')).map(key => [key, undefined]));
const sandbox = createSandbox('coderuler-cli-auto-comment-', inheritedGithub);
after(() => sandbox.cleanup());

function git(target: Sandbox, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd: target.cwd,
    env: { ...target.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

interface Fixture extends Sandbox {
  readonly base: string;
  readonly head: string;
}

const scoped = (check: string, options = '', privateData = 'DATA-SECRET') => `import { Rule, pass, violation, regex } from '@alex-dbs/coderuler';
export default class FixtureRule extends Rule {
  files = ['src/*.txt'];
  scope = file => [{ id: '$', source: file.source, data: { private: ${JSON.stringify(privateData)} }, captures: { private: 'CAPTURE-SECRET' }, lines: { start: 2, end: 3 } }];
  ${options}
  check = ${check};
}
`;

const implicit = scoped(`subject => subject.source.includes('BAD') ? violation(${JSON.stringify(MESSAGE)}) : pass('PASS-MESSAGE')`);
const unlocatedGroup = scoped(`() => violation('unlocated group rejection')`, `group = 'folder';`);

function repository(label: string, rules: Readonly<Record<string, string>> = { scoped: implicit }, changed = true): Fixture {
  const target = sandbox.isolated(label);
  writeFile(join(target.cwd, '.gitignore'), 'node_modules/\n');
  for (const [name, source] of Object.entries(rules)) writeFile(join(target.cwd, `.coderuler/${name}.rule.ts`), source);
  for (const name of ['one', 'two', 'good']) writeFile(join(target.cwd, `src/${name}.txt`), 'HEADER\nGOOD SOURCE-SECRET\nGOOD SOURCE-SECRET\nFOOTER\n');
  git(target, 'init', '--initial-branch=feature/comments');
  git(target, 'config', 'user.name', 'CodeRuler tests');
  git(target, 'config', 'user.email', 'tests@example.invalid');
  git(target, 'config', 'commit.gpgsign', 'false');
  git(target, 'remote', 'add', 'origin', 'git@github.com:owner/project.git');
  git(target, 'add', '--all');
  git(target, 'commit', '-m', 'base fixture');
  const base = git(target, 'rev-parse', 'HEAD');
  if (changed) {
    for (const name of ['one', 'two']) writeFile(join(target.cwd, `src/${name}.txt`), 'HEADER\nBAD SOURCE-SECRET\nBAD SOURCE-SECRET\nFOOTER\n');
    writeFile(join(target.cwd, 'src/good.txt'), 'HEADER\nGOOD changed SOURCE-SECRET\nGOOD SOURCE-SECRET\nFOOTER\n');
    git(target, 'add', '--all');
    git(target, 'commit', '-m', 'PR changes');
  }
  return { ...target, base, head: git(target, 'rev-parse', 'HEAD') };
}

async function check(target: Sandbox, args: readonly string[], env: NodeJS.ProcessEnv = {}) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const services = {
    ...createServices(target.cwd, { ...target.env, GITHUB_TOKEN: TOKEN, TYPESAFE_API_KEY: API_KEY, ...env }),
    terminal: { color: true, interactive: false },
    write: (text: string) => { stdout.push(text); },
    writeError: (text: string) => { stderr.push(text); },
  };
  const status = await runProgram(['check', ...args], services);
  return { status, stdout: stdout.join(''), stderr: stderr.join('') };
}

interface RequestRecord {
  readonly method: string;
  readonly url: string;
  readonly body: string;
  readonly authorization: string | undefined;
}
interface Review {
  readonly commit_id: string;
  readonly event: string;
  readonly body: string;
  readonly comments: readonly {
    readonly path: string;
    readonly body: string;
    readonly line: number;
    readonly side: string;
    readonly start_line?: number;
    readonly start_side?: string;
  }[];
}

async function github(context: TestContext, target: Fixture, postStatus = 201, threads: unknown[] = [], issueComments: { body: string }[] = []) {
  const requests: RequestRecord[] = [];
  const files = ['one', 'two', 'good'].map(name => {
    const filename = `src/${name}.txt`;
    return {
      filename, status: 'modified', sha: git(target, 'hash-object', filename),
      patch: git(target, 'diff', '--no-ext-diff', '--no-color', '--unified=3', target.base, target.head, '--', filename),
    };
  });
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const url = request.url ?? '';
    requests.push({ method: request.method ?? '', url, body: Buffer.concat(chunks).toString('utf8'), authorization: request.headers.authorization });
    response.setHeader('content-type', 'application/json');
    if (request.method === 'GET' && url.startsWith('/repos/owner/project/pulls?')) {
      response.end(JSON.stringify([{ number: 42 }]));
    } else if (request.method === 'GET' && url.startsWith('/repos/owner/project/pulls/42/files?')) {
      response.end(JSON.stringify(files));
    } else if (request.method === 'GET' && url === '/repos/owner/project/pulls/42') {
      response.end(JSON.stringify({ head: { sha: target.head } }));
    } else if (request.method === 'GET' && url.startsWith('/repos/owner/project/issues/42/comments?')) {
      const page = Number(new URL(url, 'https://api.github.com').searchParams.get('page') ?? '1');
      response.end(JSON.stringify(issueComments.slice((page - 1) * 100, page * 100)));
    } else if (request.method === 'POST' && url === '/graphql') {
      response.end(JSON.stringify({ data: { repository: { pullRequest: { reviewThreads: { nodes: threads, pageInfo: { hasNextPage: false, endCursor: null } } } } } }));
    } else if (request.method === 'POST' && ['/repos/owner/project/pulls/42/reviews', '/repos/owner/project/issues/42/comments'].includes(url)) {
      if (postStatus === 201 && url.endsWith('/issues/42/comments')) {
        issueComments.push(JSON.parse(Buffer.concat(chunks).toString('utf8')) as { body: string });
      }
      response.statusCode = postStatus;
      response.end(JSON.stringify(postStatus === 201 ? { id: 1 } : { message: `Rejected ${TOKEN} ${API_KEY}` }));
    } else {
      response.statusCode = 404;
      response.end(JSON.stringify({ message: 'Unexpected fixture API request' }));
    }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  context.after(async () => {
    const closed = new Promise<void>((resolve, reject) => server.close(error => error === undefined ? resolve() : reject(error)));
    server.closeAllConnections();
    await closed;
  });
  const address = server.address();
  assert.ok(address !== null && typeof address !== 'string');
  const fetch = globalThis.fetch;
  context.mock.method(globalThis, 'fetch', (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    assert.equal(url.origin, 'https://api.github.com', 'all external HTTP must target the fixed GitHub API');
    return fetch(`http://127.0.0.1:${address.port}${url.pathname}${url.search}`, init);
  });
  return requests;
}

function posts(requests: readonly RequestRecord[]) {
  return requests.filter(request => request.method === 'POST' && request.url !== '/graphql');
}
const MARKER = /\n\n<!-- coderuler:[0-9a-f]{64}_[\w-]+ -->$/;
const SUMMARY_MARKER = /<!-- coderuler:[0-9a-f]{64}_[\w-]+ -->/;
function review(requests: readonly RequestRecord[]): Review {
  const matching = posts(requests).filter(request => request.url.endsWith('/reviews'));
  assert.equal(matching.length, 1);
  const payload = JSON.parse(matching[0]!.body) as Review;
  return {
    ...payload,
    comments: payload.comments.map(comment => {
      assert.match(comment.body, MARKER);
      return { ...comment, body: comment.body.replace(MARKER, '') };
    }),
  };
}
function fallback(requests: readonly RequestRecord[]): string {
  const matching = posts(requests).filter(request => request.url.endsWith('/issues/42/comments'));
  assert.equal(matching.length, 1);
  const payload = JSON.parse(matching[0]!.body) as { body: string };
  assert.deepEqual(Object.keys(payload), ['body']);
  const body = payload.body.replace(/\n\n<!-- coderuler:[0-9a-f]{64}_[\w-]+ -->/g, '');
  assert.match(payload.body, SUMMARY_MARKER);
  assert.ok(body.startsWith('## CodeRuler violations\n'));
  return body;
}

for (const diff of ['--diff', '--diff-only']) {
  test(`${diff} posts implicit scope ranges inline, redacts comments, and preserves raw JSON`, async context => {
    const target = repository('scoped');
    const requests = await github(context, target);
    const result = await check(target, [diff, '--base', target.base, '--auto-comment', '--json', '--output-all']);
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stderr, '');
    const lookup = new URL(requests[0]!.url, 'https://api.github.com');
    assert.equal(lookup.pathname, '/repos/owner/project/pulls');
    assert.equal(lookup.searchParams.get('head'), 'owner:feature/comments');
    assert.equal(posts(requests).length, 1);
    assert.ok(requests.every(request => request.authorization === `Bearer ${TOKEN}`));
    assert.equal(requests.some(request => request.url.startsWith('/repos/owner/project/issues/42/comments?')), false, 'inline-only runs must not read issue comments');
    assert.equal(requests.filter(request => request.url === '/repos/owner/project/pulls/42').length, 2, 'the PR head must be rechecked before posting');
    const payload = review(requests);
    assert.equal(payload.commit_id, target.head);
    assert.equal(payload.event, 'COMMENT');
    assert.ok(payload.body.length > 0);
    assert.deepEqual(payload.comments.map(({ path, line, side, start_line, start_side }) => ({ path, line, side, start_line, start_side })).sort((a, b) => a.path.localeCompare(b.path)), [
      { path: 'src/one.txt', line: 3, side: 'RIGHT', start_line: 2, start_side: 'RIGHT' },
      { path: 'src/two.txt', line: 3, side: 'RIGHT', start_line: 2, start_side: 'RIGHT' },
    ]);
    for (const comment of payload.comments) {
      assert.ok(comment.body.includes('scoped'));
      assert.ok(comment.body.includes('Reject \\*\\*bold\\*\\* &lt;script&gt;'));
      assert.ok(comment.body.includes('REDACTED'));
      assert.doesNotMatch(comment.body, /SOURCE-SECRET|DATA-SECRET|CAPTURE-SECRET|PASS-MESSAGE|\u001b|<script>|@someone/);
      assert.equal(comment.body.includes(TOKEN), false);
      assert.equal(comment.body.includes(API_KEY), false);
    }
    const report = JSON.parse(result.stdout).reports[0];
    assert.equal(report.evaluations.find((evaluation: { result: { status: string } }) => evaluation.result.status === 'violation').result.message, MESSAGE);
    assert.ok(result.stdout.includes(TOKEN));
    assert.ok(result.stdout.includes(API_KEY));
    assert.ok(result.stdout.includes('SOURCE-SECRET'));
  });
}

test('repeated runs skip marked threads, resolved or not', async context => {
  const target = repository('repeated');
  const threads: { isResolved: boolean; path: string; comments: { nodes: { body: string }[] } }[] = [];
  const requests = await github(context, target, 201, threads);
  const args = ['--diff', '--base', target.base, '--auto-comment', '--json'];

  const first = await check(target, args);
  assert.equal(first.status, 1, first.stderr);
  assert.equal(first.stderr, '');
  assert.equal(posts(requests).length, 1);
  const raw = JSON.parse(posts(requests)[0]!.body) as Review;
  threads.push(...raw.comments.map(({ path, body }) => ({ isResolved: false, path, comments: { nodes: [{ body }] } })));

  const second = await check(target, args);
  assert.equal(second.status, 1, second.stderr);
  assert.equal(second.stderr, '');
  assert.equal(posts(requests).length, 1, 'unresolved marked threads must suppress a repeat');

  for (const thread of threads) thread.isResolved = true;
  const third = await check(target, args);
  assert.equal(third.status, 1, third.stderr);
  assert.equal(third.stderr, '');
  assert.equal(posts(requests).length, 1, 'resolved marked threads must suppress a repeat');
  assert.equal(requests.filter(request => request.url === '/graphql').length, 3);
});

test('repeated group fallback comments do not post duplicate summaries', async context => {
  const target = repository('repeated-fallback', { grouped: unlocatedGroup });
  const requests = await github(context, target);
  const args = ['--diff', '--base', target.base, '--auto-comment', '--json'];

  const first = await check(target, args);
  assert.equal(first.status, 1, first.stderr);
  assert.equal(JSON.parse(first.stdout).reports[0].status, 'violation');
  const firstPosts = posts(requests);
  assert.equal(firstPosts.length, 1);
  assert.equal(firstPosts[0]!.url, '/repos/owner/project/issues/42/comments');
  assert.equal(firstPosts[0]!.authorization, `Bearer ${TOKEN}`);
  assert.ok(requests.every(request => request.authorization === `Bearer ${TOKEN}`), 'comment lookup and publication must use the fixture token');
  const firstBody = (JSON.parse(firstPosts[0]!.body) as { body: string }).body;
  assert.ok(firstBody.includes('unlocated group rejection'));
  assert.match(firstBody, SUMMARY_MARKER);

  const second = await check(target, args);
  assert.equal(second.status, 1, second.stderr);
  assert.equal(JSON.parse(second.stdout).reports[0].status, 'violation');
  assert.equal(posts(requests).length, 1, 'the persisted summary marker must suppress a repeat POST');
  assert.ok(requests.some(request => request.method === 'GET' && request.url.startsWith('/repos/owner/project/issues/42/comments?')));
});

const CUSTOM = '**Policy** — follow [the guide](https://example.invalid/guide) and keep `snake_case`.\n\n- mention @scope';
for (const kind of ['sync', 'async'] as const) {
  test(`subject-based comments (${kind})`, async context => {
    const callback = `${kind === 'async' ? 'async ' : ''}function (subject, result) {
      if (result.status !== 'violation') throw new Error('comment called for a passing result');
      ${kind === 'async' ? 'await Promise.resolve();' : ''}
      const token = ${JSON.stringify(TOKEN)};
      const apiKey = ${JSON.stringify(API_KEY)};
      return this.guidance + ' ' + subject.filepath + ': ' + subject.data.private + '. ' + result.message + ' '
        + token.slice(0, 5) + ${JSON.stringify('\u001b[31m')} + token.slice(5) + ${JSON.stringify('\u001b[0m')} + ' '
        + apiKey.slice(0, 5) + ${JSON.stringify('\u001b[31m')} + apiKey.slice(5) + ${JSON.stringify('\u001b[0m')};
    }`;
    const target = repository(`subject-comment-${kind}`, {
      custom: scoped(
        `subject => subject.source.includes('BAD') ? violation('Needs trusted data') : pass()`,
        `guidance = '**Policy**'; comment = ${callback};`,
        'field-specific guidance',
      ),
    });
    const requests = await github(context, target);
    const result = await check(target, ['--diff', '--base', target.base, '--auto-comment', '--json', '--output-all']);
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stderr, '');
    assert.equal(posts(requests).length, 1);
    const payload = review(requests);
    assert.deepEqual(payload.comments.map(({ path, body, start_line, line, side, start_side }) => ({
      path, body, start_line, line, side, start_side,
    })).sort((left, right) => left.path.localeCompare(right.path)), [
      {
        path: 'src/one.txt',
        body: '**Policy** src/one.txt: field-specific guidance. Needs trusted data [REDACTED] [REDACTED]',
        start_line: 2, line: 3, side: 'RIGHT', start_side: 'RIGHT',
      },
      {
        path: 'src/two.txt',
        body: '**Policy** src/two.txt: field-specific guidance. Needs trusted data [REDACTED] [REDACTED]',
        start_line: 2, line: 3, side: 'RIGHT', start_side: 'RIGHT',
      },
    ]);
    const report = JSON.parse(result.stdout).reports[0];
    const failures = report.evaluations.filter(({ result: finding }: { result: { status: string } }) => finding.status === 'violation');
    assert.deepEqual(failures.map(({ result: finding }: { result: { message: string } }) => finding.message), [
      'Needs trusted data', 'Needs trusted data',
    ]);
    assert.ok(failures.every(({ result: finding }: { result: Record<string, unknown> }) => !Object.hasOwn(finding, 'comment')));
    assert.equal(Object.hasOwn(report, 'comment'), false);
  });
}

test('per-rule comments replace review bodies verbatim and preserve locations', async context => {
  const target = repository('custom-review', {
    custom: scoped(`subject => subject.source.includes('BAD') ? violation(${JSON.stringify(MESSAGE)}) : pass()`, `comment = ${JSON.stringify(CUSTOM)};`),
  });
  const requests = await github(context, target);
  const result = await check(target, ['--diff', '--base', target.base, '--auto-comment', '--json', '--output-all']);
  assert.equal(result.status, 1, result.stderr);
  assert.equal(result.stderr, '');
  assert.equal(posts(requests).length, 1);
  const payload = review(requests);
  assert.deepEqual(payload.comments.map(comment => comment.body), [CUSTOM, CUSTOM]);
  assert.deepEqual(payload.comments.map(({ path, line, side, start_line, start_side }) => ({ path, line, side, start_line, start_side })).sort((a, b) => a.path.localeCompare(b.path)), [
    { path: 'src/one.txt', line: 3, side: 'RIGHT', start_line: 2, start_side: 'RIGHT' },
    { path: 'src/two.txt', line: 3, side: 'RIGHT', start_line: 2, start_side: 'RIGHT' },
  ]);
  const report = JSON.parse(result.stdout).reports[0];
  assert.equal(report.evaluations.find((evaluation: { result: { status: string } }) => evaluation.result.status === 'violation').result.message, MESSAGE);
});

test('rules without a comment keep the generated body alongside commented rules', async context => {
  const target = repository('custom-default', {
    custom: scoped(`subject => subject.source.includes('BAD') ? violation(${JSON.stringify(MESSAGE)}) : pass()`, `comment = ${JSON.stringify(CUSTOM)};`),
    generated: implicit,
  });
  const requests = await github(context, target);
  const result = await check(target, ['--diff', '--base', target.base, '--auto-comment']);
  assert.equal(result.status, 1, result.stderr);
  assert.equal(posts(requests).length, 1);
  const bodies = review(requests).comments.map(comment => comment.body);
  assert.equal(bodies.filter(body => body === CUSTOM).length, 2);
  const generated = bodies.filter(body => body !== CUSTOM);
  assert.equal(generated.length, 2);
  for (const body of generated) {
    assert.ok(body.startsWith('- **generated** — scope src/'));
    assert.ok(body.includes('Reject \\*\\*bold\\*\\* &lt;script&gt;'));
    assert.ok(body.includes('\\[REDACTED\\] \\[REDACTED\\]'));
  }
});

const FOLDER_DETAILS = '<details>\n<summary>Scope: group folder src (3 scopes)</summary>\n\n'
  + '- src/good\\.txt:2\\-3 ($)\n- src/one\\.txt:2\\-3 ($)\n- src/two\\.txt:2\\-3 ($)\n\n</details>';

test('a commented group rule appends member scope details to the fallback finding', async context => {
  const target = repository('custom-fallback', {
    grouped: scoped(`() => violation('group rejection')`, `group = 'folder'; comment = ${JSON.stringify(CUSTOM)};`),
  });
  const requests = await github(context, target);
  const result = await check(target, ['--diff', '--base', target.base, '--auto-comment']);
  assert.equal(result.status, 1, result.stderr);
  assert.equal(posts(requests).length, 1);
  assert.equal(fallback(requests),
    `## CodeRuler violations\n\n- **grouped** — group folder src \\(3 scopes\\)\n\n${CUSTOM}\n\n${FOLDER_DETAILS}\n`);
});

test('an async group callback appends member scope details to the fallback finding', async context => {
  const target = repository('custom-async-fallback', {
    grouped: scoped(`() => violation('group rejection')`, `group = 'folder'; comment = async function (subject, result) {
      if (result.status !== 'violation' || subject.kind !== 'group') throw new Error('comment called for a non-group violation');
      await Promise.resolve();
      return '**' + this.group + ' ' + subject.group.path + '**: ' + result.message;
    };`),
  });
  const requests = await github(context, target);
  const result = await check(target, ['--diff', '--base', target.base, '--auto-comment']);
  assert.equal(result.status, 1, result.stderr);
  assert.equal(result.stderr, '');
  assert.equal(posts(requests).length, 1);
  assert.equal(fallback(requests),
    '## CodeRuler violations\n\n- **grouped** — group folder src \\(3 scopes\\)\n\n'
    + `**folder src**: group rejection\n\n${FOLDER_DETAILS}\n`);
});

test('ignoreDiff rules post inline comments for changed files and global fallbacks for unchanged ones', async context => {
  const target = repository('ignore-diff-fallback', {
    policy: scoped(
      `subject => ['src/one.txt', 'src/two.txt'].includes(subject.filepath) ? violation('unchanged file rejection') : pass()`,
      `ignoreDiff = true; comment = ${JSON.stringify(CUSTOM)};`,
    ),
  }, false);
  writeFile(join(target.cwd, 'src/one.txt'), 'HEADER\nBAD SOURCE-SECRET\nBAD SOURCE-SECRET\nFOOTER\n');
  git(target, 'add', '--all');
  git(target, 'commit', '-m', 'PR changes');
  const fixture = { ...target, head: git(target, 'rev-parse', 'HEAD') };
  const requests = await github(context, fixture);
  const result = await check(fixture, ['--diff', '--base', fixture.base, '--auto-comment']);
  assert.equal(result.status, 1, result.stderr);
  assert.equal(result.stderr, '');
  assert.deepEqual(posts(requests).map(request => request.url), [
    '/repos/owner/project/pulls/42/reviews',
    '/repos/owner/project/issues/42/comments',
  ]);
  assert.deepEqual(review(requests).comments.map(({ path, body, line, start_line }) => ({ path, body, line, start_line })), [
    { path: 'src/one.txt', body: CUSTOM, line: 3, start_line: 2 },
  ]);
  const body = fallback(requests);
  assert.equal(body, `## CodeRuler violations\n\n- **policy** — src/two\\.txt:2\\-3\n\n${CUSTOM}\n`);
  assert.equal(body.includes('<details>'), false);
});

test('customDiff rules post global fallback comments when triggered on an unchanged route file', async context => {
  const target = repository('custom-diff-fallback', {
    policy: `import { Rule, isDiffMode, violation } from '@alex-dbs/coderuler';
import type { ProjectContext, ScopeSubject } from '@alex-dbs/coderuler';
export default class Policy extends Rule {
  files = ['src/two.txt'];
  customDiff = true;
  comment = ${JSON.stringify(CUSTOM)};
  scope = ({ source }) => [{ id: 'route', source, lines: { start: 2, end: 3 } }];
  filter(_subject: ScopeSubject, context: ProjectContext): boolean {
    return !isDiffMode(context) || context.changedFiles?.has('src/one.txt') === true;
  }
  check = () => violation('unchanged route triggered by handler diff');
}`,
  }, false);
  writeFile(join(target.cwd, 'src/one.txt'), 'HEADER\nBAD SOURCE-SECRET\nBAD SOURCE-SECRET\nFOOTER\n');
  git(target, 'add', '--all');
  git(target, 'commit', '-m', 'PR changes');
  const fixture = { ...target, head: git(target, 'rev-parse', 'HEAD') };
  const requests = await github(context, fixture);
  const result = await check(fixture, ['--diff', '--base', fixture.base, '--auto-comment']);
  assert.equal(result.status, 1, result.stderr);
  assert.equal(result.stderr, '');
  assert.deepEqual(posts(requests).map(request => request.url), ['/repos/owner/project/issues/42/comments']);
  const body = fallback(requests);
  assert.equal(body, `## CodeRuler violations\n\n- **policy** — src/two\\.txt:2\\-3\n\n${CUSTOM}\n`);
});

test('a line-less custom scope falls back to a global comment with redacted source details', async context => {
  const token = 'supersecretgithubtoken';
  const lineLess = scoped(
    `() => violation('line-less rejection')`,
    `comment = ${JSON.stringify(CUSTOM)};`,
  ).replace(', lines: { start: 2, end: 3 }', '');
  const target = repository('line-less-fallback', { scoped: lineLess }, false);
  writeFile(join(target.cwd, 'src/one.txt'), `HEADER\nGOOD ${token} SOURCE-SECRET\nGOOD\nFOOTER\n`);
  git(target, 'add', '--all');
  git(target, 'commit', '-m', 'PR changes');
  const fixture = { ...target, head: git(target, 'rev-parse', 'HEAD') };
  const requests = await github(context, fixture);
  const result = await check(fixture, ['--diff', '--base', fixture.base, '--auto-comment'], { GITHUB_TOKEN: token });
  assert.equal(result.status, 1, result.stderr);
  assert.equal(result.stderr, '');
  assert.deepEqual(posts(requests).map(request => request.url), ['/repos/owner/project/issues/42/comments']);
  const fence = ['```', 'HEADER', 'GOOD [REDACTED] SOURCE-SECRET', 'GOOD', 'FOOTER', '```'].join('\n');
  assert.equal(fallback(requests),
    '## CodeRuler violations\n\n- **scoped** — scope src/one\\.txt ($)\n\n'
    + `${CUSTOM}\n\n<details>\n<summary>Scope: src/one.txt ($)</summary>\n\n${fence}\n\n</details>\n`);
  for (const request of posts(requests)) assert.equal(request.body.includes(token), false);
});

for (const kind of ['sync-throw', 'async-rejection'] as const) {
  test(`${kind} comment failure stops publishing after an earlier result`, async context => {
    const diagnostic = kind === 'sync-throw' ? TOKEN : API_KEY;
    const failure = kind === 'sync-throw'
      ? `throw new Error(${JSON.stringify(diagnostic)});`
      : `return Promise.reject(new Error(${JSON.stringify(diagnostic)}));`;
    const callback = `${kind === 'async-rejection' ? 'async ' : ''}function (subject, result) {
      if (result.status !== 'violation') throw new Error('comment called for a passing result');
      if (subject.filepath === 'src/two.txt') {
        if (!this.commentResolved) throw new Error('src/one.txt comment did not resolve first');
        ${failure}
      }
      this.commentResolved = true;
      return 'resolved before the failure';
    }`;
    const target = repository(`comment-${kind}`, {
      custom: scoped(`subject => subject.source.includes('BAD') ? violation('Needs trusted data') : pass()`, `comment = ${callback};`),
    });
    const requests = await github(context, target);
    const result = await check(target, ['--diff', '--base', target.base, '--auto-comment', '--json', '--output-all']);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /\[REDACTED\]/);
    assert.equal(result.stderr.includes(TOKEN), false);
    assert.equal(result.stderr.includes(API_KEY), false);
    assert.ok(JSON.parse(result.stdout).reports[0].evaluations.some(({ result: finding }: { result: { message?: string } }) => finding.message === 'Needs trusted data'));
    assert.deepEqual(posts(requests), []);
  });
}

for (const [kind, invalid] of [
  ['number', '42'],
  ['undefined', 'undefined'],
  ['empty', "''"],
  ['whitespace', "' \\t\\n '"],
] as const) {
  test(`async comment rejects ${kind} results after an earlier result`, async context => {
    const callback = `async function (subject, result) {
      if (result.status !== 'violation') throw new Error('comment called for a passing result');
      if (subject.filepath === 'src/two.txt') {
        if (!this.commentResolved) throw new Error('src/one.txt comment did not resolve first');
        return ${invalid};
      }
      this.commentResolved = true;
      return 'resolved before the invalid result';
    }`;
    const target = repository(`comment-invalid-${kind}`, {
      custom: scoped(`subject => subject.source.includes('BAD') ? violation('Needs trusted data') : pass()`, `comment = ${callback};`),
    });
    const requests = await github(context, target);
    const result = await check(target, ['--diff', '--base', target.base, '--auto-comment', '--json', '--output-all']);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /Rule "custom" comment result must be a non-blank string/);
    assert.ok(JSON.parse(result.stdout).reports[0].evaluations.some(({ result: finding }: { result: { message?: string } }) => finding.message === 'Needs trusted data'));
    assert.deepEqual(posts(requests), []);
  });
}

test('a throwing callback is not invoked without --auto-comment', async context => {
  const target = repository('comment-without-publish', {
    custom: scoped(
      `subject => subject.source.includes('BAD') ? violation('Needs trusted data') : pass()`,
      `comment = function () { throw new Error(${JSON.stringify(`must not run ${TOKEN}`)}); };`,
    ),
  });
  const requests = await github(context, target);
  const result = await check(target, ['--diff', '--base', target.base, '--json', '--output-all']);
  assert.equal(result.status, 1, result.stderr);
  assert.equal(result.stderr, '');
  const reports = JSON.parse(result.stdout).reports;
  assert.deepEqual(reports.map((report: { name: string; status: string }) => ({ name: report.name, status: report.status })), [
    { name: 'custom', status: 'violation' },
  ]);
  const findings: { status?: string; message?: string; comment?: unknown }[] = reports[0].evaluations.map(
    ({ result: finding }: { result: { status?: string; message?: string; comment?: unknown } }) => finding,
  );
  assert.deepEqual(findings.filter(finding => finding.status === 'violation').map(finding => finding.message), [
    'Needs trusted data', 'Needs trusted data',
  ]);
  assert.ok(findings.every(finding => !Object.hasOwn(finding, 'comment')));
  assert.deepEqual(posts(requests), []);
});

test('commented findings strip terminal controls before redaction and keep Markdown unescaped', async context => {
  const token = 'supersecretgithubtoken';
  const apiKey = 'supersecrettypesafekey';
  const comment = `**Bold** <script> @someone super\u001b[31msecretgithubtoken super\u001b[0msecrettypesafekey [docs](https://example.invalid)`;
  const expected = '**Bold** <script> @someone [REDACTED] [REDACTED] [docs](https://example.invalid)';
  const target = repository('custom-secrets', {
    scoped: scoped(`subject => subject.source.includes('BAD') ? violation('generated body') : pass()`, `comment = ${JSON.stringify(comment)};`),
  });
  const requests = await github(context, target);
  const result = await check(target, ['--diff', '--base', target.base, '--auto-comment'], {
    GITHUB_TOKEN: token,
    TYPESAFE_API_KEY: apiKey,
  });
  assert.equal(result.status, 1, result.stderr);
  assert.equal(posts(requests).length, 1);
  const bodies = review(requests).comments.map(comment => comment.body);
  assert.deepEqual(new Set(bodies), new Set([expected]));
  for (const request of posts(requests)) {
    assert.equal(request.body.includes(token), false);
    assert.equal(request.body.includes(apiKey), false);
  }
});

for (const kind of ['review', 'fallback']) {
  test(`${kind} comments redact credentials reconstructed by ANSI stripping while preserving raw JSON`, async context => {
    const token = 'supersecretgithubtoken';
    const apiKey = 'supersecrettypesafekey';
    const message = `Reject **bold** <script> @someone super\u001b[31msecretgithubtoken super\u001b[0msecrettypesafekey \u0007`;
    const source = scoped(`subject => subject.source.includes('BAD') ? violation(${JSON.stringify(message)}) : pass()`);
    const target = repository(`ansi-secrets-${kind}`, {
      scoped: kind === 'review' ? source : source.replace(', lines: { start: 2, end: 3 }', ''),
    });
    const requests = await github(context, target);
    const result = await check(target, ['--diff', '--base', target.base, '--auto-comment', '--json'], {
      GITHUB_TOKEN: token,
      TYPESAFE_API_KEY: apiKey,
    });
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stderr, '');
    assert.equal(posts(requests).length, 1);
    for (const request of posts(requests)) {
      assert.equal(request.body.includes(token), false);
      assert.equal(request.body.includes(apiKey), false);
    }
    const bodies = kind === 'review'
      ? review(requests).comments.map(comment => comment.body)
      : [fallback(requests)];
    assert.ok(bodies.length > 0);
    for (const body of bodies) {
      assert.ok(body.includes('Reject \\*\\*bold\\*\\* &lt;script&gt; &#64;someone \\[REDACTED\\] \\[REDACTED\\]'));
      assert.ok(body.includes('\\\\u0007'));
      assert.doesNotMatch(body, /\u001b|\u0007|<script>|@someone/);
    }
    const report = JSON.parse(result.stdout).reports[0];
    assert.equal(report.evaluations.find((evaluation: { result: { status: string } }) => evaluation.result.status === 'violation').result.message, message);
  });
}

for (const grouping of ['folder', 'project']) {
  test(`${grouping} custom attribution posts only the explicitly blamed member`, async context => {
    const target = repository(grouping, {
      attributed: scoped(`subject => violation('${grouping} subset rejection', subject.members.filter(member => member.filepath === 'src/two.txt').map(member => ({ filepath: member.filepath, scopeId: member.id })))`, `group = '${grouping}';`),
    });
    const requests = await github(context, target);
    const result = await check(target, ['--diff', '--base', target.base, '--auto-comment', '--json']);
    assert.equal(result.status, 1, result.stderr);
    const payload = review(requests);
    assert.equal(posts(requests).length, 1);
    assert.deepEqual(payload.comments.map(comment => [comment.path, comment.start_line, comment.line]), [['src/two.txt', 2, 3]]);
    assert.ok(payload.comments[0]!.body.includes(`${grouping} subset rejection`));
    assert.ok(payload.comments[0]!.body.includes(grouping));
    assert.deepEqual(JSON.parse(result.stdout).reports[0].evaluations[0].result.locations, [{ filepath: 'src/two.txt', scopeId: '$', lines: { start: 2, end: 3 } }]);
  });
}

test('explicit line ranges narrow comments instead of using the whole subject', async context => {
  const target = repository('explicit-lines', {
    lines: scoped(`subject => subject.source.includes('BAD') ? violation('specific line', [{ filepath: subject.filepath, scopeId: subject.id, lines: { start: 3, end: 3 } }]) : pass()`),
  });
  const requests = await github(context, target);
  const result = await check(target, ['--diff', '--base', target.base, '--auto-comment']);
  assert.equal(result.status, 1, result.stderr);
  assert.equal(posts(requests).length, 1);
  for (const comment of review(requests).comments) {
    assert.equal(comment.line, 3);
    assert.equal(comment.side, 'RIGHT');
    assert.equal('start_line' in comment, false);
    assert.equal('start_side' in comment, false);
  }
});

test('grouped regex attributes only failing members without blaming passing files', async context => {
  const target = repository('regex-subset', {
    regex: scoped(`regex({ pattern: /GOOD/, input: member => member.source, violationMessage: 'regex rejection' })`, `group = 'project';`),
  });
  const requests = await github(context, target);
  const result = await check(target, ['--diff', '--base', target.base, '--auto-comment']);
  assert.equal(result.status, 1, result.stderr);
  assert.deepEqual(review(requests).comments.map(comment => comment.path).sort(), ['src/one.txt', 'src/two.txt']);
  assert.equal(posts(requests).length, 1);
});

test('mixed runs post anchored findings in a review and only unlocated findings in fallback', async context => {
  const target = repository('mixed', { scoped: implicit, grouped: unlocatedGroup });
  const requests = await github(context, target);
  const result = await check(target, ['--diff', '--base', target.base, '--auto-comment', '--json']);
  assert.equal(result.status, 1, result.stderr);
  assert.equal(posts(requests).length, 2);
  assert.equal(review(requests).comments.length, 2);
  const body = fallback(requests);
  assert.ok(body.includes('unlocated group rejection'));
  assert.ok(body.includes('folder'));
  assert.equal(body.includes('Reject'), false, 'anchored findings must not be duplicated in fallback');
  assert.equal(body.includes('SOURCE-SECRET'), false);
});

test('a group without attribution posts one fallback finding, not arbitrary member comments', async context => {
  const target = repository('unlocated-group', { grouped: unlocatedGroup });
  const requests = await github(context, target);
  const result = await check(target, ['--diff', '--base', target.base, '--auto-comment']);
  assert.equal(result.status, 1, result.stderr);
  assert.equal(posts(requests).length, 1);
  assert.equal(fallback(requests).split('unlocated group rejection').length - 1, 1);
});

for (const mode of ['no-lines', 'opt-out']) {
  test(`${mode} scopes fall back instead of inventing inline locations`, async context => {
    const source = mode === 'no-lines'
      ? implicit.replace(', lines: { start: 2, end: 3 }', '')
      : implicit.replace(`violation(${JSON.stringify(MESSAGE)})`, `violation(${JSON.stringify(MESSAGE)}, [])`);
    const target = repository(mode, { scoped: source });
    const requests = await github(context, target);
    const result = await check(target, ['--diff', '--base', target.base, '--auto-comment']);
    assert.equal(result.status, 1, result.stderr);
    assert.equal(posts(requests).length, 1);
    const body = fallback(requests);
    assert.equal(body.split('Reject').length - 1, 2);
    assert.equal(body.includes(TOKEN), false);
    assert.equal(body.includes(API_KEY), false);
  });
}

test('passing, empty-diff, default HEAD, and non-opted-in runs never contact GitHub or require a token', async context => {
  const target = repository('no-post');
  const requests = await github(context, target);
  assert.equal((await check(target, ['--diff', '--auto-comment'], { GITHUB_TOKEN: undefined })).status, 0, 'default base stays HEAD, not a guessed PR base');
  assert.equal((await check(target, ['--diff-only', '--base', target.head, '--auto-comment'], { GITHUB_TOKEN: undefined })).status, 0);
  const clean = repository('passing', { passing: scoped(`() => pass()`) });
  assert.equal((await check(clean, ['--diff', '--base', clean.base, '--auto-comment'], { GITHUB_TOKEN: undefined })).status, 0);
  assert.equal((await check(target, ['--diff', '--base', target.base], { GITHUB_TOKEN: undefined })).status, 1);
  assert.equal((await check(target, [], { GITHUB_TOKEN: undefined })).status, 1);
  assert.deepEqual(requests, []);
});

test('--auto-comment without a diff flag fails usage before running or contacting GitHub', async context => {
  const target = repository('invalid');
  const requests = await github(context, target);
  const result = await check(target, ['--auto-comment', '--json']);
  assert.equal(result.status, 2);
  assert.equal(result.stdout, '');
  assert.deepEqual(requests, []);
});

for (const kind of ['review', 'fallback']) {
  test(`${kind} API failure exits 2, preserves raw JSON, and redacts diagnostics without retrying`, async context => {
    const target = repository(`api-failure-${kind}`, kind === 'review' ? { scoped: implicit } : { grouped: unlocatedGroup });
    const requests = await github(context, target, 403);
    const args = ['--diff', '--base', target.base, '--json'];
    const baseline = await check(target, args);
    const result = await check(target, [...args, '--auto-comment']);
    assert.equal(baseline.status, 1, baseline.stderr);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /403/);
    const stable = (text: string) => JSON.parse(text).reports.map(({ durationMs: _duration, ...report }: Record<string, unknown>) => report);
    assert.deepEqual(stable(result.stdout), stable(baseline.stdout));
    assert.equal(posts(requests).length, 1, 'posting failures must not retry or fall back');
    assert.equal(posts(requests)[0]!.url, kind === 'review' ? '/repos/owner/project/pulls/42/reviews' : '/repos/owner/project/issues/42/comments');
    assert.equal(`${result.stderr}${posts(requests)[0]!.body}`.includes(TOKEN), false);
    assert.equal(`${result.stderr}${posts(requests)[0]!.body}`.includes(API_KEY), false);
    if (kind === 'review') assert.ok(result.stdout.includes(TOKEN));
  });
}

test('missing GITHUB_TOKEN fails only after a violating opted-in run', async context => {
  const target = repository('missing-token');
  const requests = await github(context, target);
  const result = await check(target, ['--diff-only', '--base', target.base, '--auto-comment', '--json'], { GITHUB_TOKEN: undefined });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /GITHUB_TOKEN/);
  assert.equal(JSON.parse(result.stdout).reports[0].status, 'violation');
  assert.deepEqual(requests, []);
});
