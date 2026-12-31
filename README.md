# Quarry

Quarry brings ImageInspector and VidEO into one Chrome extension. Open the toolbar to find photos and videos, compare sources, and save media. **Downloads** keeps both kinds together with links back to the pages they came from. Image conversion, ordinary file downloads, and supported HLS streams work in Chrome. The optional yt-dlp helper handles site-specific video extraction and multi-track downloads.

## Install in Chrome

1. Open `chrome://extensions` in Chrome 120 or newer.
2. Enable **Developer mode**, select **Load unpacked**, and choose the **extension** folder in this repository.
3. Pin **Quarry** to the toolbar and choose **Images** or **Videos**. Chrome remembers your choice across tabs and restarts. Reopening a tab with an active inspector shows that inspector’s media type.

Choose **Scan page** for a list from across the tab. Opening Quarry or switching media types does not start the element picker. To inspect an item on the page, choose **Select element**, then click the item. **Esc** ends picking.

**Upgrading from VidEO or FrameHarbor.** Reload the existing unpacked extension at `chrome://extensions`; keep its folder location to retain its ID, download history, and HLS checkpoints. The folder is still named `extension` in this repository. The native helper keeps its installed host path and migrates matching unfinished job files from the old `Downloads/VidEO` folder into `Downloads` when resumed. If the helper is missing or outdated, rerun `python native/install.py YOUR_EXTENSION_ID`. Chrome may ask you to approve the added image permissions. If you also use standalone ImageInspector, you can disable it once you switch. Chrome lets you assign the **Alt+Shift+I** shortcut to Quarry at `chrome://extensions/shortcuts`.

## Find and save images

- **Images** lists up to 80 images per accessible frame with previews and available dimensions. It recognizes responsive images, CSS backgrounds, SVG image references, and video posters. It can find images below the fold once the page has loaded them. **Videos** finds the movie when you want the footage behind a poster.
- Use the quality menu on an image to select a specific rendition. Responsive sources, linked originals, and matching resize URLs in the same frame can share one row. **Check sizes** measures the candidates and checks for a larger original. A **w** or **x** label is the page’s width or density descriptor. Measured dimensions appear as width × height.
- **Best available** checks for the largest source when you download. Selecting a specific rendition uses that source for both **Original** and conversion. **Original** preserves its bytes, including animated GIFs. The right-click **Save original image with Quarry** command saves the image URL you clicked.
- Choose WebP, PNG, JPG, BMP, or ICO to convert locally. AVIF appears when Chrome can encode it. Conversion saves a still image. Both originals and conversions go straight to Chrome's downloads folder.
- **Select element**, **Alt+Shift+I**, or the page context menu opens the image inspector. Click an image and use **Image source** to choose a size. The thumbnail and **Save** use the selected source.
- Click a scan result's thumbnail to enlarge the displayed rendition, then press **Esc** to return to the list. In the on-page inspector, **New tab ↗** opens a web or local-file image at its own address. Inline and blob images can be enlarged in place in the inspector. Press **Esc** to close the preview, and again to leave the inspector. A video watch continues while you inspect images.
- To inspect a local file, enable **Allow access to file URLs** in Quarry’s extension details. Filter **Downloads** by **Images** or **Videos** to find a saved file or reopen its source.

## Choose a player

In **Videos**, choose **Select element**, hover over a player, then click to pin its details on the page. The panel shows the player’s available resolution, duration, and declared sources. Choose a file and **Download with Chrome** to save it directly, or **Download options** to open that player’s toolbar results for stream qualities and yt-dlp. Embedded players work in their own frames.

Open **Player tools** for the quick picker and playback controls. **Play & scan** tries one visible play control or video in an accessible frame and scans again. Some sites require you to press Play on the page yourself. The video inspector stays off until you choose **Select element**.

- On pages with multiple videos, **Pick a video** opens the selected player’s download options directly. Quarry reads its sources in the frame you picked. When Chrome cannot open the toolbar popup, the same results appear in a small extension window. **Play & scan this player** requests playback from that player. **Clear selection** forgets the pick. **Scan page** searches all accessible frames.
- **Watch while I press Play** closes the popup so you can operate the site yourself. The toolbar badge shows an ellipsis while waiting and a count as it discovers new media URLs in that tab. Reopen Quarry and choose **Scan page** to list the marked results, or select **Stop watching**. Navigating away or closing the tab ends the watch.
- Sources declared by one player and renditions listed in one HLS master appear together. Use the quality menu on the result to choose the file or stream to download. The recommendation gives a short reason. **Likely** and **Possible** indicate an inferred connection between a player and network traffic. Multiple possible streams remain individually selectable.

