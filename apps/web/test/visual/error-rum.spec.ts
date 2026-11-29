import { expect, test } from "@playwright/test";
import { buildErrorPayload } from "../../lib/error-rum";

test("client error telemetry contains only a category and normalized path", () => {
  expect(buildErrorPayload("runtime", new URL("https://fidesorigin.com/demo?address=0xprivate#secret"))).toEqual({
    domain: "fidesorigin.com", name: "Client Error", url: "https://fidesorigin.com/demo", interactive: false,
    props: { kind: "runtime", path: "/demo" },
  });
});

test("client error telemetry rejects arbitrary categories and never accepts messages or stacks", () => {
  expect(buildErrorPayload("private stack", new URL("https://fidesorigin.com/"))).toBeNull();
  expect(JSON.stringify(buildErrorPayload("unhandledrejection", new URL("https://fidesorigin.com/")))).not.toMatch(/message|stack|reason|query|hash/);
});
