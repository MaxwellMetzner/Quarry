// Chrome runs this function in each accessible document's isolated world.
export function startPicker(settings, css) {
  globalThis.vidEoEndPick?.();
  const token = settings.token || settings, inspecting = settings.mode === "inspect";
  const controller = new AbortController();
  const options = { capture: true, signal: controller.signal };
  const overlay = document.createElement("div");
  overlay.dataset.quarryPicker = inspecting ? "inspect" : "quick";
  const shadow = overlay.attachShadow({ mode: "open" });
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(css);
  shadow.adoptedStyleSheets = [sheet];
  const element = (tag, parent, text = "") => {
    const el = document.createElement(tag);
    el.textContent = text; parent.append(el); return el;
  };
  const root = element("div", shadow);
  root.className = "fh-inspector";
  const box = element("div", root); box.className = "video-outline"; box.hidden = true;
  const hover = element("div", root); hover.className = "video-hover inspector-hover surface"; hover.hidden = true;
  if (self === top) {
    const bar = element("div", root); bar.className = "inspector-bar surface";
    element("span", bar, "Quarry Videos").className = "inspector-brand";
    element("span", bar, inspecting ? "Click a video to inspect · Esc to close" :
      "Click a player for downloads · Esc to cancel").className = "inspector-hint";
  }
  const panel = element("section", root); panel.className = "inspector-panel surface"; panel.hidden = true;
  panel.setAttribute("aria-label", "Video inspector");
  const header = element("header", panel); header.className = "panel-header";
  const heading = element("h2", header); heading.className = "panel-title";
  const close = element("button", header, "Close"); close.className = "quiet";
  const body = element("div", panel); body.className = "panel-body";
  const metadata = element("p", body); metadata.className = "video-meta";
  const label = element("label", body, "Video source"); label.className = "field-label video-field";
  const quality = element("select", label); quality.className = "video-source";
  quality.setAttribute("aria-label", "Video source");
  const actions = element("div", body); actions.className = "action-row";
  const save = element("button", actions, "Download with Chrome"), more = element("button", actions, "Download options");
  const status = element("p", body); status.className = "video-status"; status.setAttribute("role", "status");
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
    const playerId = player?.isConnected ? vidEoPlayers.rememberPick(player) : null;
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
    more.classList.toggle("quiet", !save.hidden);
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
