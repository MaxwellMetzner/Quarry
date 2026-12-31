// Many video CDNs refuse segment requests that don't come from the site's own player.
// Scope the rule to this transfer tab so it only affects Quarry's media requests.
export async function useSourceHeaders(pageUrl) {
  let page;
  try { page = new URL(pageUrl); } catch { return; }
  if (!["http:", "https:"].includes(page.protocol) || !chrome.declarativeNetRequest) return;
  const tab = await chrome.tabs.getCurrent();
  if (!tab) return;
  const id = 1000 + tab.id;
  await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [id], addRules: [{
    id, priority: 1,
    condition: { tabIds: [tab.id], resourceTypes: ["xmlhttprequest"] },
    action: { type: "modifyHeaders", requestHeaders: [
      { header: "Referer", operation: "set", value: page.origin + "/" },
      { header: "Origin", operation: "set", value: page.origin }
    ] }
  }] });
  addEventListener("pagehide", () => {
    chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [id] }).catch(() => {});
  });
}
