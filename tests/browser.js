import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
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
async function controlThemes(page, control) {
  const themes = [];
  await page.mouse.move(0, 0);
  for (const colorScheme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme });
    themes.push(await poll(() => control.evaluate((element, scheme) => {
      if (!element.isConnected || !matchMedia("(prefers-color-scheme: " + scheme + ")").matches) return;
      const style = getComputedStyle(element);
      return [style.backgroundColor, style.color, style.borderTopColor, style.borderRadius, style.fontFamily, style.fontWeight];
    }, colorScheme), colorScheme + " theme on the rendered control"));
  }
  await page.emulateMedia({ colorScheme: null });
  assert.notDeepEqual(themes[0], themes[1], "controls adapt to the system color scheme");
  return themes;
}

async function launch() {
  context = await chromium.launchPersistentContext(path.join(temp, "profile"), {
    executablePath: process.env.CHROME_BIN || chromium.executablePath(), headless: true,
    ignoreDefaultArgs: ["--disable-extensions"], args: ["--load-extension=" + extension, "--disable-extensions-except=" + extension],
  });
  const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
  const cdp = await context.newCDPSession(context.pages()[0]);
  await cdp.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: temp });
  await cdp.detach();
  return { worker, base: worker.url().slice(0, worker.url().lastIndexOf("/")) };
}

// The browser and native-protocol suites exercise opposite sides of the native port.
async function mockLookup(worker, config) {
  await worker.evaluate(config => {
    const test = globalThis.lookupTest = { urls: [] };
    chrome.runtime.connectNative = () => {
      let receive, closed = false;
      return {
        onMessage: { addListener: fn => { receive = fn; } }, onDisconnect: { addListener() {} },
        disconnect() { closed = true; },
        postMessage(m) {
          if (m.action !== "inspect") throw Error("Expected an inspect request");
          test.urls.push(m.url);
          const deliver = () => {
            if (closed) return;
            if (config.auth && !m.cookies) receive({ type: "auth_required", message: "Sign in required" });
            else if (config.auth && m.cookies[0].value !== "test-only") receive({ type: "error", message: "Wrong session" });
            else receive(config.byUrl?.[m.url] || config.video);
          };
          if (config.hold) test.deliver = deliver;
          else queueMicrotask(deliver);
        }
      };
    };
  }, config);
}

// Action popups are real DevTools targets but aren't tabs in Playwright's page list.
async function toolbar(page, worker) {
  await page.bringToFront();
  await poll(async () => {
    try { await worker.evaluate(() => chrome.action.openPopup()); return true; }
    catch (error) { if (!error.message.includes("Failed to open popup")) throw error; return false; }
  }, "Chrome toolbar availability");
  return attachToolbar(page);
}

