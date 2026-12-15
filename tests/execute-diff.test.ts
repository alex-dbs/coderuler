import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, test } from 'node:test';

import { Rule, isDiffMode, pass, violation } from '../dist/index.js';
import type { CheckContext, Grouping, JsonValue, LineRange, ProjectContext, RunContext, RunEvent, ScopeMatch, ScopeSubject, SelectionContext, Subject } from '../dist/index.js';
import { createProject } from '../dist/adapter/filesystem/project.js';
import { executeRules } from '../dist/app/execute.js';
import { createSandbox, writeFile } from './support.ts';

const sandbox = createSandbox('coderuler-execute-diff-');
after(() => sandbox.cleanup());

class RecordingRule extends Rule {
  files = ['**/*.txt'];
  readonly checked: Subject[] = [];
  readonly filtered: string[] = [];
  readonly comparisonFiles: string[][] = [];

  filter(subject: ScopeSubject): boolean {
    this.filtered.push(subject.filepath);
    return subject.source !== 'excluded';
  }

  check = async (subject: Subject, context: CheckContext) => {
    this.checked.push(subject);
    this.comparisonFiles.push((await context.select({ files: this.files })).map(item => item.filepath));
    return pass();
  };
}

function fixture(files: Readonly<Record<string, string>>) {
  const { cwd } = sandbox.isolated('project');
  for (const [filepath, source] of Object.entries(files)) writeFile(join(cwd, filepath), source);
  return createProject(cwd);
}

async function runMany(
  rules: readonly Rule[],
  project: RunContext['project'],
  changedFiles?: readonly string[],
  isTarget: RunContext['isTarget'] = () => true,
  changedLines?: ReadonlyMap<string, readonly LineRange[]>,
) {
  const events: RunEvent[] = [];
  const reports = await executeRules(rules.map((rule, index) => ({
    name: `diff-${index}`,
    ruleFile: `.coderuler/diff-${index}.rule.ts`,
    rule: rule as unknown as Rule<unknown>,
  })), {
    project,
    isTarget,
    concurrency: 2,
    ...(changedFiles === undefined ? {} : { changedFiles: new Set(changedFiles) }),
    ...(changedLines === undefined ? {} : { changedLines }),
    resolveDecision: () => { throw new Error('Local checks must not resolve AI'); },
    emit: event => events.push(event),
  });
  return { reports, events };
}

async function run(
  rule: Rule,
  project: RunContext['project'],
  changedFiles?: readonly string[],
  isTarget: RunContext['isTarget'] = () => true,
  changedLines?: ReadonlyMap<string, readonly LineRange[]>,
) {
  const { reports, events } = await runMany([rule], project, changedFiles, isTarget, changedLines);
  return { report: reports[0]!, events };
}

function rangesFor(context: ProjectContext, filepath: string): readonly LineRange[] | undefined {
  return context.changedLines?.get(filepath);
}

function overlaps(line: number, ranges: readonly LineRange[] | undefined): boolean {
  return ranges === undefined || ranges.some(range => line >= range.start && line <= range.end);
}

function lineScopes(source: string, ranges: readonly LineRange[] | undefined): readonly ScopeMatch<JsonValue>[] {
  return source.split('\n').flatMap((line, index) => {
    const number = index + 1;
    return overlaps(number, ranges)
      ? [{ id: `line-${number}`, source: line, lines: { start: number, end: number } }]
      : [];
  });
}

class RangeAwareRule extends Rule {
  files = ['**/*.txt'];
  readonly selected: ScopeSubject[] = [];
  readonly filtered: string[] = [];
  readonly whenResults: boolean[] = [];
  nestedSources: string[] = [];
  filterWithoutSelectionNarrowing = false;

  when(context: ProjectContext): boolean {
    const ranges = rangesFor(context, 'src/a.txt');
    const changed = context.changedFiles;
    const applies = changed === undefined
      ? true
      : changed.has('src/a.txt') && (ranges === undefined || ranges.length > 0);

    this.whenResults.push(applies);
    return applies;
  }

