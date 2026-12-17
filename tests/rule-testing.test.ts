import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

import { createSandbox, runCli, startDecisionFixture, writeFile, type Sandbox } from './support.ts';

const sandbox = createSandbox('coderuler-testing-');
after(() => sandbox.cleanup());

const TEXT_RULE = `import { Rule, pass, test, violation } from '@alex-dbs/coderuler';
export default class Text extends Rule {
  files = ['inputs/*.txt'];
  check = subject => subject.source.includes('BAD') ? violation('bad input') : pass();
}
`;

function writeRule(target: Sandbox, name: string, cases: string): string {
  return writeFile(join(target.cwd, '.coderuler', `${name}.rule.ts`), `${TEXT_RULE}\nexport const tests = [${cases}];\n`);
}

test('external-only datasets load for each supported rule extension', async t => {
  for (const extension of ['ts', 'mts', 'js', 'mjs']) {
    await t.test(extension, async () => {
      const target = sandbox.isolated(`external-only-${extension}`);
      const directory = join(target.cwd, '.coderuler/nested');
      writeFile(join(directory, `text.rule.${extension}`), TEXT_RULE);
      writeFile(join(directory, `text.test.${extension}`), `import { test } from '@alex-dbs/coderuler';
export const tests = [
  test('external good ${extension}').withFiles({ 'inputs/good.txt': 'GOOD' }).passes(),
  test('external bad ${extension}').withFiles({ 'inputs/bad.txt': 'BAD' }).violates(),
];`);
      writeFile(join(directory, `unrelated.test.${extension}`), "throw new Error('unrelated test file was imported');\n");

      const result = await runCli(['test'], target);
      assert.equal(result.status, 0, result.stderr || result.stdout);
      assert.match(result.stdout, new RegExp(`PASS external good ${extension}`));
      assert.match(result.stdout, new RegExp(`PASS external bad ${extension}`));
      assert.equal(result.stdout.includes('unrelated test file'), false, result.stdout);
    });
  }
});

test('external cases follow inline cases and rule selection stays on rule modules', async () => {
  const target = sandbox.isolated('external-selection');
  const localPath = writeFile(join(target.cwd, '.coderuler/nested/local.rule.ts'), `${TEXT_RULE}
export const tests = [test('local inline').withFiles({ 'inputs/a.txt': 'GOOD' }).passes()];`);
  writeFile(join(target.cwd, '.coderuler/nested/local.test.ts'), `import { test } from '@alex-dbs/coderuler';
export const tests = [test('local external').withFiles({ 'inputs/a.txt': 'GOOD' }).passes()];`);
  writeFile(join(target.home, '.coderuler/home.rule.ts'), `${TEXT_RULE}
export const tests = [test('home inline').withFiles({ 'inputs/a.txt': 'GOOD' }).passes()];`);
  writeFile(join(target.home, '.coderuler/home.test.ts'), `import { test } from '@alex-dbs/coderuler';
export const tests = [test('home external').withFiles({ 'inputs/a.txt': 'GOOD' }).passes()];`);

  const discovered = await runCli(['test'], target);
  assert.equal(discovered.status, 0, discovered.stderr || discovered.stdout);
  for (const name of ['local inline', 'local external', 'home inline', 'home external']) {
    assert.equal(discovered.stdout.match(new RegExp(`PASS ${name}`, 'g'))?.length, 1, discovered.stdout);
  }
  assert.ok(discovered.stdout.indexOf('local inline') < discovered.stdout.indexOf('local external'), discovered.stdout);
  assert.ok(discovered.stdout.indexOf('home inline') < discovered.stdout.indexOf('home external'), discovered.stdout);
  assert.match(discovered.stdout, /^local$/m);
  assert.match(discovered.stdout, /^home$/m);

  for (const [selector, options] of [
    ['local', []],
    [localPath, ['--concurrency', '2']],
    ['.coderuler/nested', []],
  ] as const) {
    const selected = await runCli(['test', ...options, selector], target);
    assert.equal(selected.status, 0, selected.stderr || selected.stdout);
    assert.match(selected.stdout, /^local$/m);
    assert.doesNotMatch(selected.stdout, /^home$/m);
    for (const name of ['local inline', 'local external']) {
      assert.equal(selected.stdout.match(new RegExp(`PASS ${name}`, 'g'))?.length, 1, selected.stdout);
    }
    assert.ok(selected.stdout.indexOf('local inline') < selected.stdout.indexOf('local external'), selected.stdout);
  }
});

