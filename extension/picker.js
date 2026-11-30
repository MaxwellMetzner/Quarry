// Chrome runs this function in each accessible document's isolated world.
export function startPicker(settings) {
  globalThis.vidEoEndPick?.();
  const token = settings.token || settings, inspecting = settings.mode === "inspect";
  const controller = new AbortController();
  const options = { capture: true, signal: controller.signal };
  const overlay = document.createElement("div");
  overlay.dataset.frameharborPicker = inspecting ? "inspect" : "quick";
  overlay.style.cssText = "all:initial!important;position:fixed!important;inset:0!important;pointer-events:none!important;z-index:2147483647!important";
  const shadow = overlay.attachShadow({ mode: "open" });
  const element = (tag, parent, text = "") => {
    const el = document.createElement(tag);
    el.textContent = text; parent.append(el); return el;
  };
  element("style", shadow, `
    :host { color-scheme:dark; } * { box-sizing:border-box; }
    [hidden] { display:none!important; }
    .outline { position:fixed; border:3px solid #85e5a4; background:#24593a22; border-radius:4px; }
    .hint,.panel,.hover { position:fixed; color:#edf6ef; background:#18372e; border:1px solid #668d79;
      border-radius:8px; padding:7px 10px; font:13px/1.4 system-ui,sans-serif; box-shadow:0 3px 12px #0004; }
    .hint { top:8px; left:50%; transform:translateX(-50%); width:max-content; max-width:95vw; }
    .hover { left:8px; bottom:8px; max-width:95vw; overflow-wrap:anywhere; }
    .panel { right:8px; bottom:8px; width:min(305px,calc(100vw - 16px)); max-height:calc(100vh - 16px);
      overflow:auto; pointer-events:auto; background:#132b24; }
    h2,p { margin:0 0 5px; overflow-wrap:anywhere; } h2 { font-size:15px; }
    p { color:#c1d6c7; } select { max-width:100%; width:100%; margin:1px 0 5px; }
    .actions { display:flex; flex-wrap:wrap; gap:4px; } button,select { font:inherit; padding:3px 6px; border-radius:4px; }
    button { cursor:pointer; color:#152e23; background:#d3ecd7; border:1px solid #99bda3; }
    :focus-visible { outline:2px solid #ffd188; }
  `);
  const box = element("div", shadow); box.className = "outline"; box.hidden = true;
  const hover = element("div", shadow); hover.className = "hover"; hover.hidden = true;
  if (self === top) {
    const hint = element("div", shadow, inspecting ? "FrameHarbor · Click a video to inspect it · Esc to close" :
      "FrameHarbor · Click a player to see its downloads · Esc to cancel");
    hint.className = "hint";
  }
  const panel = element("section", shadow); panel.className = "panel"; panel.hidden = true;
  panel.setAttribute("aria-label", "Video inspector");
  const heading = element("h2", panel), metadata = element("p", panel);
  const quality = element("select", panel); quality.setAttribute("aria-label", "Video source");
  const actions = element("div", panel); actions.className = "actions";
  const save = element("button", actions, "Download"), more = element("button", actions, "Download options"),
    close = element("button", actions, "Close");
  const status = element("p", panel); status.setAttribute("role", "status");
  document.documentElement.append(overlay);
  let pinned, sourceObserver, revision = 0, sources = [], saving = false;
  const videoOf = player => player?.matches("video") ? player : player?.querySelector("video");
  function titleOf(player) {
    const video = videoOf(player);
    return (player?.getAttribute("aria-label") || video?.getAttribute("aria-label") || player?.title ||
      video?.title || document.title || "Video player").slice(0, 160);
  }
  function outline(player) {
    box.hidden = !player?.isConnected;
    if (box.hidden) return;
    const r = player.getBoundingClientRect();
    Object.assign(box.style, { top: r.top + "px", left: r.left + "px", width: r.width + "px", height: r.height + "px" });
  }
  const end = () => {
    controller.abort(); sourceObserver?.disconnect(); overlay.remove(); pinned = null; revision++;
    delete globalThis.vidEoEndPick; delete globalThis.frameHarborPinnedVideo;
  };
  globalThis.vidEoEndPick = end;
  function finish(player) {
    const playerId = player?.isConnected ? vidEoPlayers.id(player) : null;
    const title = titleOf(player);
    end();
    chrome.runtime.sendMessage({ action: "finishPick", token, playerId, title }).catch(() => {});
  }
  globalThis.frameHarborPinnedVideo = key => {
    if (key !== token || !pinned?.isConnected) return null;
    const video = videoOf(pinned);
    return { playerId: vidEoPlayers.id(pinned), title: titleOf(pinned), duration: Number.isFinite(video?.duration) ? video.duration : 0,
      rows: vidEoPlayers.sources(video) };
  };
  const request = (action, fields = {}) => chrome.runtime.sendMessage({ action, token, playerId: vidEoPlayers.id(pinned), ...fields });
  function updateSave() {
    save.hidden = !sources.find(s => s.url === quality.value)?.downloadable;
    save.disabled = saving;
  }
  async function refresh() {
    const serial = ++revision;
    const value = quality.value;
    try {
      const reply = await request("inspectVideoSources");
      if (serial !== revision) return;
      if (!reply?.ok) throw new Error(reply?.message || "Select this player again.");
      const video = videoOf(pinned);
      sources = reply.sources;
      metadata.textContent = [video?.videoWidth && video.videoWidth + " × " + video.videoHeight, reply.duration,
        sources.length ? sources.length + (sources.length === 1 ? " source" : " sources") : "No source loaded yet"].filter(Boolean).join(" · ");
      quality.replaceChildren(...sources.map(s => new Option(s.label, s.url)));
      if (sources.some(s => s.url === value)) quality.value = value;
      quality.hidden = !sources.length;
      updateSave();
    } catch (error) { if (serial === revision) { save.hidden = true; status.textContent = error.message; } }
  }
  function pin(player) {
    sourceObserver?.disconnect();
    pinned = player; sources = []; outline(player);
    heading.textContent = titleOf(player); metadata.textContent = "Reading player sources…"; status.textContent = "";
    hover.hidden = save.hidden = quality.hidden = true; panel.hidden = false;
    quality.replaceChildren(); more.focus({ preventScroll: true }); refresh();
    sourceObserver = new MutationObserver(changes => {
      if (changes.some(change => change.type === "attributes" ? change.target.matches("video,source") :
        [...change.addedNodes, ...change.removedNodes].some(n => n.nodeType === 1 && (n.matches("video,source") || n.querySelector("video,source"))))) refresh();
    });
    sourceObserver.observe(player, { subtree: true, childList: true, attributes: true, attributeFilter: ["src", "type", "res", "size", "label"] });
  }
  function stillHere() {
    if (pinned?.isConnected) return true;
    save.hidden = quality.hidden = true;
    status.textContent = "This player left the page. Select another video.";
    return false;
  }
  quality.onchange = updateSave;
  save.onclick = async event => {
    if (!event.isTrusted || saving || !stillHere()) return;
    saving = true; updateSave();
    const player = pinned;
    try {
      const reply = await request("saveInspectedVideo", { url: quality.value });
      if (!reply?.ok) throw new Error(reply?.message || "Could not download this source.");
      if (pinned === player) status.textContent = "Download started.";
    } catch (error) { if (pinned === player) status.textContent = error.message; }
    finally { saving = false; updateSave(); }
  };
  more.onclick = event => { if (event.isTrusted && stillHere()) finish(pinned); };
  close.onclick = event => { if (event.isTrusted) finish(null); };
  window.addEventListener("pointermove", event => {
    if (event.composedPath().includes(overlay)) return;
    const player = vidEoPlayers.hit(event.composedPath(), event.clientX, event.clientY);
    outline(player || pinned);
    hover.hidden = !inspecting || !!pinned || !player;
    if (!hover.hidden) {
      const video = videoOf(player);
      hover.textContent = [titleOf(player), video?.videoWidth && video.videoWidth + " × " + video.videoHeight].filter(Boolean).join(" · ");
    }
  }, options);
  for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) {
    window.addEventListener(type, event => {
      if (!event.isTrusted || event.button !== 0 || event.composedPath().includes(overlay)) return;
      event.preventDefault(); event.stopImmediatePropagation();
      if (type !== "click") return;
      const player = vidEoPlayers.hit(event.composedPath(), event.clientX, event.clientY);
      if (player) { if (inspecting) pin(player); else finish(player); }
    }, options);
  }
  if (inspecting) {
    for (const type of ["loadedmetadata", "emptied"]) window.addEventListener(type, event => {
      if (pinned && event.target === videoOf(pinned)) refresh();
    }, options);
    window.addEventListener("scroll", () => outline(pinned), options);
    window.addEventListener("resize", () => outline(pinned), options);
  }
  window.addEventListener("keydown", event => {
    if (event.key === "Escape") { event.preventDefault(); event.stopImmediatePropagation(); finish(null); }
  }, options);
  window.addEventListener("pagehide", end, { once: true, signal: controller.signal });
}
