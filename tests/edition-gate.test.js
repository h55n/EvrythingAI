import assert from 'node:assert/strict';
import test from 'node:test';
import {
  gateEdition,
  guardLeadClaim,
  guardRestorationClaim,
  guardVendorFigure,
  companyKey,
  normalizeCompany,
  sameCompany,
} from '../accuracy.js';

// ── Fixtures: the editions that actually shipped ────────────────
// 30 December 2026 counted one CNY 6 billion Series A twice, as Robbyant and as
// Ant Lingbo, and credited Ant Group with leading it. Yicai's own report says the
// company is "also known as Robbyant", that "more than 20 investors joined the
// Series A fundraiser", and that "Ant also took part".
const yicai =
  "Ant Lingbo Technology, the embodied artificial intelligence startup backed by Chinese fintech giant Ant Group and also known as Robbyant, has raised CNY6 billion (USD899 million) to speed up the development of foundation models tailored to robots and bring them into commercial use. More than 20 investors joined the Series A fundraiser, including state-owned telecom carrier China Telecom, industrial automation firm Inovance Technology, equipment manufacturer Xizi United Holding, and venture capital and private equity firms Shenzhen Capital Group, Legend Capital, and Citic Goldstone Investment, Shanghai-based Robbyant announced today. Ant also took part.";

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

const draftype = {
  company: 'Draftype',
  amount: '$2.3M',
  stage: 'Series B',
  investors: 'Stonebridge Ventures',
  description: 'AI-powered spatial data infrastructure for outdoor advertising, expanding with new Series B funding.',
  url: 'https://startupmeridian.com/startups',
};

// The daily pick carried the project's own README line as a measured result:
// "The PostHog alternative that's 10x cheaper, 10x easier to self-host". Its own
// cost table puts the first tier at 5x, against PostHog Cloud.
const openHawkReadme =
  "OpenHawk. The PostHog alternative that's 10x cheaper, 10x easier to self-host, and 100% open source. Switch from PostHog by changing 2 lines.";
const openHawk = {
  name: 'OpenHawk',
  description: "A self-hosted analytics platform that's 10x cheaper and easier than PostHog",
  useCase: 'Builders can quickly add low-cost, open-source product analytics without the overhead of commercial services',
  category: 'Analytics',
  url: 'https://github.com/every-app/openhawk',
  type: 'daily',
};

// 29 December 2026 said Springer Nature's platforms "were offline for three days"
// when the publisher had said restoration was expected in phases and the systems
// were still suspended.
const vergeSpringer =
  "Nature, BioMed Central, and other websites from Springer Nature have been unavailable for three days after the publisher detected a cyberattack on December 24th. Springer Nature said in a December 27th notice that it plans to bring its systems back online after it has finished investigating: It is anticipated that access will be restored in a phased approach starting in the coming week. For the time being, websites and publishing systems remain suspended.";

const springerSummary =
  "The Verge reports that Springer Nature's journal platforms were offline for three days following a cyberattack detected on December 24th. The publisher suspended systems proactively, underscoring the vulnerability of academic publishing infrastructure.";

// ── (a) two names, one company ─────────────────────────────────
test('one company under two spellings resolves to one key', () => {
  assert.equal(sameCompany('Robbyant', 'Ant Lingbo'), true);
  assert.equal(sameCompany('Robbyant', 'Ant Lingbo Technology'), true);
  assert.equal(sameCompany('Robbyant', 'Shanghai Ant Lingbo Technology'), true);
  assert.equal(sameCompany('Robbyant', 'Draftype'), false);
});

test('legal form and descriptors do not make a second company', () => {
  assert.equal(normalizeCompany('Grana.ai'), normalizeCompany('Grana AI'));
  assert.equal(normalizeCompany('OpenAI, Inc.'), normalizeCompany('OpenAI'));
  assert.equal(companyKey('Sequoia Capital'), companyKey('Sequoia'));
  assert.equal(sameCompany('Ascertain', 'InsureVerify AI'), false);
});