test('check and validate ignore test companions, and test imports only selected enabled companions', async () => {
  const target = sandbox.isolated('companion-selection');
  const throwingTest = (name: string): void => {
    writeFile(join(target.cwd, `.coderuler/${name}.test.ts`), "throw new Error('companion exploded');\n");
  };
  writeFile(join(target.cwd, '.coderuler/throwing.rule.ts'), TEXT_RULE);
  const throwingPath = join(target.cwd, '.coderuler/throwing.test.ts');
  throwingTest('throwing');
  writeFile(join(target.cwd, '.coderuler/unselected.rule.ts'), TEXT_RULE);
  throwingTest('unselected');
  writeFile(join(target.cwd, '.coderuler/disabled.rule.ts'), `import { Rule } from '@alex-dbs/coderuler';
export default class Disabled extends Rule {
  enabled = false;
  check = () => { throw new Error('disabled rule ran'); };
}`);
  throwingTest('disabled');
  writeRule(target, 'selected', `test('selected case').withFiles({ 'inputs/a.txt': 'GOOD' }).passes()`);
  writeFile(join(target.cwd, '.coderuler/selected.test.ts'), `import { test } from '@alex-dbs/coderuler';
export const tests = [test('selected external').withFiles({ 'inputs/a.txt': 'GOOD' }).passes()];`);

  for (const command of ['check', 'validate']) {
    const result = await runCli([command], target);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.equal(result.stderr.includes('companion exploded'), false, result.stderr);
  }
  const selected = await runCli(['test', 'selected'], target);
  assert.equal(selected.status, 0, selected.stderr || selected.stdout);
  assert.match(selected.stdout, /PASS selected case/);
  assert.match(selected.stdout, /PASS selected external/);
  assert.doesNotMatch(selected.stderr, /companion exploded/);

  const broken = await runCli(['test', 'throwing'], target);
  assert.equal(broken.status, 2, broken.stdout || broken.stderr);
  assert.ok(broken.stderr.includes(throwingPath), broken.stderr);
  assert.match(broken.stderr, /companion exploded/);
});

test('external test declarations report malformed data, import errors, and empty datasets', async () => {
  const cases = [
    {
      name: 'malformed',
      source: 'export const tests = {};',
      expected: /tests: expected an array of test cases/,
    },
    {
      name: 'unfinished',
      source: `import { test } from '@alex-dbs/coderuler';
export const tests = [test('unfinished case').withFiles({ 'inputs/a.txt': 'GOOD' })];`,
      expected: /tests\[0\].*name must be/,
    },
    {
      name: 'missing-import',
      source: `import './missing-helper.js';
export const tests = [];`,
      expected: /missing-helper/,
    },
  ];
  for (const scenario of cases) {
    const target = sandbox.isolated(`external-${scenario.name}`);
    const rulePath = writeFile(join(target.cwd, `.coderuler/${scenario.name}.rule.ts`), TEXT_RULE);
    const testPath = writeFile(join(target.cwd, `.coderuler/${scenario.name}.test.ts`), scenario.source);
    const result = await runCli(['test', rulePath], target);
    assert.equal(result.status, 2, result.stdout || result.stderr);
    assert.ok(result.stderr.includes(testPath), result.stderr);
    assert.match(result.stderr, scenario.expected);
  }

  const empty = sandbox.isolated('external-empty');
  const emptyPath = writeFile(join(empty.cwd, '.coderuler/empty.rule.ts'), TEXT_RULE);
  writeFile(join(empty.cwd, '.coderuler/empty.test.ts'), 'export const tests = [];\n');
  const noCases = await runCli(['test', emptyPath], empty);
  assert.equal(noCases.status, 2, noCases.stdout || noCases.stderr);
  assert.match(noCases.stderr, /No rule test cases found in the selected rules/);

  const inline = sandbox.isolated('external-empty-inline');
  const inlinePath = writeRule(inline, 'inline', `test('inline still runs').withFiles({ 'inputs/a.txt': 'GOOD' }).passes()`);
  writeFile(join(inline.cwd, '.coderuler/inline.test.ts'), 'export const tests = [];\n');
  const withInline = await runCli(['test', inlinePath], inline);
  assert.equal(withInline.status, 0, withInline.stderr || withInline.stdout);
  assert.match(withInline.stdout, /PASS inline still runs/);
});

