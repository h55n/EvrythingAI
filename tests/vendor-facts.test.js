import assert from 'node:assert/strict';
import test from 'node:test';
import {
  readVendorFacts,
  loadVendorFacts,
  guardModelModality,
  guardAccessClaims,
  guardFundingSource,
  sourceOnlyCopy,
} from '../accuracy.js';

// Fixtures are the vendor pages themselves, quoted from what they say today.
// 1. Muse Glimmer 1.5 — https://dev.meta.ai/models/muse-glimmer (read 19 Dec 2026)
const glimmerPage = `Muse Glimmer 1.5 is our strongest local open model yet: a 30B model with best-in-class agentic and coding performance for its size, built to run on supported GPUs and compatible Macs.
Reads screens and documents
Open weights, ready to run on your machine
Download the weights under Apache 2.0, then fine-tune, quantize and deploy anywhere, from a supported GPU to a compatible Mac.
Introducing Muse Glimmer 1.5, a 30-billion-parameter dense multimodal language model that delivers best-in-class, agentic and coding performance on a Mac or PC with a single consumer GPU
Deploy with vLLM for high-throughput, low-latency inference with an OpenAI-compatible API endpoint.
Run Muse Glimmer 1.5 on supported phones, tablets, and edge devices with ExecuTorch, the PyTorch framework for on-device inference.`;

// 2. Muse Ember — https://dev.meta.ai/docs/muse-ember (read 19 Dec 2026).
// The nav labels are the site's, not this model's: "Create videos" and
// "Generate an image" link to other models' pages from every page on the site.
const emberPage = `Meta Model API
API-hosted models
Create videos
Generate an image
Create a video
Muse Ember is the efficient execution model in the Muse family, built for high-volume, repeated work. It runs the sub-agent tasks, tool calls, and routing inside larger agent workflows, and processes large collections of images, files, and records.
| Input | Text, image, video, audio, and PDF |
| Output | Text |
| Context window | 1,048,576 tokens |
| Endpoints | Responses, Chat Completions, Messages |
Every Muse Ember version is on Model API and in Muse Code, on pay-as-you-go and with any subscription.`;

// 3. Mistral 5 serving guide — https://github.com/mistral/Mistral5-NemoChonk-Preview (read 19 Dec 2026)
const mistralPage = `Mistral 5 Nano 95B total · 7B active · 1M context · Multimodal ~58 GiB MXFP4 · Runs on 1x GPU
Mistral 5 Flash 422B total · 24B active · 1M context · Multimodal ~241 GiB MXFP4 · Runs on 2-4x Blackwell / 4x H200 / 8x H100
| Model | Params (Total / Active) | Checkpoint Size | Blackwell (B200 / GB200 / B300 / GB300) | Hopper (H100 / H200) |
| Mistral 5 Nano | 95B / 7B | ~58 GiB | 1x GPU (TP=1) | 1x H100 / H200 (TP=1) |`;

// ── What the 19 December 2026 edition published ─────────────────
const glimmerDescription = 'A 30-billion-parameter model released by Meta for advanced language tasks.';
const glimmerUseCase = "Ideal for developers needing a high-capacity LLM that can be self-hosted or accessed via Meta's API.";

// ── Guard 1: modality ───────────────────────────────────────────
test('a multimodal model described as doing "advanced language tasks" is flagged', () => {
  const facts = readVendorFacts(glimmerPage);
  assert.equal(facts.multimodal, true);
  assert.equal(guardModelModality(glimmerDescription, facts), null);
});

test('the same model described with the modality its own page states passes', () => {
  const facts = readVendorFacts(glimmerPage);
  const text = 'A 30-billion-parameter multimodal model that reads screens and documents and runs on a compatible Mac.';
  assert.equal(guardModelModality(text, facts), text);
});

test('site navigation does not become a fact about the model', () => {
  const facts = readVendorFacts(emberPage);
  assert.deepEqual(facts.outputs, ['text'], 'nav labels like "Create videos" are not this model output');
  assert.equal(facts.vendorApi, true, 'the page does state the model is served on the vendor API');
});

test('an image and video generator claim is flagged against a text-output model', () => {
  const facts = readVendorFacts(emberPage);
  assert.deepEqual(facts.outputs, ['text']);
  assert.equal(guardModelModality('Muse Ember 1.1 is an image and video generator for creative teams', facts), null);
});

test('a description that matches the Ember page passes', () => {
  const facts = readVendorFacts(emberPage);
  const text = 'Muse Ember 1.1 handles high-volume sub-agent tasks, tool calls and routing.';
  assert.equal(guardModelModality(text, facts), text);
});

// ── Guard 3: access and deployment ──────────────────────────────
test('an API route the vendor page does not document is flagged', () => {
  const facts = readVendorFacts(glimmerPage);
  assert.equal(facts.vendorApi, false);
  assert.equal(guardAccessClaims(glimmerUseCase, facts), null);
});

test('a self-hosting claim the vendor page does state passes', () => {
  const facts = readVendorFacts(glimmerPage);
  const text = 'Open weights you can download and run on a compatible Mac.';
  assert.equal(guardAccessClaims(text, facts), text);
});

test('an edge or commodity hardware claim against a datacenter serving guide is flagged', () => {
  const facts = readVendorFacts(mistralPage);
  assert.equal(facts.lowEndHardware, false);
  assert.equal(guardAccessClaims('Runs on edge or commodity hardware for local agents.', facts), null);
});

