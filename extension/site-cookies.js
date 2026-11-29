// Chrome chooses cookies applicable to this URL and the extension's regular profile.
export function cookieSite(page, target) {
  try {
    const url = new URL(target);
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (url.origin !== new URL(page).origin || url.username || url.password ||
        !(url.protocol === "https:" || (url.protocol === "http:" && loopback))) return "";
    return url.hostname;
  } catch { return ""; }
}

export async function siteCookies(page, target) {
  if (!cookieSite(page, target)) throw new Error("Use Find with yt-dlp on the signed-in source page.");
  if (!await chrome.permissions.request({ permissions: ["cookies"] })) throw new Error("Cookie access was declined.");
  const cookies = await chrome.cookies.getAll({ url: target });
  const scoped = cookies.filter(c => !c.partitionKey).map(c => ({
    name: c.name, value: c.value, path: c.path, expires: c.expirationDate, secure: c.secure
  }));
  if (!scoped.length) throw new Error("No cookies found for this page. Sign in on the source page and try again.");
  if (new TextEncoder().encode(JSON.stringify(scoped)).length > 96000) throw new Error("This site's cookies exceed the helper message limit.");
  return scoped;
}
