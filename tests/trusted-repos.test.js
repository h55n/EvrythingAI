import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CANONICAL_OWNERS,
  MIN_OWNER_ACCOUNT_AGE_DAYS,
  repoOwnerAndName,
  isImpersonatingRepo,
  ownerAccountTooNew,
  filterTrustedRepos,
} from '../accuracy.js';

const DAY = 86400000;
const now = Date.parse('2026-12-25T06:47:00Z');

// What the 25 December 2026 edition linked as its daily pick: a repo using DSPy's
// name and its tagline, under an account registered five days earlier.
const dspyLookalike = {
  title: 'paul-wallac3470/dspy',
  summary: 'For developers building LLM applications, DSPy is a framework that compiles declarative pipelines into optimized prompts and weights. (251 stars, GitHub)',
  url: 'https://github.com/paul-wallac3470/dspy',
  date: '2026-12-22T22:43:50Z',
  source: 'GitHub',
};

const realDspy = {
  title: 'stanfordnlp/dspy',
  summary: 'DSPy: The framework for programming—not prompting—language models. (24000 stars, GitHub)',
  url: 'https://github.com/stanfordnlp/dspy',
  date: '2023-01-09T00:00:00Z',
  source: 'GitHub',
};

const accounts = {
  'paul-wallac3470': { created_at: '2026-12-21T19:39:42Z' },
  stanfordnlp: { created_at: '2015-11-01T00:00:00Z' },
  someoneelse: { created_at: '2026-01-02T00:00:00Z' },
};

const fetchUser = login => accounts[login] ?? null;

test('a repo named dspy under another owner, with the real tagline copied in, is rejected', async () => {
  const { kept, rejected } = await filterTrustedRepos([dspyLookalike], { fetchUser, now });
  assert.equal(kept.length, 0);
  assert.equal(rejected.length, 1);
  assert.match(rejected[0].reason, /stanfordnlp/);
});

test('the real project under its own owner is kept', async () => {
  const { kept, rejected } = await filterTrustedRepos([realDspy], { fetchUser, now });
  assert.deepEqual(rejected, []);
  assert.equal(kept.length, 1);
  assert.equal(kept[0].owner, 'stanfordnlp');
});

test('owner matching ignores case', async () => {
  const upper = { ...realDspy, title: 'StanfordNLP/dspy', url: 'https://github.com/StanfordNLP/dspy' };
  assert.equal(isImpersonatingRepo(upper.url, upper.title), false);
  const { kept } = await filterTrustedRepos([upper], { fetchUser, now });
  assert.equal(kept.length, 1);
});

test('a name that only contains a project name is not an impersonation', () => {
  assert.equal(isImpersonatingRepo('https://github.com/randomuser/dspy-alternative', 'randomuser/dspy-alternative'), false);
  assert.equal(isImpersonatingRepo('https://github.com/randomuser/dspy-tutorial', 'randomuser/dspy-tutorial'), false);
});

test('an account younger than the floor is rejected even when the name is clean', async () => {
  const fresh = { title: 'newcomer/llm-tool', url: 'https://github.com/newcomer/llm-tool', source: 'GitHub' };
  const { kept, rejected } = await filterTrustedRepos([fresh], {
    fetchUser: () => ({ created_at: new Date(now - 5 * DAY).toISOString() }),
    now,
  });
  assert.equal(kept.length, 0);
  assert.match(rejected[0].reason, /5 days/);
});

test('an account older than the floor is kept', async () => {
  const older = { title: 'someoneelse/llm-tool', url: 'https://github.com/someoneelse/llm-tool', source: 'GitHub' };
  const { kept } = await filterTrustedRepos([older], { fetchUser, now });
  assert.equal(kept.length, 1);
});

test('an account whose age cannot be read is rejected rather than waved through', async () => {
  const unknown = { title: 'ghost/llm-tool', url: 'https://github.com/ghost/llm-tool', source: 'GitHub' };
  const { kept, rejected } = await filterTrustedRepos([unknown], { fetchUser, now });
  assert.equal(kept.length, 0);
  assert.match(rejected[0].reason, /could not be verified/);
  const thrown = await filterTrustedRepos([unknown], { fetchUser: () => { throw new Error('HTTP 429'); }, now });
  assert.equal(thrown.kept.length, 0);
});

test('the age floor is exactly the constant, in days', () => {
  assert.equal(ownerAccountTooNew(new Date(now - MIN_OWNER_ACCOUNT_AGE_DAYS * DAY + 60000).toISOString(), now), true);
  assert.equal(ownerAccountTooNew(new Date(now - MIN_OWNER_ACCOUNT_AGE_DAYS * DAY - 60000).toISOString(), now), false);
  assert.equal(ownerAccountTooNew(undefined, now), true);
});

test('Hugging Face items pass untouched and cost no owner lookup', async () => {
  const hf = { title: 'meta-llama/Llama-3.1-8B', url: 'https://huggingface.co/meta-llama/Llama-3.1-8B', source: 'Hugging Face' };
  let lookups = 0;
  const { kept, rejected } = await filterTrustedRepos([hf], { fetchUser: login => { lookups++; return accounts[login] ?? null; }, now });
  assert.equal(kept.length, 1);
  assert.deepEqual(rejected, []);
  assert.equal(lookups, 0);
});

test('the owner map covers the project we were caught on', () => {
  assert.equal(CANONICAL_OWNERS.dspy, 'stanfordnlp');
});

test('a .git suffix and a plain URL still resolve to the same repo', () => {
  assert.deepEqual(repoOwnerAndName('https://github.com/stanfordnlp/dspy.git'), { owner: 'stanfordnlp', name: 'dspy' });
  assert.equal(repoOwnerAndName('https://dspy.ai/current/'), null);
});

test('a repo named after an Object.prototype member is not treated as impersonating', async () => {
  // CANONICAL_OWNERS is a plain object, so a name like "constructor" or "__proto__" used to read
  // straight through the prototype and match a function that no owner could equal.
  for (const name of ['constructor', '__proto__', 'hasOwnProperty']) {
    const url = `https://github.com/someoneelse/${name}`;
    assert.equal(isImpersonatingRepo(url, `someoneelse/${name}`), false, name);
  }
  const named = { title: 'someoneelse/constructor', url: 'https://github.com/someoneelse/constructor', date: '2026-12-24T00:00:00Z', source: 'GitHub' };
  const { kept, rejected } = await filterTrustedRepos([named], { fetchUser, now });
  assert.equal(rejected.length, 0);
  assert.equal(kept.length, 1);
});