  async select(context: SelectionContext): Promise<readonly ScopeSubject[]> {
    const candidates = await context.select<JsonValue>({ files: this.files, scope: (file, nestedContext) =>
      lineScopes(file.source, this.filterWithoutSelectionNarrowing
        ? undefined
        : rangesFor(nestedContext ?? context, file.filepath)) });

    return this.filterWithoutSelectionNarrowing
      ? candidates.filter(candidate => overlaps(candidate.lines?.start ?? 1, rangesFor(context, candidate.filepath)))
      : candidates;
  }

  filter(subject: ScopeSubject, context: ProjectContext): boolean {
    this.filtered.push(`${subject.filepath}:${subject.lines?.start}`);
    const ranges = rangesFor(context, subject.filepath);
    return ranges === undefined || overlaps(subject.lines?.start ?? 1, ranges);
  }

  check = async (subject: Subject, context: CheckContext) => {
    this.selected.push(...(subject.kind === 'group' ? subject.members : [subject]));
    const nested = await context.select<JsonValue>({ files: this.files, scope: (file, nestedContext) =>
      lineScopes(file.source, rangesFor(nestedContext ?? context, file.filepath)) });
    this.nestedSources = nested.map(candidate => candidate.source);
    const ranges = rangesFor(context, 'src/a.txt');
    const candidates = subject.kind === 'group' ? subject.members : [subject];
    const changedBad = candidates.find(candidate => candidate.source.startsWith('BAD')
      && (context.changedFiles === undefined || ranges === undefined || overlaps(candidate.lines?.start ?? 1, ranges)));
    if (changedBad !== undefined) {
      const lines = changedBad.lines;
      return violation('Changed bad line', [{ filepath: changedBad.filepath, ...(lines === undefined ? {} : { lines }) }]);
    }
    return pass();
  };
}

class RangeIgnoringRule extends Rule {
  files = ['**/*.txt'];
  readonly checked: ScopeSubject[] = [];

  scope = ({ source }: { filepath: string; source: string }) => lineScopes(source, undefined);

  check = async (subject: Subject) => {
    this.checked.push(...(subject.kind === 'group' ? subject.members : [subject]));
    return pass();
  };
}

for (const group of ['scope', 'file'] as const) {
  test(`diff ${group} selection narrows before parsing and retains comparison context`, async () => {
    const project = fixture({ 'data/changed.txt': 'whole current file', 'data/unchanged.txt': 'comparison' });
    const rule = new RecordingRule();
    rule.group = group;
    const parsed: string[] = [];
    rule.scope = ({ filepath, source }) => {
      parsed.push(filepath);
      return [{ id: 'first', source }, { id: 'second', source }];
    };

    const { report } = await run(rule, project, ['data/changed.txt']);

    assert.equal(report.status, 'pass');
    assert.deepEqual(rule.filtered, ['data/changed.txt', 'data/changed.txt']);
    assert.equal(rule.checked.length, group === 'scope' ? 2 : 1);
    assert.deepEqual(parsed, ['data/changed.txt']);
    assert.deepEqual(rule.comparisonFiles[0], ['data/changed.txt', 'data/unchanged.txt']);
    assert.ok(report.evaluations.every(({ subject }) => subject.kind === 'scope'
      ? subject.source === 'whole current file'
      : subject.members.every(member => member.source === 'whole current file')));
  });
  test(`diff ${group} filters unchanged custom selections without narrowing CLI targets`, async () => {
    const project = fixture({ 'changed.txt': 'changed', 'unchanged.txt': 'unchanged' });
    class CustomRule extends RecordingRule {
      async select(_context: SelectionContext): Promise<readonly ScopeSubject[]> {
        return ['changed.txt', 'unchanged.txt'].map(filepath => ({
          kind: 'scope', filepath, id: 'whole', source: filepath,
        }));
      }
    }
    const rule = new CustomRule();
    rule.group = group;

    const { report } = await run(rule, project, ['changed.txt']);

    assert.equal(report.status, 'pass');
    assert.deepEqual(rule.filtered, ['changed.txt']);
    assert.equal(rule.checked.length, 1);
  });
}