test('external AI cases run after ordinary cases only with --ai', async t => {
  const target = sandbox.isolated('external-ai');
  const fixture = await startDecisionFixture();
  t.after(() => fixture.close());
  fixture.answer = (_request, index) => ({ probability: index === 0 ? 0.9 : 0.1 });
  const rulePath = writeFile(join(target.cwd, '.coderuler/mixed.rule.ts'), `import { Rule, pass, test } from '@alex-dbs/coderuler';
export default class Mixed extends Rule {
  files = ['inputs/*.txt'];
  check = (subject, context) => subject.source === 'LOCAL'
    ? pass()
    : context.ai({ rule: 'The input must be good.' });
}
export const tests = [test('inline ordinary').withFiles({ 'inputs/inline.txt': 'LOCAL' }).passes()];
export const aiTests = [test('inline AI pass').withFiles({ 'inputs/ai-good.txt': 'GOOD' }).passes()];`);
  writeFile(join(target.cwd, '.coderuler/mixed.test.ts'), `import { test } from '@alex-dbs/coderuler';
export const tests = [test('external ordinary').withFiles({ 'inputs/external.txt': 'LOCAL' }).passes()];
export const aiTests = [test('external AI violation').withFiles({ 'inputs/ai-bad.txt': 'BAD' }).violates()];`);

  const ordinary = await runCli(['test', rulePath], target, fixture.env);
  assert.equal(ordinary.status, 0, ordinary.stderr || ordinary.stdout);
  assert.match(ordinary.stdout, /PASS inline ordinary/);
  assert.match(ordinary.stdout, /PASS external ordinary/);
  assert.doesNotMatch(ordinary.stdout, /inline AI pass|external AI violation/);
  assert.equal(fixture.requests.length, 0);

  const selected = await runCli(['test', '--ai', '--concurrency', '1', rulePath], target, fixture.env);
  assert.equal(selected.status, 0, selected.stderr || selected.stdout);
  assert.equal(fixture.requests.length, 2);
  const names = ['inline ordinary', 'external ordinary', 'inline AI pass', 'external AI violation'];
  for (const name of names) {
    assert.equal(selected.stdout.match(new RegExp(`PASS ${name}`, 'g'))?.length, 1, selected.stdout);
  }
  const positions = names.map(name => selected.stdout.indexOf(`PASS ${name}`));
  assert.ok(positions.every((position, index) => index === 0 || positions[index - 1]! < position), selected.stdout);
});

test('external AI-only and malformed AI exports keep the --ai selection rules', async () => {
  const onlyAI = sandbox.isolated('external-ai-only');
  const onlyPath = writeFile(join(onlyAI.cwd, '.coderuler/live.rule.ts'), TEXT_RULE);
  writeFile(join(onlyAI.cwd, '.coderuler/live.test.ts'), `import { test } from '@alex-dbs/coderuler';
export const aiTests = [test('external live').withFiles({ 'inputs/a.txt': 'GOOD' }).passes()];`);
  const hint = await runCli(['test', onlyPath], onlyAI);
  assert.equal(hint.status, 2, hint.stdout || hint.stderr);
  assert.match(hint.stderr, /--ai/);
  assert.match(hint.stderr, /No ordinary rule test cases found/);

  const malformed = sandbox.isolated('external-invalid-ai');
  const malformedPath = writeRule(malformed, 'ordinary', `test('ordinary case').withFiles({ 'inputs/a.txt': 'GOOD' }).passes()`);
  const malformedTest = writeFile(join(malformed.cwd, '.coderuler/ordinary.test.ts'), 'export const aiTests = {};\n');
  const ordinary = await runCli(['test', malformedPath], malformed);
  assert.equal(ordinary.status, 0, ordinary.stderr || ordinary.stdout);
  assert.match(ordinary.stdout, /PASS ordinary case/);
  const selected = await runCli(['test', '--ai', malformedPath], malformed);
  assert.equal(selected.status, 2, selected.stdout || selected.stderr);
  assert.ok(selected.stderr.includes(malformedTest), selected.stderr);
  assert.match(selected.stderr, /aiTests: expected an array of test cases/);
});


