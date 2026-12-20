import { spawnSync } from 'node:child_process';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const cli = process.argv[2];

function parseJson(value, name) {
  try {
    return JSON.parse(value);
  } catch {
    throw new Error(`Invalid JSON in ${name}.`);
  }
}

function enabled(inputs, name) {
  if (inputs[name] === 'true') return true;
  if (inputs[name] === 'false') return false;
  throw new Error(`Set ${name} to true or false.`);
}

function check() {
  const inputs = parseJson(process.env.CODERULER_INPUTS, 'CODERULER_INPUTS');
  delete process.env.CODERULER_INPUTS;
  const { base, path, pr, format, report } = inputs;
  const diff = enabled(inputs, 'diff');
  const autoComment = enabled(inputs, 'auto-comment');
  const failOnViolation = enabled(inputs, 'fail-on-violation');
  const uploadReport = enabled(inputs, 'upload-report');

  const args = ['check'];
  for (const name of ['output-all', 'debug', 'verbose']) {
    if (enabled(inputs, name)) args.push(`--${name}`);
  }
  if (!['text', 'json', 'jsonl'].includes(format)) throw new Error('Set format to text, json, or jsonl.');
  if (format !== 'text') args.push(`--${format}`);
  for (const name of ['rules', 'concurrency', 'threshold']) {
    if (inputs[name]) args.push(`--${name}=${inputs[name]}`);
  }
  for (const name of ['tags', 'exclude-tags']) {
    for (const tag of inputs[name].match(/\S+/g) ?? []) args.push(`--${name}=${tag}`);
  }

  const event = parseJson(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'), 'GITHUB_EVENT_PATH');
  const eventName = process.env.GITHUB_EVENT_NAME;
  const isPr = eventName === 'pull_request';
  const pullRequest = event.pull_request;
  if (!diff) {
    if (base || pr) throw new Error('Remove base and pr when diff is false.');
  } else if (pr) {
    args.push(`--pr=${pr}`);
    if (base) args.push(`--base=${base}`);
  } else {
    let ref = base;
    if (!ref && isPr) {
      const branch = pullRequest?.base?.ref || process.env.GITHUB_BASE_REF;
      ref = pullRequest?.base?.sha || (branch && `origin/${branch}`);
    }
    if (!ref && eventName === 'push' && event.before && !/^0+$/.test(event.before)) ref = event.before;
    if (!ref) throw new Error('Set base to a fetched Git ref or commit SHA for this diff.');
    args.push('--diff', `--base=${ref}`);
  }

  const restrictedPr = isPr && (pullRequest?.head?.repo?.full_name !== process.env.GITHUB_REPOSITORY
    || pullRequest?.user?.login === 'dependabot[bot]');
  const postComments = autoComment && !restrictedPr && (isPr || Boolean(pr));
  if (postComments) args.push('--auto-comment');
  else if (autoComment) console.error('CodeRuler: skipping comments because this run has no writable PR target.');
  if (restrictedPr || (!postComments && !pr)) delete process.env.GITHUB_TOKEN;

  const saveCopy = report && report !== 'false';
  let reportFile;
  if (uploadReport || saveCopy) {
    const directory = mkdtempSync(join(process.env.RUNNER_TEMP, 'coderuler-'));
    reportFile = join(directory, 'coderuler-report.json');
    args.push(`--report=${reportFile}`);
  }
  args.push('--', path);
  const { status, signal, error } = spawnSync(process.execPath, [cli, ...args], { stdio: 'inherit' });
  if (reportFile) {
    if (existsSync(reportFile)) {
      appendFileSync(process.env.GITHUB_OUTPUT, `report=${reportFile}\n`);
      if (saveCopy) {
        const destination = report === 'true' ? 'coderuler-report.json' : report;
        mkdirSync(dirname(destination), { recursive: true });
        copyFileSync(reportFile, destination);
      }
    } else if (status === 0 || status === 1) {
      throw new Error('The check did not write the requested report.');
    }
  }
  if (error) throw error;
  if (signal) throw new Error(`The check stopped on ${signal}.`);
  return status === 1 && !failOnViolation ? 0 : status;
}

try {
  process.exitCode = check();
} catch (error) {
  console.error(`CodeRuler: ${error.message}`);
  process.exitCode = 2;
}