test('diff folders retain unchanged members and trigger for deleted unselected paths', async () => {
  const project = fixture({
    'services/api/a.txt': 'a',
    'services/api/b.txt': 'b',
    'services/worker/a.txt': 'worker',
  });
  const rule = new RecordingRule();
  rule.group = 'folder';

  const { report, events } = await run(rule, project, ['services/api/deleted.json']);

  assert.equal(report.status, 'pass');
  assert.deepEqual(rule.checked, [{
    kind: 'group',
    group: { type: 'folder', path: 'services/api' },
    members: [
      { kind: 'scope', filepath: 'services/api/a.txt', id: '$', source: 'a', lines: { start: 1, end: 1 } },
      { kind: 'scope', filepath: 'services/api/b.txt', id: '$', source: 'b', lines: { start: 1, end: 1 } },
    ],
  }]);
  assert.equal(events.filter(event => event.type === 'group').length, 1);
});

test('diff folder levels gate by ancestor folder rather than immediate selected members', async () => {
  const project = fixture({
    'services/api/config/a.txt': 'a',
    'services/api/config/b.txt': 'b',
    'services/worker/config/a.txt': 'worker',
  });
  const rule = new RecordingRule();
  rule.group = { by: 'folder', level: -1 };

  await run(rule, project, ['services/api/src/deleted.ts']);

  assert.equal(rule.checked.length, 1);
  const subject = rule.checked[0]!;
  assert.equal(subject.kind, 'group');
  if (subject.kind !== 'group') throw new Error('Expected folder group');
  assert.deepEqual(subject.group, { type: 'folder', path: 'services/api' });
  assert.deepEqual(subject.members.map(member => member.filepath), ['services/api/config/a.txt', 'services/api/config/b.txt']);
});

for (const group of ['folder', 'project', { by: 'folder', level: -1 }] satisfies Grouping[]) {
  test(`diff ${JSON.stringify(group)} ignores changed paths outside the positional target`, async () => {
    const project = fixture({ 'services/api/config/a.txt': 'a', 'services/worker/config/a.txt': 'worker' });
    const rule = new RecordingRule();
    rule.group = group;

    const { report, events } = await run(rule, project, ['services/worker/deleted.txt'], path => path.startsWith('services/api/'));

    assert.equal(report.status, 'skipped');
    assert.deepEqual(report.evaluations, []);
    assert.deepEqual(rule.checked, []);
    assert.equal(events.filter(event => event.type === 'group').length, 0);
  });
}

test('diff folder boundaries do not confuse sibling path prefixes', async () => {
  const project = fixture({ 'services/api/a.txt': 'a' });
  const rule = new RecordingRule();
  rule.group = 'folder';

  const { report } = await run(rule, project, ['services/api-v2/deleted.txt']);

  assert.equal(report.status, 'skipped');
  assert.deepEqual(rule.checked, []);
});

test('diff project checks retain all selected members and full project access', async () => {
  const project = fixture({ 'target/a.txt': 'a', 'target/b.txt': 'b', 'context/reference.json': '{"limit":2}' });
  class ProjectRule extends RecordingRule {
    check = async (subject: Subject, context: CheckContext) => {
      this.checked.push(subject);
      assert.deepEqual(await context.project.readJson('context/reference.json'), { limit: 2 });
      return pass();
    };
  }
  const rule = new ProjectRule();
  rule.group = 'project';

  const { report } = await run(rule, project, ['target/deleted.txt'], path => path.startsWith('target/'));

  assert.equal(report.status, 'pass');
  const subject = rule.checked[0]!;
  assert.equal(subject.kind, 'group');
  if (subject.kind !== 'group') throw new Error('Expected project group');
  assert.deepEqual(subject.members.map(member => member.filepath), ['target/a.txt', 'target/b.txt']);
});

test('diff empty changes and fully removed groups are skipped without synthetic groups', async () => {
  const project = fixture({ 'survivor/a.txt': 'a' });
  for (const changes of [[], ['removed/deleted.txt']]) {
    const rule = new RecordingRule();
    rule.group = 'folder';
    const { report } = await run(rule, project, changes);
    assert.equal(report.status, 'skipped');
    assert.deepEqual(rule.checked, []);
  }
});

test('diff grouping still trusts filters and does not create groups with rejected members', async () => {
  const project = fixture({ 'data/a.txt': 'excluded' });
  const rule = new RecordingRule();
  rule.group = 'project';

  const { report } = await run(rule, project, ['data/a.txt']);

  assert.equal(report.status, 'skipped');
  assert.deepEqual(rule.filtered, ['data/a.txt']);
  assert.deepEqual(rule.checked, []);
});