test('test runs fluent cases through selection, filtering and grouping with isolated state and files', async () => {
  const target = sandbox.isolated('pipeline');
  writeFile(join(target.cwd, '.coderuler/budget.rule.ts'), `import { Rule, scopes, pass, test, violation } from '@alex-dbs/coderuler';
export default class Budget extends Rule {
  files = ['budgets/*.yml'];
  scope = scopes.yaml({ path: '$.budget' });
  group = 'folder';
  runs = 0;
  filter = subject => typeof subject.data === 'number';
  check = subject => {
    if (++this.runs !== 1) throw new Error('rule state leaked between cases');
    const total = subject.members.reduce((sum, member) => sum + member.data, 0);
    return total > 10 ? violation('budget exceeded') : pass();
  };
}
export const tests = [
  test('combined budget exceeds limit').withFiles({
    'budgets/one.yml': { budget: 6 },
    'budgets/two.yml': { budget: 6 },
  }).violates(),
  test('previous files do not leak').withFiles({ 'budgets/one.yml': { budget: 6 } }).passes(),
  test('literal YAML source').withFiles({ 'budgets/one.yml': 'budget: 12' }).violates(),
  test('zero is still applicable').withFiles({ 'budgets/one.yml': { budget: 0 } }).passes(),
  test('null is filtered out').withFiles({ 'budgets/one.yml': { budget: null } }).skips(),
  test('unmatched files are skipped').withFiles({ 'elsewhere/one.yml': { budget: 12 } }).skips(),
];
`);
  writeFile(join(target.cwd, 'budgets/working-tree.yml'), 'budget: 1000');
  writeFile(join(target.cwd, '.coderuler/no-tests.rule.ts'), TEXT_RULE);

  const result = await runCli(['test', '--concurrency', '1'], target);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  for (const name of [
    'combined budget exceeds limit', 'previous files do not leak', 'literal YAML source',
    'zero is still applicable', 'null is filtered out', 'unmatched files are skipped',
  ]) assert.ok(result.stdout.includes(name), result.stdout);
  assert.equal(readFileSync(join(target.cwd, 'budgets/working-tree.yml'), 'utf8'), 'budget: 1000');
  assert.equal(existsSync(join(target.cwd, 'budgets/one.yml')), false);
});

test('test reports mismatches, continues to later cases, and does not run during check or validate', async () => {
  const target = sandbox.isolated('mismatch');
  writeRule(target, 'text', `
    test('wrong pass assertion').withFiles({ 'inputs/one.txt': 'BAD' }).passes(),
    test('later matching assertion').withFiles({ 'inputs/one.txt': 'GOOD' }).passes(),
    test('wrong skip assertion').withFiles({ 'inputs/one.txt': 'GOOD' }).skips(),
  `);
  const result = await runCli(['test'], target);
  assert.equal(result.status, 1, result.stderr || result.stdout);
  for (const value of ['wrong pass assertion', 'later matching assertion', 'wrong skip assertion', 'pass', 'violation', 'skipped']) {
    assert.ok(result.stdout.includes(value), result.stdout);
  }
  for (const args of [['validate'], ['check']]) {
    const ordinary = await runCli(args, target);
    assert.equal(ordinary.status, 0, ordinary.stderr || ordinary.stdout);
    assert.equal(ordinary.stdout.includes('wrong pass assertion'), false);
  }
});

test('test skips cases declared by disabled rules', async () => {
  const target = sandbox.isolated('disabled');
  writeFile(join(target.cwd, '.coderuler/disabled.rule.ts'), `import { Rule, test } from '@alex-dbs/coderuler';
export default class Disabled extends Rule {
  enabled = false;
  check = () => { throw new Error('disabled rule test ran'); };
}
export const tests = [test('disabled case').withFiles({ 'inputs/one.txt': 'BAD' }).passes()];
`);
  writeRule(target, 'enabled', `test('enabled case').withFiles({ 'inputs/one.txt': 'GOOD' }).passes()`);

  const result = await runCli(['test'], target);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.ok(result.stdout.includes('enabled case'), result.stdout);
  assert.equal(result.stdout.includes('disabled case'), false, result.stdout);
});