test('the repo\'s canonical owners settle a name the alias list does not', () => {
  // CANONICAL_OWNERS already knows both projects belong to langchain-ai.
  assert.equal(companyKey('LangChain'), companyKey('LangGraph'));
  assert.equal(companyKey('dspy'), 'owner:stanfordnlp');
});

test('a company counted twice in Funding & deals is reduced to one entry', () => {
  const gate = gateEdition({ funding: { items: [robbyant, draftype, antLingbo] } }, { sources: new Map([[yicai.length ? robbyant.url : '', yicai]]) });
  assert.equal(gate.payload.funding.items.length, 2);
  const names = gate.payload.funding.items.map(f => f.company);
  assert.deepEqual(names, ['Robbyant', 'Draftype']);
  assert.match(gate.repairs.join(' '), /one company/);
});

test('the entry that stays keeps what the dropped one knew', () => {
  const gate = gateEdition({ funding: { items: [robbyant, antLingbo] } }, { sources: new Map([[robbyant.url, yicai]]) });
  const kept = gate.payload.funding.items[0];
  assert.equal(kept.company, 'Robbyant');
  assert.equal(kept.amount, '$890M');
  assert.ok(kept.description.length >= robbyant.description.length);
});

test('a Signal bullet naming both spellings fails the issue', () => {
  const signal = {
    bullets: [
      'Capital is heavily flowing into embodied robotics and AI infrastructure, with Robbyant raising $890M, Draftype securing $2.3M, and Ant Lingbo attracting 6 billion RMB for foundation models and robot brains.',
      'Builders should focus on lightweight, open-source solutions to deliver cost-effective services and stay competitive.',
      'Avoid over-investing in frontier model development as building new models becomes increasingly expensive.',
    ],
  };
  const gate = gateEdition({ funding: { items: [robbyant, draftype, antLingbo] }, signal }, { sources: new Map([[robbyant.url, yicai]]) });
  assert.equal(gate.ok, false);
  assert.match(gate.problems.join(' '), /Signal bullet 1 names Robbyant and Ant Lingbo as two companies/);
});

test('two genuinely different companies in one section are left alone', () => {
  const items = [
    { company: 'Ascertain', amount: '$24M', stage: 'strategic financing', investors: 'Deerfield Management', description: 'Agentic AI for healthcare providers.', url: 'https://example.com/a' },
    { company: 'InsureVerify AI', amount: '$250,000', stage: 'seed', investors: 'SJC Investments', description: 'Identity verification for car rental.', url: 'https://example.com/b' },
  ];
  const gate = gateEdition({ funding: { items } }, { sources: new Map() });
  assert.equal(gate.ok, true);
  assert.equal(gate.payload.funding.items.length, 2);
});

// ── (b) who the source says led the round ──────────────────────
test('an investor that only took part is not printed as the lead', () => {
  const fixed = guardLeadClaim(antLingbo, yicai);
  assert.equal(fixed.investors, '');
});

test('a lead the source names keeps its lead line', () => {
  const ascertain = { company: 'Ascertain', amount: '$24M', investors: 'Deerfield Management and Alive VC', description: 'Agentic AI for healthcare providers.' };
  const source = 'Ascertain announced a $24 million strategic financing round co-led by Deerfield Management and Alive VC, with participation from Atlas Health Venture.';
  assert.deepEqual(guardLeadClaim(ascertain, source), ascertain);
});

test('copy that says "led by" a participant is softened to what the source says', () => {
  const copy = { ...antLingbo, description: 'Embodied AI spin-out, led by Ant Group in a large Series A round.' };
  const fixed = guardLeadClaim(copy, yicai);
  assert.equal(fixed.description, 'Embodied AI spin-out, backed by Ant Group in a large Series A round.');
});

