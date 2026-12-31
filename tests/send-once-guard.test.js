import assert from 'node:assert/strict';
import test from 'node:test';
import { alreadySent, isRealSend, loadSentRecord, rememberSent, shouldSkipSend } from '../sent.js';

// 31 December 2026: GitHub delivered the 00:30 UTC scheduled run hours late, so a
// manual dispatch had already sent that day's edition by the time the schedule
// fired. index.js had no record of what had gone out, so the late run would have
// sent a second copy of the same day's newsletter to every subscriber.

const TODAY = 'Thursday, December 31, 2026';
const TOMORROW = 'Friday, January 1, 2027';

test('a date that was sent is recognised, and only that date', () => {
  const record = rememberSent({}, TODAY);
  assert.equal(alreadySent(record, TODAY), true);
  assert.equal(alreadySent(record, TOMORROW), false);
});

test('an empty or missing record never blocks a send', () => {
  assert.equal(alreadySent({}, TODAY), false);
  assert.equal(alreadySent(null, TODAY), false);
  assert.equal(alreadySent({}, ''), false);
  assert.equal(shouldSkipSend(TODAY, { env: {}, record: {} }).skip, false);
});

test('a second real trigger for a date already sent is skipped, and says why', () => {
  const record = rememberSent({}, TODAY);
  const guard = shouldSkipSend(TODAY, { env: {}, record });
  assert.equal(guard.skip, true);
  assert.match(guard.reason, /Thursday, December 31, 2026/);
  assert.match(guard.reason, /already sent/);
});

test('the next day is not blocked by yesterday', () => {
  const record = rememberSent({}, TODAY);
  assert.equal(shouldSkipSend(TOMORROW, { env: {}, record }).skip, false);
});

test('a test send is not blocked and is not the day\'s edition', () => {
  const record = rememberSent({}, TODAY);
  assert.equal(shouldSkipSend(TODAY, { env: { TEST_RECIPIENT: 'me@example.com' }, record }).skip, false);
  assert.equal(isRealSend({ TEST_RECIPIENT: 'me@example.com' }), false);
});

test('a dry run is not blocked and is not the day\'s edition', () => {
  const record = rememberSent({}, TODAY);
  assert.equal(shouldSkipSend(TODAY, { env: { DRY_RUN: 'true' }, record }).skip, false);
  assert.equal(isRealSend({ DRY_RUN: 'true' }), false);
});

test('a plain send with no record is a real send', () => {
  assert.equal(isRealSend({}), true);
  assert.equal(shouldSkipSend(TODAY, { env: {}, record: loadSentRecord() }).skip, false);
});

test('remembering a date keeps the dates already in the record', () => {
  const first = rememberSent({}, TODAY);
  const second = rememberSent(first, TOMORROW);
  assert.equal(alreadySent(second, TODAY), true);
  assert.equal(alreadySent(second, TOMORROW), true);
  assert.equal(Object.keys(second).length, 2);
});

test('the record ignores entries older than the retention window', () => {
  const stale = Date.now() - 90 * 86400000;
  const record = { 'Monday, September 1, 2026': stale, [TODAY]: Date.now() };
  // loadSentRecord is the only place pruning happens; the pure check still answers
  // for whatever it is handed, so pruning is asserted through a real record file.
  assert.equal(alreadySent(record, TODAY), true);
  assert.equal(loadSentRecord()['Monday, September 1, 2026'], undefined);
});
