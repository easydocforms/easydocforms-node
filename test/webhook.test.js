import assert from "node:assert/strict";
import { test } from "node:test";

import {
  SignatureVerificationError,
  constructEvent,
  signWebhookPayload,
  verifyWebhook,
} from "../index.js";

// The cross-implementation vector: computed independently against the
// documented contract and shared with the Go, Ruby, and Python SDK test
// suites. Guards against this SDK and the backend agreeing with each other
// while both drift from the spec.
const SECRET = "whsec_c2VjcmV0LXZhbHVlLWZvci10ZXN0aW5n";
const BODY =
  '{"event":"test","timestamp":"2026-08-12T12:00:00Z","org_id":"org_123","data":{"webhook_id":"wh_abc"}}';
const HEADER =
  "t=1755000000,v1=37384cec643ffa7f925b618b0900d9eb24d4f6e25194d652453e5401b106ee7f";
const SIGNED_AT = 1_755_000_000;

function verify(overrides = {}) {
  return verifyWebhook({
    payload: BODY,
    header: HEADER,
    secret: SECRET,
    now: SIGNED_AT + 60,
    ...overrides,
  });
}

test("cross-implementation vector verifies", () => {
  assert.equal(verify(), true);
});

test("sign matches the vector", () => {
  assert.equal(
    signWebhookPayload({ payload: BODY, secret: SECRET, timestamp: SIGNED_AT }),
    HEADER,
  );
});

test("bytes payload accepted", () => {
  assert.equal(verify({ payload: new TextEncoder().encode(BODY) }), true);
});

test("tampered body rejected", () => {
  assert.throws(
    () => verify({ payload: '{"event":"forged"}' }),
    SignatureVerificationError,
  );
});

test("tampered timestamp rejected", () => {
  assert.throws(
    () => verify({ header: HEADER.replace("t=1755000000", "t=1755000001") }),
    SignatureVerificationError,
  );
});

test("wrong secret rejected", () => {
  assert.throws(() => verify({ secret: "whsec_different" }), SignatureVerificationError);
});

test("expired timestamps rejected both directions", () => {
  assert.throws(() => verify({ now: SIGNED_AT + 360 }), /tolerance/);
  assert.throws(() => verify({ now: SIGNED_AT - 360 }), /tolerance/);
});

test("tolerance is configurable", () => {
  assert.equal(verify({ now: SIGNED_AT + 360, toleranceSeconds: 600 }), true);
  assert.throws(
    () => verify({ now: SIGNED_AT + 120, toleranceSeconds: 60 }),
    SignatureVerificationError,
  );
});

test("malformed headers rejected", () => {
  for (const header of ["", "t=1755000000", "v1=abc", "t=soon,v1=abc", null, undefined]) {
    assert.throws(() => verify({ header }), SignatureVerificationError, String(header));
  }
});

test("multiple v1 signatures, any match passes", () => {
  const rotated = `t=${SIGNED_AT},v1=${"ab".repeat(32)},v1=37384cec643ffa7f925b618b0900d9eb24d4f6e25194d652453e5401b106ee7f`;
  assert.equal(verify({ header: rotated }), true);
});

test("unknown header items ignored", () => {
  const header = `t=${SIGNED_AT},v0=legacy,v1=37384cec643ffa7f925b618b0900d9eb24d4f6e25194d652453e5401b106ee7f`;
  assert.equal(verify({ header }), true);
});

test("constructEvent returns the parsed envelope", () => {
  const event = constructEvent({
    payload: BODY,
    header: HEADER,
    secret: SECRET,
    now: SIGNED_AT,
  });
  assert.equal(event.event, "test");
  assert.equal(event.org_id, "org_123");
  assert.equal(event.data.webhook_id, "wh_abc");
});

test("constructEvent rejects before parsing", () => {
  assert.throws(
    () =>
      constructEvent({
        payload: '{"event":"forged"}',
        header: HEADER,
        secret: SECRET,
        now: SIGNED_AT,
      }),
    SignatureVerificationError,
  );
});

test("sign and verify round trip", () => {
  const payload = '{"event":"submission.created","data":{"submission_id":"sub_1"}}';
  const header = signWebhookPayload({ payload, secret: "whsec_roundtrip" });
  assert.equal(verifyWebhook({ payload, header, secret: "whsec_roundtrip" }), true);
});