test('test discovers local and home cases and explicit paths replace discovery', async () => {
  const target = sandbox.isolated('selection');
  const local = writeRule(target, 'local', `test('local case').withFiles({ 'inputs/a.txt': 'GOOD' }).passes()`);
  writeFile(join(target.home, '.coderuler/home.rule.ts'), `${TEXT_RULE}
export const tests = [test('home case').withFiles({ 'inputs/a.txt': 'GOOD' }).passes()];`);
  const discovered = await runCli(['test'], target);
  assert.equal(discovered.status, 0, discovered.stderr);
  assert.ok(discovered.stdout.includes('local case'), discovered.stdout);
  assert.ok(discovered.stdout.includes('home case'), discovered.stdout);

  writeRule(target, 'other', `test('excluded failure').withFiles({ 'inputs/a.txt': 'BAD' }).passes()`);
  for (const path of [local, '.coderuler/local.rule.ts', 'local']) {
    const explicit = await runCli(['test', path], target);
    assert.equal(explicit.status, 0, explicit.stderr || explicit.stdout);
    assert.ok(explicit.stdout.includes('local case'), explicit.stdout);
    assert.equal(explicit.stdout.includes('home case'), false);
    assert.equal(explicit.stdout.includes('excluded failure'), false);
  }
  const home = await runCli(['test', 'home'], target);
  assert.equal(home.status, 0, home.stderr || home.stdout);
  assert.ok(home.stdout.includes('home case'), home.stdout);
  assert.equal(home.stdout.includes('local case'), false);
  assert.equal(home.stdout.includes('excluded failure'), false);
  const directory = await runCli(['test', '.coderuler'], target);
  assert.equal(directory.status, 1, directory.stderr || directory.stdout);
  assert.ok(directory.stdout.includes('excluded failure'), directory.stdout);
  assert.equal(directory.stdout.includes('home case'), false);
});

test('test rejects unfinished declarations without affecting ordinary rule validation', async () => {
  const target = sandbox.isolated('incomplete');
  writeRule(target, 'incomplete', `test('unfinished case').withFiles({ 'inputs/a.txt': 'GOOD' })`);
  const result = await runCli(['test'], target);
  assert.equal(result.status, 2, result.stdout || result.stderr);
  assert.ok(result.stderr.includes('incomplete'), result.stderr);
  assert.equal((await runCli(['validate'], target)).status, 0);
});

test('test fails when selected rules contain no test cases', async () => {
  const target = sandbox.isolated('no-cases');
  writeRule(target, 'empty', '');
  writeFile(join(target.cwd, '.coderuler/absent.rule.ts'), TEXT_RULE);
  const result = await runCli(['test'], target);
  assert.equal(result.status, 2, result.stdout || result.stderr);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /no.*test/i);
});

test('test rejects escaping fixture paths before writing outside its project', async t => {
  for (const absolute of [false, true]) {
    await t.test(absolute ? 'absolute path' : 'parent traversal', async () => {
      const target = sandbox.isolated('escape');
      const filename = `coderuler-escape-${randomUUID()}.txt`;
      const outside = join(tmpdir(), filename);
      t.after(() => rm(outside, { force: true }));
      const path = absolute ? outside : `../${filename}`;
      writeRule(target, 'escape', `test('escaping fixture').withFiles({ ${JSON.stringify(path)}: 'BAD' }).passes()`);
      const result = await runCli(['test'], target);
      assert.equal(result.status, 2, result.stdout || result.stderr);
      assert.ok(result.stderr.includes('escaping fixture'), result.stderr);
      assert.equal(existsSync(outside), false);
    });
  }
});

test('test removes temporary projects when rule execution fails and identifies the case', { timeout: 15_000 }, async context => {
  const target = sandbox.isolated('runtime-error');
  const marker = join(target.root, 'temporary-root.txt');
  writeFile(join(target.cwd, '.coderuler/throwing.rule.ts'), `import { writeFileSync } from 'node:fs';
import { Rule, pass, test } from '@alex-dbs/coderuler';
export default class Throwing extends Rule {
  files = ['inputs/*.txt'];
  when({ project }) {
    writeFileSync(${JSON.stringify(marker)}, project.root);
    return true;
  }
  check = subject => {
    // A live worker handle must not prevent CLI exit after an operational error.
    setInterval(() => {}, 60_000);
    if (subject.source === 'GOOD') return pass();
    throw new Error('policy exploded');
  };
}
export const tests = [
  test('passes before operational error').withFiles({ 'inputs/a.txt': 'GOOD' }).passes(),
  test('exploding case').withFiles({ 'inputs/a.txt': 'BAD' }).passes(),
];`);
  const pending = runCli(['test', '--concurrency', '1'], target);
  context.signal.addEventListener('abort', () => pending.terminate(), { once: true });
  const result = await pending;
  assert.equal(result.status, 2, result.stdout || result.stderr);
  assert.match(result.stdout, /^├─ PASS passes before operational error /m);
  assert.ok(result.stderr.includes('exploding case'), result.stderr);
  assert.ok(result.stderr.includes('policy exploded'), result.stderr);
  assert.equal(existsSync(readFileSync(marker, 'utf8')), false);
});

