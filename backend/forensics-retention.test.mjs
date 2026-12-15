import test from 'node:test';
import assert from 'node:assert/strict';
import { decideForensicsSourceCleanup, isExpectedForensicsSourcePrefix } from './forensics-retention.mjs';

const NOW = Date.parse('2026-12-15T00:00:00.000Z');
const ASSET = 'asset_22222222222222222222222222222222';

test('unscanned originals remain staged until the seven-day expiry', () => {
  const decision = decideForensicsSourceCleanup({
    assetStatus: 'uploaded', jobStatus: '', expiresAt: '2026-12-20T00:00:00.000Z', now: NOW,
  });
  assert.equal(decision.cleanup, false);
  assert.equal(decision.reason, 'within_retention');
});

test('completed and callback-failed jobs no longer need original chunks', () => {
  for (const jobStatus of ['completed', 'failed', 'cancelled', 'callback_failed']) {
    const decision = decideForensicsSourceCleanup({
      assetStatus: 'uploaded', jobStatus, expiresAt: '2027-01-01T00:00:00.000Z', now: NOW,
    });
    assert.equal(decision.cleanup, true, jobStatus);
    assert.equal(decision.expireActiveJob, false, jobStatus);
  }
});

test('expired incomplete upload sessions are frozen before source cleanup', () => {
  const decision = decideForensicsSourceCleanup({
    assetStatus: 'uploading', jobStatus: '', expiresAt: '2026-12-14T00:00:00.000Z', now: NOW,
  });
  assert.equal(decision.cleanup, true);
  assert.equal(decision.expireUploadSession, true);
  assert.equal(decision.expireActiveJob, false);
});

test('a cancellation-requested job remains active until the worker confirms it stopped', () => {
  const decision = decideForensicsSourceCleanup({
    assetStatus: 'uploaded', jobStatus: 'cancel_requested',
    expiresAt: '2027-01-01T00:00:00.000Z', now: NOW,
  });
  assert.equal(decision.cleanup, false);
  assert.equal(decision.expireActiveJob, false);
});

test('expired active jobs are cancelled before staged originals are removed', () => {
  const decision = decideForensicsSourceCleanup({
    assetStatus: 'uploaded', jobStatus: 'running', expiresAt: '2026-12-14T00:00:00.000Z', now: NOW,
  });
  assert.equal(decision.cleanup, true);
  assert.equal(decision.expireActiveJob, true);
  assert.equal(decision.reason, 'retention_expired');
});

test('expired cancellation-requested jobs are frozen and stopped before source cleanup', () => {
  const decision = decideForensicsSourceCleanup({
    assetStatus: 'uploaded', jobStatus: 'cancel_requested',
    expiresAt: '2026-12-14T00:00:00.000Z', now: NOW,
  });
  assert.equal(decision.cleanup, true);
  assert.equal(decision.expireActiveJob, true);
  assert.equal(decision.reason, 'retention_expired');
});

test('user deletion immediately qualifies staged originals for cleanup', () => {
  const decision = decideForensicsSourceCleanup({
    assetStatus: 'deleted', jobStatus: 'queued', expiresAt: '2027-01-01T00:00:00.000Z', now: NOW,
  });
  assert.equal(decision.cleanup, true);
  assert.equal(decision.expireActiveJob, true);
});

test('cleanup only accepts the exact deterministic per-asset source prefix', () => {
  assert.equal(isExpectedForensicsSourcePrefix('vdoai-media-originals/' + ASSET, ASSET), true);
  assert.equal(isExpectedForensicsSourcePrefix('vdoai-media-originals/' + ASSET + '/../reports', ASSET), false);
  assert.equal(isExpectedForensicsSourcePrefix('other/' + ASSET, ASSET), false);
});
