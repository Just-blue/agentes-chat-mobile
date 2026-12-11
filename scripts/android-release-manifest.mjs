import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";

const args = process.argv.slice(2);
const value = (name) => {
  const at = args.indexOf(name);
  if (at < 0) throw new Error(`missing ${name}`);
  return args[at + 1];
};

const apk = value("--apk");
const variant = value("--variant");
const packageName = value("--package");
const version = value("--version");
const versionCode = Number(value("--version-code"));
const notesFile = value("--notes-file");
const out = value("--out");

const [info, notes] = await Promise.all([stat(apk), readFile(notesFile, "utf8")]);
const digest = createHash("sha256");
await new Promise((resolve, reject) => {
  const input = createReadStream(apk);
  input.on("error", reject);
  input.on("data", (chunk) => digest.update(chunk));
  input.on("end", resolve);
});

const manifest = {
  platform: "android",
  variant,
  packageName,
  version,
  versionCode,
  file: apk.split("/").pop(),
  sha256: digest.digest("hex"),
  size: info.size,
  notes: notes.trim(),
  publishedAt: new Date().toISOString(),
  required: false,
};

await new Promise((resolve, reject) => {
  createWriteStream(out).write(`${JSON.stringify(manifest, null, 2)}\n`, (error) =>
    error ? reject(error) : resolve(),
  );
});