test('a lead with no source text behind it is not printed', () => {
  assert.equal(guardLeadClaim(antLingbo, '').investors, '');
});

test('a deal with no investor named is untouched', () => {
  const plain = { company: 'Draftype', amount: '$2.3M', investors: '', description: 'Spatial data for outdoor advertising.' };
  assert.deepEqual(guardLeadClaim(plain, 'Draftype raised about KRW3B in a Series B.'), plain);
});

test('the gate drops the lead line on today\'s Ant Lingbo entry', () => {
  const gate = gateEdition({ funding: { items: [robbyant, antLingbo] } }, { sources: new Map([[antLingbo.url, yicai]]) });
  assert.ok(gate.payload.funding.items.every(f => !/Ant Group/.test(f.investors || '')));
  assert.match(gate.repairs.join(' '), /lead role was not in the source/);
});

// ── (b2) a state the source has not reached ────────────────────
test('an outage described as finished when the source says phased is corrected', () => {
  const fixed = guardRestorationClaim(springerSummary, vergeSpringer);
  assert.match(fixed, /have been offline for at least three days/);
  assert.doesNotMatch(fixed, /\bwere offline for three days\b/);
});

test('an outage the source says is over keeps its wording', () => {
  const copy = 'Springer Nature says its platforms are back online after the outage.';
  const source = 'Springer Nature restored access on 30 December; the outage is over and services are fully restored.';
  assert.equal(guardRestorationClaim(copy, source), copy);
});

test('a story that already reads as ongoing is untouched', () => {
  const copy = "Springer Nature's platforms have been down since 24 December, with restoration promised in phases.";
  assert.equal(guardRestorationClaim(copy, vergeSpringer), copy);
});

// ── (c) a vendor's own number, printed as measured ─────────────
test('a project\'s own 10x line is not printed as a measured result', () => {
  const fixed = guardVendorFigure(openHawk.description, { source: openHawkReadme, producer: 'openhawk', label: 'its own README' });
  assert.equal(fixed, "A self-hosted analytics platform that its own README puts at 10x cheaper and easier than PostHog");
});

test('a comparative figure whose producer is named stays as it is', () => {
  const copy = 'OpenHawk is 10x cheaper than PostHog by its own cost table, which puts the first tier at 5x.';
  assert.equal(guardVendorFigure(copy, { source: openHawkReadme, producer: 'openhawk' }), copy);
});

test('a figure that is nowhere in the source is left to the claim guard', () => {
  const copy = 'A self-hosted analytics platform that is 40x cheaper than PostHog';
  assert.equal(guardVendorFigure(copy, { source: openHawkReadme, producer: 'openhawk' }), copy);
});

test('a sentence that cannot carry the attribution loses the claim instead', () => {
  const copy = 'An analytics tool, 10x cheaper than PostHog.';
  const fixed = guardVendorFigure(copy, { source: openHawkReadme, producer: 'openhawk' });
  assert.doesNotMatch(fixed, /10x/);
});

test('a reported claim loses the figure when the copy drops who made it', () => {
  const source = 'Acme says its new chip is 3x faster than the previous generation in its own benchmark.';
  const fixed = guardVendorFigure('Acme’s new chip is 3x faster than the previous generation', { source, producer: 'techcrunch', selfPublished: false });
  assert.doesNotMatch(fixed, /3x/);
  const kept = guardVendorFigure('Acme says its new chip is 3x faster than the previous generation', { source, producer: 'techcrunch', selfPublished: false });
  assert.match(kept, /3x/);
});

test('a publication\'s own measurement in a news summary is left alone', () => {
  const source = 'Chip demand is 40% higher than last year, according to shipment data.';
  const copy = 'Chip demand is 40% higher than last year.';
  assert.equal(guardVendorFigure(copy, { source, producer: 'techcrunch', selfPublished: false }), copy);
});