async function attachToolbar(page) {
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

async function scanPage(popup) {
  await poll(() => popup("document.getElementById('rescan')?.disabled === false"), "manual scan available");
  await popup("document.getElementById('rescan').click();true");
}

async function verifySaved(transfer, filename, expected) {
  await transfer.waitForFunction(() => document.querySelector("#status").textContent.startsWith("Saved to Downloads"));
  const worker = context.serviceWorkers()[0];
  const saved = await worker.evaluate(async id => {
    const records = await chrome.storage.local.get(null);
    const job = records["job:" + id];
    const [download] = await chrome.downloads.search({ id: job.chromeId });
    return { job, download, duplicate: !!records["direct:" + job.chromeId] };
  }, new URL(transfer.url()).hash.slice(1));
  assert.equal(saved.download.state, "complete");
  assert.equal(path.basename(saved.download.filename), filename);
  assert.equal(saved.job.filename, saved.download.filename);
  assert.equal(saved.duplicate, false);
  assert.equal(hash(await readFile(saved.download.filename)), hash(expected));
}

try {
  const profile = path.join(temp, "profile", "Default");
  await mkdir(profile, { recursive: true });
  await writeFile(path.join(profile, "Preferences"), JSON.stringify({
    download: { default_directory: temp, prompt_for_download: false }
  }));
  const fixture = path.join(temp, "film.mp4");
  const generate = args => execFileSync(ffmpeg, ["-hide_banner", "-loglevel", "error", "-y", ...args], { cwd: temp });
  generate(["-f", "lavfi", "-i", "testsrc2=size=320x180:rate=15", "-f", "lavfi", "-i", "sine=frequency=330",
    "-t", "8", "-c:v", "libx264", "-g", "15", "-c:a", "aac", "-movflags", "+faststart", fixture]);
  generate(["-i", fixture, "-c", "copy", "-hls_time", "1", "-hls_list_size", "0", "-hls_segment_filename", "part%d.ts", "high.m3u8"]);
  generate(["-i", fixture, "-c", "copy", "-hls_time", "1", "-hls_list_size", "0", "-hls_segment_type", "fmp4",
    "-hls_flags", "single_file", "-hls_segment_filename", "combined.mp4", "fragment.m3u8"]);
  const film = await readFile(fixture);
  generate(["-i", fixture, "-frames:v", "1", "photo.png"]);
  generate(["-i", fixture, "-vf", "scale=80:45", "-frames:v", "1", "small.png"]);
  generate(["-i", fixture, "-vf", "scale=640:360", "-frames:v", "1", "full.png"]);
  generate(["-i", fixture, "-t", "1", "-vf", "fps=3,scale=48:27", "animated.gif"]);
  const photo = await readFile(path.join(temp, "photo.png"));
  const small = await readFile(path.join(temp, "small.png")), full = await readFile(path.join(temp, "full.png"));
  const animated = await readFile(path.join(temp, "animated.gif"));
  const high = await readFile(path.join(temp, "high.m3u8"), "utf8");
  const fragmented = await readFile(path.join(temp, "combined.mp4"));
  const fragmentList = await readFile(path.join(temp, "fragment.m3u8"), "utf8");
  const segments = await Promise.all([...high.matchAll(/^part\d+\.ts/gm)].map(m => readFile(path.join(temp, m[0]))));
  const master = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=300000,RESOLUTION=320x180\nhigh.m3u8";
  let expired = false;
  let releaseVerification = () => {};
  const verification = new Promise(resolve => { releaseVerification = resolve; });
  const large = Buffer.concat([film, Buffer.alloc(6 * 1024 * 1024)]);
  server = createServer(async (req, res) => {
    const url = new URL(req.url, origin), name = url.pathname;
    const token = url.searchParams.get("token") || "original";
    requests.push(name);
    let body, mime = "video/mp4";
    if (name === "/mixed") {
      mime = "text/html";
      body = '<title>Mixed media</title><img src="/animated.gif" width="96" alt="Animation">' +
        '<video width="160" src="/film.mp4" poster="/photo.png" title="Film"></video>' +
        '<iframe src="' + origin.replace("127.0.0.1", "localhost") + '/gallery"></iframe>';
    } else if (name === "/gallery") {
      mime = "text/html"; body = '<img width="120" src="/photo.png" srcset="/small.png 80w, /photo.png 320w" sizes="320px" data-full="/full.png" alt="Framed photo">' +
        '<img width="40" src="/small.png" alt="Small copy">';
    } else if (name === "/photo.png") { mime = "image/png"; body = photo; }
    else if (name === "/small.png" || name === "/full.png") { mime = "image/png"; body = name === "/small.png" ? small : full; }
    else if (name === "/animated.gif") { mime = "image/gif"; body = animated; }
    else if (name === "/") {
      mime = "text/html";
      body = '<title>Fixture film</title><video src="/film.mp4" aria-label="Feature film" controls></video>' +
        '<video id="local" aria-label="Blob copy" controls></video><video id="mse" aria-label="Streaming player"></video>' +
        '<a href="/login.mp4">Expired video</a>' +
        '<a href="/large.mp4">Large file</a><a href="/master.m3u8' + (expired ? '?token=renewed' : '') + '">HLS film</a><a href="/fragment.m3u8">Fragmented film</a>' +
        '<a href="/film.mpd">DASH film</a><button aria-label="Play video" id="deferred">Play video</button><script>' +
        'deferred.onclick=()=>{const v=document.createElement("video");v.title="Deferred film";v.src="/late.mp4";document.body.append(v);deferred.remove()};' +
        'fetch("/film.mp4").then(r=>r.blob()).then(b=>local.src=URL.createObjectURL(b));' +
        'mse.src=URL.createObjectURL(new MediaSource());fetch("/opaque?sig=a%2Fb");</script>';
    } else if (name === "/players") {
      mime = "text/html";
      body = '<title>Pick a player</title><div data-player><video aria-label="Unrelated player" preload="none"><source src="/film.mp4?ad" res="2160"></video>' +
        '<button onclick="window.otherPlayed=true" aria-label="Play video">Play video</button></div>' +
        '<div data-player aria-label="My film"><video aria-label="My film" preload="none" height="100">' +
        '<source src="/film.mp4?high" res="720"><source src="/film.mp4?low" res="360"></video>' +
        '<button id="target" aria-label="Play video" onclick="window.chosenPlayed=true;fetch(&quot;/opaque?chosen&quot;)">Play video</button></div>' +
        '<a href="/qualities.m3u8">Stream qualities</a><script>window.inlinePlayerConfig={"videoUrl":"' +
        origin.replaceAll("/", "\\/") + '\\/qualities.m3u8?inline=1"};</script>';
    } else if (name === "/qualities.m3u8") {
      mime = "application/vnd.apple.mpegurl";
      body = master + "?token=renewed\n#EXT-X-STREAM-INF:BANDWIDTH=100000,RESOLUTION=160x90\nfragment.m3u8";
    } else if (name === "/master.m3u8" || name === "/high.m3u8" || name === "/fragment.m3u8") {
      mime = "application/vnd.apple.mpegurl";
      body = name === "/fragment.m3u8" ? fragmentList : name === "/master.m3u8" ? master + "?token=" + token :
        high.replace(/part\d+\.ts/g, part => part + "?token=" + token);
    } else if (name === "/film.mpd") {
      mime = "application/dash+xml";
      body = '<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT8S"><Period>' +
        '<AdaptationSet mimeType="video/mp4"><Representation height="720" bandwidth="1000000"/></AdaptationSet>' +
        '<AdaptationSet mimeType="audio/mp4"><Representation bandwidth="128000"/></AdaptationSet></Period></MPD>';
    } else if (/^\/part\d\.ts$/.test(name)) {
      // Like many CDNs, refuse segments requested without the site's own Referer.
      if (req.headers.referer !== origin + "/") { res.writeHead(404).end(); return; }
      if (expired && token === "original") { res.writeHead(403).end(); return; }
      mime = "video/mp2t"; body = Buffer.from(segments[Number(name[5])]); await delay(350);
      if (token === "different-content") body[8] ^= 255;
    } else if (name === "/login.mp4") {
      await verification;
      res.writeHead(302, { Location: "/signin" }).end(); return;
    } else if (name === "/signin") {
      mime = "text/html"; body = "<!doctype html><title>Sign in</title>";
    } else if (name === "/large.mp4") body = large;
    else if (name === "/combined.mp4") body = fragmented;
    else if (["/film.mp4", "/late.mp4", "/opaque"].includes(name)) body = film;
    else { res.writeHead(404).end(); return; }
    body = Buffer.from(body);
    const range = req.headers.range?.match(/^bytes=(\d+)-(\d*)$/);
    const start = Number(range?.[1]) || 0, end = range?.[2] ? Number(range[2]) : body.length - 1;
    res.writeHead(range ? 206 : 200, { "Content-Type": mime, "Content-Length": end - start + 1,
      "Accept-Ranges": "bytes", ...(range && { "Content-Range": "bytes " + start + "-" + end + "/" + body.length }) });
    if (req.method === "HEAD") { res.end(); return; }
    if (name === "/large.mp4") {
      for (let i = start; i <= end && !res.destroyed; i += 65536) { res.write(body.subarray(i, Math.min(i + 65536, end + 1))); await delay(45); }
      res.end();
    } else res.end(body.subarray(start, end + 1));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  origin = "http://127.0.0.1:" + server.address().port;
  let { worker, base } = await launch();
  const settings = await context.newPage();
  await settings.goto(base + "/settings.html");
  await settings.waitForFunction(() => document.querySelector("#install").textContent.endsWith(chrome.runtime.id));
  assert.match(await settings.locator("#pip-install").textContent(), /-m pip install -U "yt-dlp\[default,curl-cffi\]"/);
  if (await settings.evaluate(async () => (await chrome.runtime.getPlatformInfo()).os === "win")) {
    assert.equal(await settings.locator("#windows-setup").isVisible(), true);
    const setup = await settings.locator("#powershell-setup").textContent();
    assert.match(setup, /Read-Host/);
    assert.doesNotMatch(setup, /Documents\\Repos|Set-Location/);
    assert.match(setup, /Python\.Python\.3\.13/);
    assert.match(setup, /Gyan\.FFmpeg/);
    assert.match(setup, /DenoLand\.Deno/);
    assert.ok(setup.includes("'native\\install.py') " + await settings.evaluate(() => chrome.runtime.id)));
    if (process.platform === "win32") {
      execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
        "$tokens = $errors = $null; [void][System.Management.Automation.Language.Parser]::ParseInput([Console]::In.ReadToEnd(), [ref]$tokens, [ref]$errors); if ($errors) { $errors | Out-String | Write-Error; exit 1 }"],
      { input: setup });
    }
    await settings.evaluate(() => { navigator.clipboard.writeText = async text => { window.copiedSetup = text; }; });
    await settings.getByRole("button", { name: "Copy PowerShell command" }).click();
    assert.equal(await settings.evaluate(() => window.copiedSetup), setup);
  }
  await settings.evaluate(() => {
    chrome.runtime.sendNativeMessage = async () => ({ type: "setup", ytDlp: "fixture-version", ffmpeg: false, ffprobe: true });
  });
  await settings.getByRole("button", { name: "Test yt-dlp setup" }).click();
  await settings.waitForFunction(() => /fixture-version.*Install FFmpeg.*ffprobe available/.test(document.querySelector("#helper-report").textContent));
  await settings.close();
  const page = context.pages()[0];
  const scannedPage = origin + "/?watch=fixture#feature";
  await page.goto(scannedPage);
  await page.waitForFunction(() => document.querySelector("#local").videoWidth > 0);
  let popup = await toolbar(page, worker);
  assert.equal(await page.locator('[data-quarry-picker="inspect"]').count(), 0, "opening Quarry does not arm the inspector");
  assert.equal(await popup("document.querySelectorAll('#results article').length"), 0);
  assert.ok(!requests.includes("/fragment.m3u8"), "opening the toolbar does not fetch linked manifests");
  await scanPage(popup);
  try {
    await poll(() => requests.includes("/login.mp4"), "pending false media match");
    assert.equal(await popup("document.querySelectorAll('#results article').length"), 0);
    assert.equal(await popup("document.getElementById('scan-progress').hidden"), false);
  } finally { releaseVerification(); }
  await poll(() => popup('document.querySelector("#status")?.textContent.includes("found") && !document.querySelector("#rescan").disabled'), "page scan");
  const listing = await popup("document.getElementById('results').innerText");
  assert.match(listing, /Recommended/i); assert.match(listing, /Feature film/);
  assert.match(listing, /Blob copy/); assert.doesNotMatch(listing, /Streaming player/);
  assert.match(listing, /opaque/); assert.match(listing, /HLS film/);
  const summary = title => popup("[...document.querySelectorAll('article')].find(a=>a.querySelector('h2').textContent===" +
    JSON.stringify(title) + ").querySelector('summary').textContent");
  assert.match(await summary("HLS film"), /0:08.*≈/);
  assert.match(await summary("Large file"), /0:08.*MB/);
  assert.match(await summary("Fragmented film"), /0:08.*KB/);
  assert.match(await summary("DASH film"), /720p.*0:08.*≈/);
  assert.equal(await popup("[...document.querySelectorAll('article')].some(a=>a.querySelector('h2').textContent==='Expired video')"), false);
  assert.doesNotMatch(listing, /Deferred film/);
  await popup("document.getElementById('play').click(); true");
  await poll(() => popup("!document.getElementById('play').disabled && document.getElementById('results').innerText.includes('Deferred film')"), "explicit playback discovery");
  await mockLookup(worker, { hold: true, video: { type: "video", title: "Helper result", height: 1080,
    duration: 3604, size: 123456789, estimated: true, videoId: "fixture", formatId: "hd" } });
  await popup("document.getElementById('extractor').click();true");
  await poll(() => worker.evaluate(() => !!globalThis.lookupTest.deliver), "native lookup started");
  await popup("setTimeout(() => window.close(), 0);true");
  await poll(() => worker.evaluate(async () => !(await chrome.runtime.getContexts({contextTypes:['POPUP']})).length), "closed search popup");
  await worker.evaluate(() => globalThis.lookupTest.deliver());
  await poll(() => worker.evaluate(async () => Object.values(await chrome.storage.session.get(null)).some(s => s.lookup?.status === "done")), "worker completed lookup");
  popup = await toolbar(page, worker);
  await poll(() => popup("document.getElementById('results').innerText.includes('Helper result')"), "saved lookup after reopening");
  assert.match(await summary("Helper result"), /1080p.*1:00:04.*≈/);
  await scanPage(popup);
  await poll(() => popup("document.getElementById('results').innerText.includes('Blob copy')"), "explicit scan alongside a saved lookup");
  assert.equal(await worker.evaluate(async () => Object.keys(await chrome.storage.local.get(null)).filter(k => k.startsWith("job:")).length), 0);
  const click = name => popup("[...document.querySelectorAll('article')].find(a=>a.querySelector('h2').textContent===" +
    JSON.stringify(name) + ").querySelector('button').click(); true");
  assert.match(listing, /Download with Chrome/);
  assert.match(listing, /Download with Quarry/);
  assert.match(listing, /Download with yt-dlp/);
  assert.equal(await worker.evaluate(async () => (await chrome.downloads.search({})).length), 0);
  await worker.evaluate(() => {
    globalThis.quarryNotificationTest = [];
    chrome.notifications.create = (id, options) => {
      globalThis.quarryNotificationTest.push({ id, ...options });
      return Promise.resolve(id);
    };
  });
  await click("Blob copy");
  await poll(() => worker.evaluate(async () => (await chrome.downloads.search({state:"complete"})).some(d => d.url.startsWith("blob:"))), "blob download");
  await poll(() => worker.evaluate(() =>
    globalThis.quarryNotificationTest.some(n => n.title === "Download complete" && n.contextMessage === "Saved to Downloads")),
    "download completion notification");
  await click("Large file");
  const history = await context.newPage();
  await history.goto(base + "/history.html");
  await history.locator("a.origin").first().waitFor();
  assert.equal(await history.locator("a.origin").first().getAttribute("href"), scannedPage);
  history.once("dialog", dialog => dialog.accept());
  await history.getByRole("button", { name: "Cancel download", exact: true }).click();
  await poll(() => worker.evaluate(async () => (await chrome.downloads.search({ error: "USER_CANCELED" }))
    .some(d => d.url.endsWith("/large.mp4"))), "Chrome canceled the transfer");
  popup = await toolbar(page, worker);
  await scanPage(popup);
  await poll(() => popup("document.getElementById('results').innerText.includes('Large file')"), "large file after rescan");
  await click("Large file");
  const direct = history.locator("article").filter({ has: history.getByRole("button", { name: "Pause", exact: true }) }).first();
  await direct.getByRole("progressbar", { name: "Download progress" }).waitFor();
  await history.bringToFront();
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
  await scanPage(popup);
  await poll(() => popup('!document.querySelector("#rescan")?.disabled && !!document.querySelector("article")'), "second scan");
  const transferOpened = context.waitForEvent("page", { predicate: p => p.url().includes("/transfer.html") });
  await click("HLS film");
  const transfer = await transferOpened;
  assert.equal(await transfer.locator("a.origin").getAttribute("href"), scannedPage);
  await poll(() => transfer.locator("#status").innerText().then(x => /^[2-6] of.*\/s/.test(x)), "HLS checkpoint with speed");
  await transfer.getByRole("button", { name: "Pause", exact: true }).click();
  await transfer.waitForFunction(() => document.querySelector("#status").textContent.startsWith("Paused"));
  const savedParts = requests.filter(r => r === "/part0.ts").length;
  await transfer.getByRole("button", { name: "Resume download" }).click();
  await poll(() => worker.evaluate(async () => Object.values(await chrome.storage.local.get(null))
    .some(item => item.kind === "hls" && item.state === "downloading")), "active transfer before browser exit");
  await context.close();
  expired = true;
  ({ worker, base } = await launch());
  const restored = context.pages()[0]; await restored.goto(base + "/history.html");
  const reopened = context.waitForEvent("page", { predicate: p => p.url().includes("/transfer.html") });
  await restored.getByRole("button", { name: "Resume transfer" }).click();
  const resumed = await reopened;
  await resumed.getByRole("button", { name: "Resume download" }).click();
  await resumed.waitForFunction(() => document.querySelector("#status").textContent.includes("403"));
  await resumed.locator("#refresh summary").click();
  await resumed.locator("#playlist-url").fill(origin + "/master.m3u8?token=different-content");
  await resumed.locator("#verify").click();
  await resumed.waitForFunction(() => document.querySelector("#status").textContent.includes("differs from the saved checkpoint"));
  const sourceOpened = context.waitForEvent("page", { predicate: p => p.url() === scannedPage });
  await restored.getByRole("button", { name: "Find fresh link & resume" }).click();
  assert.equal((await sourceOpened).url(), scannedPage);
  assert.equal(requests.filter(r => r === "/part0.ts").length, savedParts);
  await verifySaved(resumed, "HLS film.ts", Buffer.concat(segments));
  console.log("Passed source links, HLS restart, rejected changed content, signed link renewal and byte-for-byte assembly");
  const mediaPage = await context.newPage(); await mediaPage.goto(origin);
  popup = await toolbar(mediaPage, worker);
  await scanPage(popup);
  await poll(() => popup('!document.querySelector("#rescan")?.disabled && !!document.querySelector("article")'), "fMP4 scan");
  const fragmentOpened = context.waitForEvent("page", { predicate: p => p.url().includes("/transfer.html") });
  await click("Fragmented film");
  const fragmentTransfer = await fragmentOpened;
  await verifySaved(fragmentTransfer, "Fragmented film.mp4", fragmented);
  console.log("Passed byte-range fMP4 download with initialization map and exact output bytes");
  const players = await context.newPage();
  await players.goto(origin + "/players");
  const tabId = await worker.evaluate(async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0].id);
  const state = () => worker.evaluate(async id => (await chrome.storage.session.get("tab:" + id))["tab:" + id], tabId);
  const popupClosed = () => worker.evaluate(async () => !(await chrome.runtime.getContexts({ contextTypes: ["POPUP"] })).length);
  const badge = () => worker.evaluate(tabId => chrome.action.getBadgeText({ tabId }), tabId);
  async function scanPlayers() {
    popup = await toolbar(players, worker);
    await scanPage(popup);
    await poll(() => popup('!document.querySelector("#rescan")?.disabled && !!document.querySelector("article")'), "player scan");
  }
  async function readPickedResults() {
    popup = await attachToolbar(players);
    await poll(() => popup('!document.querySelector("#rescan")?.disabled && !!document.querySelector("article.best")'), "automatic picker results");
  }
  async function choose(title, quality) {
    await popup("(()=>{const s=[...document.querySelectorAll('article')].find(c=>c.querySelector('h2').textContent===" +
      JSON.stringify(title) + ").querySelector('select');s.selectedIndex=[...s.options].findIndex(o=>o.textContent.startsWith(" +
      JSON.stringify(quality) + "));s.dispatchEvent(new Event('change'));})()");
  }
  await scanPlayers();
  assert.match(await popup("document.getElementById('results').textContent"), /Pick a player[\s\S]*Player config/);
  await popup("document.getElementById('pick').click();true");
  await poll(async () => (await state())?.picker && await popupClosed(), "picker activated");
  await players.bringToFront();
  await players.keyboard.press("Escape");
  await poll(async () => !(await state())?.picker, "picker canceled");
  assert.ok(!(await state())?.selected);
  assert.ok(await popupClosed());
  await scanPlayers();
  await popup("document.getElementById('pick').click();true");
  await poll(async () => (await state())?.picker && await popupClosed(), "second picker");
  // Click the containing player element itself, to the right of its video and controls.
  const otherPlaylistReads = requests.filter(name => name === "/qualities.m3u8").length;
  await players.locator('div[data-player][aria-label="My film"]').click({ position: { x: 520, y: 12 } });
  await poll(async () => (await state())?.selected, "chosen player");
  assert.ok(!await players.evaluate(() => window.chosenPlayed || window.otherPlayed));
  await readPickedResults();
  assert.equal(await popup("document.querySelector('article.best h2').textContent"), "My film");
  assert.doesNotMatch(await popup("document.getElementById('results').innerText"), /Unrelated player|Stream qualities/);
  assert.equal(requests.filter(name => name === "/qualities.m3u8").length, otherPlaylistReads, "the pick skips unrelated playlist probes");
  assert.match(await popup("document.querySelector('article.best .reason').textContent"), /player you picked/);
  await mockLookup(worker, { byUrl: { [players.url()]: { type: "video", title: "Other film on the page", videoId: "other" } },
    video: { type: "video", title: "My film", videoId: "chosen", formatId: "direct" } });
  await popup("document.getElementById('extractor').click();true");
  await poll(() => popup("document.getElementById('notice').textContent.includes(\"picked player's source\")"), "lookup resolves selected media");
  assert.deepEqual(await worker.evaluate(() => globalThis.lookupTest.urls), [players.url(), origin + "/film.mp4?high"]);
  const beforeQualityChange = await popup("[...document.querySelectorAll('#results article h2')].map(h=>h.textContent)");
  await choose("My film", "360p");
  assert.deepEqual(await popup("[...document.querySelectorAll('#results article h2')].map(h=>h.textContent)"), beforeQualityChange);
  await click("My film");
  await poll(() => worker.evaluate(async () => (await chrome.downloads.search({})).some(d => d.url.endsWith("film.mp4?low"))), "chosen direct quality");
  await popup("document.getElementById('play').click();true");
  await poll(() => popup("!document.getElementById('play').disabled"), "scoped playback");
  assert.equal(await players.evaluate(() => !!window.chosenPlayed && !window.otherPlayed), true);
  await popup("document.getElementById('watch').click();true");
  await poll(async () => (await badge()) === "…", "armed toolbar badge");
  await mediaPage.evaluate(() => fetch("/opaque?other-tab").then(r => r.ok));
  await players.evaluate(() => fetch("/opaque?manual-play").then(r => r.ok));
  await poll(async () => (await badge()) === "1", "new media in watched tab");
  assert.equal((await state()).watch.found.length, 1);
  await scanPlayers();
  assert.match(await popup("document.getElementById('results').innerText"), /Found while watching/);
  await popup("document.getElementById('watch').click();true");
  await poll(async () => !(await badge()) && await popup("!document.querySelector('#watch').disabled"), "canceled watch");
  // The page link and the inline player config name the same playlist, so they share one card.
  assert.equal(await popup("[...document.querySelectorAll('#results article h2')].filter(h=>h.textContent==='Pick a player').length"), 1);
  assert.doesNotMatch(await popup("document.getElementById('results').innerText"), /Stream qualities/);
  await choose("Pick a player", "90p");
  const qualityOpened = context.waitForEvent("page", { predicate: p => p.url().includes("/transfer.html") });
  await click("Pick a player");
  const qualityTransfer = await qualityOpened;
  assert.match(await qualityTransfer.locator("#quality option:checked").textContent(), /90p/);
  await verifySaved(qualityTransfer, "Pick a player.mp4", fragmented);
  await scanPlayers();
  await popup("document.getElementById('watch').click();true");
  await poll(async () => (await badge()) === "…", "second watch");
  await players.goto(origin);
  await poll(async () => !(await badge()) && !(await state())?.selected, "navigation cleanup");
  await players.evaluate(src => {
    const frame = document.createElement("iframe");
    frame.src = src;
    frame.style.cssText = "width:600px;height:450px";
    document.body.prepend(frame);
  }, origin.replace("127.0.0.1", "localhost") + "/players");
  const embed = players.frameLocator("iframe");
  await embed.locator("#target").waitFor();
  await scanPlayers();
  await popup("document.getElementById('select-element').click();true");
  await poll(async () => (await state())?.picker?.mode === "inspect" && await popupClosed(), "embedded inspector");
  await embed.locator("#target").click();
  const panel = embed.getByRole("region", { name: "Video inspector" });
  const selector = panel.getByRole("combobox", { name: "Video source" });
  await selector.waitFor();
  const inspectorThemes = await controlThemes(players, selector);
  await poll(async () => (await selector.locator("option").count()) === 2, "player sources");
  const low = origin.replace("127.0.0.1", "localhost") + "/film.mp4?low";
  assert.match(await selector.innerText(), /720p/);
  await selector.selectOption(low);
  await panel.getByRole("button", { name: "Download with Chrome", exact: true }).click();
  await poll(async () => (await panel.getByRole("status").innerText()).includes("Download started"), "on-page video download");
  assert.equal(await worker.evaluate(async url => {
    const [download] = await chrome.downloads.search({ url });
    return (await chrome.storage.local.get("direct:" + download.id))["direct:" + download.id]?.page.url;
  }, low), players.url());
  assert.ok(!await embed.locator("#target").evaluate(() => window.chosenPlayed || window.otherPlayed));
  await embed.locator('source[res="360"]').evaluate(source => source.setAttribute("res", "540"));
  await poll(async () => (await selector.innerText()).includes("540p"), "live source change in the pinned player");
  await panel.getByRole("button", { name: "Download options" }).click();
  await poll(async () => (await state())?.selected?.frameId > 0, "selection in cross-origin frame");
  await readPickedResults();
  assert.equal(await popup("document.querySelector('article.best h2').textContent"), "My film");
  await popup("document.getElementById('play').click();true");
  await poll(() => popup("!document.getElementById('play').disabled"), "embedded playback");
  assert.equal(await embed.locator("#target").evaluate(() => !!window.chosenPlayed && !window.otherPlayed), true);
  assert.equal(await players.locator("#deferred").count(), 1);
  const embedUrl = origin.replace("127.0.0.1", "localhost") + "/players";
  const highUrl = origin.replace("127.0.0.1", "localhost") + "/film.mp4?high";
  await mockLookup(worker, { video: { type: "video", title: "Embedded film", videoId: "embed", duration: 8,
    sourceHashes: [hash(highUrl)], formats: [{ formatId: "picked-hd", height: 1080, videoOnly: true, ext: "mp4" }],
    audio: [{ formatId: "en", language: "en" }, { formatId: "es", language: "es" }],
    captions: [{ language: "fr", automatic: false }] } });
  await popup("document.getElementById('extractor').click();true");
  await poll(() => popup("document.getElementById('notice').textContent.includes('picked frame')"), "embed lookup");
  assert.deepEqual(await worker.evaluate(() => globalThis.lookupTest.urls), [embedUrl]);
  const options = await popup("[...document.querySelector('article.best .quality-choice').options].map(o=>o.textContent)");
  assert.ok(options.some(o => o.includes("Merge audio")) && options.some(o => o.includes("720p")));
  await popup("for(const [i,v] of ['es','fr'].entries()){const s=document.querySelectorAll('article.best .track-choice select')[i];s.value=v;s.dispatchEvent(new Event('change'));}true");
  assert.deepEqual(await worker.evaluate(async () => (await chrome.storage.local.get("trackPreferences")).trackPreferences), { audio: "es", caption: "fr", captionAutomatic: false });
  await mockLookup(worker, { hold: true, video: {type:"video", title:"Obsolete lookup"} });
  await popup("document.getElementById('extractor').click();true");
  await poll(() => worker.evaluate(() => !!globalThis.lookupTest.deliver), "lookup before frame navigation");
  await embed.locator("#target").evaluate(() => history.pushState({}, "", "?new-video"));
  await poll(async () => !(await state())?.lookup, "discarded lookup on frame navigation");
  await worker.evaluate(() => globalThis.lookupTest.deliver());
  assert.ok(!(await state())?.lookup);
  // Exercise the separate results window on Chrome versions that reject openPopup.
  await popup("document.getElementById('pick').click();true");
  await poll(async () => (await state())?.picker && await popupClosed(), "fallback picker");
  await worker.evaluate(() => {
    const open = chrome.action.openPopup;
    chrome.action.openPopup = () => {
      chrome.action.openPopup = open;
      throw new Error("Toolbar popup unavailable");
    };
  });
  const fallbackOpened = context.waitForEvent("page", { predicate: p => p.url() === base + "/popup.html#tab=" + tabId });
  await embed.locator("#target").click();
  const fallback = await fallbackOpened;
  await fallback.locator("article.best h2").waitFor();
  const resultThemes = await controlThemes(fallback, fallback.locator("article.best .quality-choice"));
  assert.deepEqual(resultThemes, inspectorThemes);
  assert.equal(await fallback.locator("article.best h2").textContent(), "My film");
  await embed.locator('[data-player][aria-label="My film"]').evaluate(player => player.remove());
  await fallback.reload();
  await fallback.waitForFunction(() => document.getElementById("status").textContent.includes("left the page"));
  assert.equal(await fallback.locator("#results article").count(), 0);
  await fallback.getByRole("button", { name: "Scan page" }).click();
  await fallback.getByRole("heading", { name: "Unrelated player" }).waitFor();
  await fallback.getByRole("button", { name: "Clear selection" }).click();
  await poll(async () => !(await state())?.selected, "results window controls the source tab");
  const fallbackClosed = fallback.waitForEvent("close");
  await players.goto(origin + "/players");
  await fallbackClosed;
  console.log("Passed automatic toolbar reopening for page and embedded picks, Escape and separate-window fallback");
  console.log("Passed picker, scoped playback, group selection, selected download bytes and tab-specific watch badges");
  popup = await toolbar(mediaPage, worker);
  await scanPage(popup);
  await poll(() => popup('!document.querySelector("#rescan")?.disabled && !!document.querySelector("article")'), "cookie retry scan");
  await mockLookup(worker, { auth: true, video: { type: "video", title: "Authenticated film", videoId: "fixture", formatId: "hd" } });
  await popup(`window.testCookieReads=0;
    chrome.permissions.request = async () => true;
    Object.defineProperty(chrome,'cookies',{configurable:true,value:{getAll: async ({url}) => {
      window.testCookieReads++; if(!url.startsWith('http://127.0.0.1:'))throw Error('Unexpected site');
      return [{name:'session',value:'test-only',path:'/',secure:false}];}}});
    document.getElementById('extractor').click();true`);
  await poll(() => popup("!document.getElementById('cookie-retry').hidden"), "sign-in retry offered");
  assert.equal(await popup("window.testCookieReads"), 0);
  await popup("document.getElementById('cookie-retry').click();true");
  await poll(() => popup("document.getElementById('results').innerText.includes('Authenticated film')"), "signed-in metadata");
  assert.equal(await popup("window.testCookieReads"), 1);
  assert.ok(await worker.evaluate(async () => !JSON.stringify([await chrome.storage.session.get(null), await chrome.storage.local.get(null)]).includes("test-only")));
  console.log("Passed cookie-free first lookup, explicit signed-in retry and storage check with a test transport");
  await fragmentTransfer.bringToFront();
  await context.addInitScript(origin => {
    if (!location.href.startsWith("chrome-extension://") || location.pathname !== "/transfer.html") return;
    window.testReadCount = 0;
    window.testNotifications = [];
    chrome.notifications.create = (id, options) => {
      window.testNotifications.push({ id, ...options });
      return Promise.resolve(id);
    };
    chrome.permissions.request = async () => true;
    Object.defineProperty(chrome, "cookies", { configurable: true, value: { getAll: async () => {
      window.testReadCount++;
      return [{ name: "session", value: "transfer-test-only", path: "/", secure: false }];
    } } });
    chrome.runtime.connectNative = () => {
      let receive;
      return { onMessage: { addListener: fn => { receive = fn; } }, onDisconnect: { addListener() {} }, disconnect() {},
        postMessage(request) {
          if (request.action === "delivered") { window.testDelivered = true; receive({ type: "done", delivered: true }); return; }
          window.testNativeRequest = request;
          receive({ type: "progress", message: "Testing format handoff", bytes: 1234, total: 1234 });
          if (!request.cookies) receive({ type: "auth_required", message: "Sign in to download." });
          else if (request.cookies[0].value === "transfer-test-only") {
            receive({ type: "progress", stage: "audio", bytes: 1200, total: 2400, speed: 100, eta: 12 });
            window.testMerge = () => receive({ type: "progress", stage: "merging" });
            // The helper offers the staged file on loopback; Chrome must save it.
            window.testFinish = () => receive({ type: "ready", files: [{ url: origin + "/film.mp4", name: "selected-format.mp4", size: 0 }] });
          }
        } };
    };
  }, origin);
  popup = await toolbar(mediaPage, worker);
  await scanPage(popup);
  await poll(() => popup('!document.querySelector("#rescan")?.disabled && !!document.querySelector("article")'), "native handoff scan");
  await mockLookup(worker, { video: { type: "video", title: "Selected native format", videoId: "fixture",
    formats: [{ formatId: "video", height: 720, videoOnly: true }], audio: [{ formatId: "audio", language: "en" },
      { formatId: "audio-es", language: "es" }], captions: [{ language: "fr", automatic: false }] } });
  await popup("document.getElementById('extractor').click();true");
  await poll(() => popup("document.getElementById('results').innerText.includes('Selected native format')"), "selected format");
  const nativeOpened = context.waitForEvent("page", { predicate: p => p.url().includes("/transfer.html") });
  await click("Selected native format");
  const native = await nativeOpened;
  await native.getByRole("button", { name: "Retry with cookies from 127.0.0.1" }).waitFor();
  assert.equal(await native.evaluate(() => window.testReadCount), 0);
  await native.locator("#cookie-retry").click();
  await native.waitForFunction(() => document.querySelector("#status").textContent.includes("0:12 left on this track"));
  const historyView = await context.newPage();
  await historyView.goto(base + "/history.html");
  const entry = historyView.locator("article").filter({ hasText: "Selected native format" });
  await poll(async () => (await entry.innerText()).includes("Downloading audio"), "history audio stage");
  assert.match(await entry.innerText(), /100 B\/s.*0:12/);
  await native.evaluate(() => window.testMerge());
  await poll(async () => (await entry.innerText()).includes("Merging video and audio"), "history merge stage");
  assert.doesNotMatch(await entry.innerText(), /left on this track/);
  await native.evaluate(() => window.testFinish());
  await verifySaved(native, "selected-format.mp4", film);
  assert.equal(await native.evaluate(() => window.testDelivered), true);
  await native.waitForFunction(() => document.querySelector("#status").textContent === "Saved to Downloads · selected-format.mp4");
  assert.equal(await native.evaluate(() => window.testNotifications.at(-1).contextMessage), "Saved to Downloads");
  assert.equal(await native.evaluate(() => window.testReadCount), 1);
  const handoff = await native.evaluate(() => window.testNativeRequest);
  assert.equal(handoff.action, "download"); assert.equal(handoff.formatId, "video+audio-es");
  assert.deepEqual(handoff.caption, { language: "fr", automatic: false });
  assert.equal(handoff.videoId, "fixture"); assert.equal(handoff.url, mediaPage.url());
  const record = await worker.evaluate(async id => (await chrome.storage.local.get("job:" + id))["job:" + id], handoff.id);
  assert.ok(!JSON.stringify(record).includes("transfer-test-only"));
  assert.equal(record.state, "complete"); assert.equal(record.page.url, mediaPage.url());
  console.log("Passed toolbar format selection, transfer handoff and native history state with a test transport");
  const mixed = await context.newPage();
  await mixed.goto(origin + "/mixed");
  const mixedId = await worker.evaluate(async url => (await chrome.tabs.query({ url }))[0].id, mixed.url());
  const results = await context.newPage();
  await results.goto(base + "/popup.html#tab=" + mixedId);
  await results.locator("#images-view").click();
  const imageMode = () => worker.evaluate(async id => (await chrome.storage.session.get("tab:" + id))["tab:" + id]?.imageMode, mixedId);
  await results.getByRole("button", { name: "Scan page" }).waitFor();
  assert.equal(await imageMode(), undefined, "switching to Images does not arm the picker");
  await results.getByRole("button", { name: "Scan page" }).click();
  const row = name => results.locator("#image-results article").filter({ hasText: name });
  await row("Framed photo").waitFor();
  assert.equal(await results.locator("#image-results article").count(), 3);
  assert.match(await row("Framed photo").innerText(), /320w/);
  await results.reload();
  await results.getByRole("button", { name: "Scan page" }).click();
  await row("Animation").getByRole("button", { name: "Download", exact: true }).click();
  const savedImage = async (format, title) => worker.evaluate(async ({ format, title }) => {
    const entry = Object.values(await chrome.storage.local.get(null)).find(j => j.mediaType === "image" &&
      j.format === format && j.title === title);
    if (!entry) return;
    const [d] = await chrome.downloads.search({ id: entry.id });
    if (d?.state === "complete") return { filename: d.filename, page: entry.page };
  }, { format, title });
  const gif = await poll(() => savedImage("gif", "Animation"), "original animated image");
  assert.equal(path.dirname(gif.filename), temp);
  assert.deepEqual(await readFile(gif.filename), animated);
  const portrait = row("Framed photo");
  const imageQuality = portrait.getByRole("combobox", { name: "Quality for Framed photo" });
  assert.deepEqual(await controlThemes(results, imageQuality), resultThemes);
  await portrait.getByRole("button", { name: "Check sizes" }).click();
  await poll(async () => (await imageQuality.innerText()).includes("640 × 360"), "verified larger version");
  await imageQuality.selectOption(await imageQuality.locator("option").filter({ hasText: "80 × 45" }).getAttribute("value"));
  const scanPreview = portrait.getByRole("button", { name: "Enlarge preview: Framed photo" });
  await scanPreview.click();
  const scanViewer = results.getByRole("dialog", { name: "Framed photo" });
  await poll(() => scanViewer.locator("img").evaluate(img => img.naturalWidth === 80), "expanded selected scan image");
  await results.keyboard.press("Escape");
  await scanViewer.waitFor({ state: "hidden" });
  assert.ok(await scanPreview.evaluate(button => button.matches(":focus")));
  await portrait.getByRole("button", { name: "Download", exact: true }).click();
  const smallOriginal = await poll(() => savedImage("png", "Framed photo"), "explicit low-resolution source");
  assert.deepEqual(await readFile(smallOriginal.filename), small);
  await results.locator("#image-format").selectOption("webp");
  await row("Framed photo").getByRole("button", { name: "Download", exact: true }).click();
  const webp = await poll(() => savedImage("webp", "Framed photo"), "converted frame image");
  assert.equal(webp.page.url, mixed.url());
  const webpFile = await readFile(webp.filename);
  assert.equal(webpFile.toString("ascii", 8, 12), "WEBP");
  assert.deepEqual(await worker.evaluate(async bytes => {
    const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: "image/webp" }));
    return [bitmap.width, bitmap.height];
  }, [...webpFile]), [80, 45]);
  await historyView.locator("#media-filter").selectOption("image");
  await historyView.getByRole("heading", { name: "Framed photo" }).first().waitFor();
  assert.equal(await historyView.locator("article").count(), 3);
  await historyView.locator("#media-filter").selectOption("video");
  await entry.waitFor();
  assert.equal(await historyView.getByRole("heading", { name: "Framed photo" }).count(), 0);
  await results.locator("#image-format").selectOption("jpg");
  await worker.evaluate(() => chrome.offscreen.closeDocument());
  await results.locator("#image-results article").evaluateAll(cards => {
    for (const card of cards.filter(c => ["Framed photo", "Animation"].includes(c.querySelector("h2").textContent))) {
      card.querySelector(".result-action").click();
    }
  });
  for (const title of ["Framed photo", "Animation"]) {
    const jpeg = await poll(() => savedImage("jpg", title), "concurrent JPG conversion");
    assert.equal((await readFile(jpeg.filename)).readUInt16BE(0), 0xffd8);
  }
  assert.equal(await worker.evaluate(async () => (await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] })).length), 1);
  await poll(() => worker.evaluate(async () => !Object.keys(await chrome.storage.session.get(null)).some(k => k.startsWith("converted:"))), "released conversion buffers");
  const gallery = mixed.frameLocator("iframe");
  const framedPhoto = gallery.getByAltText("Framed photo", { exact: true }).first();
  const galleryOrigin = origin.replace("127.0.0.1", "localhost");
  const galleryLog = await context.newCDPSession(mixed.frame({ url: galleryOrigin + "/gallery" }));
  const autofocusWarnings = [];
  galleryLog.on("Log.entryAdded", ({ entry }) => {
    if (/blocked autofocusing/i.test(entry.text)) autofocusWarnings.push(entry.text);
  });
  await galleryLog.send("Log.enable");
  const largerUrl = galleryOrigin + "/full.png?picker";
  let releaseLarger;
  const largerReady = new Promise(resolve => { releaseLarger = resolve; });
  await mixed.route(largerUrl, async route => {
    await largerReady;
    await route.fulfill({ contentType: "image/png", body: full });
  });
  await framedPhoto.evaluate(img => {
    img.dataset.full = "/full.png?picker";
    const picture = document.createElement("picture");
    const source = document.createElement("source");
    source.media = "(min-width: 99999px)";
    source.srcset = "/small.png?picture 80w";
    img.replaceWith(picture);
    picture.append(source, img);
  });
  await results.getByRole("button", { name: "Select element" }).click();
  await framedPhoto.click();
  const source = gallery.getByRole("combobox", { name: "Image source" });
  assert.deepEqual(await controlThemes(mixed, source), inspectorThemes);
  const enlarge = gallery.getByRole("button", { name: "Enlarge image preview" });
  const viewer = gallery.getByRole("dialog", { name: "Image preview" });
  const smallUrl = galleryOrigin + "/small.png?picture";
  await source.selectOption(smallUrl);
  await source.focus();
  releaseLarger();
  await poll(async () => (await source.innerText()).includes("640 × 360"), "larger source added to the dropdown");
  const matchingSizes = source.locator("option").filter({ hasText: "80 × 45" });
  await poll(async () => (await matchingSizes.count()) === 2, "both equal-resolution sources");
  const smallOptions = await matchingSizes.allTextContents();
  assert.ok(smallOptions.some(label => label.includes("picture")) && smallOptions.some(label => label.includes("img srcset")));
  assert.equal(await source.inputValue(), smallUrl);
  assert.ok(await source.evaluate(select => select.matches(":focus")));
  await poll(() => enlarge.locator("img").evaluate(img => img.naturalWidth === 80), "selected thumbnail pixels");
  await enlarge.focus();
  await mixed.keyboard.press("Enter");
  await viewer.waitFor();
  assert.deepEqual(autofocusWarnings, []);
  assert.ok(await viewer.getByRole("button", { name: "Close preview" }).evaluate(button => button.matches(":focus")));
  await galleryLog.detach();
  await poll(() => viewer.locator("img").evaluate((img, url) => img.src === url && img.naturalWidth === 80, smallUrl), "selected rendition in the viewer");
  const openImage = viewer.getByRole("link", { name: "Open image in new tab" });
  const [imageTab] = await Promise.all([context.waitForEvent("page"), openImage.click()]);
  await imageTab.waitForURL(smallUrl);
  assert.equal(await imageTab.evaluate(() => window.opener), null);
  await imageTab.close();
  await mixed.bringToFront();
  await mixed.keyboard.press("Escape");
  await viewer.waitFor({ state: "hidden" });
  assert.ok(await enlarge.evaluate(button => button.matches(":focus")));
  assert.equal(await source.inputValue(), smallUrl);
  const saveFormat = gallery.getByRole("combobox", { name: "Save format" });
  await saveFormat.selectOption("bmp");
  await gallery.getByRole("button", { name: "Convert & save" }).click();
  const bitmap = await poll(() => savedImage("bmp", "Framed photo"), "converting the previewed small source");
  const bitmapBytes = await readFile(bitmap.filename);
  assert.deepEqual([bitmapBytes.readInt32LE(18), bitmapBytes.readInt32LE(22)], [80, 45]);
  await saveFormat.selectOption("original");
  await source.selectOption(largerUrl);
  await enlarge.click();
  await poll(() => viewer.locator("img").evaluate(img => img.naturalWidth === 640), "switching the expanded rendition");
  assert.equal(await openImage.getAttribute("href"), largerUrl);
  await viewer.getByRole("button", { name: "Close preview" }).click();
  await gallery.getByRole("button", { name: "Save original" }).click();
  const exactSave = await poll(() => worker.evaluate(async url => {
    const [item] = await chrome.downloads.search({ url, state: "complete" });
    return item?.filename;
  }, largerUrl), "saving the previewed full-size image");
  assert.deepEqual(await readFile(exactSave), full);

  // Check a transparent, frame-local source that Chrome cannot open directly in a tab.
  await mixed.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 32; canvas.height = 16;
    canvas.getContext("2d").fillRect(0, 0, 8, 8);
    const img = new Image(96, 48);
    img.alt = "Transparent swatch"; img.src = canvas.toDataURL(); document.body.prepend(img);
  });
  await mixed.getByAltText("Transparent swatch", { exact: true }).click();
  const mainEnlarge = mixed.getByRole("button", { name: "Enlarge image preview" });
  await mainEnlarge.click();
  const mainViewer = mixed.getByRole("dialog", { name: "Image preview" });
  await poll(() => mainViewer.locator("img").evaluate(img => img.naturalWidth === 32), "inline transparent preview");
  assert.ok((await mainViewer.locator("img").boundingBox()).width > (await mainEnlarge.boundingBox()).width * 2);
  assert.ok(await mainViewer.getByRole("link", { name: "Open image in new tab" }).isHidden());
  await mixed.keyboard.press("Escape");
  await mainViewer.waitFor({ state: "hidden" });
  await mixed.keyboard.press("Escape");
  await poll(() => worker.evaluate(async id => !(await chrome.storage.session.get("tab:" + id))["tab:" + id]?.imageMode, mixedId), "closing all image inspectors");
  const opened = await toolbar(mixed, worker);
  await poll(() => opened("!document.getElementById('image-panel').hidden"), "tab remembers Images");
  await poll(() => opened("!document.getElementById('select-element').disabled"), "image toolbar ready");
  assert.ok(!(await imageMode()), "opening the toolbar in Images does not arm the picker");
  await opened("document.getElementById('videos-view').click();true");
  await scanPage(opened);
  await poll(() => opened("document.getElementById('results').innerText.includes('Film')"), "video on the mixed page");
  await opened("document.getElementById('watch').click();true");
  const mixedState = () => worker.evaluate(async id => (await chrome.storage.session.get("tab:" + id))["tab:" + id], mixedId);
  await poll(async () => (await mixedState())?.watch, "mixed media watch");
  const watchToken = (await mixedState()).watch.token;
  const inspectPopup = await toolbar(mixed, worker);
  await inspectPopup("document.getElementById('images-view').click();true");
  await poll(() => inspectPopup("!document.getElementById('select-element').disabled && !document.getElementById('image-panel').hidden"), "image tools");
  await inspectPopup("document.getElementById('select-element').click();true");
  await poll(async () => (await mixedState()).imageMode, "image inspector with video watch");
  await mixed.frameLocator("iframe").getByAltText("Framed photo", { exact: true }).first().click();
  await mixed.keyboard.press("Escape");
  await poll(async () => !(await mixedState()).imageMode, "escape keeps the video watch");
  assert.equal((await mixedState()).watch.token, watchToken);
  assert.equal(await worker.evaluate(id => chrome.action.getBadgeText({ tabId: id }), mixedId), String((await mixedState()).watch.found.length || "…"));
  console.log("Passed mixed-media views, embedded image source selection, expanded previews, new-tab viewing, exact saves and shared history");
  const local = await context.newPage();
  const localHtml = path.join(temp, "gallery.html");
  await writeFile(localHtml, '<title>Local gallery</title><img src="photo.png" alt="Local photo">');
  await local.goto(pathToFileURL(localHtml).href);
  const localCDP = await context.newCDPSession(local);
  await localCDP.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: temp });
  const fileAllowed = await worker.evaluate(() => chrome.extension.isAllowedFileSchemeAccess());
  const localId = await worker.evaluate(async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0].id);
  const localResults = await context.newPage();
  await localResults.goto(base + "/popup.html#tab=" + localId);
  if (fileAllowed) {
    await localResults.getByRole("button", { name: "Scan page" }).click();
    await localResults.getByRole("heading", { name: "Local photo" }).waitFor();
    await localResults.locator("#image-results .result-action").click();
    const saved = await poll(async () => {
      const notice = await localResults.locator("#image-notice").textContent();
      if (notice && !/^(?:Checking|Saving) /.test(notice)) throw new Error(notice);
      return savedImage("png", "Local photo");
    }, "local original image").catch(async error => {
      console.error(await localResults.locator("#image-notice").textContent(), await worker.evaluate(async () => ({
        entries: Object.values(await chrome.storage.local.get(null)).filter(record => record.page?.url.startsWith("file:")),
        downloads: (await chrome.downloads.search({})).filter(download => download.url.startsWith("file:"))
      })));
      throw error;
    });
    assert.deepEqual(await readFile(saved.filename), photo);
    assert.equal(saved.page.url, local.url());
    console.log("Passed local gallery scan, source-page tracking and byte-identical PNG save");
  } else {
    await localResults.locator("#images-view").click();
    await localResults.waitForFunction(() => /local file|file URLs/.test(document.getElementById("image-status").textContent));
    console.log("Passed local-file access-off guidance");
  }
  await context.close();
  ({ worker, base } = await launch());
  const fresh = await context.newPage(); await fresh.goto(origin + "/mixed");
  const restoredView = await toolbar(fresh, worker);
  await poll(() => restoredView("!document.getElementById('image-panel').hidden && !document.getElementById('rescan').disabled"), "Images preference after Chrome restart");
  assert.equal(await restoredView("document.querySelectorAll('#image-results article').length"), 0);
  assert.equal(await worker.evaluate(async () => (await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] })).length), 0,
    "opening the image toolbar does not start the converter");
  await restoredView("document.getElementById('select-element').click();true");
  await poll(() => worker.evaluate(async () => !(await chrome.runtime.getContexts({ contextTypes: ["POPUP"] })).length), "returning to the armed image picker");
  await fresh.bringToFront();
  await fresh.getByAltText("Animation").click();
  await fresh.getByRole("region", { name: "Image inspector" }).waitFor();
  await fresh.keyboard.press("Escape");
  const imagesMenu = await toolbar(fresh, worker);
  await poll(() => imagesMenu("!document.getElementById('image-panel').hidden && !document.getElementById('rescan').disabled"), "image page actions");
  await fresh.evaluate(() => {
    const image = new Image(60, 40); image.alt = "Added after opening"; image.src = "/full.png"; document.body.append(image);
  });
  await scanPage(imagesMenu);
  await poll(() => imagesMenu("document.getElementById('image-results').innerText.includes('Added after opening')"), "shared Scan page for images");
  await imagesMenu("document.getElementById('videos-view').click();true");
  await poll(() => worker.evaluate(async () => (await chrome.storage.local.get('mediaView')).mediaView === "videos"), "Videos preference");
  const another = await context.newPage(); await another.goto(origin + "/players");
  const otherToolbar = await toolbar(another, worker);
  await poll(() => otherToolbar("document.getElementById('videos-view').getAttribute('aria-pressed') === 'true' && !document.getElementById('rescan').disabled"), "Videos on another tab");
  await another.evaluate(() => {
    const video = document.createElement("video"); video.title = "Added player"; video.src = "/late.mp4"; document.body.append(video);
  });
  await otherToolbar("document.getElementById('rescan').click();true");
  await poll(() => otherToolbar("document.getElementById('results').innerText.includes('Added player')"), "shared Scan page for videos");
  console.log("Passed exact image rendition saves and conversion, pinned video downloads and cross-session media choice");
} finally {
  await context?.close();
  server?.closeAllConnections(); server?.close();
  await rm(temp, { recursive: true, force: true, maxRetries: 6, retryDelay: 250 });
}
