import test from "node:test";
import assert from "node:assert/strict";
import { associateStreams, formatDuration, groupCandidates, recommendationReason, mediaType, rankedCandidates, responseCandidate, safeName, sourcePage } from "../extension/catalog.js";
import { cookieSite } from "../extension/site-cookies.js";
import { addHelperFormats, indexSources, preferredCaption } from "../extension/helper-results.js";
import { parsePlaylist, sameLayout, writePart } from "../extension/hls.js";
import { downloadFile } from "../extension/downloads.js";

const base = "https://example.test/path/master.m3u8?token=original";
test("do not hand an HTML response to Chrome even when the URL or MIME claims media", async t => {
  const download = t.mock.fn(async () => 42);
  const record = t.mock.fn(async () => {});
  globalThis.chrome = { downloads: { download }, storage: { local: { set: record } } };
  t.after(() => { delete globalThis.chrome; });
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response(
    "\uFEFF \n<!-- server error -->\n<html>Sign in to continue</html>", { headers: { "Content-Type": "video/mp4" } }
  ));
  await assert.rejects(downloadFile({ url: "https://cdn.test/video.mp4" }, {}), /HTML page/i);
  fetch.mock.mockImplementation(async () => new Response("<html>Sign in</html>", { headers: { "Content-Type": "text/html" } }));
  await assert.rejects(downloadFile({ url: "https://cdn.test/photo.png" }, { mediaType: "image" }), /HTML page/i);
  assert.equal(download.mock.callCount(), 0);
  assert.equal(record.mock.callCount(), 0);
});

test("start the original signed URL when a generic binary response starts with media bytes", async t => {
  const download = t.mock.fn(async () => 42);
  globalThis.chrome = { downloads: { download }, storage: { local: { set: async () => {} } } };
  t.after(() => { delete globalThis.chrome; });
  const cancel = t.mock.fn();
  const url = "https://cdn.test/opaque?sig=a%2Fb";
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(Uint8Array.from([0, 0, 0, 24, 102, 116, 121, 112, 105, 115, 111, 109]));
      controller.enqueue(new Uint8Array(512));
    },
    cancel
  }), { headers: { "Content-Type": "application/octet-stream" } }));
  assert.equal(await downloadFile({ url }, {}), 42);
  assert.equal(fetch.mock.calls[0].arguments[0], url);
  assert.equal(cancel.mock.callCount(), 1);
  assert.equal(download.mock.calls[0].arguments[0].url, url);
  assert.equal(download.mock.calls[0].arguments[0].filename, "Video.mp4");
  assert.equal(download.mock.calls[0].arguments[0].saveAs, false);
});

test("group formats with the same video's browser sources and retain ambiguous players", async () => {
  const rows = [360, 720].map(h => ({ url: "https://cdn.test/" + h + ".mp4", kind: "file", documentId: "d", height: h }));
  const hashes = new Map();
  await indexSources(rows, hashes);
  const lookup = { status: "done", scope: "page", url: base, video: { videoId: "movie", duration: 9,
    sourceHashes: [...hashes.values()], formats: [{ formatId: "v1080", height: 1080, videoOnly: true, size: 4000 }],
    audio: [{ formatId: "en", language: "en", size: 1000 }, { formatId: "es", language: "es", size: 1100 }] } };
  const groups = groupCandidates(rows);
  addHelperFormats(groups, lookup, hashes, { audio: "es" });
  assert.equal(groups.length, 1);
  assert.equal(groups[0].options.length, 3);
  assert.equal(groups[0].options[0].formatId, "v1080+es");
  assert.equal(groups[0].options[0].size, 5100);
  for (const distinct of ["playerId", "documentId"]) {
    const ambiguous = groupCandidates(rows.map((row, i) => ({ ...row, [distinct]: String(i) })));
    addHelperFormats(ambiguous, lookup, hashes, {});
    assert.equal(ambiguous.length, 3);
  }
});