test('normal execution keeps unchanged subjects when no changed-file set is supplied', async () => {
  const project = fixture({ 'a.txt': 'a', 'b.txt': 'b' });
  const rule = new RecordingRule();

  const { report } = await run(rule, project);

  assert.equal(report.status, 'pass');
  assert.deepEqual(rule.filtered, ['a.txt', 'b.txt']);
  assert.equal(rule.checked.length, 2);
});

test('range-aware scope selection reports only the changed line while nested contexts retain its range', async () => {
  const project = fixture({ 'src/a.txt': 'BAD unchanged\nBAD changed\nclean' });
  const rule = new RangeAwareRule();
  const { report } = await run(rule, project, ['src/a.txt'], () => true, new Map([
    ['src/a.txt', [{ start: 2, end: 2 }]],
  ]));

  assert.equal(report.status, 'violation');
  assert.equal(report.evaluations.length, 1);
  assert.deepEqual(report.evaluations[0]?.result, {
    status: 'violation',
    message: 'Changed bad line',
    locations: [{ filepath: 'src/a.txt', lines: { start: 2, end: 2 } }],
  });
  assert.deepEqual(rule.whenResults, [true]);
  assert.deepEqual(rule.filtered, ['src/a.txt:2']);
  assert.deepEqual(rule.selected.map(subject => subject.source), ['BAD changed']);
  assert.deepEqual(rule.nestedSources, ['BAD changed']);
});

test('diff scope rules skip scopes outside changed lines', async () => {
  const project = fixture({ 'src/a.txt': 'BAD unchanged\nBAD changed\nclean' });
  const rule = new RangeIgnoringRule();

  const { report, events } = await run(rule, project, ['src/a.txt'], () => true, new Map([
    ['src/a.txt', [{ start: 2, end: 2 }]],
  ]));

  assert.equal(report.status, 'pass');
  assert.deepEqual(rule.checked.map(subject => subject.source), ['BAD changed']);
  assert.equal(report.evaluations.length, 1);
  assert.deepEqual(
    events.flatMap(event => event.type === 'scope' && !event.accepted ? [[event.subject.id, event.reason]] : []),
    [['line-1', 'unchanged lines'], ['line-3', 'unchanged lines']],
  );
});

test('diff groups run only when a member overlaps a changed line or a path inside has no added lines', async () => {
  const cases = [
    { changed: ['src/a.txt'], lines: [['src/a.txt', [{ start: 2, end: 2 }]]], file: 'skipped', folder: 'skipped' },
    { changed: ['src/a.txt'], lines: [['src/a.txt', [{ start: 1, end: 1 }]]],
      file: [['src/a.txt', ['BAD first']]], folder: [['src', ['BAD first', 'BAD second']]] },
    { changed: ['src/gone.txt'], lines: [['src/gone.txt', []]], file: 'skipped',
      folder: [['src', ['BAD first', 'BAD second']]] },
    { changed: ['src/notes.md'], lines: [['src/notes.md', [{ start: 1, end: 1 }]]], file: 'skipped', folder: 'skipped' },
  ] as const;
  for (const group of ['file', 'folder'] as const) {
    for (const { changed, lines, ...expected } of cases) {
      const project = fixture({ 'src/a.txt': 'BAD first\nclean\n', 'src/b.txt': 'BAD second\n', 'other/c.txt': 'BAD third\n' });
      class GroupRule extends RecordingRule {
        scope = ({ source }: { filepath: string; source: string }) => lineScopes(source, undefined)
          .filter(scope => scope.source.startsWith('BAD'));
      }
      const rule = new GroupRule();
      rule.group = group;
      const { report } = await run(rule, project, changed, () => true, new Map<string, readonly LineRange[]>(lines));
      const want = expected[group];
      assert.equal(report.status, want === 'skipped' ? 'skipped' : 'pass');
      assert.deepEqual(rule.checked.map(subject => subject.kind === 'group'
        ? [subject.group.path, subject.members.map(member => member.source)]
        : null), want === 'skipped' ? [] : want);
    }
  }
});

