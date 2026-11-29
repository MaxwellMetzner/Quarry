// Executed in each accessible frame. The worker ends the other frames' pickers after a choice.
export function startPicker(token) {
  globalThis.vidEoEndPick?.();
  const controller = new AbortController();
  const options = { capture: true, signal: controller.signal };
  const overlay = document.createElement("div");
  overlay.style.cssText = "all:initial!important;position:fixed!important;inset:0!important;pointer-events:none!important;z-index:2147483647!important";
  const shadow = overlay.attachShadow({ mode: "closed" });
  const box = document.createElement("div");
  box.style.cssText = "display:none;position:fixed;border:3px solid #85e5a4;background:#24593a22;box-sizing:border-box;border-radius:4px";
  shadow.append(box);
  if (self === top) {
    const hint = document.createElement("div");
    hint.textContent = "FrameHarbor · Click a player to see its downloads · Esc to cancel";
    hint.style.cssText = "position:fixed;top:12px;left:50%;transform:translateX(-50%);background:#183c32;color:white;padding:8px 14px;border-radius:6px;font:600 14px system-ui";
    shadow.append(hint);
  }
  document.documentElement.append(overlay);
  const end = () => { controller.abort(); overlay.remove(); delete globalThis.vidEoEndPick; };
  globalThis.vidEoEndPick = end;
  function finish(player) {
    end();
    const video = player?.matches("video") ? player : player?.querySelector("video");
    const title = player?.getAttribute("aria-label") || video?.getAttribute("aria-label") || player?.title || video?.title || document.title || "Video player";
    chrome.runtime.sendMessage({ action: "finishPick", token,
      playerId: player ? vidEoPlayers.id(player) : null, title: title.slice(0, 160) }).catch(() => {});
  }
  window.addEventListener("pointermove", event => {
    const player = vidEoPlayers.hit(event.composedPath(), event.clientX, event.clientY);
    if (!player) { box.style.display = "none"; return; }
    const r = player.getBoundingClientRect();
    Object.assign(box.style, { display: "block", top: r.top + "px", left: r.left + "px", width: r.width + "px", height: r.height + "px" });
  }, options);
  for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) {
    window.addEventListener(type, event => {
      if (!event.isTrusted || event.button !== 0) return;
      event.preventDefault(); event.stopImmediatePropagation();
      if (type === "click") {
        const player = vidEoPlayers.hit(event.composedPath(), event.clientX, event.clientY);
        if (player) finish(player);
      }
    }, options);
  }
  window.addEventListener("keydown", event => {
    if (event.key === "Escape") { event.preventDefault(); event.stopImmediatePropagation(); finish(null); }
  }, options);
  window.addEventListener("pagehide", end, { once: true, signal: controller.signal });
}