test('test never contacts an AI provider, even when credentials and an endpoint are configured', async t => {
  const target = sandbox.isolated('offline');
  const fixture = await startDecisionFixture();
  t.after(() => fixture.close());
  writeFile(join(target.cwd, '.coderuler/offline.rule.ts'), `import { Rule, ai, test } from '@alex-dbs/coderuler';
export default class Offline extends Rule {
  files = ['inputs/*.txt'];
  check = ai({ rule: 'The input must be good.' });
}
export const tests = [test('offline case').withFiles({ 'inputs/a.txt': 'GOOD' }).passes()];`);
  const result = await runCli(['test'], target, fixture.env);
  assert.equal(result.status, 2, result.stdout || result.stderr);
  assert.ok(result.stderr.includes('offline case'), result.stderr);
  assert.equal(fixture.requests.length, 0);
});

test('test runs ordinary cases by default without executing opt-in AI cases', async t => {
  const target = sandbox.isolated('ai-opt-in');
  const fixture = await startDecisionFixture();
  t.after(() => fixture.close());
  writeFile(join(target.cwd, '.coderuler/mixed.rule.ts'), `import { Rule, pass, test } from '@alex-dbs/coderuler';
export default class Mixed extends Rule {
  files = ['inputs/*.txt'];
  check = (subject, context) => subject.source === 'LOCAL' ? pass() : context.ai({ rule: 'The input must be good.' });
}
export const tests = [test('ordinary case').withFiles({ 'inputs/a.txt': 'LOCAL' }).passes()];
export const aiTests = [test('opt-in provider case').withFiles({ 'inputs/a.txt': 'GOOD' }).passes()];`);

  const result = await runCli(['test'], target, fixture.env);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /PASS ordinary case/);
  assert.equal(result.stdout.includes('opt-in provider case'), false);
  assert.equal(fixture.requests.length, 0);
});

test('test explains how to enable an explicitly selected AI-only rule', async t => {
  const target = sandbox.isolated('ai-only');
  const fixture = await startDecisionFixture();
  t.after(() => fixture.close());
  const path = writeFile(join(target.cwd, '.coderuler/live.rule.ts'), `import { Rule, ai, test } from '@alex-dbs/coderuler';
export default class Live extends Rule {
  files = ['inputs/*.txt'];
  check = ai({ rule: 'The input must be good.' });
}
export const aiTests = [test('live case').withFiles({ 'inputs/a.txt': 'GOOD' }).passes()];`);

  const result = await runCli(['test', path], target, fixture.env);
  assert.equal(result.status, 2, result.stdout || result.stderr);
  assert.match(result.stderr, /--ai/);
  assert.equal(fixture.requests.length, 0);
});

test('test --ai compares HTTP decisions with expectations and preserves mixed case ordering', async t => {
  const target = sandbox.isolated('ai-decisions');
  const fixture = await startDecisionFixture();
  t.after(() => fixture.close());
  fixture.answer = (_request, index) => ({ probability: index === 0 ? 0.9 : 0.1 });
  const path = writeFile(join(target.cwd, '.coderuler/mixed.rule.ts'), `import { Rule, pass, test } from '@alex-dbs/coderuler';
export default class Mixed extends Rule {
  files = ['inputs/*.txt'];
  check = (subject, context) => subject.source === 'LOCAL' ? pass() : context.ai({ rule: 'The input must be good.' });
}
export const tests = [test('local assertion').withFiles({ 'inputs/local.txt': 'LOCAL' }).passes()];
export const aiTests = [
  test('provider pass assertion').withFiles({ 'inputs/good.txt': 'GOOD' }).passes(),
  test('provider violation assertion').withFiles({ 'inputs/bad.txt': 'BAD' }).violates(),
];`);

  const matching = await runCli(['test', '--ai', '--concurrency', '1', path], target, fixture.env);
  assert.equal(matching.status, 0, matching.stderr || matching.stdout);
  assert.equal(fixture.requests.length, 2);
  for (const request of fixture.requests) {
    assert.equal(request.method, 'POST');
    assert.equal(request.path, '/v1/systemone');
    assert.equal(request.authorization, `Bearer ${fixture.apiKey}`);
  }
  assert.match(matching.stdout, /├─ PASS local assertion /);
  assert.match(matching.stdout, /├─ PASS provider pass assertion /);
  assert.match(matching.stdout, /└─ PASS provider violation assertion /);
  assert.ok(matching.stdout.indexOf('local assertion') < matching.stdout.indexOf('provider pass assertion'), matching.stdout);
  assert.ok(matching.stdout.indexOf('provider pass assertion') < matching.stdout.indexOf('provider violation assertion'), matching.stdout);

  fixture.probability = 0.1;
  fixture.answer = () => ({});
  const mismatch = await runCli(['test', '--ai', '--concurrency', '1', path], target, fixture.env);
  assert.equal(mismatch.status, 1, mismatch.stderr || mismatch.stdout);
  assert.equal(fixture.requests.length, 4);
  assert.match(mismatch.stdout, /FAIL provider pass assertion /);
  assert.match(mismatch.stdout, /└─ PASS provider violation assertion /);
  assert.match(mismatch.stdout, /expected pass.*(?:got|actual).*violation/i);
});

