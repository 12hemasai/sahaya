"use strict";

// The AI container of `docker compose up`: no keys, no extra image.
// It downloads Ollama's official Linux package once (pinned version and checksum), starts it, and downloads
// a chat model that fits this computer. The SAHAYA app is already running meanwhile and asks GET /status.
//
//   SAHAYA_AI=off         do not run the AI (low-memory computers)
//   OLLAMA_MODEL=auto     qwen3:4b-instruct, or qwen3:1.7b when there is little memory; or a model name

const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const tls = require("node:tls");
const zlib = require("node:zlib");
const { spawn } = require("node:child_process");
const { pipeline } = require("node:stream/promises");
const { Readable } = require("node:stream");

const HOME = process.env.AI_HOME || "/ollama";
const VERSION = "0.40.19";
const PACKAGES = {
  x64: { name: "ollama-linux-amd64.tar.zst", sha256: "8eb99f9dd91c82f4c51a2c891415bfbdf07bd43f627d82514c47dfd613d2070f" },
  arm64: { name: "ollama-linux-arm64.tar.zst", sha256: "29e1dd8826628d73c49655b497c70cb3f3c40f7d0d43ca8f8a150a4e6e4dbc72" },
};
const LARGE = "qwen3:4b-instruct";
const SMALL = "qwen3:1.7b";
const GIB = 1024 ** 3;
const BIN = path.join(HOME, `ollama-${VERSION}`);
const status = { phase: "starting", model: "", percent: 0, detail: "" };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const log = (text) => console.log(`AI: ${text}`);

function isOff(value) {
  return /^(?:0|off|false|no|none|disabled)$/i.test(String(value || "").trim());
}

// Docker Desktop usually gives containers half of the computer's memory, so a 16 GB laptop shows about
// 7.5 GB here. The large model needs about 3.5 GB that is really free.
function chooseModel({ setting, totalBytes, freeBytes }) {
  const wanted = String(setting || "").trim();
  if (wanted && wanted.toLowerCase() !== "auto") return wanted;
  return totalBytes >= 7 * GIB && freeBytes >= 4.5 * GIB ? LARGE : SMALL;
}

function memory() {
  let free = os.freemem();
  try {
    const match = /^MemAvailable:\s+(\d+) kB/m.exec(fs.readFileSync("/proc/meminfo", "utf8"));
    if (match) free = Number(match[1]) * 1024;
  } catch { /* not Linux */ }
  return { totalBytes: os.totalmem(), freeBytes: free };
}

function update(values) {
  const before = `${status.phase} ${Math.floor(status.percent / 10)}`;
  Object.assign(status, values);
  if (`${status.phase} ${Math.floor(status.percent / 10)}` !== before) log(`${status.phase}${status.percent ? ` ${Math.floor(status.percent)}%` : ""}${status.model ? ` (${status.model})` : ""}`);
}

// Downloads to a .part file and continues it after a dropped connection.
async function download(url, file) {
  const part = `${file}.part`;
  for (let attempt = 1; ; attempt += 1) {
    try {
      let have = fs.existsSync(part) ? fs.statSync(part).size : 0;
      const response = await fetch(url, { headers: { "User-Agent": "sahaya-ai-setup", ...(have ? { Range: `bytes=${have}-` } : {}) } });
      if (response.status === 416) break; // already complete
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      if (have && response.status !== 206) have = 0; // the server starts again from the beginning
      const total = have + Number(response.headers.get("content-length") || 0);
      let done = have;
      const counted = Readable.fromWeb(response.body);
      counted.on("data", (chunk) => {
        done += chunk.length;
        update({ phase: "downloading-engine", percent: total ? (done / total) * 100 : 0 });
      });
      await pipeline(counted, fs.createWriteStream(part, { flags: have ? "a" : "w" }));
      if (!total || fs.statSync(part).size >= total) break;
      throw new Error("the connection closed early");
    } catch (error) {
      log(`download interrupted (${error.cause?.code || error.message}); continuing in a moment`);
      await sleep(Math.min(30_000, 3000 * attempt));
    }
  }
  return part;
}

async function checksum(file) {
  const hash = crypto.createHash("sha256");
  await pipeline(fs.createReadStream(file), hash);
  return hash.digest("hex");
}

// Unpacks only the program and its CPU libraries (no CUDA, ROCm, Vulkan or MLX).
async function unpack(archive, target) {
  update({ phase: "unpacking", percent: 0 });
  const temporary = `${target}.new`;
  fs.rmSync(temporary, { recursive: true, force: true });
  fs.mkdirSync(temporary, { recursive: true });
  const tar = spawn("tar", ["-x", "-f", "-", "-C", temporary, "--no-same-owner", "--exclude=*cuda*", "--exclude=*rocm*", "--exclude=*vulkan*", "--exclude=*mlx*", "--exclude=*jetpack*"], { stdio: ["pipe", "ignore", "inherit"] });
  const finished = new Promise((resolve, reject) => {
    tar.on("error", reject);
    tar.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`tar ended with ${code}`))));
  });
  await pipeline(fs.createReadStream(archive), zlib.createZstdDecompress({ params: { [zlib.constants.ZSTD_d_windowLogMax]: 31 } }), tar.stdin);
  await finished;
  fs.rmSync(target, { recursive: true, force: true });
  fs.renameSync(temporary, target);
}

