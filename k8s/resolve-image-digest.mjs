#!/usr/bin/env node
// k8s/resolve-image-digest.mjs
//
// Resolve the placeholder image digest used by k8s/deployment.yaml,
// k8s/cronjob.yaml and k8s/kustomization.yaml, and fail closed when the
// placeholder is still present.
//
// The script NEVER invents a digest: either it resolves one from a registry
// or it uses the exact digest the operator supplied.
//
// Usage:
//   node k8s/resolve-image-digest.mjs --check
//       Verify that no placeholder digest is left in the manifests.
//       Exit code 1 lists every file that still contains a placeholder.
//
//   node k8s/resolve-image-digest.mjs --resolve --digest sha256:<64 hex>
//       Pin the digest the operator resolved elsewhere.
//
//   node k8s/resolve-image-digest.mjs --resolve --registry <host> \
//        --repo <org>/<name> --tag <tag>
//       Resolve the digest from an OCI registry (Docker Hub, GHCR, ECR, ...)
//       and pin it. Optional auth: REGISTRY_USERNAME / REGISTRY_PASSWORD.
//
//   node k8s/resolve-image-digest.mjs --apply
//       Run --check and then "kubectl apply -k k8s/".

import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const HERE = dirname(fileURLToPath(import.meta.url));

// Placeholders that must never survive into a deployed manifest.
const PLACEHOLDERS = [
  "sha256:REPLACE_WITH_REAL_IMAGE_DIGEST",
  "REPLACE_WITH_REAL_IMAGE_DIGEST",
  "sha256:${IMAGE_DIGEST}",
  "${IMAGE_DIGEST}",
];

// Files that carry the image reference.
const TARGETS = ["kustomization.yaml", "deployment.yaml", "cronjob.yaml"];

const DIGEST_RE = /^sha256:[a-f0-9]{64}$/;

function fail(message) {
  console.error("[k8s] ERROR: " + message);
  process.exit(1);
}

function replaceAll(text, needle, replacement) {
  return text.split(needle).join(replacement);
}

function manifestFiles() {
  return readdirSync(HERE)
    .filter((name) => name.endsWith(".yaml") || name.endsWith(".yml"))
    .sort()
    .map((name) => join(HERE, name));
}

function findPlaceholders() {
  const hits = [];
  for (const file of manifestFiles()) {
    const text = readFileSync(file, "utf8");
    const marker = PLACEHOLDERS.find((candidate) => text.includes(candidate));
    if (marker) hits.push(file.slice(HERE.length + 1) + " (" + marker + ")");
  }
  return hits;
}

async function resolveFromRegistry(registry, repo, tag) {
  const host = registry.replace(/^https?:\/\//, "").replace(/\/+$/, "");
  const url = "https://" + host + "/v2/" + repo.replace(/^\/+/, "") + "/manifests/" + tag;
  const accept = [
    "application/vnd.oci.image.index.v1+json",
    "application/vnd.oci.image.manifest.v1+json",
    "application/vnd.docker.distribution.manifest.list.v2+json",
    "application/vnd.docker.distribution.manifest.v2+json",
  ].join(", ");

  let response = await fetch(url, { headers: { Accept: accept } });

  if (response.status === 401) {
    const challenge = response.headers.get("www-authenticate") || "";
    const realm = /realm="([^"]+)"/.exec(challenge);
    const service = /service="([^"]+)"/.exec(challenge);
    const scope = /scope="([^"]+)"/.exec(challenge);
    if (!realm) {
      fail("registry " + host + " requires authentication but advertised no realm");
    }
    const tokenUrl = new URL(realm[1]);
    if (service) tokenUrl.searchParams.set("service", service[1]);
    if (scope) tokenUrl.searchParams.set("scope", scope[1]);
    const headers = {};
    const user = process.env.REGISTRY_USERNAME;
    const pass = process.env.REGISTRY_PASSWORD;
    if (user) {
      headers.Authorization = "Basic " + Buffer.from(user + ":" + (pass || "")).toString("base64");
    }
    const tokenResponse = await fetch(tokenUrl, { headers });
    if (!tokenResponse.ok) {
      fail("registry token request failed: HTTP " + tokenResponse.status);
    }
    const payload = await tokenResponse.json();
    const token = payload.token || payload.access_token;
    if (!token) fail("registry token response contained no token");
    response = await fetch(url, {
      headers: { Accept: accept, Authorization: "Bearer " + token },
    });
  }

  if (!response.ok) {
    fail("registry manifest lookup failed: HTTP " + response.status + " " + response.statusText);
  }
  const digest = response.headers.get("docker-content-digest");
  if (!digest) fail("registry did not return a docker-content-digest header");
  if (!DIGEST_RE.test(digest)) fail("registry returned an unexpected digest: " + digest);
  return digest;
}

function pinDigest(digest) {
  for (const name of TARGETS) {
    const file = join(HERE, name);
    let text = readFileSync(file, "utf8");
    const before = text;
    for (const marker of PLACEHOLDERS) {
      text = replaceAll(text, marker, digest);
    }
    if (text !== before) {
      writeFileSync(file, text);
      console.log("[k8s] pinned " + name + " -> " + digest);
    }
  }
}

function parseArgs(argv) {
  const args = { check: false, resolve: false, apply: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--check") args.check = true;
    else if (arg === "--resolve") args.resolve = true;
    else if (arg === "--apply") args.apply = true;
    else if (arg === "--digest") args.digest = argv[++i];
    else if (arg === "--registry") args.registry = argv[++i];
    else if (arg === "--repo") args.repo = argv[++i];
    else if (arg === "--tag") args.tag = argv[++i];
    else if (arg === "--help" || arg === "-h") args.help = true;
    else fail("unknown argument: " + arg);
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || (!args.check && !args.resolve && !args.apply)) {
    console.log([
      "Usage:",
      "  node k8s/resolve-image-digest.mjs --check",
      "  node k8s/resolve-image-digest.mjs --resolve --digest sha256:<64 hex>",
      "  node k8s/resolve-image-digest.mjs --resolve --registry <host> --repo <org>/<name> --tag <tag>",
      "  node k8s/resolve-image-digest.mjs --apply",
    ].join("\n"));
    process.exit(args.help ? 0 : 2);
  }

  if (args.resolve) {
    let digest = args.digest;
    if (!digest) {
      if (!args.registry || !args.repo || !args.tag) {
        fail("--resolve needs either --digest or --registry/--repo/--tag");
      }
      digest = await resolveFromRegistry(args.registry, args.repo, args.tag);
      console.log("[k8s] resolved " + args.registry + "/" + args.repo + ":" + args.tag + " -> " + digest);
    }
    if (!DIGEST_RE.test(digest)) {
      fail("digest must match sha256:<64 lowercase hex chars>, got: " + digest);
    }
    pinDigest(digest);
  }

  const hits = findPlaceholders();
  if (hits.length > 0) {
    console.error("[k8s] ERROR: placeholder image digest still present:");
    for (const hit of hits) console.error("[k8s]   - " + hit);
    console.error("[k8s] Resolve it first: node k8s/resolve-image-digest.mjs --resolve ...");
    process.exit(1);
  }
  console.log("[k8s] no placeholder image digest left in the manifests");

  if (args.apply) {
    const result = spawnSync("kubectl", ["apply", "-k", HERE], { stdio: "inherit" });
    if (result.error) fail("could not run kubectl: " + result.error.message);
    process.exit(result.status === null ? 1 : result.status);
  }
}

main().catch((error) => {
  fail(error && error.message ? error.message : String(error));
});
