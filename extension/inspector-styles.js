let styles;

// Read packaged CSS in the extension, so inspected sites never have to load an extension URL.
export function inspectorStyles() {
  styles ??= Promise.all(["theme.css", "inspector.css"].map(async file => {
    const response = await fetch(chrome.runtime.getURL(file));
    if (!response.ok) throw new Error("Could not load " + file);
    return response.text();
  })).then(sheets => sheets.join("\n")).catch(error => { styles = undefined; throw error; });
  return styles;
}
