import assert from 'node:assert/strict';
import test from 'node:test';
import { companyClosedInSource, gateEdition, guardOperatingStatus } from '../accuracy.js';

// ── Fixtures: the editions that actually shipped ────────────────
// 31 December 2026 shipped twice with the same error. The 12:35 run listed
// Minus Zero as a fresh "$3M" and told the Signal "capital is flowing to Minus
// Zero ... that just raised three million dollars", while the source was
// reporting the company had shut down. guardDealStatus only fires on
// acquisition and IPO words, so nothing asked what had happened to the company.
const minusZeroSource =
  "Bengaluru-based self-driving startup Minus Zero has shut down after failing to close a follow-on round. The company, which raised $3M in 2023, told staff on Tuesday that operations had ceased and the remaining team would be let go.";

const minusZero = {
  company: 'Minus Zero',
  amount: '$3M',
  stage: 'Seed',
  investors: '',
  description: 'Bengaluru self-driving startup working on camera-first autonomy for Indian roads.',
  url: 'https://example.com/minus-zero',
};

const minusZeroSignal = {
  bullets: [
    'Capital is flowing to Minus Zero, the Bengaluru-based self-driving startup that just raised three million dollars.',
    'Builders should watch camera-first autonomy stacks as compute costs fall.',
    'Avoid betting on a single autonomy approach while the regulatory picture is unsettled.',
  ],
};

// 30 December 2026 counted one CNY 6 billion Series A twice, as Robbyant and as
// Ant Lingbo, and credited Ant Group with leading it.
const yicai =
  "Ant Lingbo Technology, the embodied artificial intelligence startup backed by Chinese fintech giant Ant Group and also known as Robbyant, has raised CNY6 billion (USD899 million) to speed up the development of foundation models tailored to robots. More than 20 investors joined the Series A fundraiser, including China Telecom and Inovance Technology, Shanghai-based Robbyant announced today. Ant also took part.";

const robbyant = {
  company: 'Robbyant',
  amount: '$890M',
  stage: 'Series A',
  investors: '',
  description: 'Chinese embodied robotics AI company raising funds to develop more intelligent robot brains.',
  url: 'https://www.yicaiglobal.com/news/ants-embodied-ai-firm-raises-usd899-million-in-funding-round',
};

const antLingbo = {
  company: 'Ant Lingbo',
  amount: '6 billion RMB',
  stage: 'Series A',
  investors: 'Ant Group and others',
  description: 'Advancing foundation models for embodied AI technology with a large Series A round.',
  url: 'https://www.yicaiglobal.com/news/ants-embodied-ai-firm-raises-usd899-million-in-funding-round',
};

// The daily pick carried the project's own README line as a measured result.
const openHawkReadme =
  "OpenHawk. The PostHog alternative that's 10x cheaper, 10x easier to self-host, and 100% open source. Switch from PostHog by changing 2 lines.";
const openHawk = {
  name: 'OpenHawk',
  description: "A self-hosted analytics platform that's 10x cheaper and easier than PostHog",
  useCase: 'Builders can quickly add low-cost, open-source product analytics',
  category: 'Analytics',
  url: 'https://github.com/every-app/openhawk',
  type: 'daily',
};

// ── (d) a closure sold as a raise ──────────────────────────────
test('a company the source says shut down is recognised as closed', () => {
  assert.equal(companyClosedInSource('Minus Zero', minusZeroSource), true);
});

test('the closure drops the funding item instead of shipping it as a raise', () => {
  assert.equal(guardOperatingStatus(minusZero, minusZeroSource), null);
});

test('copy that puts the old money in the past is what a closure story says', () => {
  const past = { ...minusZero, description: 'Self-driving startup that had raised $3M before closing.' };
  assert.deepEqual(guardOperatingStatus(past, minusZeroSource), past);
});

test('an item with no source text is left to the other guards', () => {
  assert.deepEqual(guardOperatingStatus(minusZero, ''), minusZero);
});

