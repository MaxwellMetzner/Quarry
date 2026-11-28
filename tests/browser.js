import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";

const temp = await mkdtemp(path.join(tmpdir(), "video-browser-test-"));
const ffmpeg = process.env.FFMPEG || "ffmpeg";
const extension = path.resolve("extension");
const requests = [];
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
let context, server, origin;

async function poll(read, description) {
  for (let i = 0; i < 150; i++) {
    const value = await read();
    if (value) return value;
    await delay(120);
  }
  throw new Error("Timed out waiting for " + description);
}
async function launch() {
  context = await chromium.launchPersistentContext(path.join(temp, "profile"), {
    executablePath: process.env.CHROME_BIN || chromium.executablePath(), headless: true,
    ignoreDefaultArgs: ["--disable-extensions"], args: ["--load-extension=" + extension, "--disable-extensions-except=" + extension],
  });
  const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
  return { worker, base: worker.url().slice(0, worker.url().lastIndexOf("/")) };
}

// Action popups are real DevTools targets but aren't tabs in Playwright's page list.
async function toolbar(page, worker) {
  await page.bringToFront();
  await worker.evaluate(() => chrome.action.openPopup());
  const cdp = await context.newCDPSession(page);
  const target = await poll(async () => (await cdp.send("Target.getTargets")).targetInfos.find(t => t.url.endsWith("/popup.html")), "toolbar popup");
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId: target.targetId, flatten: false });
  let id = 0;
  return async expression => {
    const message = { id: ++id, method: "Runtime.evaluate", params: { expression, returnByValue: true, awaitPromise: true } };
    const response = new Promise(resolve => {
      function receive(event) {
        const packet = JSON.parse(event.message);
        if (event.sessionId !== sessionId || packet.id !== message.id) return;
        cdp.off("Target.receivedMessageFromTarget", receive);
        resolve(packet.result);
      }
      cdp.on("Target.receivedMessageFromTarget", receive);
    });
    await cdp.send("Target.sendMessageToTarget", { sessionId, message: JSON.stringify(message) });
    const result = await response;
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description);
    return result.result.value;
  };
}

async function verifySaved(transfer, filename, expected) {
  // Substitute only the operating-system picker with a real browser file handle.
  await transfer.evaluate(name => {
    window.showSaveFilePicker = async () => (await navigator.storage.getDirectory()).getFileHandle(name, { create: true });
  }, filename);
  await transfer.getByRole("button", { name: "Save file…" }).click();
  await transfer.waitForFunction(() => document.querySelector("#status").textContent.startsWith("Saved "));
  const actual = await transfer.evaluate(async name => {
    const file = await (await (await navigator.storage.getDirectory()).getFileHandle(name)).getFile();
    return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", await file.arrayBuffer())), b => b.toString(16).padStart(2, "0")).join("");
  }, filename);
  assert.equal(actual, hash(expected));
}

