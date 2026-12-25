// One small set of line icons for the kinds of files (D151), drawn here: no icon library, no text
// symbols standing in for pictures. Stroke icons on a 24-unit grid, in the text colour.

import type { GroupId } from "../core/yours";

const PATHS: Record<GroupId | "play", string> = {
  videos: "M5 5h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z M10 9.5v5l4.5-2.5z",
  pictures: "M5 5h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z M4 17l5-5 4 4 2.5-2.5L20 18 M9 7.4a1.6 1.6 0 1 1 0 3.2a1.6 1.6 0 1 1 0-3.2z",
  music: "M9 17V6l10-2v11 M6.5 14.5a2.5 2.5 0 1 1 0 5a2.5 2.5 0 1 1 0-5z M16.5 12.5a2.5 2.5 0 1 1 0 5a2.5 2.5 0 1 1 0-5z",
  documents: "M6 3h8l4 4v14H6z M14 3v4h4 M9 12h6 M9 16h6",
  projects: "M9 7l-5 5 5 5 M15 7l5 5-5 5",
  downloads: "M12 4v11 M7.5 10.5L12 15l4.5-4.5 M4 17v3h16v-3",
  archives: "M3 4h18v3H3z M4.5 7h15v13h-15z M10 11h4",
  other: "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
  play: "M8 5.5v13l10.5-6.5z",
};

/** The icon for a kind of file (or "play"), `size` pixels square, hidden from screen readers. */
export function kindIcon(id: GroupId | "play", size = 16): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.style.setProperty("--px", String(size)); // style.css: grows with the text size
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", `kind-icon${id === "play" ? " filled" : ""}`);
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", PATHS[id]);
  svg.append(path);
  return svg;
}