test('missing diff data takes the range-aware full-scan branch and empty diff has no subjects', async () => {
  const project = fixture({ 'src/a.txt': 'BAD unchanged\nBAD changed\nclean' });
  const fullScan = new RangeAwareRule();

  const withoutDiff = await run(fullScan, project);

  assert.equal(withoutDiff.report.status, 'violation');
  assert.deepEqual(fullScan.whenResults, [true]);
  assert.deepEqual(fullScan.selected.map(subject => subject.source), ['BAD unchanged', 'BAD changed', 'clean']);

  const emptyDiff = new RangeAwareRule();
  const noChanges = await run(emptyDiff, project, []);

  assert.equal(noChanges.report.status, 'skipped');
  assert.deepEqual(emptyDiff.whenResults, [false]);
  assert.deepEqual(emptyDiff.selected, []);
});

test('range-aware overridden selection and filter use line ranges to choose subjects', async () => {
  const project = fixture({ 'src/a.txt': 'BAD unchanged\nBAD changed\nclean' });
  const rule = new RangeAwareRule();
  rule.group = 'file';

  const { report } = await run(rule, project, ['src/a.txt'], () => true, new Map([
    ['src/a.txt', [{ start: 2, end: 2 }]],
  ]));

  assert.equal(report.status, 'violation');
  assert.deepEqual(rule.filtered, ['src/a.txt:2']);
  assert.deepEqual(rule.selected.map(subject => subject.source), ['BAD changed']);
});

test('range-aware filter drops unchanged scopes returned by the overridden selector', async () => {
  const project = fixture({ 'src/a.txt': 'BAD unchanged\nBAD changed\nclean' });
  const rule = new RangeAwareRule();
  rule.filterWithoutSelectionNarrowing = true;

  await run(rule, project, ['src/a.txt'], () => true, new Map([
    ['src/a.txt', [{ start: 2, end: 2 }]],
  ]));

  assert.deepEqual(rule.filtered, ['src/a.txt:2']);
  assert.deepEqual(rule.selected.map(subject => subject.source), ['BAD changed']);
});

test('when can skip an otherwise changed file with no changed-line ranges', async () => {
  const project = fixture({ 'src/a.txt': 'BAD unchanged\nBAD changed\nclean' });
  const rule = new RangeAwareRule();

  const { report } = await run(rule, project, ['src/a.txt'], () => true, new Map([
    ['src/a.txt', []],
  ]));

  assert.equal(report.status, 'skipped');
  assert.deepEqual(rule.whenResults, [false]);
  assert.deepEqual(rule.filtered, []);
  assert.deepEqual(rule.selected, []);
});

test('ignoreDiff scope rule evaluates all files and unchanged scopes with diff context hidden', async () => {
  const project = fixture({ 'src/a.txt': 'BAD unchanged\nBAD changed\nclean', 'src/b.txt': 'BAD other' });
  const assertHidden = (context: ProjectContext): void => {
    assert.equal(isDiffMode(context), false);
    assert.equal(context.changedFiles, undefined);
    assert.equal(context.changedLines, undefined);
  };
  class HiddenDiffRule extends Rule {
    files = ['**/*.txt'];
    ignoreDiff = true;
    readonly checked: { readonly filepath: string; readonly source: string }[] = [];

    when(context: ProjectContext): boolean {
      assertHidden(context);
      return true;
    }

    scope = ({ source }: { filepath: string; source: string }, context: ProjectContext) => {
      assertHidden(context);
      return lineScopes(source, undefined);
    };

    async select(context: SelectionContext): Promise<readonly ScopeSubject<JsonValue>[]> {
      assertHidden(context);
      return context.select<JsonValue>({ files: this.files, scope: this.scope });
    }

    filter(_subject: ScopeSubject, context: ProjectContext): boolean {
      assertHidden(context);
      return true;
    }

    check = async (subject: Subject, context: CheckContext) => {
      assertHidden(context);
      if (subject.kind !== 'scope') return pass();
      this.checked.push({ filepath: subject.filepath, source: subject.source });
      const lines = subject.lines;
      return subject.source.startsWith('BAD')
        ? violation('Bad content', [{ filepath: subject.filepath, ...(lines === undefined ? {} : { lines }) }])
        : pass();
    };
  }
  const rule = new HiddenDiffRule();

  const { report } = await run(rule, project, ['src/a.txt'], () => true, new Map([
    ['src/a.txt', [{ start: 2, end: 2 }]],
  ]));

  assert.deepEqual(rule.checked, [
    { filepath: 'src/a.txt', source: 'BAD unchanged' },
    { filepath: 'src/a.txt', source: 'BAD changed' },
    { filepath: 'src/a.txt', source: 'clean' },
    { filepath: 'src/b.txt', source: 'BAD other' },
  ]);
  assert.equal(report.status, 'violation');
  assert.deepEqual(report.evaluations.map(({ subject, result }) => ({
    filepath: subject.kind === 'scope' ? subject.filepath : '',
    source: subject.kind === 'scope' ? subject.source : '',
    status: result.status,
  })), [
    { filepath: 'src/a.txt', source: 'BAD unchanged', status: 'violation' },
    { filepath: 'src/a.txt', source: 'BAD changed', status: 'violation' },
    { filepath: 'src/a.txt', source: 'clean', status: 'pass' },
    { filepath: 'src/b.txt', source: 'BAD other', status: 'violation' },
  ]);
});

