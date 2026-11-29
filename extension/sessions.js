import { mediaIdentity, readPlaylist, sameLayout, writePart } from "./hls.js";

export const jobKey = id => "job:" + id;
export const lockKey = id => "VidEO transfer " + id;

export async function stage(id, create = false) {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(id, { create });
}

export async function clearStage(id) {
  const root = await navigator.storage.getDirectory();
  try { await root.removeEntry(id, { recursive: true }); }
  catch (error) { if (error.name !== "NotFoundError") throw error; }
}

export async function storePlan(id, plan) {
  const dir = await stage(id, true);
  const file = await dir.getFileHandle("playlist.json", { create: true });
  const out = await file.createWritable();
  await out.write(JSON.stringify(plan));
  await out.close();
}

export async function loadPlan(id) {
  const dir = await stage(id);
  const file = await dir.getFileHandle("playlist.json");
  return JSON.parse(await (await file.getFile()).text());
}

export async function refreshPlan(id, old, nextIndex, link, signal, { checkNext = false } = {}) {
  const url = new URL(link);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new Error("Enter an HTTP or HTTPS playlist URL.");
  let fresh = await readPlaylist(url.href, signal);
  if (fresh.variants) {
    const variants = fresh.variants.filter(v => !v.separate);
    const exact = variants.filter(v => old.mediaUrl && mediaIdentity(v.url) === mediaIdentity(old.mediaUrl));
    let match;
    // Older checkpoints store segment identities but omit the child playlist URL.
    for (const variant of exact.length ? exact : variants) {
      let candidate;
      try { candidate = await readPlaylist(variant.url, signal); }
      catch { signal.throwIfAborted(); continue; }
      if (!candidate.parts || !sameLayout(old, candidate)) continue;
      if (match) throw new Error("Multiple renditions match. Supply the media playlist for the original quality.");
      match = candidate;
    }
    if (!match) throw new Error("The refreshed playlist has no matching saved rendition. The saved parts are intact.");
    fresh = match;
  }
  if (!fresh.parts || !sameLayout(old, fresh)) throw new Error("The playlist differs from the saved video or quality. The saved parts are intact.");
  const dir = await stage(id);
  const checkpoints = nextIndex > 0 ? new Set([nextIndex - 1]) : new Set();
  if (nextIndex && old.ext === "mp4") checkpoints.add(0);
  for (const index of checkpoints) {
    const file = await (await dir.getFileHandle(String(index))).getFile();
    let offset = 0;
    const mismatch = "The refreshed media differs from the saved checkpoint. The saved parts are intact.";
    await writePart(fresh.parts[index], fresh.ext, index, {
      async write(bytes) {
        const saved = new Uint8Array(await file.slice(offset, offset + bytes.length).arrayBuffer());
        if (saved.length !== bytes.length || !bytes.every((b, i) => b === saved[i])) throw new Error(mismatch);
        offset += bytes.length;
      },
      async close() { if (offset !== file.size) throw new Error(mismatch); },
      async abort() {},
    }, signal);
  }
  if (checkNext && nextIndex < fresh.parts.length) {
    const part = fresh.parts[nextIndex], start = part.range?.start || 0;
    const reply = await fetch(part.url, { credentials: "include", cache: "no-store",
      headers: { Range: "bytes=" + start + "-" + start }, signal });
    await reply.body?.cancel();
    if (!reply.ok || /^(text\/|application\/(json|xml))/i.test(reply.headers.get("Content-Type") || "")) {
      throw new Error("The next segment is unavailable.");
    }
  }
  signal.throwIfAborted();
  await storePlan(id, fresh);
  return fresh;
}

export async function saveAssembled(id, plan, destination) {
  const dir = await stage(id);
  const output = await destination.createWritable();
  try {
    for (let i = 0; i < plan.parts.length; i++) {
      const handle = await dir.getFileHandle(String(i));
      await (await handle.getFile()).stream().pipeTo(output, { preventClose: true, preventAbort: true });
    }
    await output.close();
  } catch (error) {
    await output.abort().catch(() => {});
    throw error;
  }
}