## Download and resume

| Source | Download flow | What survives an interruption |
| --- | --- | --- |
| Direct video or complete blob | Select **Download with Chrome**. Chrome handles the transfer. | Open **Downloads** in Quarry for progress, pause, resume, and the saved file. Direct files go to Chrome's default Downloads folder without a save-location prompt. Resume availability depends on Chrome, the server, and whether the original blob still exists. |
| HLS video on demand | Choose the quality and select **Download with Quarry**. The transfer starts in its own tab without a second confirmation. | Finished videos are assembled and sent automatically to Chrome's default Downloads folder. Each finished part is committed to Chrome's origin-private file system before Quarry advances its checkpoint. Reopen the transfer from **Downloads** after closing its tab or restarting Chrome. |
| DASH, separate audio and video, or an unresolved player | Choose **Download with yt-dlp** on the result, or select **Find with yt-dlp** to look up formats when Quarry couldn't list a source. | The helper runs extraction again for the original URL and reuses the job ID and partial files. A stable video page can supply fresh media URLs. Resume depends on the server and the selected format remaining available. |

**Settings** explains which engine handles each source and where files go. The popup shows a loading bar while Quarry checks file headers and manifests. Sign-in pages, expired links, and sources it can't verify are left out of the list. Play the video and scan again or try **Find with yt-dlp**. A source may still expire between scan and download.

The compact results show resolution, running time, and file size when available. When a site's player declares a separate playlist for each quality, Quarry shows them as one result with a quality menu and recommends the highest quality. A time such as **1:04:30** is one hour, four minutes, and thirty seconds. **≈** marks an estimate. Expand a row's format line to see the source and unavailable fields. A yt-dlp lookup and a quality preview create no download history entry. When an actual download starts, **Downloads** records the transfer engine, progress, and a link to the page scanned, including its query and fragment. Older entries may lack that link.

### When a media URL expires

- **Chrome file downloads.** Resume uses the original Chrome download ID and URL. When the server requires a replacement URL, open the source page and scan again to start a fresh file. Chrome's resume API accepts the download ID alone. [Chrome Downloads API](https://developer.chrome.com/docs/extensions/reference/api/downloads#method-resume)
- **HLS.** Select **Find fresh link & resume** on a paused transfer in **Downloads**. Quarry opens the saved source page and looks for a compatible playlist for up to one minute. Press Play there if the site loads its playlist on demand. After verification, downloading continues from the next part. You can also paste a playlist URL under **Refresh an expired playlist link** and resume manually. Quarry checks the playlist's segment identities, sequence when available, durations, and byte ranges. It reads back the last saved part and any saved MP4 initialization data to compare their bytes. A different cut, rendition, CDN path, or unrecognized token parameter can require a fresh download.
- **yt-dlp.** A page-based transfer asks the site for the selected media again on resume. If the job started from a directly supplied, expired manifest, use **Find with yt-dlp** on the original video page for a new job.

HLS transfers run in a dedicated tab, so closing the toolbar popup is fine. The transfer tab's media requests carry the source site's address as Referer and Origin, like the site's own player, because many video CDNs refuse segments without them. Closing the transfer tab stops work. Pause to keep your progress, or pause and choose **Discard partial download** to free the staged parts. Allow space for both the staged video and the final copy. In **Downloads**, use **Cancel download** for a Chrome transfer or **Remove from list** to hide an entry without deleting a saved file. Every finished file, including yt-dlp videos, is saved by Chrome, so it also appears in Chrome's download list and download bubble.

## Optional site extractor

On Windows, open **Settings → Copy PowerShell command** and paste it into PowerShell. It already includes your extension ID. If PowerShell isn't open in the Quarry folder, it prompts for the folder containing `native` and `extension`. When setup finishes, fully quit and reopen Chrome and select **Test yt-dlp setup**. The command and its dependencies are explained under **Show command and what it installs**. Use the manual steps below if WinGet isn't available or you're on another operating system.

