#!/usr/bin/env node

import { access, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, extname, join } from "node:path";
import { spawn } from "node:child_process";

const DEFAULT_SERVER = process.env.PICGO_SERVER_URL || "http://127.0.0.1:36677";
const MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024;
const START_TIMEOUT_MS = 15_000;

function fail(message) {
  throw new Error(message);
}

function parseArgs(argv) {
  const options = {
    sources: [],
    alts: [],
    width: null,
    server: DEFAULT_SERVER,
    startPicGo: true,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const value = () => {
      const next = argv[index + 1];
      if (!next || next.startsWith("--")) fail(`Missing value for ${arg}`);
      index += 1;
      return next;
    };

    if (arg === "--file") options.sources.push({ type: "file", value: value() });
    else if (arg === "--url") options.sources.push({ type: "url", value: value() });
    else if (arg === "--clipboard") options.sources.push({ type: "clipboard", value: "clipboard" });
    else if (arg === "--alt") options.alts.push(value());
    else if (arg === "--width") {
      const width = Number.parseInt(value(), 10);
      if (!Number.isInteger(width) || width <= 0) fail("--width must be a positive integer");
      options.width = width;
    } else if (arg === "--server") options.server = value().replace(/\/+$/, "");
    else if (arg === "--no-start") options.startPicGo = false;
    else if (arg === "--help" || arg === "-h") options.help = true;
    else fail(`Unknown option: ${arg}`);
  }

  return options;
}

function printHelp() {
  process.stdout.write(`Usage:
  node picgo-upload.mjs --file PATH [--alt TEXT]
  node picgo-upload.mjs --clipboard [--alt TEXT]
  node picgo-upload.mjs --url URL [--alt TEXT]

Options:
  --file PATH       Upload a local image. Repeatable.
  --url URL         Download and rehost a remote image. Repeatable.
  --clipboard       Upload a macOS clipboard image or copied image file.
  --alt TEXT        Alt text mapped by source order. Repeatable.
  --width PIXELS    Add an Obsidian Markdown width suffix.
  --server URL      Override the PicGo Server URL.
  --no-start        Do not launch PicGo if the server is unavailable.
`);
}

function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve(stdout.trim());
      else reject(new Error(stderr.trim() || `${command} exited with code ${code}`));
    });
  });
}

async function serverIsReachable(server) {
  try {
    await fetch(`${server}/`, { signal: AbortSignal.timeout(1_500) });
    return true;
  } catch {
    return false;
  }
}

async function ensureServer(server, startPicGo) {
  if (await serverIsReachable(server)) return;
  if (!startPicGo) fail(`PicGo Server is unavailable at ${server}`);
  if (process.platform !== "darwin") {
    fail(`PicGo Server is unavailable at ${server}; start PicGo Server and retry`);
  }

  await run("/usr/bin/open", ["-a", "PicGo"]);
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    if (await serverIsReachable(server)) return;
  }
  fail(`PicGo Server did not become available at ${server}`);
}

async function validateLocalFile(path) {
  await access(path, fsConstants.R_OK).catch(() => fail(`Cannot read image: ${path}`));
  const details = await stat(path);
  if (!details.isFile()) fail(`Image source is not a file: ${path}`);
  return path;
}

function extensionFor(contentType, url) {
  const fromUrl = extname(new URL(url).pathname).toLowerCase();
  if (/^\.(png|jpe?g|gif|webp|bmp|svg|avif|tiff?)$/.test(fromUrl)) return fromUrl;
  const types = {
    "image/png": ".png",
    "image/jpeg": ".jpg",
    "image/gif": ".gif",
    "image/webp": ".webp",
    "image/bmp": ".bmp",
    "image/svg+xml": ".svg",
    "image/avif": ".avif",
    "image/tiff": ".tiff",
  };
  return types[contentType.split(";")[0].trim().toLowerCase()] || ".img";
}