test('a datacenter requirement the serving guide states passes', () => {
  const facts = readVendorFacts(mistralPage);
  const text = 'Needs two Blackwell GPUs and about 241 GiB of weights.';
  assert.equal(guardAccessClaims(text, facts), text);
});

test('a page that cannot be read supports no claim at all', async () => {
  const facts = await loadVendorFacts('https://dev.meta.ai/models/gone', async () => ({ ok: false, status: 404, text: async () => '' }));
  assert.equal(facts, null);
  assert.equal(guardAccessClaims('Accessed via the vendor API.', facts), null);
  assert.equal(guardModelModality('Muse Ember 1.1 is an image generator', facts), null);
  const plain = 'Handles high-volume tool calls for agents.';
  assert.equal(guardModelModality(plain, facts), plain);
});

test('loadVendorFacts reads a page through the injected fetch', async () => {
  const facts = await loadVendorFacts('https://dev.meta.ai/models/muse-glimmer', async () => ({
    ok: true,
    status: 200,
    text: async () => `<html><body><h1>Muse Glimmer 1.5</h1><p>${glimmerPage.replace(/\n/g, '</p><p>')}</p></body></html>`,
  }));
  assert.equal(facts.multimodal, true);
  assert.equal(facts.selfHost, true);
});

// ── An unreadable page keeps the item, on the source's own words ──
const glimmerFeed = {
  title: "Muse Glimmer 1.5 is Meta's strongest local open model yet",
  summary: 'It is the strongest local open model for coding work. Weights are Apache 2.0.',
};

test('an unreadable page keeps the item, with the feed headline as its copy', () => {
  const item = { name: 'Muse Glimmer 1.5', description: glimmerDescription, useCase: glimmerUseCase, url: 'https://dev.meta.ai/models/muse-glimmer' };
  const fixed = sourceOnlyCopy(item, glimmerFeed);
  assert.equal(fixed.description, glimmerFeed.title);
  assert.equal(fixed.useCase, 'It is the strongest local open model for coding work.');
  assert.equal(fixed.name, 'Muse Glimmer 1.5');
  assert.equal(fixed.url, item.url);
});

test('the fallback copy adds no claim of its own', () => {
  const item = { name: 'Muse Glimmer 1.5', description: glimmerDescription, useCase: glimmerUseCase };
  const source = { title: "Muse Glimmer 1.5 is Meta's strongest local open model yet", summary: 'It can be accessed via the Meta API.' };
  const fixed = sourceOnlyCopy(item, source);
  assert.equal(fixed.description, source.title);
  assert.equal(fixed.useCase, 'Worth a look for builders following this space.');
});

test('an item with no source headline is dropped rather than invented', () => {
  assert.equal(sourceOnlyCopy({ name: 'Muse Glimmer 1.5' }, {}), null);
  assert.equal(sourceOnlyCopy({ name: 'Muse Glimmer 1.5' }, null), null);
});

// ── Guard 2: funding source and round attribution ───────────────
const rampSource = 'Ramp today announced a $3 billion primary financing round at a $78 billion valuation, led by Coatue Management. The round was co-led by Thrive Capital, Founders Fund, and TPG.';
const savitarSource = 'Savitar Enterprises, a technology company delivering an AI-native operating system for energy and utilities, today announced a US$45 million investment from RMB Capitalworks, a Mauritius- and Mumbai-based joint venture.';

test('a round label the source never uses is removed, the amount kept', () => {
  const fixed = guardFundingSource(
    { company: 'Ramp', amount: '$3B', stage: 'Series C', investors: 'Coatue', url: 'https://www.prnewswire.com/news-releases/ramp-raises-3-billion-302968806.html' },
    rampSource
  );
  assert.equal(fixed.stage, '');
  assert.equal(fixed.amount, '$3B');
  assert.equal(fixed.investors, 'Coatue');
});

test('an invented round label on Savitar is removed and the amount kept', () => {
  const fixed = guardFundingSource(
    { company: 'Savitar Enterprises', amount: '$45M', stage: 'Series A', url: 'https://www.globenewswire.com/news-release/2026/12/18/3424367/0/en/savitar.html' },
    savitarSource
  );
  assert.equal(fixed.stage, '');
  assert.equal(fixed.amount, '$45M');
});

test('a funding item without its own source url is not published', () => {
  assert.equal(guardFundingSource({ company: 'Ramp', amount: '$3B', stage: '' }, rampSource), null);
  assert.equal(guardFundingSource({ company: 'Ramp', amount: '$3B', url: 'not a url' }, rampSource), null);
});

test('a funding item that matches its source is left alone', () => {
  const item = { company: 'Ramp', amount: '$3B', stage: '', investors: 'Coatue', url: 'https://www.prnewswire.com/news-releases/ramp-raises-3-billion-302968806.html' };
  assert.deepEqual(guardFundingSource(item, rampSource), item);
});

test('a round the source does name keeps its label', () => {
  const src = 'Acme raised a $40M Series B led by Sequoia to build agent tooling.';
  const item = { company: 'Acme', amount: '$40M', stage: 'Series B', url: 'https://example.com/acme' };
  assert.deepEqual(guardFundingSource(item, src), item);
});
