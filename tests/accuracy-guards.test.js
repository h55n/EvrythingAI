import assert from 'node:assert/strict';
import test from 'node:test';
import { hasUnsupportedModalityClaim, guardModalities, fundingSpansRounds, guardFundingRound } from '../accuracy.js';

// The 17 December 2026 edition called Muse Ember 1.1 an image/video generator.
// Meta's docs list multimodal input with text-only output, and the feed item only
// ever said it processes images, files and records.
const museItem = "Meta's Muse Ember 1.1 model powers high-volume agent work, processing large collections of images, files and records.";

test('a model called an image generator is flagged when the item only says it processes images', () => {
  assert.equal(hasUnsupportedModalityClaim('Muse Ember 1.1 is an image and video generator for creative teams', museItem), true);
});

test('a model said to generate video is flagged when the item never says it does', () => {
  assert.equal(hasUnsupportedModalityClaim('Ember turns a text prompt into short video clips', museItem), true);
});

test('describing a model as processing images is not a capability claim', () => {
  assert.equal(hasUnsupportedModalityClaim('Ember handles large batches of images and records at low cost', museItem), false);
});

test('a generation claim the item itself makes is left alone', () => {
  const src = 'Muse Studio is a text-to-image model that generates images from prompts.';
  assert.equal(hasUnsupportedModalityClaim('Muse Studio generates images from prompts', src), false);
});

test('the guarded text falls back to the source sentence, and to null when there is none', () => {
  assert.equal(guardModalities('Muse Ember 1.1 is an image generator', museItem), museItem);
  assert.equal(guardModalities('Muse Ember 1.1 is an image generator', ''), null);
});

// The same edition labelled All Purpose's whole $180M as a Series A; the reporting
// says the $180M came across three rounds and NEA led only the latest Series A.
const allPurpose = "The company raised $180 million. The Wall Street Journal reported that the company raised the capital over three rounds. The most recent Series A raise was led by NEA.";

test('a total raised across several rounds is not labelled with one round', () => {
  assert.equal(fundingSpansRounds(allPurpose).multi, true);
  const fixed = guardFundingRound({ company: 'All Purpose', amount: '$180M', stage: 'Series A' }, allPurpose);
  assert.equal(fixed.amount, '$180M');
  assert.equal(fixed.stage, 'across three rounds');
});

test('a total that names several rounds with no single one tying it down drops the round label', () => {
  const src = 'Acme has raised $60M in total across a seed round and a Series A led by Sequoia.';
  assert.equal(guardFundingRound({ company: 'Acme', amount: '$60M', stage: 'Series A' }, src).stage, '');
});

test('a story that only mentions an earlier round keeps the round it names', () => {
  const src = 'Acme raised a seed round in 2025 and has now closed a Series A led by Sequoia.';
  assert.equal(guardFundingRound({ company: 'Acme', amount: '$40M', stage: 'Series A' }, src).stage, 'Series A');
});

test('a single-round raise keeps its round', () => {
  const src = 'Acme raised a $40M Series B led by Sequoia to build agent tooling.';
  const item = { company: 'Acme', amount: '$40M', stage: 'Series B' };
  assert.deepEqual(guardFundingRound(item, src), item);
});

test('a stage that is not a round name is left alone', () => {
  const item = { company: 'All Purpose', amount: '$180M', stage: 'growth round' };
  assert.equal(guardFundingRound(item, allPurpose).stage, 'growth round');
});