async function downloadImage(url, directory, index) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    fail(`Invalid image URL: ${url}`);
  }
  if (!["http:", "https:"].includes(parsed.protocol)) fail(`Unsupported image URL: ${url}`);

  const response = await fetch(parsed, { redirect: "follow", signal: AbortSignal.timeout(30_000) });
  if (!response.ok) fail(`Failed to download ${url}: HTTP ${response.status}`);
  const contentType = response.headers.get("content-type") || "";
  if (!contentType.toLowerCase().startsWith("image/")) {
    fail(`Remote source is not an image: ${url} (${contentType || "unknown content type"})`);
  }
  const declaredLength = Number.parseInt(response.headers.get("content-length") || "0", 10);
  if (declaredLength > MAX_DOWNLOAD_BYTES) fail(`Remote image exceeds 25 MB: ${url}`);

  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > MAX_DOWNLOAD_BYTES) fail(`Remote image exceeds 25 MB: ${url}`);
  const path = join(directory, `remote-${index}${extensionFor(contentType, url)}`);
  await writeFile(path, bytes);
  return path;
}

async function clipboardImage(directory, index) {
  if (process.platform !== "darwin") fail("Clipboard upload currently requires macOS");
  const script = join(homedir(), "Library", "Application Support", "picgo", "mac.applescript");
  await access(script, fsConstants.R_OK).catch(() => {
    fail(`PicGo clipboard helper was not found: ${script}`);
  });

  const target = join(directory, `clipboard-${index}.png`);
  const output = await run("/usr/bin/osascript", [script, target]);
  if (!output || output === "no image") fail("The clipboard does not contain an image or image file");
  return validateLocalFile(output);
}

async function prepareSources(sources, directory) {
  const prepared = [];
  for (let index = 0; index < sources.length; index += 1) {
    const source = sources[index];
    let path;
    if (source.type === "file") path = await validateLocalFile(source.value);
    else if (source.type === "url") path = await downloadImage(source.value, directory, index);
    else path = await clipboardImage(directory, index);
    prepared.push({ ...source, path });
  }
  return prepared;
}

async function upload(server, paths) {
  const response = await fetch(`${server}/upload`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ list: paths }),
    signal: AbortSignal.timeout(120_000),
  });
  const text = await response.text();
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    fail(`PicGo returned invalid JSON (HTTP ${response.status})`);
  }
  if (!response.ok || payload.success !== true || !Array.isArray(payload.result)) {
    fail(payload.message || `PicGo upload failed (HTTP ${response.status})`);
  }
  if (payload.result.length !== paths.length) {
    fail(`PicGo returned ${payload.result.length} URL(s) for ${paths.length} image(s)`);
  }
  for (const url of payload.result) {
    if (typeof url !== "string" || !/^https?:\/\//i.test(url)) {
      fail("PicGo returned an invalid image URL");
    }
  }
  return payload.result;
}

function defaultAlt(source, path) {
  if (source.type === "clipboard") return "Image";
  const name = source.type === "url" ? basename(new URL(source.value).pathname) : basename(path);
  return name.replace(extname(name), "").replace(/[-_]+/g, " ").trim() || "Image";
}

function escapeAlt(text) {
  return text.replace(/\\/g, "\\\\").replace(/\[/g, "\\[").replace(/\]/g, "\\]");
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    printHelp();
    return;
  }
  if (options.sources.length === 0) fail("Provide at least one --file, --url, or --clipboard source");
  if (options.alts.length > options.sources.length) fail("More --alt values were provided than image sources");

  const directory = await mkdtemp(join(tmpdir(), "picgo-image-upload-"));
  try {
    const prepared = await prepareSources(options.sources, directory);
    await ensureServer(options.server, options.startPicGo);
    const urls = await upload(options.server, prepared.map((item) => item.path));
    const results = prepared.map((item, index) => {
      const alt = options.alts[index] || defaultAlt(item, item.path);
      const label = options.width ? `${escapeAlt(alt)}|${options.width}` : escapeAlt(alt);
      return {
        source: item.value,
        url: urls[index],
        markdown: `![${label}](${urls[index]})`,
      };
    });
    process.stdout.write(`${JSON.stringify({ success: true, results }, null, 2)}\n`);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

main().catch((error) => {
  process.stderr.write(`picgo-image-upload: ${error.message}\n`);
  process.exitCode = 1;
});