test("remember caption language and distinguish authored and automatic tracks", () => {
  const captions = [{ language: "fr", automatic: false }, { language: "fr", automatic: true }];
  assert.equal(preferredCaption({ captions }, { caption: "fr" }), captions[0]);
  assert.equal(preferredCaption({ captions }, { caption: "fr", captionAutomatic: true }), captions[1]);
  assert.equal(preferredCaption({ captions }, { caption: "en" }), undefined);
});

test("prefer the remembered muxed audio language at the same resolution in a mixed quality menu", () => {
  const file = { url: "https://cdn.test/film.mp4", height: 720, size: 2000, kind: "file" };
  const formats = [
    { formatId: "en", language: "en", height: 720, size: 3000 },
    { formatId: "es", language: "es", height: 720, size: 1000 },
    { formatId: "hd", language: "en", height: 1080 },
  ];
  const groups = groupCandidates([file]);
  addHelperFormats(groups, { status: "done", url: base, video: { formats, directUrl: file.url } }, new Map(), { audio: "es" });
  const options = groups[0].options;
  assert.deepEqual(options.map(o => o.formatId || o.kind), ["hd", "es", "en", "file"]);
  assert.equal(recommendationReason(options[1], options[2], "es"), "Preferred audio language");
});

test("format real media duration, parse structured size, and retain the scanned page route", () => {
  const [row] = rankedCandidates([{ url: "https://cdn.test/movie.mp4", source: "Metadata", isoDuration: "PT1H2M3.25S", contentSize: "2 MiB" }]);
  assert.equal(formatDuration(row.duration), "1:02:03");
  assert.equal(formatDuration(67), "1:07");
  assert.equal(formatDuration(Infinity), "");
  assert.equal(row.size, 2 * 1024 ** 2);
  assert.equal(sourcePage("https://example.test/?watch=43#part-3", "Film").url, "https://example.test/?watch=43#part-3");
  assert.equal(sourcePage("javascript:void(0)"), null);
});
test("accept rotated signatures only with matching segment identities, durations, sequence and byte ranges", () => {
  const playlist = "#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:14\n#EXTINF:8,\n#EXT-X-BYTERANGE:20@0\nseg.ts?id=9&token=old\n#EXT-X-ENDLIST";
  const original = parsePlaylist(playlist, base);
  const changed = (a, b) => parsePlaylist(playlist.replace(a, b), base);
  assert.equal(sameLayout(original, changed("token=old", "token=new")), true);
  for (const [a, b] of [["id=9", "id=10"], ["SEQUENCE:14", "SEQUENCE:15"], ["EXTINF:8", "EXTINF:9"], ["20@0", "20@1"]]) {
    assert.equal(sameLayout(original, changed(a, b)), false);
  }
});
test("find opaque media by MIME, keep signed URLs, and suppress fragments", () => {
  assert.equal(mediaType(base.replace("master.m3u8", "play"), "application/vnd.apple.mpegurl"), "hls");
  assert.equal(mediaType("https://cdn.test/opaque", "video/mp4"), "file");
  for (const path of ["seg1.m4s", "init.mp4", "chunk-001.mp4", "film.mp4?range=0-500", "audio.m4a"]) {
    assert.equal(mediaType("https://cdn.test/" + path, "video/mp4"), null);
  }
  assert.equal(mediaType("file:///private/a.mp4"), null);
  const response = responseCandidate({ url: "https://cdn.test/opaque?signed=a%2Fb", statusCode: 206, method: "GET",
    documentId: "d", responseHeaders: [{ name: "content-type", value: "video/mp4" }, { name: "Content-Range", value: "bytes 0-1/3000000" }] });
  assert.equal(response.size, 3000000);
  assert.equal(response.url, "https://cdn.test/opaque?signed=a%2Fb");
});
test("merge player and network evidence, rank the visible player above a larger preview", () => {
  const item = { url: "https://cdn.test/film.mp4", source: "Player", area: 100000, title: "Film", height: 720 };
  const alt = { ...item, url: "https://cdn.test/film-hd.mp4", height: 1080 };
  const result = rankedCandidates([item, { ...alt, url: "https://cdn.test/preview.mp4", height: 2160 }, alt,
    { url: alt.url, mime: "video/mp4", size: 10000, source: "Network" }]);
  assert.equal(result.length, 3);
  assert.equal(result[0].size, 10000);
  assert.equal(result[0].url, alt.url);
  assert.equal(result[0].title, "Film");
  assert.equal(safeName(" ..NUL. "), "_NUL");
});
test("select highest resolution and recognize separate audio groups", () => {
  const { variants } = parsePlaylist([
    "#EXTM3U", '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="stereo",URI="audio.m3u8"',
    "#EXT-X-STREAM-INF:BANDWIDTH=99000,RESOLUTION=640x360", "low.m3u8",
    '#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1920x1080,CODECS="avc1.4d,mp4a.40",AUDIO="stereo"',
    "../hd.m3u8?sig=%2F", "#EXT-X-STREAM-INF:BANDWIDTH=9999999,CODECS=\"mp4a.40.2\"", "audio.m3u8",
  ].join("\n"), base);
  assert.equal(variants.length, 2);
  assert.equal(variants[0].url, "https://example.test/hd.m3u8?sig=%2F");
  assert.equal(variants[0].separate, true);
});
test("associate an observed manifest only with an unambiguous same-frame streaming blob", () => {
  const player = { kind: "stream", url: "blob:https://example.test/a", documentId: "main",
    title: "Feature", source: "Player", duration: 8, height: 720 };
  const manifest = { kind: "hls", url: base, source: "Network", observed: true, documentId: "main", bitrate: 1000000 };
  const result = associateStreams([player, { ...manifest }]);
  assert.equal(result.length, 1);
  assert.equal(result[0].size, 1000000);
  assert.equal(result[0].title, "Feature");
  assert.equal(associateStreams([player, { ...manifest, documentId: "frame" }]).length, 2);
  assert.equal(associateStreams([player, manifest, { ...manifest, url: base + "2" }]).length, 3);
});
test("preserve initialization map, implicit ranges, playlist order and duration", () => {
  const plan = parsePlaylist(['#EXTM3U', '#EXT-X-MAP:URI="a",BYTERANGE="8@0"', "#EXTINF:1,", "#EXT-X-BYTERANGE:10@8",
    "a", "#EXTINF:2,", "#EXT-X-BYTERANGE:10", "a", "#EXT-X-ENDLIST"].join("\n"), base);
  assert.equal(plan.ext, "mp4");
  assert.equal(plan.duration, 3);
  assert.deepEqual(plan.parts.map(p => p.range), [{ start: 0, end: 7 }, { start: 8, end: 17 }, { start: 18, end: 27 }]);
});
test("reject incomplete, encrypted and discontinuous playlists", () => {
  for (const line of ["#EXT-X-KEY:METHOD=AES-128", "#EXT-X-GAP", "#EXT-X-DISCONTINUITY", "#EXT-X-BYTERANGE:100"]) {
    assert.throws(() => parsePlaylist(["#EXTM3U", "#EXTINF:1,", line, "a", "#EXT-X-ENDLIST"].join("\n"), base));
  }
  assert.throws(() => parsePlaylist("#EXTM3U\n#EXTINF:1,\na.ts", base), /live/);
});
test("reject incorrect range responses without committing partial bytes", async t => {
  t.mock.method(globalThis, "fetch", async () => new Response(new Uint8Array(33)));
  let aborted = false;
  const out = { abort: async () => { aborted = true; }, close: () => assert.fail(), write: () => assert.fail() };
  await assert.rejects(writePart({ url: base, range: { start: 1, end: 2 } }, "mp4", 1, out, new AbortController().signal), /byte range/);
  assert.equal(aborted, true);
});