test('ignoreDiff rules still run when diff is empty while normal rules skip', async () => {
  const project = fixture({ 'src/a.txt': 'BAD\n' });
  const normal = new RecordingRule();
  class IgnoringRule extends RecordingRule {
    ignoreDiff = true;

    check = async (subject: Subject) => {
      this.checked.push(subject);
      return subject.kind === 'scope' && subject.source.startsWith('BAD') ? violation('Bad content') : pass();
    };
  }
  const ignoring = new IgnoringRule();

  const { reports } = await runMany([normal, ignoring], project, [], () => true, new Map());

  assert.equal(reports[0]!.status, 'skipped');
  assert.deepEqual(reports[0]!.evaluations, []);
  assert.deepEqual(normal.checked, []);
  assert.equal(reports[1]!.status, 'violation');
  assert.deepEqual(reports[1]!.evaluations.map(({ subject, result }) => ({
    filepath: subject.kind === 'scope' ? subject.filepath : '',
    source: subject.kind === 'scope' ? subject.source : '',
    status: result.status,
  })), [{ filepath: 'src/a.txt', source: 'BAD\n', status: 'violation' }]);
});

test('ignoreDiff group rules evaluate all non-empty groups regardless of diff while still respecting positional targets', async () => {
  const expected = {
    file: [['src/in/a.txt', ['src/in/a.txt']], ['src/in/b.txt', ['src/in/b.txt']]],
    folder: [['src/in', ['src/in/a.txt', 'src/in/b.txt']]],
    project: [['.', ['src/in/a.txt', 'src/in/b.txt']]],
  } as const;
  for (const group of ['file', 'folder', 'project'] as const) {
    const project = fixture({
      'src/in/a.txt': 'BAD inside\n',
      'src/in/b.txt': 'clean inside\n',
      'other/c.txt': 'BAD outside\n',
    });
    class IgnoringGroupRule extends RecordingRule {
      ignoreDiff = true;
    }
    const rule = new IgnoringGroupRule();
    rule.group = group;

    const { report } = await run(rule, project, ['other/c.txt'], path => path.startsWith('src/'));

    assert.equal(report.status, 'pass');
    assert.deepEqual(rule.checked.map(subject => subject.kind === 'group'
      ? [subject.group.path, subject.members.map(member => member.filepath)]
      : null), expected[group]);
  }
});