1. Install [Python 3.11 or newer](https://www.python.org/downloads/). In a new terminal, check `py -3 --version` on Windows or `python3 --version` on macOS and Linux.
2. Install [FFmpeg](https://ffmpeg.org/download.html) and put its executables on your PATH. On Windows, add the extracted `bin` folder to your user `Path` in **Edit environment variables for your account**. Open a new terminal and check `ffmpeg -version` and `ffprobe -version`.
3. In that terminal, switch to the Quarry project folder, which contains `native` and `extension`. Open **Settings** in Quarry for the two ready-to-copy commands: one installs yt-dlp with browser impersonation support and the other registers the local helper with your specific extension ID. On Windows, the commands are `py -3 -m pip install -U "yt-dlp[default,curl-cffi]"` and `py -3 native/install.py YOUR_EXTENSION_ID`. On macOS and Linux, use `python3` instead of `py -3`.
4. Fully quit and reopen Chrome so it picks up PATH changes. In Quarry, open **Settings → Test yt-dlp setup** to verify the connection. Chrome starts the helper automatically; don't leave a terminal running.

Some sites need additional [yt-dlp dependencies](https://github.com/yt-dlp/yt-dlp#dependencies), including a supported JavaScript runtime. The helper downloads one video per job into a private staging folder (`%LOCALAPPDATA%\Quarry\Staging` on Windows, the user cache folder elsewhere). When the video is finished, the helper offers it once on a random `127.0.0.1` address and Chrome saves it to your Downloads folder, so it shows up in Chrome's download list with a progress bar. The staged copy is deleted after Chrome finishes. If you cancel that Chrome download, the finished video stays staged; select **Send to Downloads** on its transfer or **Discard partial download**. If Chrome can't save it, the helper moves it into your home folder's **Downloads** directory instead. Allow space for the staged copy and the final file.

The installer copies the adapter to a per-user directory and registers it for the supplied extension ID. It supports Google Chrome on Windows, macOS, and Linux. Keep the Python environment used for installation. Rerun the installer after changing interpreters, moving the unpacked extension, or updating the adapter. [Chrome native messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging)

### Look up formats and choose tracks

- **Find more options for this player** inspects the picked player's embedded page when one is available. It can try the outer page if the embed lookup fails. On multi-video pages it can inspect a source declared by the picked player when the page result points elsewhere. The popup identifies the returned title and where the helper found it.
- You can close the popup while a lookup runs. Reopen it on the same tab to see the result. Changing the pick or navigating to another video clears the old lookup. Lookup results last for the current Chrome session.
- When browser and helper sources identify the same video, their formats share a quality menu. Choose a format and select **Download**. yt-dlp options show estimated or reported size when available and identify video that needs a separate audio track. Ambiguous results have their own row.
- Select a yt-dlp option for **Audio** and **Captions** when tracks are available. Quarry remembers the chosen languages. The helper downloads the selected audio and saves captions alongside the video. Authored and automatic captions are labeled separately.
- The transfer tab and **Downloads** show video download, audio download, and merge stages. Speed and ETA apply to the current track when yt-dlp supplies them.
- Open **Settings → Test yt-dlp setup** to check helper registration, the installed yt-dlp version, FFmpeg, and ffprobe. Rerun the installer above to update an existing adapter.

### Signed-in videos

Quarry first asks yt-dlp to inspect or download without sharing Chrome cookies. When the helper reports a sign-in requirement, the toolbar or transfer offers **Retry with cookies from** followed by the source hostname. Sign in on the source site first. Chrome may prompt for the optional cookies permission the first time you use this action.

The retry asks Chrome for unpartitioned cookies applicable to the requested page URL. Quarry offers it for HTTPS requests with the same origin as the scanned page, and for local development on loopback. It sends the cookies through Chrome's native messaging connection to a temporary, in-memory yt-dlp cookie jar. The helper limits them to the request host, preserves path and expiry, and prevents a downloader subprocess from receiving cookie arguments. Each new lookup or download starts without browser cookies. An ordinary network failure, generic HTTP 403, or bot challenge leaves the usual yt-dlp error visible. [Chrome Cookies API](https://developer.chrome.com/docs/extensions/reference/api/cookies) · [yt-dlp authentication FAQ](https://github.com/yt-dlp/yt-dlp/wiki/FAQ#how-do-i-pass-cookies-to-yt-dlp)

## Discovery and design

- **Find the underlying source.** Scan HTML video elements, source alternatives, open shadow trees, accessible frames, Open Graph metadata, JSON-LD VideoObjects, links, and resource timing entries. Observe HTTP media response headers so a CDN URL with an opaque path can be recognized by MIME type. Preserve the original query string on signed URLs. The layered fallback follows yt-dlp's generic extractor design. [yt-dlp generic extractor](https://github.com/yt-dlp/yt-dlp/blob/master/yt_dlp/extractor/generic.py)
- **Rank the candidates.** Combine evidence for duplicate URLs. Use playback, player visibility, resolution, and size. Read duration from players, structured metadata and manifests. For direct files with missing fields, try a bounded number of HTTP HEAD and browser metadata requests. For HLS, inspect the top rendition, total its byte ranges when present, or estimate size from bitrate or a sample of segment lengths. For static DASH, use the presentation duration and advertised track bitrates when available. [yt-dlp format sorting](https://github.com/yt-dlp/yt-dlp#sorting-formats)
- **Handle blobs in their owning frame.** Probe the object URL for a readable file. When a streaming blob and one observed manifest share a frame, label the manifest as a likely match. Ambiguous streams remain separate choices. [Blob URL semantics](https://developer.mozilla.org/en-US/docs/Web/URI/Reference/Schemes/blob)
- **Assemble streams from a manifest.** The built-in downloader handles completed, unencrypted HLS with MPEG-TS segments or fragmented MP4 with an initialization map. It resolves relative URLs against the actual playlist URL and validates byte ranges and media headers. Discontinuities, external tracks and DASH use the extractor path. DRM-protected media and live recording are outside this implementation. [HLS specification](https://www.rfc-editor.org/rfc/rfc8216) · [yt-dlp HLS implementation](https://github.com/yt-dlp/yt-dlp/blob/master/yt_dlp/downloader/hls.py)
- **Choose a download engine.** Chrome owns ordinary downloads, their IDs, and their resume capability. Quarry owns the segment checkpoints for browser-built HLS. The optional native helper delegates merging to yt-dlp and FFmpeg. [Chrome Downloads API](https://developer.chrome.com/docs/extensions/reference/api/downloads) · [Origin-private file system](https://developer.mozilla.org/en-US/docs/Web/API/File_System_API/Origin_private_file_system)

Both views use the same frame-injection code, HTTP size probes, filename handling, Chrome download records, and history controls. A single tab-state record coordinates the pickers and video watch badge. ImageInspector’s extractor ranks images by measured pixel dimensions, while the video scanner ranks player matches and renditions. Converted images stay in an offscreen document while Chrome saves them. [Original integration assessment](docs/unified-media.md) · [Chrome offscreen API](https://developer.chrome.com/docs/extensions/reference/api/offscreen)

## Site access and local data

Quarry requests HTTP and HTTPS host access because page frames and video CDNs often use different origins. The service worker observes media response metadata while pages load, including requests made before you open the popup. It keeps up to 80 candidate responses per tab in Chrome session storage, keyed by document, and clears tab records on navigation or close. Chrome's site-access settings can limit what it sees. [Chrome webRequest permissions](https://developer.chrome.com/docs/extensions/reference/api/webRequest)

Inspecting a selected item can fetch its metadata or playlist. A page-wide scan checks other sources when you request it. Playback is requested only when you select **Play & scan**. Transfer history stays in this Chrome profile. Unfinished stream jobs retain the signed media addresses needed to resume. After completion, Quarry keeps the scanned page link with the history entry until you remove it. A page URL can itself contain a token. Browser requests use Chrome's normal cookie rules. The local Python helper imports yt-dlp and uses its own HTTP session. The signed-in retry reads site cookies only when selected. Quarry keeps cookie values out of history and extension storage. **Find with yt-dlp** calls `extract_info(..., download=False)` and returns format and language choices to Chrome. Downloading from that result runs the selected format against the page again.

## Verification

For the developer tests, install Node 22 or newer and run the following commands.

~~~sh
npm ci
npm test
~~~

The browser smoke test needs Chrome for Testing and FFmpeg. Set `CHROME_BIN` and `FFMPEG` to the executable paths, then run `npm run test:browser`. It exercises both media views, shared history filters, original animated GIF bytes, WebP conversion, embedded pickers, local-file handling, video watch badges, grouped quality downloads, and direct-file pause/resume in a disposable profile. It expires an HLS token across a browser restart, rejects changed media, then compares the recovered file byte for byte. For automation it uses a browser file handle in place of the operating-system picker and test doubles for native messaging, cookie access and the permission prompt.

With yt-dlp installed in your Python environment, `python tests/native_smoke.py` exercises the actual Python host against a local video server. It checks pause, a nonzero HTTP Range request on resume, and the final file bytes. It inspects a DASH manifest, downloads the selected format, and decodes the merged audio and video with FFmpeg. It also verifies a selected lower HLS rendition, Spanish audio segments, a French caption file, processing stages, and a cookie-protected HTTP 401 retry. Each finished job is fetched from the helper's loopback delivery address the way Chrome would, and one job checks the move-to-Downloads fallback and staging cleanup. The test uses a temporary home directory.
