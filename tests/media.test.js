import test from "node:test";
import assert from "node:assert/strict";
import { associateStreams, mediaType, rankedCandidates, responseCandidate, safeName } from "../extension/catalog.js";
import { parsePlaylist, writePart } from "../extension/hls.js";

const base = "https://example.test/path/master.m3u8?token=original";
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