// ── The whole issue ────────────────────────────────────────────
const todaysIssue = {
  date: 'Wednesday, December 30, 2026',
  news: {
    items: [
      {
        headline: 'Meta’s AI chief calls humans “stupid” and warns of a post-AI society',
        summary: 'Alexandr Wang, Meta’s chief AI officer, privately expressed a bleak view that humans may become obsolete as AI advances, contrasting with the company’s public optimism.',
        source: 'The Verge',
        url: 'https://www.theverge.com/ai-artificial-intelligence/1063402/meta-ai-alexandr-wang-recording',
      },
      {
        headline: 'Nvidia’s biggest startup bets since 2023 span AI labs to robotics',
        summary: 'Nvidia has invested in over 100 AI startups, focusing on semiconductor-driven AI labs and robot companies, marking its largest post-2023 funding wave.',
        source: 'TechCrunch AI',
        url: 'https://techcrunch.com/2026/12/29/nvidias-ai-empire-a-look-at-its-top-startup-investments/',
      },
      {
        headline: 'AI usage costs expected to drop while building AI becomes pricier in 2027',
        summary: 'Investors and founders predict that operating AI models will become cheaper, but the expense of developing frontier models will rise, pressuring labs’ pricing power.',
        source: 'TechCrunch AI',
        url: 'https://techcrunch.com/2026/12/29/ai-will-get-cheaper-to-use-and-pricier-to-build-in-2027/',
      },
    ],
  },
  tools: {
    items: [
      { name: 'Kanti TTS', description: 'Open-source neural text-to-speech models optimized for very small footprints (254 KB and 5.4 MB).', useCase: 'Ideal for embedding high-quality speech in low-resource or edge applications.', url: 'https://kantiai.com/', type: 'new' },
      { name: 'Kalino', description: 'A 10 MB open-source alternative to OpenAI’s Skydive, offering comparable capabilities at a lower cost.', useCase: 'Best for developers who need affordable, locally-runnable AI assistants without large subscription fees.', url: 'https://github.com/anycua/kalino', type: 'new' },
      { name: 'Trapman', description: 'An endless honeypot maze designed to waste AI attack agents’ tokens and slow them down.', useCase: 'Useful for security teams building defenses against autonomous AI-driven attacks.', url: 'https://github.com/colombo-77/trapman', type: 'new' },
      openHawk,
    ],
  },
  funding: { items: [robbyant, draftype, antLingbo] },
  signal: {
    bullets: [
      'Capital is heavily flowing into embodied robotics and AI infrastructure, with Robbyant raising $890M, Draftype securing $2.3M, and Ant Lingbo attracting 6 billion RMB for foundation models and robot brains.',
      'Builders should focus on lightweight, open-source solutions like Kanti TTS, Kalino, and OpenHawk to deliver cost-effective services and stay competitive in the evolving AI market.',
      'Avoid over-investing in frontier model development as operating costs drop but building new models becomes increasingly expensive, creating a crowded and risky space for labs lacking pricing power.',
    ],
  },
};

const todaysSources = new Map([
  [robbyant.url, yicai],
  [draftype.url, 'Draftype raises KRW3B Series B led by Stonebridge Ventures to plan and measure billboard campaigns with mobility data in Seoul.'],
  [openHawk.url, openHawkReadme],
]);

test('today\'s issue: the double count and the lead claim are repaired', () => {
  const gate = gateEdition(todaysIssue, { sources: todaysSources });
  const funding = gate.payload.funding.items;
  assert.equal(funding.length, 2);
  assert.deepEqual(funding.map(f => f.company), ['Robbyant', 'Draftype']);
  assert.equal(funding[0].investors, '');
  const pick = gate.payload.tools.items.find(t => t.name === 'OpenHawk');
  assert.match(pick.description, /its own README puts at 10x cheaper/);
});