test('test --ai --ai-scores runs mixed cases through the OpenAI decision backend', async t => {
  const target = sandbox.isolated('openai-ai-decisions');
  const fixture = await startDecisionFixture();
  t.after(() => fixture.close());
  fixture.answer = (_request, index) => ({
    body: JSON.stringify({
      model: 'gpt-6-luna',
      answers: [{
        type: 'predicate',
        name: 'follows_instructions',
        probability: index === 0 ? 0.9 : 0.1,
      }],
      usage: { input_tokens: 11, output_tokens: 0 },
    }),
  });
  const path = writeFile(join(target.cwd, '.coderuler/mixed.rule.ts'), `import { Rule, pass, test } from '@alex-dbs/coderuler';
export default class Mixed extends Rule {
  files = ['inputs/*.txt'];
  check = (subject, context) => subject.source === 'LOCAL' ? pass() : context.ai({ rule: 'The input must be good.' });
}
export const tests = [test('local assertion').withFiles({ 'inputs/local.txt': 'LOCAL' }).passes()];
export const aiTests = [
  test('provider pass assertion').withFiles({ 'inputs/good.txt': 'GOOD' }).passes(),
  test('provider violation assertion').withFiles({ 'inputs/bad.txt': 'BAD' }).violates(),
];`);
  const openAiEnv = {
    CR_BACKEND: 'openai',
    OPENAI_API_KEY: fixture.apiKey,
    OPENAI_BASE_URL: `${fixture.baseUrl}/v1`,
  };

  const ordinary = await runCli(['test', path], target, openAiEnv);
  assert.equal(ordinary.status, 0, ordinary.stderr || ordinary.stdout);
  assert.match(ordinary.stdout, /PASS local assertion/);
  assert.equal(fixture.requests.length, 0);

  const scored = await runCli(['test', '--ai', '--ai-scores', '--concurrency', '1', path], target, openAiEnv);
  assert.equal(scored.status, 0, scored.stderr || scored.stdout);
  assert.equal(scored.stderr, '');
  assert.equal(fixture.requests.length, 2);
  for (const request of fixture.requests) {
    assert.equal(request.method, 'POST');
    assert.equal(request.path, '/v1/decisions');
    assert.equal(request.authorization, `Bearer ${fixture.apiKey}`);
  }
  const resultLines = scored.stdout.split('\n').filter(Boolean);
  assert.ok(resultLines.indexOf(resultLines.find(line => line.includes('local assertion'))!) <
    resultLines.indexOf(resultLines.find(line => line.includes('provider pass assertion'))!), scored.stdout);
  const scoreLines = resultLines.filter(line =>
    line.includes('provider pass assertion') || line.includes('provider violation assertion'));
  assert.match(scoreLines[0]!, /provider pass assertion/);
  assert.match(scoreLines[1]!, /provider violation assertion/);
  assert.deepEqual(scoreLines.map(line => line.match(/\b0\.\d+\b/g) ?? []), [['0.9'], ['0.1']]);
  assert.match(scoreLines[0]!, /PASS/);
  assert.match(scoreLines[1]!, /PASS/);
});

