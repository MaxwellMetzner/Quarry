# One Chrome extension for images and video

FrameHarbor 2.0 implements the combined toolbar, frame-aware image inspector, shared downloads, and conversion described here. The original feasibility study follows. [Current installation and usage](../README.md)

**Build on the existing VidEO extension ID.** Give the toolbar an **Images** view and a **Videos** view, with one **Downloads** history. Keep ImageInspector’s in-page image workflow available through its keyboard shortcut and context menu. An image-only user can scan, save originals, and convert images entirely in Chrome.

## What worked in Chrome

A temporary unpacked extension loaded both projects’ worker modules and ImageInspector’s offscreen converter into one disposable Chrome profile. The test combined VidEO’s HTTP/S access with the image commands and permissions. On one page containing a PNG and an MP4, it enabled the image inspector, selected the image through its in-page controls, saved the original, and converted it to WebP. It then opened VidEO’s results for the same tab and downloaded the video. The PNG and MP4 matched their input bytes, and the converted file had a WebP header. Each project’s repository remained independent. The experiment covered one HTTP page and one active inspector at a time.

## Where integration work is needed

| Area | Proposed behavior | Effort |
| --- | --- | --- |
| Toolbar and shortcuts | Use one popup. Open **Images** on demand, retain **Alt+Shift+I** and the right-click image download, and preserve VidEO’s return-to-results behavior after a video pick. Chrome routes a toolbar click to the configured popup. [Chrome action API](https://developer.chrome.com/docs/extensions/reference/api/action#popup) | Small |
| Picking and scanning | Let one picker capture clicks in a tab at a time. On a video poster, **Images** selects the artwork and **Videos** selects the movie. Arbitrate the toolbar badge centrally so disabling image mode preserves an active video watch count. Keep image ranking by verified pixel area and video ranking by player, format, and resolution. | Medium |
| Downloads | Record the image worker’s returned Chrome download ID in VidEO history with the source page, media type, and output format. Keep original image bytes by default. Route conversions to the offscreen document, ordinary media files to Chrome, and streams to the existing HLS or yt-dlp engines. | Medium |
| Permissions and processing | Bring over the image command declaration, context menus, and offscreen permission. Preserve local-file inspection through optional file access and Chrome’s file-access toggle. Keep the native helper and cookie retry in the video workflow. Serialize offscreen document creation for concurrent conversions. [Chrome offscreen API](https://developer.chrome.com/docs/extensions/reference/api/offscreen) | Medium |

ImageInspector’s extractor already handles responsive image sources, CSS backgrounds, SVG image references, and video posters. Its content script currently renders the results as well as discovering them. Extract a callable scan that returns those existing candidates to the popup, while keeping speculative higher-resolution probes tied to selecting or saving an image. Its worker currently injects the inspector into the top frame. Extending image selection to embedded frames needs document ownership like VidEO’s picker. [Image discovery and selection](https://github.com/MaxwellMetzner/ImageInspector/blob/843ac4b97b15aa2a93d2f0867ca20eb9ef4a7d66/src/content/inspector.js) · [Image download and conversion](https://github.com/MaxwellMetzner/ImageInspector/blob/843ac4b97b15aa2a93d2f0867ca20eb9ef4a7d66/src/background/service-worker.js)

## Migration and release

1. Ship image inspection, original saves, and conversion behind **Images** in a VidEO preview. Preserve the installed extension ID and the existing unpacked folder path. The ID owns VidEO’s stored jobs and staged HLS files, and the native-host registration explicitly lists it. A new extension ID would require new registration and a separate plan for unfinished downloads. [Session storage and staging](../extension/sessions.js) · [Helper registration](../native/install.py)
2. Add image downloads to history. ImageInspector currently tracks inspector mode in memory and delegates file downloads to Chrome. Existing saved images and Chrome download entries can stay where they are. Test the standalone and combined shortcuts side by side before moving users over.
3. Exercise poster-versus-video selection, embedded frames, signed image URLs, file access, animated originals, concurrent large conversions, and HLS recovery across an upgrade. Large conversions deserve a separate test because the current offscreen converter returns the entire encoded image as a data URL. Keep the standalone image extension available during the preview.
