# VidEO

VidEO is an unpacked Chrome extension that finds video sources on the current page, recommends a candidate, and keeps a local download history. Direct files, complete video blobs, and supported HLS streams work entirely in Chrome. An optional yt-dlp helper handles site-specific extraction and multi-track downloads.

## Install in Chrome

1. Open `chrome://extensions` in Chrome 120 or newer.
2. Enable **Developer mode**, select **Load unpacked**, and choose the **extension** folder in this repository.
3. Pin **VidEO** to the toolbar. Open a video page and click the icon. If the site loads its media on demand, play the video and select **Scan again**.

The extension runs from the folder you selected. Keep that folder in place and reload the extension after updating the checkout. It runs directly from source.

## Download and resume

| Source | Download flow | What survives an interruption |
| --- | --- | --- |
| Direct video or complete blob | Select **Download**. Chrome handles the transfer. | Open **Downloads** in VidEO for progress, pause, resume, and the saved file. Resume availability depends on Chrome, the server, and whether the original blob still exists. |
| HLS video on demand | Select **Open stream**, choose the quality, and select **Download**. Once all parts are ready, select **Save file…**. | Each finished part is committed to Chrome's origin-private file system before VidEO advances its checkpoint. Reopen the transfer from **Downloads** after closing its tab or restarting Chrome. |
| DASH, separate audio and video, or an unresolved player | Select **Open extractor**, **Use yt-dlp**, or **Try site extractor**. Start the download in the transfer tab. | The helper retains partial files under the same job ID. Pause takes effect at a yt-dlp download checkpoint. Resume support varies by format and server. |

HLS transfers run in a dedicated tab, so closing the toolbar popup is fine. Closing the transfer tab stops work. The final save streams the staged parts to a file in playlist order, then removes the staging files. Allow space for both the staged video and the final copy. **Forget** removes a history entry and any staged browser parts while preserving saved files.

## Optional site extractor

Use Python 3.11 or newer. In the project folder, run the following commands with the same Python interpreter, replacing the placeholder with VidEO's ID from `chrome://extensions`. The transfer page also shows the registration command when the helper is missing.

~~~sh
python -m pip install -U yt-dlp
python native/install.py YOUR_EXTENSION_ID
~~~

Install the FFmpeg and ffprobe executables on your PATH for separate audio and video tracks. Some sites need additional yt-dlp dependencies, including a supported JavaScript runtime. The local helper uses yt-dlp's format selection, downloads one video per job, and writes under your home folder's **Downloads/VidEO**. A job ID in the filename keeps independent transfers separate. [yt-dlp dependencies](https://github.com/yt-dlp/yt-dlp#dependencies)

The installer copies the adapter to a per-user directory and registers it for the supplied extension ID. It supports Google Chrome on Windows, macOS, and Linux. Keep the Python environment used for installation. Rerun the installer after changing interpreters, moving the unpacked extension, or updating the adapter. [Chrome native messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging)

## Discovery and design

- **Find the underlying source.** Scan HTML video elements, source alternatives, open shadow trees, accessible frames, Open Graph metadata, JSON-LD VideoObjects, links, and resource timing entries. Observe HTTP media response headers so a CDN URL with an opaque path can be recognized by MIME type. Preserve the original query string on signed URLs. The layered fallback follows yt-dlp's generic extractor design. [yt-dlp generic extractor](https://github.com/yt-dlp/yt-dlp/blob/master/yt_dlp/extractor/generic.py)
- **Rank the candidates.** Combine evidence for duplicate URLs. Prefer playable sources, discount preview-like filenames, and use playback, visible player area, declared resolution, and known size. Range responses use the full size from Content-Range. For HLS, inspect up to six discovered playlists, show the top advertised resolution, and estimate size when both duration and bitrate are known. [yt-dlp format sorting](https://github.com/yt-dlp/yt-dlp#sorting-formats)
- **Handle blobs in their owning frame.** Probe the object URL for a readable file. When a streaming blob and one observed manifest share a frame, label the manifest as a likely match. Ambiguous streams remain separate choices. [Blob URL semantics](https://developer.mozilla.org/en-US/docs/Web/URI/Reference/Schemes/blob)
- **Assemble streams from a manifest.** The built-in downloader handles completed, unencrypted HLS with MPEG-TS segments or fragmented MP4 with an initialization map. It resolves relative URLs against the actual playlist URL and validates byte ranges and media headers. Discontinuities, external tracks and DASH use the extractor path. DRM-protected media and live recording are outside this implementation. [HLS specification](https://www.rfc-editor.org/rfc/rfc8216) · [yt-dlp HLS implementation](https://github.com/yt-dlp/yt-dlp/blob/master/yt_dlp/downloader/hls.py)
- **Choose a download engine.** Chrome owns ordinary downloads, their IDs, and their resume capability. VidEO owns the segment checkpoints for browser-built HLS. The optional native helper delegates merging to yt-dlp and FFmpeg. [Chrome Downloads API](https://developer.chrome.com/docs/extensions/reference/api/downloads) · [Origin-private file system](https://developer.mozilla.org/en-US/docs/Web/API/File_System_API/Origin_private_file_system)

## Site access and local data

VidEO requests HTTP and HTTPS host access because page frames and video CDNs often use different origins. The service worker observes media response metadata while pages load, including requests made before you open the popup. It keeps up to 80 candidate responses per tab in Chrome session storage, keyed by document, and clears tab records on navigation or close. Chrome's site-access settings can limit what it sees. [Chrome webRequest permissions](https://developer.chrome.com/docs/extensions/reference/api/webRequest)

Opening the popup scans the current page and may fetch discovered playlists. Transfer history stays in this Chrome profile. Unfinished stream jobs retain the source address and signed playlist addresses needed to resume. Completing or forgetting the job removes those saved source addresses. Cookies follow Chrome's normal request rules. The native helper receives the selected URL and job ID and uses its own HTTP session. Sites that require browser-only credentials, expired links, or custom player logic can therefore fail. A fresh scan after replaying the video can obtain newly issued URLs.

## Verification

For the developer tests, install Node 22 or newer and run the following commands.

~~~sh
npm ci
npm test
~~~

The browser smoke test needs Chrome for Testing and FFmpeg. Set `CHROME_BIN` and `FFMPEG` to the executable paths, then run `npm run test:browser`. It uses a disposable profile and generated media, opens the toolbar popup, exercises Chrome's pause/resume controls, restarts the browser during an HLS session, and compares the saved output byte for byte. The final operating-system file picker is replaced by a real browser file handle for automation.

With yt-dlp installed in your Python environment, `python tests/native_smoke.py` exercises the native messaging protocol against a local video server. It checks pause, a nonzero HTTP Range request on resume, and the final file bytes. It also downloads separate DASH tracks and decodes the merged audio and video with FFmpeg. The test uses a temporary home directory.