test('test --ai --ai-scores runs mixed cases through the Gemini decision backend', async t => {
  const target = sandbox.isolated('gemini-ai-decisions');
  const fixture = await startDecisionFixture();
  t.after(() => fixture.close());
  fixture.answer = (_request, index) => ({
    body: JSON.stringify({
      answers: {
        follows_instructions: {
          type: 'noul',
          noul: index === 0 ? 0.9 : 0.1,
          confidence: index === 0 ? 0.9 : 0.1,
        },
      },
      usage: { total_input_tokens: 11, total_output_tokens: 0 },
    }),
  });
  const path = writeFile(join(target.cwd, '.coderuler/mixed.rule.ts'), `import { Rule, pass, test } from '@alex-dbs/coderuler';
export default class Mixed extends Rule {
  files = ['inputs/*.txt'];
  check = (subject, context) => subject.source === 'LOCAL' ? pass() : context.ai({ rule: 'The input must be good.' });
}
export const tests = [test('local assertion').withFiles({ 'inputs/local.txt': 'LOCAL' }).passes()];
export const aiTests = [
  test('provider pass assertion').withFiles({ 'inputs/good.txt': 'GOOD' }).passes(),
  test('provider violation assertion').withFiles({ 'inputs/bad.txt': 'BAD' }).violates(),
];`);
  const geminiEnv = {
    CR_BACKEND: 'gemini',
    GEMINI_API_KEY: fixture.apiKey,
    GEMINI_BASE_URL: `${fixture.baseUrl}/v1beta`,
  };

  const ordinary = await runCli(['test', path], target, geminiEnv);
  assert.equal(ordinary.status, 0, ordinary.stderr || ordinary.stdout);
  assert.match(ordinary.stdout, /PASS local assertion/);
  assert.equal(fixture.requests.length, 0);

  const scored = await runCli(['test', '--ai', '--ai-scores', '--concurrency', '1', path], target, geminiEnv);
  assert.equal(scored.status, 0, scored.stderr || scored.stdout);
  assert.equal(scored.stderr, '');
  assert.equal(fixture.requests.length, 2);
  for (const request of fixture.requests) {
    assert.equal(request.method, 'POST');
    assert.equal(request.path, '/v1beta/decisions');
    assert.equal(request.headers['x-goog-api-key'], fixture.apiKey);
  }
  const resultLines = scored.stdout.split('\n').filter(Boolean);
  assert.ok(resultLines.indexOf(resultLines.find(line => line.includes('local assertion'))!) <
    resultLines.indexOf(resultLines.find(line => line.includes('provider pass assertion'))!), scored.stdout);
  const scoreLines = resultLines.filter(line =>
    line.includes('provider pass assertion') || line.includes('provider violation assertion'));
  assert.match(scoreLines[0]!, /provider pass assertion/);
  assert.match(scoreLines[1]!, /provider violation assertion/);
  assert.deepEqual(scoreLines.map(line => line.match(/\b0\.\d+\b/g) ?? []), [['0.9'], ['0.1']]);
  assert.match(scoreLines[0]!, /PASS/);
  assert.match(scoreLines[1]!, /PASS/);
});

test('test --ai never authorizes ordinary cases after a live case used the same worker', async t => {
  const target = sandbox.isolated('ai-permission');
  const fixture = await startDecisionFixture();
  t.after(() => fixture.close());
  const rule = `import { Rule, ai, test } from '@alex-dbs/coderuler';
export default class Live extends Rule {
  files = ['inputs/*.txt'];
  check = ai({ rule: 'The input must be good.' });
}
`;
  writeFile(join(target.cwd, '.coderuler/a-live.rule.ts'), `${rule}
export const aiTests = [test('authorized live case').withFiles({ 'inputs/a.txt': 'GOOD' }).passes()];`);
  writeFile(join(target.cwd, '.coderuler/b-offline.rule.ts'), `${rule}
export const tests = [test('ordinary AI call').withFiles({ 'inputs/a.txt': 'GOOD' }).passes()];`);

  const result = await runCli(['test', '--ai', '--concurrency', '1'], target, fixture.env);
  assert.equal(result.status, 2, result.stdout || result.stderr);
  assert.match(result.stdout, /PASS authorized live case /);
  assert.ok(result.stderr.includes('ordinary AI call'), result.stderr);
  assert.equal(fixture.requests.length, 1);
});

test('test validates the aiTests export only when AI cases are selected', async () => {
  const target = sandbox.isolated('invalid-ai-tests');
  const path = writeFile(join(target.cwd, '.coderuler/invalid-ai.rule.ts'), `${TEXT_RULE}
export const tests = [test('ordinary valid case').withFiles({ 'inputs/a.txt': 'GOOD' }).passes()];
export const aiTests = {};
`);

  const ordinary = await runCli(['test', path], target);
  assert.equal(ordinary.status, 0, ordinary.stderr || ordinary.stdout);
  assert.match(ordinary.stdout, /PASS ordinary valid case/);
  const selected = await runCli(['test', '--ai', path], target);
  assert.equal(selected.status, 2, selected.stdout || selected.stderr);
  assert.match(selected.stderr, /aiTests.*array/i);
});
