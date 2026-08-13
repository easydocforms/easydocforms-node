import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, beforeEach, test } from "node:test";

import {
  APIError,
  AuthenticationError,
  Client,
  EasyDocFormsError,
  NotFoundError,
  PDFPendingError,
  PermissionDeniedError,
  RateLimitError,
  VERSION,
} from "../index.js";

let server;
let baseUrl;
let routes;
let requests;

before(async () => {
  server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const body = chunks.length ? Buffer.concat(chunks) : null;
      const record = { method: req.method, path: req.url, headers: req.headers, body };
      requests.push(record);
      const route = routes[`${req.method} ${req.url}`];
      let status = 404;
      let payload = { error: `no handler for ${req.method} ${req.url}` };
      if (route) {
        [status, payload] = typeof route === "function" ? route(record) : route;
      }
      const raw = payload instanceof Uint8Array ? payload : JSON.stringify(payload);
      res.writeHead(status);
      res.end(raw);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(() => server.close());

beforeEach(() => {
  routes = {};
  requests = [];
});

function client() {
  return new Client("edfk_live_testkey", { baseUrl });
}

test("constructor requires an api key", () => {
  assert.throws(() => new Client(""), TypeError);
});

test("ping sends auth headers and parses", async () => {
  routes["GET /ping"] = [200, { org_id: "org_1", key_name: "prod", scopes: ["imports:write"] }];
  const pong = await client().ping();
  assert.equal(pong.org_id, "org_1");
  const headers = requests.at(-1).headers;
  assert.equal(headers.authorization, "Bearer edfk_live_testkey");
  assert.equal(headers["user-agent"], `easydocforms-node/${VERSION}`);
});

test("createImport compacts nils and maps camelCase to snake_case", async () => {
  routes["POST /imports"] = [202, { import_id: "imp_1", status: "queued" }];
  const result = await client().createImport({
    pdfUrl: "https://example.com/intake.pdf",
    filename: "intake.pdf",
    blankFormAttestation: true,
  });
  assert.equal(result.import_id, "imp_1");
  const sent = JSON.parse(requests.at(-1).body);
  assert.deepEqual(sent, {
    pdf_url: "https://example.com/intake.pdf",
    filename: "intake.pdf",
    blank_form_attestation: true,
  });
});

test("waitForImport polls to terminal", async () => {
  let calls = 0;
  routes["GET /imports/imp_1"] = () => {
    calls += 1;
    return [
      200,
      { import_id: "imp_1", status: calls < 3 ? "processing" : "succeeded", template_id: "tpl_1" },
    ];
  };
  const job = await client().waitForImport("imp_1", { pollIntervalMs: 5 });
  assert.equal(job.status, "succeeded");
  assert.equal(calls, 3);
});

test("waitForImport returns failed without throwing", async () => {
  routes["GET /imports/imp_1"] = [200, { import_id: "imp_1", status: "failed", error: "bad pdf" }];
  const job = await client().waitForImport("imp_1", { pollIntervalMs: 5 });
  assert.equal(job.error, "bad pdf");
});

test("waitForImport times out", async () => {
  routes["GET /imports/imp_1"] = [200, { import_id: "imp_1", status: "processing" }];
  await assert.rejects(
    client().waitForImport("imp_1", { pollIntervalMs: 5, timeoutMs: 20 }),
    (error) => error instanceof EasyDocFormsError && /timed out/.test(error.message),
  );
});

test("listTemplates unwraps the array", async () => {
  routes["GET /templates"] = [200, { templates: [{ template_id: "tpl_1" }] }];
  const templates = await client().listTemplates();
  assert.equal(templates[0].template_id, "tpl_1");
});

test("createFillLink maps params", async () => {
  routes["POST /fill-links"] = [
    201,
    { fill_link_id: "fl_1", url: "https://form.easydocforms.com/f/Ab12Cd" },
  ];
  const link = await client().createFillLink({ templateId: "tpl_1", externalRef: "visit-42" });
  assert.match(link.url, /\/f\//);
  assert.deepEqual(JSON.parse(requests.at(-1).body), {
    template_id: "tpl_1",
    external_ref: "visit-42",
  });
});

test("downloadSubmissionPdf returns raw bytes with pdf accept header", async () => {
  routes["GET /submissions/sub_1/pdf"] = [200, new TextEncoder().encode("%PDF-1.7 fake")];
  const data = await client().downloadSubmissionPdf("sub_1");
  assert.equal(Buffer.from(data).toString(), "%PDF-1.7 fake");
  assert.equal(requests.at(-1).headers.accept, "application/pdf");
});

test("pdf-link pending rejects with typed error", async () => {
  routes["GET /submissions/sub_1/pdf-link"] = [
    409,
    { error: "not frozen yet", completed_pdf_status: "pending", hint: "use /pdf" },
  ];
  await assert.rejects(client().getSubmissionPdfLink("sub_1"), (error) => {
    assert.ok(error instanceof PDFPendingError);
    assert.equal(error.statusCode, 409);
    assert.equal(error.completedPdfStatus, "pending");
    return true;
  });
});

test("error hierarchy", async () => {
  const cases = [
    [401, { error: "invalid API key" }, AuthenticationError, undefined],
    [403, { error: "missing scope", code: "SCOPE_REQUIRED" }, PermissionDeniedError, "SCOPE_REQUIRED"],
    [404, { error: "not found" }, NotFoundError, undefined],
    [429, { error: "rate limited" }, RateLimitError, undefined],
  ];
  for (const [status, payload, expectedClass, expectedCode] of cases) {
    routes["GET /ping"] = [status, payload];
    await assert.rejects(client().ping(), (error) => {
      assert.ok(error instanceof expectedClass, `status ${status}`);
      assert.equal(error.statusCode, status);
      assert.equal(error.code, expectedCode);
      return true;
    });
  }
  routes["GET /ping"] = [502, new TextEncoder().encode("upstream exploded")];
  await assert.rejects(client().ping(), (error) => {
    assert.ok(error instanceof APIError);
    assert.equal(error.message, "HTTP 502");
    return true;
  });
});

test("path traversal is escaped", async () => {
  routes["GET /submissions/..%2F..%2Fadmin"] = [404, { error: "not found" }];
  await assert.rejects(client().getSubmission("../../admin"), NotFoundError);
  assert.equal(requests.at(-1).path, "/submissions/..%2F..%2Fadmin");
});

test("webhook lifecycle", async () => {
  routes["POST /webhooks"] = [
    201,
    { webhook: { webhook_id: "wh_1" }, secret: "whsec_onetime" },
  ];
  routes["GET /webhooks"] = [200, { webhooks: [{ webhook_id: "wh_1" }] }];
  routes["POST /webhooks/wh_1/test"] = [200, { delivered: true, status_code: 200 }];
  routes["DELETE /webhooks/wh_1"] = [200, { deleted: true, webhook_id: "wh_1" }];

  const c = client();
  const created = await c.createWebhook({
    url: "https://partner.example.com/hooks",
    events: ["submission.created"],
  });
  assert.equal(created.secret, "whsec_onetime");
  assert.deepEqual(JSON.parse(requests.at(-1).body).events, ["submission.created"]);
  assert.equal((await c.listWebhooks())[0].webhook_id, "wh_1");
  assert.equal((await c.testWebhook("wh_1")).delivered, true);
  assert.equal((await c.deleteWebhook("wh_1")).deleted, true);
});