test("scope shared URLs to declared players and keep observed matches separate", () => {
  const common = { url: "https://cdn.test/shared.mp4", documentId: "one", source: "Player", height: 720 };
  const selected = { documentId: "one", playerId: "1" };
  const rows = rankedCandidates([{ ...common, ...selected }, { ...common, playerId: "2" },
    { ...common, ...selected, documentId: "two", height: 2160 },
    { ...common, ...selected, height: 360, url: "https://cdn.test/low.mp4", playing: true },
    { ...common, source: "Network", height: 0, size: 100 }]);
  const groups = groupCandidates(associateStreams(rows, selected));
  assert.deepEqual(groups.map(g => g.options.length), [2, 1, 1]);
  assert.equal(groups[0].options[0].height, 720);
  assert.equal(groups[0].options[0].size, 100);
  assert.match(recommendationReason(groups[0].options[0], groups[1].options[0]), /player you picked/);
  assert.equal(groups[1].options[0].size, 0);
  const probe = { ...selected, start: 10, end: 20 };
  const a = { documentId: "one", url: base, observed: true, kind: "hls", source: "Network", observedAt: 12 };
  const b = { ...a, url: "https://cdn.test/other.m3u8" };
  assert.deepEqual(associateStreams([a,b], selected, probe).map(i => i.match), ["possible", "possible"]);
  assert.equal(associateStreams([a], selected, probe)[0].match, "likely");
});

