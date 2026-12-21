import test from "node:test";
import assert from "node:assert/strict";
import { reconcileWorkflowAlert } from "./workflow-alert.mjs";

const context = {
  repository: "FintechGuy71/FidesOrigin",
  workflow: "Production UI Verification",
  runId: "12345",
  token: "test-token",
};
const title = "生产巡检告警：Production UI Verification";

function mockGitHub(issues) {
  const calls = [];
  return {
    calls,
    fetchImpl: async (url, init = {}) => {
      calls.push({ url, init });
      if (url.endsWith("/issues?state=open&per_page=100")) return Response.json(issues);
      if (init.method === "POST" && url.endsWith("/issues")) return Response.json({ number: 88 }, { status: 201 });
      if (init.method === "POST" || init.method === "PATCH") return Response.json(init.method === "PATCH" ? { state: "closed" } : { id: 1 });
      throw new Error(`Unexpected request: ${init.method || "GET"} ${url}`);
    },
  };
}

test("a failure creates one generic repository alert without credentials or user content", async () => {
  const mock = mockGitHub([]);
  const result = await reconcileWorkflowAlert({ ...context, status: "failure", fetchImpl: mock.fetchImpl });
  assert.equal(result.action, "created");
  assert.equal(result.issueNumber, 88);
  assert.equal(mock.calls.length, 2);
  const request = mock.calls[1];
  assert.equal(request.init.method, "POST");
  assert.equal(request.init.headers.Authorization, "Bearer test-token");
  const body = JSON.parse(request.init.body);
  assert.equal(body.title, title);
  assert.match(body.body, /actions\/runs\/12345/);
  assert.doesNotMatch(JSON.stringify(body), /test-token|address|email|cookie/i);
});

test("a repeated failure updates the existing alert instead of creating duplicates", async () => {
  const mock = mockGitHub([{ number: 41, title }, { number: 42, title, pull_request: { url: "https://example.com" } }]);
  const result = await reconcileWorkflowAlert({ ...context, status: "failure", fetchImpl: mock.fetchImpl });
  assert.equal(result.action, "updated");
  assert.equal(result.issueNumber, 41);
  assert.equal(mock.calls.length, 2);
  assert.match(mock.calls[1].url, /\/issues\/41\/comments$/);
});

test("a scheduled success cannot clear an outstanding release failure", async () => {
  const failure = mockGitHub([]);
  await reconcileWorkflowAlert({ ...context, release: true, status: "failure", fetchImpl: failure.fetchImpl });
  const issue = { number: 17, title: JSON.parse(failure.calls[1].init.body).title };
  const mock = mockGitHub([issue]);
  const regular = await reconcileWorkflowAlert({ ...context, status: "success", fetchImpl: mock.fetchImpl });
  assert.equal(regular.action, "healthy");
  assert.equal(mock.calls.length, 1);
  const release = await reconcileWorkflowAlert({ ...context, release: true, status: "success", fetchImpl: mock.fetchImpl });
  assert.equal(release.action, "closed");
  assert.equal(release.issueNumber, 17);
});

test("recovery comments once and closes the matching alert", async () => {
  const mock = mockGitHub([{ number: 41, title }]);
  const result = await reconcileWorkflowAlert({ ...context, status: "success", fetchImpl: mock.fetchImpl });
  assert.equal(result.action, "closed");
  assert.equal(mock.calls.length, 3);
  assert.equal(mock.calls[2].init.method, "PATCH");
  assert.deepEqual(JSON.parse(mock.calls[2].init.body), { state: "closed" });
});

test("healthy runs without an open alert are read-only", async () => {
  const mock = mockGitHub([]);
  const result = await reconcileWorkflowAlert({ ...context, status: "success", fetchImpl: mock.fetchImpl });
  assert.equal(result.action, "healthy");
  assert.equal(mock.calls.length, 1);
  assert.equal(mock.calls[0].init.method, "GET");
});

test("invalid context and unsupported states never make writes", async () => {
  const mock = mockGitHub([]);
  await assert.rejects(reconcileWorkflowAlert({ ...context, repository: "bad", status: "failure", fetchImpl: mock.fetchImpl }), /Invalid repository/);
  assert.equal(mock.calls.length, 0);
  assert.deepEqual(await reconcileWorkflowAlert({ ...context, status: "cancelled", fetchImpl: mock.fetchImpl }), { action: "skipped" });
  assert.equal(mock.calls.length, 0);
});

test("API failures are explicit and do not expose the token", async () => {
  const fetchImpl = async () => new Response("denied", { status: 403 });
  await assert.rejects(
    reconcileWorkflowAlert({ ...context, status: "failure", fetchImpl }),
    error => error.message === "GitHub alert API returned 403" && !error.message.includes(context.token),
  );
});

test("production alert serializes issue edits and reports only the completed verification result", async () => {
  const { readFileSync } = await import("node:fs");
  const workflow = readFileSync(new URL("../../../.github/workflows/production-ui-verification.yml", import.meta.url), "utf8");
  assert.match(workflow, /needs: verify/);
  assert.ok(workflow.includes("ALERT_RELEASE: ${{ github.event_name == 'push' }}"));
  assert.match(workflow, /group: production-ui-alert\s+cancel-in-progress: false/);
  // A later UI failure still opens an alert. Missing regional evidence alone
  // must never close a previous incident as recovered.
  assert.ok(workflow.includes("health_status: ${{ steps.health.outputs.health_status }}"));
  assert.match(workflow, /needs\.verify\.result == 'failure' \|\|\s*\(needs\.verify\.result == 'success' && needs\.verify\.outputs\.health_status == 'passed'\)/);
  assert.match(workflow, /ALERT_STATUS:\s*\$\{\{\s*needs\.verify\.result\s*\}\}/);
  assert.doesNotMatch(workflow, /ALERT_STATUS:.*failure\(\)/);
});