async function installEngine() {
  const program = path.join(BIN, "bin", "ollama");
  if (fs.existsSync(program)) return program;
  const pack = PACKAGES[process.arch];
  if (!pack) throw new Error(`no Ollama package for ${process.arch}`);
  const archive = path.join(HOME, pack.name);
  const url = `https://github.com/ollama/ollama/releases/download/v${VERSION}/${pack.name}`;
  for (let attempt = 1; ; attempt += 1) {
    const part = await download(url, archive);
    update({ phase: "checking", percent: 0 });
    if (await checksum(part) === pack.sha256) {
      await unpack(part, BIN);
      fs.rmSync(part, { force: true });
      return program;
    }
    fs.rmSync(part, { force: true }); // damaged or not the pinned file: never run it
    if (attempt >= 3) throw new Error("the Ollama package does not match its checksum");
    log("the download was damaged; starting again");
  }
}

function startEngine(program) {
  // node:24-slim has no system certificates: give Ollama the ones that come with Node.
  const certificates = path.join(HOME, "certificates.pem");
  fs.writeFileSync(certificates, tls.rootCertificates.join("\n"));
  const child = spawn(program, ["serve"], {
    stdio: ["ignore", "ignore", "inherit"],
    env: { ...process.env, HOME, OLLAMA_HOST: "0.0.0.0:11434", OLLAMA_MODELS: path.join(HOME, "models"), OLLAMA_KEEP_ALIVE: "2h", OLLAMA_NUM_PARALLEL: "1", OLLAMA_NO_CLOUD: "1", SSL_CERT_FILE: certificates, LD_LIBRARY_PATH: path.join(BIN, "lib", "ollama") },
  });
  child.on("exit", (code) => {
    log(`Ollama stopped (${code}); restarting the container`);
    process.exit(1);
  });
  for (const signal of ["SIGTERM", "SIGINT"]) {
    process.on(signal, () => {
      child.removeAllListeners("exit");
      child.kill("SIGTERM");
      process.exit(0);
    });
  }
}

async function pullModel(model) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const response = await fetch("http://127.0.0.1:11434/api/pull", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model }) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      let rest = "";
      const decoder = new TextDecoder();
      for await (const chunk of response.body) {
        rest += decoder.decode(chunk, { stream: true });
        const lines = rest.split("\n");
        rest = lines.pop();
        for (const line of lines.filter(Boolean)) {
          const event = JSON.parse(line);
          if (event.error) throw new Error(event.error);
          if (event.total > 10_000_000) update({ phase: "downloading-model", model, percent: ((event.completed || 0) / event.total) * 100 });
          if (event.status === "success") return;
        }
      }
      throw new Error("the connection closed early");
    } catch (error) {
      log(`model download interrupted (${error.cause?.code || error.message}); continuing in a moment`);
      await sleep(Math.min(30_000, 3000 * attempt));
    }
  }
}

async function main() {
  if (isOff(process.env.SAHAYA_AI)) {
    log("switched off (SAHAYA_AI=off). Reminders, SOS and recorded phrases work without it.");
    return; // exit code 0: Compose does not restart it
  }
  http.createServer((_request, response) => {
    response.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    response.end(JSON.stringify(status));
  }).listen(11435, "0.0.0.0");
  fs.mkdirSync(HOME, { recursive: true });
  const room = memory();
  const model = chooseModel({ setting: process.env.OLLAMA_MODEL, ...room });
  log(`memory ${(room.totalBytes / GIB).toFixed(1)} GB, free ${(room.freeBytes / GIB).toFixed(1)} GB: using ${model}`);
  update({ model });
  for (;;) {
    try {
      startEngine(await installEngine());
      break;
    } catch (error) {
      update({ phase: "failed", percent: 0, detail: error.message });
      log(`could not set up Ollama: ${error.message}; trying again in 60 s`);
      await sleep(60_000);
    }
  }
  update({ phase: "starting-engine", percent: 0 });
  for (let i = 0; i < 120; i += 1) {
    try { if ((await fetch("http://127.0.0.1:11434/api/version")).ok) break; } catch { /* not yet */ }
    await sleep(500);
  }
  await pullModel(model);
  update({ phase: "loading-model", percent: 0 });
  try {
    await (await fetch("http://127.0.0.1:11434/api/generate", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model, keep_alive: "2h" }) })).text();
  } catch { /* it loads with the first question */ }
  update({ phase: "ready", percent: 100 });
}

if (require.main === module) {
  main().catch((error) => {
    console.error(`AI: ${error.stack}`);
    process.exit(1);
  });
}

module.exports = { chooseModel, isOff, LARGE, SMALL };
