import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const expected = {
  "public/brand/logo-dark-icon.svg": "582d1d9bb35f7c82b98d6c9078cd4fce57cda377d74a8780ae7ca039a9ac013b",
  "public/brand/logo-dark-icon.png": "2fdbdd0d707e73145c902adb32cc592438c60d66aa3e47b255a37c64311025d0",
  "public/brand/logo-dark-icon.webp": "8c08a1b129ac44012e975446c78d393a59ca2bd50d89795c9ae9c93185f5855a",
  "public/brand/logo-dark-full.png": "255647b81c4d929b5ae6d843cd70480707f6796327308a49b566f3076f895863",
  "public/brand/logo-dark-full.webp": "6848219a9fa27660e86feb452b560fbc97d483ae85e85dd86357258c84f46377",
  "public/brand/logo-dark-stacked.png": "a89fb5cd5d712d174a6e844c6a170eaa2d9bccc289d54750bfc648bba52f2b24",
  "public/brand/logo-dark-stacked.webp": "8caa2e48e153dbe8bf768f5ada322e64b13cc37b0670dd6365aff119c14828a6",
  "public/brand/logo-light-icon.png": "f4122c61b0b3a4c741678ca2b4fe42915b0a0cf37963333fb51fbc3644a6c33a",
  "public/brand/logo-light-full.png": "f92744f2832903bf8373fba111aa2f62fb0519b4a7354a85973e6a0060e399ba",
  "public/brand/logo-light-full.webp": "254d2ac312352b5a56c43c549f15722349d4d5e35ab571ca79151f67ef874465",
  "public/brand/logo-icon-56.png": "0e5eb687322019f0c1c5a56b2e15205f1f1d3bdf68052245f8d66df764b15ff9",
  "public/favicon.ico": "be94b5a1ac8dbbc241541a3369a4ea44b87177b54b900fc2adb06bf1a94aa4bf",
  "public/icon-192.png": "29018c1a834e76592cf72b5e70ab0430faa8af53e2236a34803583297735eb50",
  "public/icon-512.png": "4a77deada0fbd4ea93c98bcb4c90c9896754f4edd202c8486f097a31a88b4dcd",
  "public/apple-touch-icon.png": "693afc471a7f6cb5083c220b1f910a467e6abb5a0ac01d6aac781de441d9a180",
};
const failures = [];
for (const [file, hash] of Object.entries(expected)) {
  const bytes = readFileSync(path.join(root, file));
  // Git may check out text with CRLF on Windows and LF on Linux. Only normalize
  // line endings for text; every binary logo byte remains strictly hashed.
  const content = file.endsWith(".svg") ? Buffer.from(bytes.toString("utf8").replace(/\r\n/g, "\n")) : bytes;
  const actual = createHash("sha256").update(content).digest("hex");
  if (actual !== hash) failures.push(`${file}: original designer asset changed`);
}
const component = readFileSync(path.join(root, "components/BrandMark.tsx"), "utf8");
if (!component.includes('src="/brand/logo-icon-56.png"') || component.includes("<svg")) failures.push("BrandMark must reference the original asset and must not redraw it");
if (existsSync(path.join(root, "scripts/generate-brand-assets.py"))) failures.push("The retired logo generator must not be restored");
if (failures.length) {
  console.error(`ORIGINAL DESIGNER LOGO IS IMMUTABLE\n${failures.join("\n")}`);
  process.exit(1);
}
console.log(`Original designer brand integrity passed: ${Object.keys(expected).length} immutable assets and all shared brand references.`);
