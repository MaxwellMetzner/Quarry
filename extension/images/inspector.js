(() => {
  if (window.frameHarborImages) return;

  const ROOT_ID = "frameharbor-image-inspector";
  const MAX_SCAN_ITEMS = 80;
  const MAX_BACKGROUND_SCAN_NODES = 2500;
  const MAX_HIGHER_QUALITY_PROBES = 6;
  const DEFAULT_CONVERSION_FORMATS = ["webp", "png", "jpg", "bmp", "ico"];
  const DIRECT_IMAGE_RE = /\.(avif|bmp|gif|ico|jpe?g|png|svg|webp)(?:[?#].*)?$/i;
  const MIME_BY_EXT = new Map([
    ["avif", "image/avif"],
    ["bmp", "image/bmp"],
    ["gif", "image/gif"],
    ["ico", "image/x-icon"],
    ["jpg", "image/jpeg"],
    ["jpeg", "image/jpeg"],
    ["png", "image/png"],
    ["svg", "image/svg+xml"],
    ["webp", "image/webp"]
  ]);

  const state = {
    enabled: false,
    hoverSelection: null,
    pinnedSelection: null,
    pointer: { x: 0, y: 0 },
    raf: 0,
    listenersAttached: false,
    scanResults: [],
    conversionFormats: [...DEFAULT_CONVERSION_FORMATS]
  };

  const probeCache = new Map();
  const dimensionCache = new Map();

  const host = document.createElement("div");
  host.id = ROOT_ID;
  const shadow = host.attachShadow({ mode: "open" });

  shadow.innerHTML = `
    <style>
      :host {
        all: initial;
        position: fixed;
        inset: 0;
        z-index: 2147483647;
        pointer-events: none;
        color-scheme: dark;
        font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      }

      * {
        box-sizing: border-box;
      }

      [hidden] {
        display: none !important;
      }

      button {
        appearance: none;
        border: 1px solid rgba(229, 231, 235, 0.16);
        background: rgba(17, 24, 39, 0.92);
        color: #f8fafc;
        border-radius: 7px;
        font: 600 12px/1 ui-sans-serif, system-ui, sans-serif;
        min-height: 28px;
        padding: 7px 9px;
        cursor: pointer;
      }

      button:hover {
        border-color: rgba(110, 231, 183, 0.72);
        background: rgba(6, 78, 59, 0.94);
      }

      button:active {
        transform: translateY(1px);
      }

      .ii-toolbar {
        position: fixed;
        top: 14px;
        right: 14px;
        display: flex;
        align-items: center;
        gap: 8px;
        min-height: 40px;
        padding: 7px;
        border: 1px solid rgba(148, 163, 184, 0.28);
        border-radius: 8px;
        background: rgba(15, 23, 42, 0.94);
        box-shadow: 0 14px 36px rgba(2, 6, 23, 0.34);
        color: #f8fafc;
        pointer-events: auto;
      }

      .ii-brand {
        display: flex;
        align-items: center;
        gap: 7px;
        padding: 0 6px 0 4px;
        font-size: 12px;
        font-weight: 750;
        white-space: nowrap;
      }

      .ii-dot {
        width: 9px;
        height: 9px;
        border-radius: 999px;
        background: #34d399;
        box-shadow: 0 0 0 3px rgba(52, 211, 153, 0.16);
      }

      .ii-hover {
        position: fixed;
        width: 292px;
        border: 1px solid rgba(148, 163, 184, 0.26);
        border-radius: 8px;
        background: rgba(15, 23, 42, 0.96);
        color: #e5e7eb;
        box-shadow: 0 16px 40px rgba(2, 6, 23, 0.38);
        overflow: hidden;
        pointer-events: none;
      }

      .ii-hover-inner {
        padding: 10px;
      }

      .ii-hover-head {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 8px;
        margin-bottom: 9px;
      }

      .ii-title {
        min-width: 0;
        font-size: 13px;
        font-weight: 760;
        line-height: 1.2;
        color: #f8fafc;
      }

      .ii-subtitle {
        margin-top: 3px;
        color: #94a3b8;
        font-size: 11px;
        line-height: 1.25;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      .ii-badge-row {
        display: flex;
        flex-wrap: wrap;
        gap: 5px;
        margin-bottom: 8px;
      }

      .ii-badge {
        display: inline-flex;
        align-items: center;
        min-height: 22px;
        padding: 4px 6px;
        border-radius: 6px;
        background: rgba(30, 41, 59, 0.92);
        border: 1px solid rgba(148, 163, 184, 0.18);
        color: #e2e8f0;
        font-size: 11px;
        font-weight: 700;
      }

      .ii-badge.ii-res-fhd { color: #bfdbfe; border-color: rgba(96, 165, 250, 0.34); }
      .ii-badge.ii-res-qhd { color: #bbf7d0; border-color: rgba(74, 222, 128, 0.34); }
      .ii-badge.ii-res-4k { color: #fde68a; border-color: rgba(251, 191, 36, 0.38); }
      .ii-badge.ii-res-8k { color: #fecdd3; border-color: rgba(251, 113, 133, 0.42); }

      .ii-meta {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 6px;
      }

      .ii-metric {
        min-width: 0;
        border: 1px solid rgba(148, 163, 184, 0.16);
        border-radius: 7px;
        background: rgba(2, 6, 23, 0.24);
        padding: 7px;
      }

      .ii-label {
        color: #94a3b8;
        font-size: 10px;
        font-weight: 700;
        line-height: 1;
        text-transform: uppercase;
      }

      .ii-value {
        margin-top: 5px;
        min-width: 0;
        color: #f8fafc;
        font-size: 12px;
        line-height: 1.1;
        overflow-wrap: anywhere;
      }

      .ii-actions {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        margin-top: 9px;
      }

      .ii-actions button,
      .ii-actions select,
      .ii-panel input,
      .ii-panel select,
      .ii-panel button,
      .ii-toolbar button {
        pointer-events: auto;
      }

      .ii-save-menu {
        display: inline-flex;
        align-items: stretch;
        min-width: 0;
      }

      .ii-save-menu button {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 0;
        border-top-right-radius: 0;
        border-bottom-right-radius: 0;
        min-width: 60px;
        padding-inline: 10px;
        border-color: rgba(110, 231, 183, 0.56);
        background: rgba(5, 150, 105, 0.9);
        color: #ecfdf5;
      }

      .ii-save-menu button:hover {
        border-color: rgba(167, 243, 208, 0.82);
        background: rgba(4, 120, 87, 0.98);
      }

      .ii-save-menu select {
        appearance: none;
        border: 1px solid rgba(229, 231, 235, 0.16);
        border-left: 0;
        border-radius: 0 7px 7px 0;
        background:
          linear-gradient(45deg, transparent 50%, #cbd5e1 50%) right 10px center / 5px 5px no-repeat,
          linear-gradient(135deg, #cbd5e1 50%, transparent 50%) right 6px center / 5px 5px no-repeat,
          rgba(17, 24, 39, 0.92);
        color: #f8fafc;
        cursor: pointer;
        font: 650 12px/1 ui-sans-serif, system-ui, sans-serif;
        min-height: 28px;
        max-width: 92px;
        padding: 7px 22px 7px 8px;
      }

      .ii-save-menu select:hover {
        border-color: rgba(110, 231, 183, 0.72);
        background-color: rgba(6, 78, 59, 0.94);
      }

      .ii-panel {
        position: fixed;
        top: 64px;
        right: 14px;
        width: 380px;
        max-height: calc(100vh - 82px);
        display: flex;
        flex-direction: column;
        border: 1px solid rgba(148, 163, 184, 0.26);
        border-radius: 8px;
        background: rgba(15, 23, 42, 0.97);
        color: #e5e7eb;
        box-shadow: 0 18px 48px rgba(2, 6, 23, 0.44);
        overflow: hidden;
        pointer-events: auto;
      }

      .ii-panel-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        padding: 8px 10px;
        border-bottom: 1px solid rgba(148, 163, 184, 0.18);
      }

      .ii-panel-title {
        min-width: 0;
        color: #f8fafc;
        font-size: 14px;
        font-weight: 780;
        line-height: 1.2;
      }

      .ii-panel-body {
        overflow: auto;
        padding: 8px;
      }

      .ii-summary {
        display: grid;
        grid-template-columns: minmax(112px, 0.8fr) minmax(0, 1.2fr);
        gap: 8px;
        align-items: stretch;
      }

      .ii-summary-copy {
        min-width: 0;
      }

      .ii-expand {
        position: relative;
        align-self: start;
        padding: 0;
        overflow: hidden;
        cursor: zoom-in;
      }

      .ii-expand svg {
        position: absolute;
        bottom: 4px;
        right: 4px;
        width: 24px;
        height: 24px;
        padding: 4px;
        border-radius: 5px;
        background: #111827;
        color: #f8fafc;
      }

      .ii-expand:focus-visible, .ii-viewer :focus-visible {
        outline: 2px solid #6ee7b7;
        outline-offset: -2px;
      }

      .ii-preview, .ii-viewer img {
        display: block;
        width: 100%;
        object-fit: contain;
        background:
          linear-gradient(45deg, rgba(148, 163, 184, 0.14) 25%, transparent 25%),
          linear-gradient(-45deg, rgba(148, 163, 184, 0.14) 25%, transparent 25%),
          linear-gradient(45deg, transparent 75%, rgba(148, 163, 184, 0.14) 75%),
          linear-gradient(-45deg, transparent 75%, rgba(148, 163, 184, 0.14) 75%);
        background-size: 18px 18px;
        background-position: 0 0, 0 9px, 9px -9px, -9px 0;
        background-color: #182133;
      }

      .ii-preview { height: 132px; }

      .ii-viewer {
        position: fixed;
        inset: 0;
        margin: auto;
        width: min(96vw, 1800px);
        height: 94dvh;
        max-width: none;
        max-height: none;
        padding: 0;
        overflow: hidden;
        border: 1px solid #475569;
        border-radius: 8px;
        background: #0f172a;
        color: #f8fafc;
        pointer-events: auto;
      }

      .ii-viewer[open] {
        display: grid;
        grid-template-rows: auto minmax(0, 1fr);
      }

      .ii-viewer::backdrop { background: rgb(2 6 23 / 80%); }
      .ii-viewer img { height: 100%; }
      .ii-viewer header { flex-wrap: wrap; gap: 6px; }
      .ii-viewer .ii-panel-title { margin-right: auto; }
      .ii-viewer a { color: #a7f3d0; font-size: 12px; }
      .ii-viewer p { align-self: center; text-align: center; }

      .ii-toolbar[hidden] ~ .ii-panel {
        top: 8px;
        max-height: calc(100dvh - 16px);
      }

      .ii-section {
        margin-top: 8px;
      }

      .ii-section-title {
        color: #cbd5e1;
        font-size: 11px;
        font-weight: 780;
        margin-bottom: 5px;
        text-transform: uppercase;
      }

      .ii-button-grid {
        display: grid;
        grid-template-columns: repeat(4, minmax(0, 1fr));
        gap: 6px;
      }

      .ii-button-grid button {
        min-width: 0;
      }

      .ii-source-select { width: 100%; }
      label.ii-section-title { display: block; }

      .ii-save-row {
        display: flex;
        align-items: center;
        gap: 6px;
      }

      .ii-format-select {
        min-width: 0;
        flex: 1 1 auto;
        min-height: 30px;
        border: 1px solid rgba(229, 231, 235, 0.16);
        border-radius: 7px;
        background: rgba(17, 24, 39, 0.92);
        color: #f8fafc;
        padding: 6px 8px;
        font: 650 12px/1 ui-sans-serif, system-ui, sans-serif;
        cursor: pointer;
      }

      .ii-save-row button {
        flex: 0 0 auto;
        border-color: rgba(110, 231, 183, 0.56);
        background: rgba(5, 150, 105, 0.9);
      }

      .ii-save-row button:hover {
        border-color: rgba(167, 243, 208, 0.82);
        background: rgba(4, 120, 87, 0.98);
      }

      .ii-candidate {
        display: grid;
        grid-template-columns: 1fr auto;
        gap: 8px;
        align-items: center;
        padding: 7px;
        border: 1px solid rgba(148, 163, 184, 0.16);
        border-radius: 7px;
        background: rgba(2, 6, 23, 0.24);
      }

      .ii-candidate-title {
        color: #f8fafc;
        font-size: 12px;
        font-weight: 720;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      .ii-candidate-subtitle {
        margin-top: 3px;
        color: #94a3b8;
        font-size: 11px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      .ii-section > .ii-candidate-subtitle {
        margin: 0 0 5px;
      }

      .ii-summary .ii-badge-row {
        margin: 0 0 6px;
      }

      .ii-summary .ii-meta {
        gap: 4px;
      }

      .ii-summary .ii-metric {
        padding: 5px 6px;
      }

      .ii-summary .ii-value {
        margin-top: 3px;
        font-size: 11px;
      }

      .ii-list {
        display: grid;
        gap: 8px;
      }

      .ii-list-item {
        display: grid;
        grid-template-columns: 58px minmax(0, 1fr);
        gap: 8px;
        align-items: center;
        padding: 7px;
        border: 1px solid rgba(148, 163, 184, 0.16);
        border-radius: 7px;
        background: rgba(2, 6, 23, 0.24);
      }

      .ii-list-item img {
        width: 58px;
        height: 42px;
        object-fit: cover;
        border-radius: 6px;
        background: rgba(15, 23, 42, 0.8);
      }

      .ii-row-actions {
        display: flex;
        align-items: center;
        justify-content: flex-start;
        flex-wrap: wrap;
        gap: 6px;
        grid-column: 2;
        min-width: 0;
      }

      .ii-toast {
        position: fixed;
        left: 50%;
        bottom: 18px;
        max-width: min(520px, calc(100vw - 28px));
        transform: translateX(-50%);
        padding: 10px 12px;
        border: 1px solid rgba(148, 163, 184, 0.24);
        border-radius: 8px;
        background: rgba(15, 23, 42, 0.96);
        color: #f8fafc;
        font: 650 13px/1.35 ui-sans-serif, system-ui, sans-serif;
        box-shadow: 0 14px 34px rgba(2, 6, 23, 0.36);
        pointer-events: none;
      }

      @media (max-width: 520px) {
        .ii-toolbar {
          left: 10px;
          right: 10px;
          justify-content: space-between;
        }

        .ii-panel {
          left: 10px;
          right: 10px;
          top: 62px;
          width: auto;
          max-height: calc(100vh - 72px);
        }

        .ii-hover {
          width: min(292px, calc(100vw - 20px));
        }

        .ii-summary {
          grid-template-columns: 112px minmax(0, 1fr);
        }

        .ii-preview {
          height: 124px;
        }
      }
    </style>

    <div class="ii-toolbar" data-part="toolbar" hidden>
      <div class="ii-brand">
        <span class="ii-dot"></span>
        <span>FrameHarbor Images</span>
      </div>
      <button type="button" data-action="scan">Scan</button>
      <button type="button" data-action="disable">Close</button>
    </div>

    <div class="ii-hover" data-part="hover" hidden></div>

    <section class="ii-panel" data-part="panel" hidden>
      <header class="ii-panel-header">
        <div class="ii-panel-title" data-part="panel-title">FrameHarbor Images</div>
        <button type="button" data-action="close-panel">Close</button>
      </header>
      <div class="ii-panel-body" data-part="panel-body"></div>
    </section>

    <template id="ii-details">
      <div class="ii-summary">
        <button type="button" class="ii-expand" data-action="expand-preview" aria-label="Enlarge image preview" title="Enlarge image preview">
          <img class="ii-preview" alt="">
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M14 4h6v6m0-6-7 7M10 20H4v-6m0 6 7-7"></path>
          </svg>
        </button>
        <div class="ii-summary-copy"><div class="ii-badge-row"></div><div class="ii-meta"></div></div>
      </div>
      <div class="ii-section">
        <label class="ii-section-title" for="ii-source">Image source</label>
        <select id="ii-source" class="ii-format-select ii-source-select"></select>
        <div class="ii-candidate-subtitle" data-part="discovery"></div>
      </div>
      <div class="ii-section">
        <label class="ii-section-title" for="ii-format">Save format</label>
        <div class="ii-save-row">
          <select id="ii-format" class="ii-format-select"></select>
          <button type="button" data-action="download-selected-format">Save original</button>
        </div>
      </div>
    </template>

    <dialog class="ii-viewer" aria-labelledby="ii-viewer-title">
      <header class="ii-panel-header">
        <span class="ii-panel-title" id="ii-viewer-title">Image preview</span>
        <a target="_blank" rel="noopener" aria-label="Open image in new tab" hidden>New tab ↗</a>
        <button type="button" data-action="close-preview" aria-label="Close preview">Close</button>
      </header>
      <img alt="">
      <p role="status" hidden>This source could not be previewed.</p>
    </dialog>

    <div class="ii-toast" data-part="toast" hidden></div>
  `;

  const parts = {
    toolbar: shadow.querySelector('[data-part="toolbar"]'),
    hover: shadow.querySelector('[data-part="hover"]'),
    panel: shadow.querySelector('[data-part="panel"]'),
    panelTitle: shadow.querySelector('[data-part="panel-title"]'),
    panelBody: shadow.querySelector('[data-part="panel-body"]'),
    detailTemplate: shadow.querySelector("#ii-details"),
    viewer: shadow.querySelector(".ii-viewer"),
    viewerImage: shadow.querySelector(".ii-viewer img"),
    toast: shadow.querySelector('[data-part="toast"]')
  };

  shadow.addEventListener("click", onShadowClick);
  shadow.addEventListener("change", onShadowChange);
  shadow.addEventListener("cancel", event => {
    if (event.target === parts.viewer) {
      event.preventDefault();
      closePreview();
    }
  }, true);
  parts.viewerImage.onerror = () => {
    if (parts.viewer.open && !parts.viewerImage.naturalWidth) {
      parts.viewerImage.hidden = true;
      parts.viewer.querySelector("[role=status]").hidden = false;
    }
  };

  let modeToken = null;
  let toolbarItems = new Map();
  let nextItemId = 0;

  function toolbarSources(item) {
    const ids = new Map(item.candidates.map((c, index) => [c, String(index)]));
    return getSortedCandidates(item).map(c => ({
      id: ids.get(c), current: c.url === item.url, width: c.naturalWidth, height: c.naturalHeight,
      descriptor: candidateDescriptorLabel(c), type: typeLabel(inferMimeFromUrl(c.url)),
      label: c.label || c.source, size: c.url === item.url ? item.fileSize : performanceInfoForUrl(c.url).size,
      preview: c.url.startsWith("blob:") || c.url.length > 8192 ? "" : c.url
    }));
  }

  function scanForToolbar() {
    toolbarItems = new Map();
    return collectPageImages(true).map(item => {
      const id = ++nextItemId;
      toolbarItems.set(id, item);
      const preview = item.url.startsWith("blob:") || item.url.length > 65536 ? "" : item.url;
      const name = /^https?:|^file:/.test(item.url) && new URL(item.url).pathname.split("/").pop();
      const sources = toolbarSources(item), current = sources.find(s => s.current);
      return { id, preview, title: item.alt || name || kindLabel(item.kind), kind: kindLabel(item.kind),
        width: current?.width, height: current?.height, descriptor: current?.descriptor, size: item.fileSize,
        area: (item.naturalWidth || 0) * (item.naturalHeight || 0),
        sources, canCheck: originalHints(item).length > 0 ||
          item.candidates.some(c => higherQualityUrls(c.url).length) };
    });
  }

  function toolbarItem(id) {
    const item = toolbarItems.get(id);
    if (!item || !item.element.isConnected || (item.kind === "img" &&
        !item.candidates.some(c => c.url === (item.element.currentSrc || item.element.src)))) {
      throw new Error("The image changed. Scan this page again.");
    }
    return item;
  }

  async function checkToolbarSources(id) {
    const item = toolbarItem(id);
    await bestImageSource(item);
    return toolbarSources(item);
  }

  async function saveFromToolbar(id, format, sourceId = "auto") {
    const item = toolbarItem(id);
    const url = sourceId === "auto" ? await bestImageSource(item) : item.candidates.find((_, i) => String(i) === sourceId)?.url;
    if (!url) throw new Error("This image source is unavailable. Scan this page again.");
    return saveImage(url, item, format);
  }

  async function bestImageSource(item) {
    await discoverHigherQuality(item);
    await Promise.all(item.candidates.map(async c => {
      if (!c.naturalWidth || !c.naturalHeight) {
        const size = await measureImage(c.url);
        if (size) Object.assign(c, { naturalWidth: size.width, naturalHeight: size.height });
      }
    }));
    return getBestCandidate(item).url;
  }

  async function saveImage(url, item, format) {
    let address = url;
    if (url.startsWith("blob:")) {
      const response = await fetch(url);
      if (!response.ok) throw new Error("The image is no longer available in this frame.");
      const blob = await response.blob();
      if (!blob.type.startsWith("image/")) throw new Error("The selected object is not an image.");
      address = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
      });
    }
    return sendMessage({ type: format === "original" ? "IMAGE_INSPECTOR_DOWNLOAD" : "IMAGE_INSPECTOR_CONVERT_AND_DOWNLOAD",
      url: address, format, filenameBase: item && filenameBase(item, url), title: item?.alt || undefined });
  }

  window.frameHarborImages = { setEnabled, scanForToolbar, checkToolbarSources, saveFromToolbar,
    saveOriginalUrl: url => saveImage(url, null, "original") };

  function setEnabled(token) {
    modeToken = token;
    const enabled = !!token;
    if (enabled === state.enabled) {
      return;
    }

    state.enabled = enabled;

    if (enabled) {
      ensureHost();
      attachListeners();
      parts.toolbar.hidden = window !== window.top;
      showToast("FrameHarbor Images enabled. Hover an image, then click to grab it.");
      loadConversionFormats();
      scheduleHoverUpdate();
    } else {
      closePreview();
      detachListeners();
      parts.toolbar.hidden = true;
      parts.hover.hidden = true;
      parts.panel.hidden = true;
      state.hoverSelection = null;
      state.pinnedSelection = null;
      parts.panelBody.replaceChildren();
      host.remove();
    }
  }

  function ensureHost() {
    if (host.isConnected) {
      return;
    }

    const parent = document.body || document.documentElement;
    parent.appendChild(host);
  }

  function attachListeners() {
    if (state.listenersAttached) {
      return;
    }

    state.listenersAttached = true;
    document.addEventListener("pointermove", onPointerMove, true);
    document.addEventListener("pointerleave", onPointerLeave, true);
    document.addEventListener("click", onDocumentClick, true);
    document.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("scroll", scheduleHoverUpdate, true);
    window.addEventListener("resize", scheduleHoverUpdate, true);
    window.addEventListener("pagehide", leaveDocument);
  }

  function detachListeners() {
    if (!state.listenersAttached) {
      return;
    }

    state.listenersAttached = false;
    document.removeEventListener("pointermove", onPointerMove, true);
    document.removeEventListener("pointerleave", onPointerLeave, true);
    document.removeEventListener("click", onDocumentClick, true);
    document.removeEventListener("keydown", onKeyDown, true);
    window.removeEventListener("scroll", scheduleHoverUpdate, true);
    window.removeEventListener("resize", scheduleHoverUpdate, true);
    window.removeEventListener("pagehide", leaveDocument);
    if (state.raf) {
      cancelAnimationFrame(state.raf);
      state.raf = 0;
    }
  }

  function leaveDocument() {
    setEnabled(null);
  }

  function closeInspector() {
    const token = modeToken;
    setEnabled(null);
    sendMessage({ action: "imageInspectorClosed", token }).catch(() => {});
  }

  function onPointerMove(event) {
    if (!state.enabled || isInspectorEvent(event)) {
      return;
    }

    state.pointer.x = event.clientX;
    state.pointer.y = event.clientY;
    scheduleHoverUpdate();
  }

  function onPointerLeave() {
    parts.hover.hidden = true;
    state.hoverSelection = null;
  }

  function onKeyDown(event) {
    if (!state.enabled) {
      return;
    }

    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (parts.viewer.open) closePreview();
      else closeInspector();
    }
  }

  function onDocumentClick(event) {
    if (!state.enabled || isInspectorEvent(event)) {
      return;
    }

    const selection = findInspectableAt(event.clientX, event.clientY);
    if (!selection) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    pinSelection(selection);
  }

  function onShadowClick(event) {
    if (!event.isTrusted) return;
    if (event.target === parts.viewer) {
      closePreview();
      return;
    }
    const button = event.target.closest("button[data-action]");
    if (!button) {
      return;
    }

    const action = button.dataset.action;
    if (action === "expand-preview" && state.pinnedSelection) {
      openPreview(state.pinnedSelection);
      return;
    }
    if (action === "close-preview") {
      closePreview();
      return;
    }
    if (action === "disable") {
      closeInspector();
      return;
    }

    if (action === "close-panel") {
      parts.panel.hidden = true;
      state.pinnedSelection = null;
      return;
    }

    if (action === "scan") {
      renderScanPanel();
      return;
    }

    if (action === "save-selected-choice" && state.pinnedSelection) {
      saveSelectionWithChoice(state.pinnedSelection, selectedSaveFormat(button));
      return;
    }

    if (action === "download-selected-format" && state.pinnedSelection) {
      const selection = state.pinnedSelection;
      const format = selection.selectedFormat;
      const candidate = getSelectedCandidate(selection);
      if (format === "original") {
        downloadUrl(candidate.url, selection);
      } else {
        convertSelection(selection, format, candidate.url);
      }
      return;
    }

    if (action === "download-candidate") {
      const selection = state.pinnedSelection || state.hoverSelection;
      const url = button.dataset.url;
      if (selection && url) {
        downloadUrl(url, selection);
      }
      return;
    }

    if (action === "details-scan") {
      const item = state.scanResults.find((entry) => entry.id === button.dataset.id);
      if (item) {
        pinSelection(item);
      }
      return;
    }

    if (action === "save-scan-choice") {
      const item = state.scanResults.find((entry) => entry.id === button.dataset.id);
      if (item) {
        saveSelectionWithChoice(item, selectedSaveFormat(button));
      }
    }
  }

  function onShadowChange(event) {
    if (event.target.id === "ii-source" && state.pinnedSelection) {
      state.pinnedSelection.sourceChosenManually = true;
      state.pinnedSelection.selectedCandidateUrl = event.target.value;
      renderSelectionPanel(state.pinnedSelection);
      return;
    }

    if (event.target.id === "ii-format" && state.pinnedSelection) {
      state.pinnedSelection.selectedFormat = event.target.value;
      refreshDetailSaveControls();
      return;
    }

    const select = event.target.closest('select[data-part="save-choice"]');
    if (!select) {
      return;
    }

    updateSaveControlLabel(select.closest(".ii-save-menu"));
  }

  function scheduleHoverUpdate() {
    if (!state.enabled || state.raf) {
      return;
    }

    state.raf = requestAnimationFrame(() => {
      state.raf = 0;
      updateHover();
    });
  }

  function updateHover() {
    if (!state.enabled) {
      return;
    }

    const selection = findInspectableAt(state.pointer.x, state.pointer.y);
    if (!selection) {
      parts.hover.hidden = true;
      state.hoverSelection = null;
      return;
    }

    state.hoverSelection = selection;
    renderHover(selection);
    enrichSelection(selection);
  }

  function findInspectableAt(x, y) {
    const elements = document.elementsFromPoint(x, y).filter((element) => element !== host);

    for (const element of elements) {
      const selection = inspectElementOrAncestors(element);
      if (selection) {
        return selection;
      }
    }

    return null;
  }

  function inspectElementOrAncestors(element) {
    for (let node = element; node && node !== document.documentElement; node = node.parentElement) {
      if (!(node instanceof Element)) {
        continue;
      }

      if (node === host || node.id === ROOT_ID) {
        continue;
      }

      const selection = inspectElement(node);
      if (selection) {
        return selection;
      }
    }

    return null;
  }

  function inspectElement(element) {
    if (element instanceof HTMLImageElement) {
      return selectionFromImage(element);
    }

    if (element instanceof HTMLVideoElement && element.poster) {
      return selectionFromPoster(element);
    }

    if (typeof SVGImageElement !== "undefined" && element instanceof SVGImageElement) {
      return selectionFromSvgImage(element);
    }

    return backgroundSelections(element, false, false)[0] || null;
  }

  function selectionFromImage(img, includeOffscreen = false) {
    const rect = visibleRect(img, includeOffscreen);
    if (!rect) {
      return null;
    }

    const url = resolveUrl(img.currentSrc || img.src);
    if (!url) {
      return null;
    }

    const candidates = [];
    addCandidate(candidates, url, { source: "current", label: "Current source" });
    addCandidate(candidates, resolveUrl(img.src), { source: "src", label: "Source" });

    if (img.srcset) {
      for (const candidate of parseSrcset(img.srcset)) {
        addCandidate(candidates, candidate.url, {
          source: "img srcset",
          label: candidate.descriptor || "srcset",
          width: candidate.width,
          density: candidate.density
        });
      }
    }

    const picture = img.closest("picture");
    if (picture) {
      for (const source of picture.querySelectorAll("source[srcset]")) {
        for (const candidate of parseSrcset(source.srcset)) {
          addCandidate(candidates, candidate.url, {
            source: "picture",
            label: candidate.descriptor || source.media || "picture source",
            width: candidate.width,
            density: candidate.density
          });
        }
      }
    }

    const anchor = img.closest("a[href]");
    const anchorUrl = anchor ? resolveUrl(anchor.getAttribute("href")) : "";
    if (anchorUrl && isProbablyDirectImage(anchorUrl)) {
      addCandidate(candidates, anchorUrl, { source: "link", label: "Linked image", priority: 2 });
    }

    return finalizeSelection({
      kind: "img",
      element: img,
      url,
      rect,
      naturalWidth: img.naturalWidth || null,
      naturalHeight: img.naturalHeight || null,
      renderedWidth: rect.width,
      renderedHeight: rect.height,
      alt: img.alt || "",
      candidates
    });
  }

  function selectionFromPoster(video, includeOffscreen = false) {
    const rect = visibleRect(video, includeOffscreen);
    const url = resolveUrl(video.poster);
    if (!rect || !url) {
      return null;
    }

    return finalizeSelection({
      kind: "poster",
      element: video,
      url,
      rect,
      naturalWidth: null,
      naturalHeight: null,
      renderedWidth: rect.width,
      renderedHeight: rect.height,
      alt: "",
      candidates: [{ url, source: "poster", label: "Video poster", priority: 1 }]
    });
  }

  function selectionFromSvgImage(svgImage, includeOffscreen = false) {
    const rect = visibleRect(svgImage, includeOffscreen);
    const rawUrl =
      svgImage.href && svgImage.href.baseVal
        ? svgImage.href.baseVal
        : svgImage.getAttribute("href") || svgImage.getAttribute("xlink:href");
    const url = resolveUrl(rawUrl);
    if (!rect || !url) {
      return null;
    }

    return finalizeSelection({
      kind: "svg-image",
      element: svgImage,
      url,
      rect,
      naturalWidth: null,
      naturalHeight: null,
      renderedWidth: rect.width,
      renderedHeight: rect.height,
      alt: "",
      candidates: [{ url, source: "svg", label: "SVG image", priority: 1 }]
    });
  }

  function backgroundSelections(element, includeOffscreen, separateLayers) {
    if (element === document.body || element === document.documentElement) {
      return [];
    }

    const rect = visibleRect(element, includeOffscreen);
    if (!rect) {
      return [];
    }

    const style = getComputedStyle(element);
    if (style.backgroundImage === "none") return [];
    const layers = separateLayers ? splitCssLayers(style.backgroundImage) : [style.backgroundImage];
    return layers.flatMap(layer => {
      const candidates = extractCssImageCandidates(layer).map((c, i) => ({ ...c, source: "css",
        label: c.descriptor || (i === 0 ? "Background image" : "Background layer " + (i + 1)), priority: i === 0 ? 1 : 0 }));
      return candidates.length ? [finalizeSelection({ kind: "background", element, url: candidates[0].url, rect,
        naturalWidth: null, naturalHeight: null, renderedWidth: rect.width, renderedHeight: rect.height, alt: "", candidates })] : [];
    });
  }

  function finalizeSelection(selection) {
    selection.id = selectionId(selection);
    selection.renderedWidth = Math.round(selection.renderedWidth);
    selection.renderedHeight = Math.round(selection.renderedHeight);
    selection.naturalWidth = normalizeDimension(selection.naturalWidth);
    selection.naturalHeight = normalizeDimension(selection.naturalHeight);
    selection.candidates = dedupeCandidates(selection.candidates);
    seedCurrentCandidateDimensions(selection);
    selection.mime = inferMimeFromUrl(selection.url);
    selection.fileSize = null;
    selection.sizeSource = "";

    const perf = performanceInfoForUrl(selection.url);
    if (perf.size) {
      selection.fileSize = perf.size;
      selection.sizeSource = perf.source;
    }

    return selection;
  }

  function seedCurrentCandidateDimensions(selection) {
    if (!selection.naturalWidth || !selection.naturalHeight) {
      return;
    }

    for (const candidate of selection.candidates) {
      // A responsive <img>'s naturalWidth can be density-corrected. Measure its URL for actual pixels.
      if (candidate.url !== selection.url || candidate.density || candidate.width) {
        continue;
      }

      candidate.naturalWidth = candidate.naturalWidth || selection.naturalWidth;
      candidate.naturalHeight = candidate.naturalHeight || selection.naturalHeight;
      candidate.dimensionChecked = true;
    }
  }

  function renderHover(selection) {
    const hover = parts.hover;
    hover.replaceChildren();

    const inner = el("div", "ii-hover-inner");
    const head = el("div", "ii-hover-head");
    const titleWrap = el("div");
    titleWrap.append(
      el("div", "ii-title", `${kindLabel(selection.kind)} ${dimensionLabel(selection.naturalWidth, selection.naturalHeight)}`),
      el("div", "ii-subtitle", hostLabel(selection.url))
    );
    head.append(titleWrap, resolutionBadge(selection));
    inner.append(head);

    const meta = el("div", "ii-meta");
    meta.append(
      metric("Natural", dimensionLabel(selection.naturalWidth, selection.naturalHeight)),
      metric("Rendered", `${selection.renderedWidth}x${selection.renderedHeight}`),
      metric("Type", typeLabel(selection.mime || inferMimeFromUrl(selection.url))),
      metric("Size", sizeLabel(selection.fileSize))
    );
    inner.append(meta);

    hover.hidden = false;
    hover.append(inner);
    positionHover(selection.rect);
  }

  function positionHover(rect) {
    const hover = parts.hover;
    const width = Math.min(292, window.innerWidth - 20);
    const measuredHeight = hover.getBoundingClientRect().height || 210;
    let left = Math.min(Math.max(10, rect.left), Math.max(10, window.innerWidth - width - 10));
    let top = rect.top - measuredHeight - 8;

    if (top < 10) {
      top = Math.min(rect.bottom + 8, window.innerHeight - measuredHeight - 10);
    }

    if (top < 10) {
      top = 10;
    }

    hover.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
  }

  function pinSelection(selection) {
    state.pinnedSelection = selection;
    parts.panelTitle.textContent = "Selected image";
    parts.panelBody.replaceChildren(parts.detailTemplate.content.cloneNode(true));
    parts.panel.hidden = false;
    renderSelectionPanel(selection);
    enrichSelection(selection);
  }

  function renderSelectionPanel(selection) {
    discoverHigherQuality(selection);
    enrichCandidateDimensions(selection);
    const candidates = getSortedCandidates(selection);
    ensureDetailSelection(selection, candidates);
    const candidate = getSelectedCandidate(selection);
    const current = candidate.url === selection.url;
    const body = parts.panelBody;
    const preview = body.querySelector(".ii-preview");
    if (preview.getAttribute("src") !== candidate.url) {
      preview.referrerPolicy = selection.element.referrerPolicy || "";
      preview.src = candidate.url;
    }

    const mime = candidateMime(selection, candidate);
    const size = candidate.headers?.contentLength || (current && selection.fileSize) || performanceInfoForUrl(candidate.url).size;
    const badges = [];
    if (candidate.naturalWidth && candidate.naturalHeight) badges.push(resolutionBadge(candidate));
    if (mime) badges.push(badge(typeLabel(mime)));
    if (size) badges.push(badge(sizeLabel(size)));
    body.querySelector(".ii-badge-row").replaceChildren(...badges);
    body.querySelector(".ii-meta").replaceChildren(
      metric("Source pixels", dimensionLabel(candidate.naturalWidth, candidate.naturalHeight)),
      metric("On page", dimensionLabel(selection.renderedWidth, selection.renderedHeight)),
      metric("Sources", String(candidates.length)),
      metric("Host", hostLabel(candidate.url))
    );
    syncChoices(body.querySelector("#ii-source"), candidates.map(c => [c.url, sourceChoiceLabel(selection, c)]), candidate.url);
    body.querySelector('[data-part="discovery"]').textContent = selection.discoveryStatus;
    syncChoices(body.querySelector("#ii-format"), [["original", originalFormatLabel(selection)],
      ...state.conversionFormats.map(format => [format, "Convert to " + formatLabel(format)])], selection.selectedFormat);
    refreshDetailSaveControls();

    if (!current && !candidate.headersChecked) {
      candidate.headersChecked = true;
      probeUrl(candidate.url).then(headers => {
        candidate.headers = headers;
        if (headers && state.pinnedSelection === selection && selection.selectedCandidateUrl === candidate.url) {
          renderSelectionPanel(selection);
        }
      });
    }
  }

  // Keep the native control and its options alive while dimensions and original-image probes arrive.
  function syncChoices(select, choices, value) {
    const existing = new Map(Array.from(select.options, node => [node.value, node]));
    for (const [index, [key, label]] of choices.entries()) {
      const node = existing.get(key) || option(key, label);
      if (node.textContent !== label) node.textContent = label;
      if (select.options[index] !== node) select.insertBefore(node, select.options[index] || null);
    }
    while (select.options.length > choices.length) select.remove(select.options.length - 1);
    if (select.value !== value) select.value = value;
  }

  function openPreview(selection) {
    const candidate = getSelectedCandidate(selection);
    selection.sourceChosenManually = true;
    parts.hover.hidden = true;
    const link = parts.viewer.querySelector("a");
    link.hidden = !/^(https?:|file:)/i.test(candidate.url);
    if (link.hidden) link.removeAttribute("href");
    else link.href = candidate.url;
    link.referrerPolicy = selection.element.referrerPolicy || "";
    parts.viewer.querySelector("[role=status]").hidden = true;
    parts.viewerImage.hidden = false;
    parts.viewerImage.alt = selection.alt || "Selected image";
    parts.viewerImage.referrerPolicy = selection.element.referrerPolicy || "";
    parts.viewerImage.src = candidate.url;
    parts.viewer.showModal();
    // The autofocus attribute would request focus when the inspector mounts in each frame.
    parts.viewer.querySelector('[data-action="close-preview"]').focus({ preventScroll: true });
  }

  function closePreview() {
    if (!parts.viewer.open) return;
    parts.viewer.close();
    parts.viewerImage.removeAttribute("src");
    parts.viewer.querySelector("a").removeAttribute("href");
  }

  function renderScanPanel() {
    state.pinnedSelection = null;
    parts.panelTitle.textContent = "Page images";
    parts.panelBody.replaceChildren();
    showToast("Scanning visible page images...");

    const results = collectPageImages();
    for (const item of results) enrichSelection(item);
    state.scanResults = results;

    const top = el("div", "ii-section");
    const count = results.length === MAX_SCAN_ITEMS ? `${MAX_SCAN_ITEMS}+` : String(results.length);
    top.append(el("div", "ii-section-title", `${count} found`));
    parts.panelBody.append(top);

    if (!results.length) {
      parts.panelBody.append(el("div", "ii-value", "No inspectable images found on this page."));
      parts.panel.hidden = false;
      return;
    }

    const list = el("div", "ii-list");
    for (const item of results) {
      const row = el("div", "ii-list-item");
      const img = document.createElement("img");
      img.src = item.url;
      img.alt = "";
      img.referrerPolicy = "no-referrer";
      const text = el("div");
      text.append(
        el("div", "ii-candidate-title", dimensionLabel(item.naturalWidth, item.naturalHeight)),
        el("div", "ii-candidate-subtitle", hostLabel(item.url))
      );
      const actions = el("div", "ii-row-actions");
      const details = actionButton("Details", "details-scan");
      details.dataset.id = item.id;
      actions.append(details, saveControl("save-scan-choice", item.id, item));
      row.append(img, text, actions);
      list.append(row);
    }
    parts.panelBody.append(list);
    parts.panel.hidden = false;
  }

  function originalHints(item) {
    return [...(item.extraOriginals || []), ...["data-original", "data-full", "data-full-src", "data-large", "data-zoom-image"]
      .map(label => ({ url: resolveUrl(item.element.getAttribute(label)), label }))
      .filter(c => /^https?:/i.test(c.url))];
  }

  function imageGroupKeys(item) {
    if (item.kind !== "img") return [item.kind + ":" + item.url];
    const originals = originalHints(item);
    const urls = new Set(originals.map(c => c.url));
    // Distinct lazy-loaded images can share the same placeholder.
    if (!originals.length) urls.add(item.url);
    for (const c of item.candidates) {
      if ((c.width || c.density || c.source === "link") && (!originals.length || c.url !== item.url)) urls.add(c.url);
    }
    const keys = [];
    for (const raw of urls) {
      keys.push("img:" + raw);
      if (!/^https?:/.test(raw)) continue;
      const url = new URL(raw);
      if ([...url.searchParams.keys()].some(k => signedParameter.test(k))) continue;
      let resized = false;
      for (const key of [...url.searchParams.keys()]) {
        if (/^(?:width|height|w|h|dpr)$/i.test(key) && /^\d+(?:\.\d+)?$/.test(url.searchParams.get(key))) {
          url.searchParams.delete(key);
          resized = true;
        }
      }
      if (resized) keys.push("img:" + url.href);
    }
    return keys;
  }

  function collectPageImages(includeOffscreen = false) {
    const byKey = new Map();
    const results = [];

    const add = (selection) => {
      if (!selection) return;
      const keys = imageGroupKeys(selection);
      const matches = [...new Set(keys.map(key => byKey.get(key)).filter(Boolean))];
      const first = matches[0];
      if (first) {
        for (const other of [...matches.slice(1), selection]) {
          first.candidates = dedupeCandidates([...first.candidates, ...other.candidates]);
          first.extraOriginals = [...new Map([...(first.extraOriginals || []), ...originalHints(other)].map(c => [c.url, c])).values()];
        }
        for (const other of matches.slice(1)) results.splice(results.indexOf(other), 1);
        if (matches.length > 1) for (const [key, value] of byKey) if (matches.includes(value)) byKey.set(key, first);
      } else {
        if (results.length >= MAX_SCAN_ITEMS) return;
        results.push(selection);
      }
      for (const key of keys) byKey.set(key, first || selection);
    };

    for (const img of document.images) {
      if (results.length >= MAX_SCAN_ITEMS) break;
      add(selectionFromImage(img, includeOffscreen));
    }

    for (const video of document.querySelectorAll("video[poster]")) {
      add(selectionFromPoster(video, includeOffscreen));
    }

    if (typeof SVGImageElement !== "undefined") {
      for (const image of document.querySelectorAll("svg image")) {
        add(selectionFromSvgImage(image, includeOffscreen));
      }
    }

    let scanned = 0;
    for (const element of document.querySelectorAll("body *")) {
      if (results.length >= MAX_SCAN_ITEMS || scanned >= MAX_BACKGROUND_SCAN_NODES) {
        break;
      }
      scanned += 1;
      for (const layer of backgroundSelections(element, includeOffscreen, true)) add(layer);
    }

    return results.sort((a, b) => candidateScore(getBestCandidate(b)) - candidateScore(getBestCandidate(a)));
  }

  async function enrichSelection(selection) {
    if (!selection || !selection.url) {
      return;
    }

    if (!selection.naturalWidth || !selection.naturalHeight) {
      measureImage(selection.url)
        .then((dimensions) => {
          if (!dimensions) {
            return;
          }
          selection.naturalWidth = dimensions.width;
          selection.naturalHeight = dimensions.height;
          rerenderIfVisible(selection);
        })
        .catch(() => {});
    }

    probeUrl(selection.url)
      .then((info) => {
        if (!info) {
          return;
        }

        selection.mime = info.contentType || selection.mime || inferMimeFromUrl(selection.url);
        selection.fileSize = info.contentLength || selection.fileSize;
        selection.sizeSource = info.contentLength ? "headers" : selection.sizeSource;
        rerenderIfVisible(selection);
      })
      .catch(() => {});
  }

  function enrichCandidateDimensions(selection) {
    if (!selection || !selection.candidates) {
      return;
    }

    for (const candidate of selection.candidates) {
      if (!candidate.url || candidate.dimensionChecked || (candidate.naturalWidth && candidate.naturalHeight)) {
        continue;
      }

      candidate.dimensionChecked = true;
      measureImage(candidate.url)
        .then((dimensions) => {
          if (!dimensions || !dimensions.width || !dimensions.height) {
            return;
          }

          candidate.naturalWidth = dimensions.width;
          candidate.naturalHeight = dimensions.height;
          if (candidate.url === selection.url && (!selection.naturalWidth || !selection.naturalHeight)) {
            selection.naturalWidth = dimensions.width;
            selection.naturalHeight = dimensions.height;
          }
          rerenderIfVisible(selection);
        })
        .catch(() => {});
    }
  }

  function rerenderIfVisible(selection) {
    if (state.hoverSelection && state.hoverSelection.id === selection.id && !parts.hover.hidden) {
      renderHover(selection);
    }

    if (state.pinnedSelection === selection && !parts.panel.hidden) {
      renderSelectionPanel(selection);
    }
  }

  async function probeUrl(url) {
    if (!url || url.startsWith("data:") || url.startsWith("blob:")) {
      return null;
    }

    if (probeCache.has(url)) {
      return probeCache.get(url);
    }

    const task = sendMessage({ type: "IMAGE_INSPECTOR_PROBE", url })
      .then((response) => response.info || null)
      .catch(() => null);
    probeCache.set(url, task);
    return task;
  }

  async function measureImage(url) {
    if (!url) {
      return null;
    }

    if (dimensionCache.has(url)) {
      return dimensionCache.get(url);
    }

    const task = new Promise((resolve) => {
      const img = new Image();
      img.decoding = "async";
      const finish = (dimensions) => {
        clearTimeout(timer);
        img.onload = null;
        img.onerror = null;
        resolve(dimensions);
      };
      const timer = setTimeout(() => {
        finish(null);
        img.src = "";
      }, 10000);
      img.onload = () => {
        finish({
          width: img.naturalWidth || null,
          height: img.naturalHeight || null
        });
      };
      img.onerror = () => finish(null);
      img.src = url;
    });

    dimensionCache.set(url, task);
    return task;
  }

  async function downloadSelection(selection) {
    await downloadUrl(await bestImageSource(selection), selection);
  }

  async function saveSelectionWithChoice(selection, choice) {
    if (choice === "source" || choice === "original") {
      await downloadSelection(selection);
      return;
    }

    await convertSelection(selection, choice || "png");
  }

  async function downloadUrl(url, selection) {
    try {
      showToast("Starting download...");
      const response = await saveImage(url, selection, "original");
      showToast(response.filename ? `Saving ${response.filename}` : "Download started.");
    } catch (error) {
      showToast(error.message || "Download failed.");
    }
  }

  async function convertSelection(selection, format, sourceUrl = "") {
    try {
      showToast(`Converting to ${format.toUpperCase()}...`);
      const response = await saveImage(sourceUrl || await bestImageSource(selection), selection, format);
      showToast(response.filename ? `Saving ${response.filename}` : "Converted download started.");
    } catch (error) {
      showToast(error.message || "Conversion failed.");
    }
  }

  function sendMessage(message) {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage(message, (response) => {
        const runtimeError = chrome.runtime.lastError;
        if (runtimeError) {
          reject(new Error(runtimeError.message));
          return;
        }

        if (!response || response.ok === false) {
          reject(new Error((response && response.error) || "Extension request failed."));
          return;
        }

        resolve(response);
      });
    });
  }

  function visibleRect(element, includeOffscreen) {
    const rect = element.getBoundingClientRect();
    if (!rect || rect.width < 8 || rect.height < 8) {
      return null;
    }

    const style = getComputedStyle(element);
    if (style.visibility === "hidden" || style.display === "none" || Number(style.opacity) === 0) {
      return null;
    }

    if (!includeOffscreen && (rect.bottom < 0 || rect.right < 0 || rect.top > window.innerHeight || rect.left > window.innerWidth)) {
      return null;
    }

    return {
      left: rect.left,
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom,
      width: rect.width,
      height: rect.height
    };
  }

  function parseSrcset(srcset) {
    // A comma inside a URL can be part of a data image or a CDN transformation.
    const urls = /[^,\s]\S*/g, sources = [];
    let match;
    while ((match = urls.exec(srcset))) {
      const token = match[0], url = resolveUrl(token.replace(/,+$/, ""));
      let descriptor = "";
      if (!token.endsWith(",")) {
        const comma = srcset.indexOf(",", urls.lastIndex);
        const end = comma < 0 ? srcset.length : comma;
        descriptor = srcset.slice(urls.lastIndex, end).trim();
        urls.lastIndex = end;
      }
      if (url) sources.push({ url, descriptor, width: /^\d+w$/.test(descriptor) ? parseInt(descriptor, 10) : null,
        density: /^\d*\.?\d+x$/.test(descriptor) ? parseFloat(descriptor) : null });
    }
    return sources;
  }

  function splitCssLayers(value) {
    const parts = [];
    let current = "";
    let depth = 0;

    let quote = "", escaped = false;
    for (const char of value) {
      if (escaped) { current += char; escaped = false; continue; }
      if (char === "\\") { current += char; escaped = true; continue; }
      if (quote) { current += char; if (char === quote) quote = ""; continue; }
      if (char === '"' || char === "'") { quote = char; current += char; continue; }
      if (char === "(") {
        depth += 1;
      } else if (char === ")" && depth > 0) {
        depth -= 1;
      }

      if (char === "," && depth === 0) {
        if (current.trim()) {
          parts.push(current.trim());
        }
        current = "";
      } else {
        current += char;
      }
    }

    if (current.trim()) {
      parts.push(current.trim());
    }

    return parts;
  }

  function extractCssImageCandidates(value) {
    if (!value || value === "none") {
      return [];
    }

    const candidates = [];
    const seen = new Set();
    const regex = /url\((?:"([^"]+)"|'([^']+)'|([^)]*?))\)\s*([0-9]*\.?[0-9]+(?:x|dppx)|\d+w)?/g;
    let match;
    while ((match = regex.exec(value))) {
      const raw = (match[1] || match[2] || match[3] || "").trim();
      const url = resolveUrl(raw);
      if (!url || seen.has(url)) {
        continue;
      }

      seen.add(url);
      const descriptor = (match[4] || "").replace(/dppx$/, "x");
      candidates.push({
        url,
        descriptor,
        width: descriptor.endsWith("w") ? Number.parseInt(descriptor, 10) : null,
        density: descriptor.endsWith("x") ? Number.parseFloat(descriptor) : null
      });
    }

    return candidates;
  }

  function addCandidate(candidates, url, details = {}) {
    if (!url) {
      return;
    }

    candidates.push({
      url,
      source: details.source || "",
      label: details.label || "",
      width: details.width || null,
      density: details.density || null,
      naturalWidth: details.naturalWidth || null,
      naturalHeight: details.naturalHeight || null,
      priority: details.priority || 0
    });
  }

  function dedupeCandidates(candidates) {
    const byUrl = new Map();
    for (const candidate of candidates.filter((item) => item && item.url)) {
      if (!byUrl.has(candidate.url)) {
        byUrl.set(candidate.url, candidate);
        continue;
      }

      const existing = byUrl.get(candidate.url);
      existing.width = Math.max(existing.width || 0, candidate.width || 0) || null;
      existing.density = Math.max(existing.density || 0, candidate.density || 0) || null;
      existing.naturalWidth = existing.naturalWidth || candidate.naturalWidth || null;
      existing.naturalHeight = existing.naturalHeight || candidate.naturalHeight || null;
      existing.priority = Math.max(existing.priority || 0, candidate.priority || 0);
      existing.label = existing.label || candidate.label;
      existing.source = existing.source || candidate.source;
    }

    return Array.from(byUrl.values());
  }

  const signedParameter = /^(s|sig|signature|token|auth|expires|policy|key-pair-id|x-amz-.+|x-goog-.+)$/i;
  function higherQualityUrls(url) {
    const parsed = new URL(url);
    if (!["http:", "https:"].includes(parsed.protocol)) {
      return [];
    }

    // Signed URLs generally cannot be rewritten without invalidating the signature.
    if ([...parsed.searchParams.keys()].some((key) => signedParameter.test(key))) {
      return [];
    }

    const urls = [];
    const unresized = new URL(parsed.href);
    const transformKeys = /^(w|h|width|height|dpr|fit|crop|rect|resize|size|q|quality)$/i;
    for (const key of [...unresized.searchParams.keys()]) {
      if (transformKeys.test(key)) {
        unresized.searchParams.delete(key);
      }
    }
    if (unresized.href !== parsed.href) {
      urls.push({ url: unresized.href, label: "Without resize/quality parameters" });
    }

    if (parsed.hostname === "pbs.twimg.com" && parsed.pathname.startsWith("/media/") && parsed.searchParams.has("name")) {
      const original = new URL(parsed.href);
      original.searchParams.set("name", "orig");
      urls.push({ url: original.href, label: "Original media size" });
    }

    const originalPath = parsed.pathname.replace(/-(?:\d{2,5}x\d{2,5}|scaled|thumb|thumbnail|small)(?=\.(?:avif|gif|jpe?g|png|webp)$)/i, "");
    if (originalPath !== parsed.pathname) {
      const original = new URL(unresized.href);
      original.pathname = originalPath;
      urls.push({ url: original.href, label: "Without thumbnail suffix" });
    }
    return urls;
  }

  function discoverHigherQuality(selection) {
    if (selection.discoveryTask) {
      return selection.discoveryTask;
    }

    selection.discoveryStatus = "Checking for larger images...";
    selection.discoveryTask = (async () => {
      const known = new Set(selection.candidates.map((candidate) => candidate.url));
      const guesses = [];
      const addGuess = (candidate) => {
        if (!known.has(candidate.url) && guesses.length < MAX_HIGHER_QUALITY_PROBES) {
          known.add(candidate.url);
          guesses.push(candidate);
        }
      };

      for (const hint of originalHints(selection)) addGuess(hint);
      for (const candidate of selection.candidates) {
        for (const guess of higherQualityUrls(candidate.url)) {
          addGuess(guess);
        }
      }

      if (!guesses.length) {
        selection.discoveryStatus = "";
        return;
      }

      const baseline = await measureImage(selection.url);
      if (!baseline || !baseline.width || !baseline.height) {
        selection.discoveryStatus = "Could not verify the current image size; keeping discovered sources.";
        return;
      }

      const results = await Promise.all(guesses.map(async (guess) => ({
        ...guess,
        dimensions: await measureImage(guess.url)
      })));
      let added = 0;
      let failed = 0;
      for (const result of results) {
        const dimensions = result.dimensions;
        if (!dimensions || !dimensions.width || !dimensions.height) {
          failed += 1;
          continue;
        }
        if (dimensions.width * dimensions.height <= baseline.width * baseline.height) {
          continue;
        }
        addCandidate(selection.candidates, result.url, {
          source: "verified larger image",
          label: result.label,
          naturalWidth: dimensions.width,
          naturalHeight: dimensions.height
        });
        added += 1;
      }
      selection.discoveryStatus = `${added} larger source(s) found.${failed ? ` ${failed} probe(s) failed or timed out.` : ""}`;
    })().catch((error) => {
      selection.discoveryStatus = `Larger-image search failed: ${error.message}`;
      console.warn("FrameHarbor Images larger-image search failed:", error);
    }).finally(() => {
      rerenderIfVisible(selection);
    });
    return selection.discoveryTask;
  }

  function getSortedCandidates(selection) {
    return [...selection.candidates].sort((a, b) =>
      (b.naturalWidth || 0) * (b.naturalHeight || 0) - (a.naturalWidth || 0) * (a.naturalHeight || 0) ||
      candidateScore(b) - candidateScore(a)
    );
  }

  function getBestCandidate(selection) {
    return getSortedCandidates(selection)[0] || { url: selection.url, source: "current", label: "Current source" };
  }

  function getSelectedCandidate(selection) {
    const candidates = getSortedCandidates(selection);
    const selected = candidates.find((candidate) => candidate.url === selection.selectedCandidateUrl);
    return selected || candidates[0] || getBestCandidate(selection);
  }

  function ensureDetailSelection(selection, candidates) {
    const options = candidates.length ? candidates : [getBestCandidate(selection)];
    if (!selection.sourceChosenManually || !options.some((candidate) => candidate.url === selection.selectedCandidateUrl)) {
      selection.selectedCandidateUrl = options[0].url;
    }

    if (selection.selectedFormat !== "original" && !state.conversionFormats.includes(selection.selectedFormat)) {
      selection.selectedFormat = "original";
    }
  }

  function candidateScore(candidate) {
    return (
      (candidate.priority || 0) * 100000000 +
      (candidate.width || 0) * 1000 +
      (candidate.density || 0) * 100 +
      (isProbablyDirectImage(candidate.url) ? 10 : 0)
    );
  }

  function sourceChoiceLabel(selection, candidate) {
    const resolution = candidate.naturalWidth && candidate.naturalHeight
      ? candidate.naturalWidth + " × " + candidate.naturalHeight : candidateDescriptorLabel(candidate);
    const type = typeLabel(candidateMime(selection, candidate));
    const source = candidate.source === "current" ? "Displayed" : candidate.source || candidate.label;
    return [resolution, type !== "Unknown" && type, source, hostLabel(candidate.url)].filter(Boolean).join(" · ");
  }

  function candidateDescriptorLabel(candidate) {
    if (candidate.label && (/^\d+w$/i.test(candidate.label) || /^\d*\.?\d+x$/i.test(candidate.label))) {
      return candidate.label;
    }
    if (candidate.width) {
      return `${candidate.width}w`;
    }
    if (candidate.density) {
      return `${candidate.density}x`;
    }
    return "";
  }

  function performanceInfoForUrl(url) {
    try {
      const entries = performance.getEntriesByName(url, "resource");
      const entry = entries[entries.length - 1];
      if (!entry) {
        return { size: null, source: "" };
      }

      const size = entry.encodedBodySize || entry.transferSize || entry.decodedBodySize || null;
      return { size, source: size ? "performance" : "" };
    } catch (_error) {
      return { size: null, source: "" };
    }
  }

  function resolutionBadge(selection) {
    const width = selection.naturalWidth || selection.renderedWidth || 0;
    const height = selection.naturalHeight || selection.renderedHeight || 0;
    const max = Math.max(width, height);
    const min = Math.min(width, height);

    if (max >= 7680 || min >= 4320) {
      return badge("8K", "ii-res-8k");
    }
    if (max >= 3840 || min >= 2160) {
      return badge("4K", "ii-res-4k");
    }
    if (max >= 2560 || min >= 1440) {
      return badge("QHD", "ii-res-qhd");
    }
    if (max >= 1920 || min >= 1080) {
      return badge("FHD", "ii-res-fhd");
    }
    return badge("Below FHD");
  }

  function metric(label, value) {
    const wrapper = el("div", "ii-metric");
    wrapper.append(el("div", "ii-label", label), el("div", "ii-value", value || "Unknown"));
    return wrapper;
  }

  function badge(text, extraClass = "") {
    return el("span", `ii-badge ${extraClass}`.trim(), text || "Unknown");
  }

  function actionButton(text, action) {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.action = action;
    button.textContent = text;
    return button;
  }

  function saveControl(action, id = "", selection = null) {
    const wrapper = el("div", "ii-save-menu");
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.action = action;
    if (id) {
      button.dataset.id = id;
    }
    const label = el("span", "", "SAVE");
    label.dataset.part = "save-label";
    button.append(label);

    const select = document.createElement("select");
    select.dataset.part = "save-choice";
    select.setAttribute("aria-label", "Save format");
    select.append(option("original", originalFormatLabel(selection), true));
    for (const format of state.conversionFormats) {
      select.append(option(format, formatLabel(format)));
    }

    wrapper.append(button, select);
    return wrapper;
  }

  function selectedSaveFormat(button) {
    const wrapper = button.closest(".ii-save-menu");
    const select = wrapper ? wrapper.querySelector('select[data-part="save-choice"]') : null;
    return select ? select.value : "original";
  }

  function updateSaveControlLabel(wrapper) {
    if (!wrapper) {
      return;
    }

    const label = wrapper.querySelector('[data-part="save-label"]');
    if (label) {
      label.textContent = "SAVE";
    }
  }

  function refreshDetailSaveControls() {
    if (!state.pinnedSelection) {
      return;
    }

    const button = parts.panelBody.querySelector('button[data-action="download-selected-format"]');
    if (button) {
      button.textContent = saveActionLabel(state.pinnedSelection.selectedFormat);
    }
  }

  function originalFormatLabel(selection) {
    if (!selection) {
      return "Original";
    }
    const candidate = getSelectedCandidate(selection);
    const mime = candidateMime(selection, candidate);
    const type = typeLabel(mime);
    return type === "Unknown" ? "Original" : `Original (${type})`;
  }

  function candidateMime(selection, candidate) {
    return candidate.headers?.contentType || (candidate.url === selection.url && selection.mime) || inferMimeFromUrl(candidate.url);
  }

  function formatLabel(format) {
    return format === "jpg" ? "JPG" : String(format || "").toUpperCase();
  }

  function saveActionLabel(format) {
    return format === "original" ? "Save original" : "Convert & save";
  }

  async function loadConversionFormats() {
    try {
      const response = await sendMessage({ type: "IMAGE_INSPECTOR_GET_CONVERSION_FORMATS" });
      const supported = Array.isArray(response.formats) ? response.formats : [];
      state.conversionFormats = supported.filter((format) => ["webp", "png", "jpg", "bmp", "ico", "avif"].includes(format));
      if (!state.conversionFormats.length) {
        state.conversionFormats = [...DEFAULT_CONVERSION_FORMATS];
      }
      if (state.pinnedSelection && !parts.panel.hidden) {
        renderSelectionPanel(state.pinnedSelection);
      }
    } catch (_error) {
      state.conversionFormats = [...DEFAULT_CONVERSION_FORMATS];
    }
  }

  function option(value, text, selected = false) {
    const node = document.createElement("option");
    node.value = value;
    node.textContent = text;
    node.selected = selected;
    return node;
  }

  function el(tag, className = "", text = "") {
    const node = document.createElement(tag);
    if (className) {
      node.className = className;
    }
    if (text !== "") {
      node.textContent = text;
    }
    return node;
  }

  function showToast(message) {
    parts.toast.textContent = message;
    parts.toast.hidden = false;
    clearTimeout(showToast.timer);
    showToast.timer = setTimeout(() => {
      parts.toast.hidden = true;
    }, 2400);
  }

  function isInspectorEvent(event) {
    const path = event.composedPath ? event.composedPath() : [];
    return path.includes(host);
  }

  function resolveUrl(raw) {
    if (!raw || typeof raw !== "string") {
      return "";
    }

    const trimmed = raw.trim();
    if (!trimmed || trimmed === "none") {
      return "";
    }

    if (trimmed.startsWith("data:")) return /^data:image\//i.test(trimmed) ? trimmed : "";
    if (trimmed.startsWith("blob:")) return trimmed;

    try {
      const url = new URL(trimmed, document.baseURI);
      if (url.username || url.password) return "";
      return /^https?:$/.test(url.protocol) || (url.protocol === "file:" && document.baseURI.startsWith("file:")) ? url.href : "";
    } catch (_error) {
      return "";
    }
  }

  function isProbablyDirectImage(url) {
    return DIRECT_IMAGE_RE.test(url.split("#")[0]);
  }

  function inferMimeFromUrl(url) {
    if (!url) {
      return "";
    }

    if (url.startsWith("data:")) {
      const match = /^data:([^;,]+)/i.exec(url);
      return match ? match[1].toLowerCase() : "";
    }

    try {
      const pathname = new URL(url).pathname;
      const ext = pathname.split(".").pop().toLowerCase();
      return MIME_BY_EXT.get(ext) || "";
    } catch (_error) {
      return "";
    }
  }

  function typeLabel(mime) {
    if (!mime) {
      return "Unknown";
    }

    const clean = mime.split(";")[0].trim().toLowerCase();
    if (clean === "image/jpeg") {
      return "JPG";
    }
    if (clean === "image/svg+xml") {
      return "SVG";
    }
    if (clean.startsWith("image/")) {
      return clean.slice("image/".length).toUpperCase();
    }
    return clean.toUpperCase();
  }

  function sizeLabel(bytes) {
    if (!bytes || !Number.isFinite(bytes)) {
      return "Unknown";
    }

    const units = ["B", "KB", "MB", "GB"];
    let value = bytes;
    let unitIndex = 0;
    while (value >= 1024 && unitIndex < units.length - 1) {
      value /= 1024;
      unitIndex += 1;
    }

    const digits = value >= 10 || unitIndex === 0 ? 0 : 1;
    return `${value.toFixed(digits)} ${units[unitIndex]}`;
  }

  function dimensionLabel(width, height) {
    if (!width || !height) {
      return "Unknown";
    }
    return `${Math.round(width)}x${Math.round(height)}`;
  }

  function hostLabel(url) {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === "data:") {
        return "data URL";
      }
      if (parsed.protocol === "blob:") {
        return "blob URL";
      }
      return parsed.hostname.replace(/^www\./, "");
    } catch (_error) {
      return "local";
    }
  }

  function kindLabel(kind) {
    if (kind === "background") {
      return "CSS";
    }
    if (kind === "poster") {
      return "Poster";
    }
    if (kind === "svg-image") {
      return "SVG";
    }
    return "Image";
  }

  function filenameBase(selection, url) {
    const hostName = hostLabel(url || selection.url).replace(/[^a-z0-9.-]+/gi, "-");
    const candidate = (selection.candidates || []).find((item) => item.url === url);
    const dims = dimensionLabel(
      candidate && candidate.naturalWidth ? candidate.naturalWidth : selection.naturalWidth,
      candidate && candidate.naturalHeight ? candidate.naturalHeight : selection.naturalHeight
    ).replace("Unknown", "image");
    return `${hostName}-${dims}`;
  }

  function normalizeDimension(value) {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? Math.round(number) : null;
  }

  function selectionId(selection) {
    return `${selection.kind}:${selection.url}:${Math.round(selection.rect.left)}:${Math.round(selection.rect.top)}:${Math.round(selection.rect.width)}x${Math.round(selection.rect.height)}`;
  }
})();