test("offer cookie retry for the requested source origin", () => {
  const page = "https://video.example/watch";
  assert.equal(cookieSite(page, "https://video.example/master"), "video.example");
  for (const url of ["https://other.example/watch", "http://video.example/watch", "https://video.example:444/watch",
    "https://someone@video.example/watch", "data:text/html,ok"]) assert.equal(cookieSite(page, url), "");
  assert.equal(cookieSite("http://video.example", "http://video.example"), "");
});

test("group per-quality playlists from a player config into one result led by the highest quality", () => {
  const cdn = "https://cdn.test/hls/videos/2023/123/";
  const row = (height, url, extra = {}) => ({ kind: "hls", url: cdn + url + "/master.m3u8?hash=" + height, documentId: "doc",
    title: "Clip", duration: 912, height, size: height * 1000, estimated: true, source: "Player config", ...extra });
  const groups = groupCandidates([
    row(720, "720P_4000K_123.mp4", { source: "Network", playing: true, likelyPlayer: true, area: 640 * 360 }),
    row(1080, "1080P_4000K_123.mp4"), row(480, "480P_2000K_123.mp4"),
    row(720, "720P_4000K_123.mp4", { url: cdn + "720P_4000K_123.mp4/master.m3u8?hash=other" }),
    { kind: "hls", url: "https://cdn.test/hls/videos/2023/999/720P_4000K_999.mp4/master.m3u8", documentId: "doc",
      title: "Related clip", duration: 30, height: 720, source: "Player config" }
  ]);
  assert.equal(groups.length, 2);
  assert.deepEqual(groups[0].options.map(o => o.height), [1080, 720, 480]);
  assert.ok(groups[0].options.every(o => o.playing && o.likelyPlayer));
  assert.equal(recommendationReason(groups[0].options[0], groups[1].options[0]), "Likely stream for the visible player");
});

test("merge same-title renditions only when their URLs differ just by quality", () => {
  const row = (url, height) => ({ kind: "hls", url, documentId: "doc", title: "Episode", duration: 600, height, source: "Player config" });
  const variants = groupCandidates([row("https://cdn.test/v/abc/720/index.m3u8", 720), row("https://cdn.test/v/abc/1080/index.m3u8", 1080)]);
  assert.deepEqual(variants.map(g => g.options.map(o => o.height)), [[1080, 720]]);
  const unrelated = groupCandidates([row("https://cdn.test/v/abc/720/index.m3u8", 720), row("https://cdn.test/v/xyz/720/index.m3u8", 720),
    row("https://other.test/v/abc/1080/index.m3u8", 1080)]);
  assert.equal(unrelated.length, 3);
});
