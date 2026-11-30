export function resultCard(title, recommended = false) {
  const card = document.createElement("article");
  card.className = "media-result surface";
  const heading = document.createElement("div");
  heading.className = "source-heading";
  const name = document.createElement("h2");
  name.textContent = name.title = title;
  heading.append(name);
  if (recommended) {
    card.classList.add("best");
    const badge = document.createElement("span");
    badge.className = "badge";
    badge.textContent = "Recommended";
    heading.append(badge);
  }
  const action = document.createElement("button");
  action.className = recommended ? "result-action" : "result-action quiet";
  action.textContent = "Download";
  const info = document.createElement("div");
  info.className = "result-info";
  card.append(heading, action, info);
  return { card, action, info };
}