try {
  const fixture = path.join(temp, "film.mp4");
  const generate = args => execFileSync(ffmpeg, ["-hide_banner", "-loglevel", "error", "-y", ...args], { cwd: temp });
  generate(["-f", "lavfi", "-i", "testsrc2=size=320x180:rate=15", "-f", "lavfi", "-i", "sine=frequency=330",
    "-t", "8", "-c:v", "libx264", "-g", "15", "-c:a", "aac", "-movflags", "+faststart", fixture]);
  generate(["-i", fixture, "-c", "copy", "-hls_time", "1", "-hls_list_size", "0", "-hls_segment_filename", "part%d.ts", "high.m3u8"]);
  generate(["-i", fixture, "-c", "copy", "-hls_time", "1", "-hls_list_size", "0", "-hls_segment_type", "fmp4",
    "-hls_flags", "single_file", "-hls_segment_filename", "combined.mp4", "fragment.m3u8"]);
  const film = await readFile(fixture);
  const high = await readFile(path.join(temp, "high.m3u8"), "utf8");
  const fragmented = await readFile(path.join(temp, "combined.mp4"));
  const fragmentList = await readFile(path.join(temp, "fragment.m3u8"), "utf8");
  const segments = await Promise.all([...high.matchAll(/^part\d+\.ts/gm)].map(m => readFile(path.join(temp, m[0]))));
  const master = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=300000,RESOLUTION=320x180\nhigh.m3u8\n";
  const large = Buffer.concat([film, Buffer.alloc(6 * 1024 * 1024)]);
  server = createServer(async (req, res) => {
    const url = new URL(req.url, origin), name = url.pathname;
    requests.push(name);
    let body, mime = "video/mp4";
    if (name === "/") {
      mime = "text/html";
      body = '<title>Fixture film</title><video src="/film.mp4" aria-label="Feature film" controls></video>' +
        '<video id="local" aria-label="Blob copy" controls></video><video id="mse" aria-label="Streaming player"></video>' +
        '<a href="/large.mp4">Large file</a><a href="/master.m3u8">HLS film</a><a href="/fragment.m3u8">Fragmented film</a><script>' +
        'fetch("/film.mp4").then(r=>r.blob()).then(b=>local.src=URL.createObjectURL(b));' +
        'mse.src=URL.createObjectURL(new MediaSource());fetch("/opaque?sig=a%2Fb");</script>';
    } else if (name === "/master.m3u8" || name === "/high.m3u8" || name === "/fragment.m3u8") {
      mime = "application/vnd.apple.mpegurl"; body = name === "/fragment.m3u8" ? fragmentList : name === "/master.m3u8" ? master : high;
    } else if (/^\/part\d\.ts$/.test(name)) {
      mime = "video/mp2t"; body = segments[Number(name[5])]; await delay(350);
    } else if (name === "/large.mp4") body = large;
    else if (name === "/combined.mp4") body = fragmented;
    else if (["/film.mp4", "/opaque"].includes(name)) body = film;
    else { res.writeHead(404).end(); return; }
    body = Buffer.from(body);
    const range = req.headers.range?.match(/^bytes=(\d+)-(\d*)$/);
    const start = Number(range?.[1]) || 0, end = range?.[2] ? Number(range[2]) : body.length - 1;
    res.writeHead(range ? 206 : 200, { "Content-Type": mime, "Content-Length": end - start + 1,
      "Accept-Ranges": "bytes", ...(range && { "Content-Range": "bytes " + start + "-" + end + "/" + body.length }) });
    if (name === "/large.mp4") {
      for (let i = start; i <= end && !res.destroyed; i += 65536) { res.write(body.subarray(i, Math.min(i + 65536, end + 1))); await delay(45); }
      res.end();
    } else res.end(body.subarray(start, end + 1));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  origin = "http://127.0.0.1:" + server.address().port;
  let { worker, base } = await launch();
  const page = context.pages()[0];
  await page.goto(origin);
  await page.waitForFunction(() => document.querySelector("#local").videoWidth > 0);
  let popup = await toolbar(page, worker);
  await poll(() => popup('document.querySelector("#status")?.textContent.includes("found") && !document.querySelector("#rescan").disabled'), "page scan");
  const listing = await popup("document.getElementById('results').innerText");
  assert.match(listing, /Recommended/i); assert.match(listing, /Feature film/);
  assert.match(listing, /Blob copy/); assert.match(listing, /Streaming player/);
  assert.match(listing, /opaque/); assert.match(listing, /HLS film/);
  const click = name => popup("[...document.querySelectorAll('article')].find(a=>a.querySelector('h2').textContent===" +
    JSON.stringify(name) + ").querySelector('button').click(); true");
  await click("Blob copy");
  await poll(() => worker.evaluate(async () => (await chrome.downloads.search({state:"complete"})).some(d => d.url.startsWith("blob:"))), "blob download");
  await click("Large file");
  const history = await context.newPage();
  await history.goto(base + "/history.html");
  const direct = history.locator("article").filter({ has: history.getByRole("button", { name: "Pause", exact: true }) }).first();
  try { await direct.getByRole("button", { name: "Pause", exact: true }).click({timeout: 7000}); }
  catch (error) {
    console.error(await history.locator("body").innerText(), await worker.evaluate(async () => ({
      storage: await chrome.storage.local.get(null), downloads: (await chrome.downloads.search({})).map(d => [d.url, d.state, d.error])
    })));
    throw error;
  }
  await history.getByRole("button", { name: "Resume", exact: true }).click();
  await poll(() => worker.evaluate(async () => (await chrome.downloads.search({state:"complete"})).some(d => d.url.endsWith("/large.mp4"))), "resumed direct file");
  console.log("Passed toolbar scan, recommendation, local blob download and Chrome pause/resume");
  popup = await toolbar(page, worker);
  await poll(() => popup('!document.querySelector("#rescan")?.disabled && !!document.querySelector("article")'), "second scan");
  const transferOpened = context.waitForEvent("page", { predicate: p => p.url().includes("/transfer.html") });
  await click("HLS film");
  const transfer = await transferOpened;
  await transfer.getByRole("button", { name: "Download", exact: true }).click();
  await poll(() => transfer.locator("#status").innerText().then(x => /^[1-6] of/.test(x)), "HLS checkpoint");
  await transfer.getByRole("button", { name: "Pause", exact: true }).click();
  await transfer.waitForFunction(() => document.querySelector("#status").textContent.startsWith("Paused"));
  const savedParts = requests.filter(r => r === "/part0.ts").length;
  await transfer.getByRole("button", { name: "Resume download" }).click();
  await poll(() => worker.evaluate(async () => Object.values(await chrome.storage.local.get(null))
    .some(item => item.kind === "hls" && item.state === "downloading")), "active transfer before browser exit");
  await context.close();
  ({ worker, base } = await launch());
  const restored = context.pages()[0]; await restored.goto(base + "/history.html");
  const reopened = context.waitForEvent("page", { predicate: p => p.url().includes("/transfer.html") });
  await restored.getByRole("button", { name: "Resume transfer" }).click();
  const resumed = await reopened;
  await resumed.getByRole("button", { name: "Resume download" }).click();
  await resumed.getByRole("button", { name: "Save file…" }).waitFor();
  assert.equal(requests.filter(r => r === "/part0.ts").length, savedParts);
  await verifySaved(resumed, "output.ts", Buffer.concat(segments));
  console.log("Passed HLS pause, browser restart, session recovery and byte-for-byte assembly");
  const mediaPage = await context.newPage(); await mediaPage.goto(origin);
  popup = await toolbar(mediaPage, worker);
  await poll(() => popup('!document.querySelector("#rescan")?.disabled && !!document.querySelector("article")'), "fMP4 scan");
  const fragmentOpened = context.waitForEvent("page", { predicate: p => p.url().includes("/transfer.html") });
  await click("Fragmented film");
  const fragmentTransfer = await fragmentOpened;
  await fragmentTransfer.getByRole("button", { name: "Download", exact: true }).click();
  await verifySaved(fragmentTransfer, "output.mp4", fragmented);
  console.log("Passed byte-range fMP4 download with initialization map and exact output bytes");
} finally {
  await context?.close();
  server?.closeAllConnections(); server?.close();
  await rm(temp, { recursive: true, force: true, maxRetries: 6, retryDelay: 250 });
}