test('today\'s issue still fails on the Signal bullet that counts it twice', () => {
  const gate = gateEdition(todaysIssue, { sources: todaysSources });
  assert.equal(gate.ok, false);
  assert.equal(gate.problems.length, 1);
  assert.match(gate.problems[0], /Robbyant and Ant Lingbo/);
});

test('the Signal still fails when the funding list was deduped before it was written', () => {
  // How index.js runs the gate: once over the items, then again over the issue the
  // Signal was written into. The Signal can name a company the deals no longer list.
  const items = gateEdition({ funding: { items: [robbyant, draftype, antLingbo] } }, { sources: todaysSources });
  assert.equal(items.payload.funding.items.length, 2);
  const gate = gateEdition({ ...items.payload, signal: todaysIssue.signal }, { sources: todaysSources });
  assert.equal(gate.ok, false);
  assert.match(gate.problems.join(' '), /Signal bullet 1 names Robbyant and Ant Lingbo as two companies/);
});

test('the same issue with the Signal written from the deduped deals passes', () => {
  const clean = {
    ...todaysIssue,
    signal: {
      bullets: [
        'Capital is heavily flowing into embodied robotics and AI infrastructure, with Robbyant raising $890M and Draftype securing $2.3M for spatial advertising data.',
        'Builders should focus on lightweight, open-source solutions like Kanti TTS, Kalino, and OpenHawk to deliver cost-effective services and stay competitive in the evolving AI market.',
        'Avoid over-investing in frontier model development as operating costs drop but building new models becomes increasingly expensive, creating a crowded and risky space for labs lacking pricing power.',
      ],
    },
  };
  const gate = gateEdition(clean, { sources: todaysSources });
  assert.equal(gate.ok, true);
  assert.deepEqual(gate.problems, []);
});

test('yesterday\'s issue: the finished outage is corrected before it can go out', () => {
  const issue = {
    news: {
      items: [
        { headline: 'Springer Nature suffers multi-day outage after cyberattack', summary: springerSummary, source: 'The Verge Tech', url: 'https://www.theverge.com/tech/1062898/springer-nature-outage-cyberattack' },
      ],
    },
  };
  const gate = gateEdition(issue, { sources: new Map([['https://www.theverge.com/tech/1062898/springer-nature-outage-cyberattack', vergeSpringer]]) });
  assert.match(gate.payload.news.items[0].summary, /have been offline for at least three days/);
  assert.equal(gate.ok, true);
});

test('a clean issue passes without a repair', () => {
  const issue = {
    news: { items: [{ headline: 'A quiet day in AI', summary: 'Nothing moved much.', url: 'https://example.com/n' }] },
    tools: { items: [{ name: 'SomeTool', description: 'Does one thing well.', useCase: 'Try it on a small task.', url: 'https://example.com/t' }] },
    funding: { items: [{ company: 'Ascertain', amount: '$24M', stage: 'strategic financing', investors: 'Deerfield Management', description: 'Agentic AI for healthcare providers.', url: 'https://example.com/a' }] },
    signal: { bullets: ['Money is moving into healthcare AI, with Ascertain raising $24M.', 'Builders should try SomeTool.', 'Avoid crowded spaces.'] },
  };
  const gate = gateEdition(issue, {
    sources: new Map([[issue.funding.items[0].url, 'Ascertain announced a $24 million strategic financing round co-led by Deerfield Management.']]),
  });
  assert.equal(gate.ok, true);
  assert.deepEqual(gate.repairs, []);
  assert.deepEqual(gate.payload.funding.items, issue.funding.items);
});

test('the gate is idempotent: a second pass changes nothing', () => {
  const first = gateEdition(todaysIssue, { sources: todaysSources });
  const second = gateEdition(first.payload, { sources: todaysSources });
  assert.deepEqual(second.repairs, []);
  assert.deepEqual(second.payload.funding.items, first.payload.funding.items);
  assert.deepEqual(second.payload.tools.items, first.payload.tools.items);
});
