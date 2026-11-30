// Both media views use stable source IDs. Labels can change as metadata arrives.
export function setQualityOptions(select, choices, value) {
  const counts = new Map();
  for (const { label } of choices) counts.set(label, (counts.get(label) || 0) + 1);
  select.replaceChildren(...choices.map(({ id, label }, index) =>
    new Option(counts.get(label) > 1 ? label + " · Option " + (index + 1) : label, id)));
  select.value = value;
}

export function qualityMenu(title, choices, value, onChange) {
  const select = document.createElement("select");
  select.className = "quality-choice";
  select.setAttribute("aria-label", "Quality for " + title);
  setQualityOptions(select, choices, value);
  select.onchange = () => onChange(select.value);
  return select;
}
