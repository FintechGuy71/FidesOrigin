#!/usr/bin/env node
/* Repository-native production alerts. No user content or secrets in issue bodies. */
import path from "node:path";
import { fileURLToPath } from "node:url";

const TITLE_PREFIX = "生产巡检告警：";

async function api(fetchImpl, url, token, method = "GET", body) {
  const response = await fetchImpl(url, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`GitHub alert API returned ${response.status}`);
  return response.json();
}

export async function reconcileWorkflowAlert({ status, repository, workflow, runId, token, release = false, fetchImpl = fetch }) {
  if (!["success", "failure"].includes(status)) return { action: "skipped" };
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository || "")) throw new Error("Invalid repository");
  if (!workflow || !/^\d+$/.test(runId || "") || !token) throw new Error("Incomplete workflow alert context");

  const base = `https://api.github.com/repos/${repository}`;
  const title = `${TITLE_PREFIX}${workflow}${release ? " · Release" : ""}`;
  const runUrl = `https://github.com/${repository}/actions/runs/${runId}`;
  const issues = await api(fetchImpl, `${base}/issues?state=open&per_page=100`, token);
  if (!Array.isArray(issues)) throw new Error("Unexpected issue list response");
  const existing = issues.find(issue => !issue.pull_request && issue.title === title && Number.isSafeInteger(issue.number));
  const message = [
    status === "failure" ? "生产自动巡检失败，请查看运行记录。" : "生产自动巡检已恢复，关闭此告警。",
    `工作流：${workflow}`,
    `运行记录：${runUrl}`,
    "此告警只包含运行状态，不包含访问者内容或凭证。",
  ].join("\n\n");

  if (status === "failure") {
    if (existing) {
      await api(fetchImpl, `${base}/issues/${existing.number}/comments`, token, "POST", { body: message });
      return { action: "updated", issueNumber: existing.number, runUrl };
    }
    const issue = await api(fetchImpl, `${base}/issues`, token, "POST", { title, body: message });
    return { action: "created", issueNumber: issue.number, runUrl };
  }
  if (existing) {
    await api(fetchImpl, `${base}/issues/${existing.number}/comments`, token, "POST", { body: message });
    await api(fetchImpl, `${base}/issues/${existing.number}`, token, "PATCH", { state: "closed" });
    return { action: "closed", issueNumber: existing.number, runUrl };
  }
  return { action: "healthy", runUrl };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = await reconcileWorkflowAlert({
      status: process.env.ALERT_STATUS,
      release: process.env.ALERT_RELEASE === "true",
      repository: process.env.GITHUB_REPOSITORY,
      workflow: process.env.GITHUB_WORKFLOW,
      runId: process.env.GITHUB_RUN_ID,
      token: process.env.GITHUB_TOKEN,
    });
    console.log(JSON.stringify(result));
  } catch (error) {
    console.error(`Production alert delivery failed: ${error.message}`);
    process.exit(1);
  }
}
