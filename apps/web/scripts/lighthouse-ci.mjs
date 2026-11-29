// Programmatic LHCI entry avoids shell/Electron argv differences; these are the same
// collect/assert/upload runners used by the official autorun command.
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
const require = createRequire(import.meta.url);
const root = dirname(require.resolve("@lhci/cli/package.json"));
const config = require(resolve(process.cwd(), "lighthouserc.cjs")).ci;
const args = process.argv;
const requestedRuns = args.find(argument => /^--collect\.numberOfRuns=\d+$/.test(argument));
if (requestedRuns) config.collect.numberOfRuns = Number(requestedRuns.split("=")[1]);
config.collect.chromePath = process.env.CHROME_PATH || config.collect.chromePath;
config.upload = {
  target: "filesystem",
  urlReplacementPatterns: ["s#:[0-9]{3,5}/#:PORT/#", "s/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/UUID/ig"],
  reportFilenamePattern: "%%HOSTNAME%%-%%PATHNAME%%-%%DATETIME%%.report.%%EXTENSION%%",
  ...config.upload,
};
await require(join(root, "src/collect/collect.js")).runCommand(config.collect);
if (config.upload) await require(join(root, "src/upload/upload.js")).runCommand(config.upload);
await require(join(root, "src/assert/assert.js")).runCommand(config.assert);