test('customDiff scope rule preserves diff context and evaluates untouched scopes kept by filter', async () => {
  const project = fixture({
    'routes.txt': 'route /a -> a_handler.txt:2\nroute /b -> b_handler.txt:2\n',
    'a_handler.txt': 'ok\nBAD\n',
    'b_handler.txt': 'ok\nBAD\n',
  });
  const observedDiff: boolean[] = [];
  const filtered: string[] = [];
  class CrossFileRule extends Rule {
    files = ['routes.txt'];
    customDiff = true;

    when(context: ProjectContext): boolean {
      observedDiff.push(isDiffMode(context));
      return true;
    }

    scope = ({ source }: { filepath: string; source: string }, context: ProjectContext) => {
      observedDiff.push(isDiffMode(context));
      return lineScopes(source, undefined).filter(match => match.source !== '');
    };

    filter(subject: ScopeSubject, context: ProjectContext): boolean {
      observedDiff.push(isDiffMode(context));
      filtered.push(subject.id);
      if (!isDiffMode(context)) return true;
      const targetFile = subject.source.split(' -> ')[1]?.split(':')[0];
      return targetFile !== undefined && context.changedFiles?.has(targetFile) === true;
    }

    check = async (subject: Subject, context: CheckContext) => {
      observedDiff.push(isDiffMode(context));
      if (subject.kind !== 'scope') return pass();
      const targetFile = subject.source.split(' -> ')[1]?.split(':')[0];
      if (targetFile === undefined) return pass();
      const targetSource = await context.project.readText(targetFile);
      return targetSource.includes('BAD') ? violation('Handler missing guard') : pass();
    };
  }
  const rule = new CrossFileRule();

  const { report } = await run(rule, project, ['a_handler.txt'], () => true, new Map([
    ['a_handler.txt', [{ start: 2, end: 2 }]],
  ]));

  assert.ok(observedDiff.length >= 4 && observedDiff.every(Boolean));
  assert.deepEqual(filtered, ['line-1', 'line-2']);
  assert.equal(report.status, 'violation');
  assert.deepEqual(report.evaluations.map(({ subject, result }) => ({
    filepath: subject.kind === 'scope' ? subject.filepath : '',
    id: subject.kind === 'scope' ? subject.id : '',
    status: result.status,
  })), [
    { filepath: 'routes.txt', id: 'line-1', status: 'violation' },
  ]);
});

test('customDiff rules see empty diff and can skip cleanly in filter', async () => {
  const project = fixture({ 'routes.txt': 'route /a -> a_handler.txt:2\n' });
  class EmptyCustomDiffRule extends Rule {
    files = ['routes.txt'];
    customDiff = true;

    filter(subject: ScopeSubject, context: ProjectContext): boolean {
      assert.equal(isDiffMode(context), true);
      assert.equal(context.changedFiles?.size, 0);
      return subject.lines !== undefined && (context.changedFiles?.size ?? 0) > 0;
    }

    check = () => violation('Should not run on empty diff');
  }

  const { report } = await run(new EmptyCustomDiffRule(), project, [], () => true, new Map());

  assert.equal(report.status, 'skipped');
  assert.equal(report.reason, 'no matching subjects');
});

test('customDiff group rules keep filtered groups even when changed files are outside the group', async () => {
  const expected = {
    file: [['src/in/a.txt', ['src/in/a.txt']], ['src/in/b.txt', ['src/in/b.txt']]],
    folder: [['src/in', ['src/in/a.txt', 'src/in/b.txt']]],
    project: [['.', ['src/in/a.txt', 'src/in/b.txt']]],
  } as const;
  for (const group of ['file', 'folder', 'project'] as const) {
    const project = fixture({
      'src/in/a.txt': 'a\n',
      'src/in/b.txt': 'b\n',
      'other/dep.txt': 'changed dependency\n',
    });
    class CustomDiffGroupRule extends Rule {
      files = ['**/*.txt'];
      customDiff = true;
      readonly checked: Subject[] = [];

      filter(_subject: ScopeSubject, context: ProjectContext): boolean {
        assert.equal(isDiffMode(context), true);
        return context.changedFiles?.has('other/dep.txt') === true;
      }

      check = async (subject: Subject) => {
        this.checked.push(subject);
        return pass();
      };
    }
    const rule = new CustomDiffGroupRule();
    rule.group = group;

    const { report } = await run(
      rule,
      project,
      ['other/dep.txt'],
      path => path.startsWith('src/'),
      new Map([['other/dep.txt', [{ start: 1, end: 1 }]]]),
    );

    assert.equal(report.status, 'pass');
    assert.deepEqual(rule.checked.map(subject => subject.kind === 'group'
      ? [subject.group.path, subject.members.map(member => member.filepath)]
      : null), expected[group]);
  }
});