test('the gate refuses a Signal that turns a closure into new money', () => {
  const gate = gateEdition(
    { funding: { items: [minusZero] }, signal: minusZeroSignal },
    { sources: new Map([[minusZero.url, minusZeroSource]]) }
  );
  assert.equal(gate.ok, false);
  assert.match(gate.problems.join(' '), /Signal bullet 1 presents Minus Zero as raising money; the source reports the company shut down/);
});

test('a Signal bullet that reports the closure is not refused', () => {
  const signal = { bullets: ['Minus Zero has shut down, leaving India\'s camera-first autonomy lane thinner than it looked.', 'Builders should watch the cost of autonomy stacks.', 'Avoid single-approach bets.'] };
  const gate = gateEdition(
    { funding: { items: [{ ...minusZero, amount: 'undisclosed' }], signal },
      sources: new Map([[minusZero.url, minusZeroSource]]) }
  );
  assert.equal(gate.ok, true);
});

// ── false positives that decide whether this is safe ───────────
test('shutting down a free tier is not the company closing', () => {
  const source = 'Notion shut down its free tier for teams last year. The company has now raised $10M in a new round.';
  assert.equal(companyClosedInSource('Notion', source), false);
  assert.deepEqual(guardOperatingStatus({ company: 'Notion', amount: '$10M', description: 'Workspace software' }, source), { company: 'Notion', amount: '$10M', description: 'Workspace software' });
});

test('shutting a plant is not the company closing', () => {
  const source = 'Acme shut a plant in Ohio in March to cut costs. Acme raised $5M this week to restart production.';
  assert.equal(companyClosedInSource('Acme', source), false);
});

test('shutting down a pilot is not the company closing', () => {
  const source = 'Acme shut down the pilot after six months of testing. Acme has raised $5M to take the product to market.';
  assert.equal(companyClosedInSource('Acme', source), false);
});

test('a genuine raise survives when the company once shut a product line', () => {
  const source = 'Acme raised $12M in a Series A led by Northwind. The company previously shut down its hardware line to focus on software.';
  assert.equal(companyClosedInSource('Acme', source), false);
  const item = { company: 'Acme', amount: '$12M', stage: 'Series A', description: 'Software for factory floors.' };
  assert.deepEqual(guardOperatingStatus(item, source), item);
});

test('a rival closing in the same source does not close the company raising', () => {
  const source = 'Acme raised $5M in seed funding. Rival shut down last month after running out of runway.';
  assert.equal(companyClosedInSource('Acme', source), false);
});

// ── the three classes that already shipped still hold ──────────
test('one company counted twice still reduces to one entry', () => {
  const gate = gateEdition({ funding: { items: [robbyant, antLingbo] } }, { sources: new Map([[robbyant.url, yicai]]) });
  assert.equal(gate.payload.funding.items.length, 1);
  assert.match(gate.repairs.join(' '), /one company/);
});

test('a participant still loses the lead line', () => {
  const gate = gateEdition({ funding: { items: [robbyant, antLingbo] } }, { sources: new Map([[antLingbo.url, yicai]]) });
  assert.ok(gate.payload.funding.items.every(f => !/Ant Group/.test(f.investors || '')));
  assert.match(gate.repairs.join(' '), /lead role was not in the source/);
});

test('a vendor figure is still attributed to the producer', () => {
  const gate = gateEdition({ tools: { items: [openHawk] } }, { sources: new Map([[openHawk.url, openHawkReadme]]) });
  assert.match(gate.payload.tools.items[0].description, /its own README/);
  assert.match(gate.repairs.join(' '), /named the producer of a figure/);
});

test('a clean issue with a real raise passes', () => {
  const item = { company: 'Ascertain', amount: '$24M', stage: 'strategic financing', investors: 'Deerfield Management', description: 'Agentic AI for healthcare providers.', url: 'https://example.com/a' };
  const source = 'Ascertain announced a $24 million strategic financing round co-led by Deerfield Management and Alive VC.';
  const gate = gateEdition({ funding: { items: [item] }, signal: { bullets: ['Capital is moving into agentic AI for healthcare.', 'Watch payer workflows.', 'Avoid thin wrappers.'] } }, { sources: new Map([[item.url, source]]) });
  assert.equal(gate.ok, true);
  assert.equal(gate.payload.funding.items.length, 1);
});
