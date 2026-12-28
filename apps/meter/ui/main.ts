import { make, start } from "../../../shared/ui/shared.ts";
import "../../../shared/ui/look.css";
import "./meter.css";
import { act, drawWith, look, problemWords, refresh, status } from "./act.ts";
import { projectDialog, reportDialog } from "./dialogs.ts";
import { type Screen, ask } from "./meter.ts";
import { advicePart, monthlyPart, notesPart, paymentPart, projectsPart, sourcesPart, titlePart } from "./parts.ts";
import { PROGRAM, count, monthYear } from "./words.ts";

const main = document.querySelector("main")!;
let screen: Screen;
let waiting: number | undefined;
let since = 0; // when the reading was first seen

drawWith(async () => {
  clearTimeout(waiting);
  try {
    screen = await ask<Screen>("screen", { month: look.month });
  } catch (problem) {
    show([["problem", problem, () => make("p", { className: "notice", text: problemWords(problem) })], report]);
    return;
  }
  draw();
  if (screen.stage === "reading" || screen.older) {
    since ||= Date.now();
    // Most openings read only a little, so it looks often at first.
    waiting = window.setTimeout(refresh, Math.min(1000, 100 + (Date.now() - since) / 5));
  } else since = 0;
});

type Part = [name: string, about: unknown, build: () => HTMLElement | null];

/** Replace only the parts that changed, so that nobody loses the place or what they are typing. */
const shown = new Map<string, { about: string; element: HTMLElement | null }>();
function show(parts: Part[]) {
  const focus = document.activeElement?.id;
  const elements = parts.flatMap(([name, about, build]) => {
    const now = JSON.stringify(about) ?? "";
    let part = shown.get(name);
    if (part?.about !== now) shown.set(name, (part = { about: now, element: build() }));
    return part.element ?? [];
  });
  const places = [...elements, status];
  if (places.some((element, place) => main.children[place] !== element) || main.children.length !== places.length) {
    main.replaceChildren(...places);
  }
  if (focus && document.activeElement?.id !== focus) document.getElementById(focus)?.focus();
}

function draw() {
  const { stage, view, advice, set_aside, older, question, not_read, sources, months } = screen;
  if (stage === "start") return show([["start", 0, first], report]);
  if (stage === "found") return show([["found", screen.found, found], report]);
  const about = [stage, view, screen.month, screen.so_far, look.estimates, look.hidden, screen.older && 1];
  show([
    ["time", [months, screen.month, screen.this_month], time],
    ["reading", [stage, screen.read, screen.slow, older, screen.month], reading],
    ["title", [about, screen.from, screen.to], () => titlePart(screen)],
    ["payment", [view.tools.map(({ tool, cents, state, tokens, left_empty }) => [tool, cents, state, tokens > 0, left_empty]), screen.month, look.paying, stage], () => paymentPart(screen)],
    ["projects", about, () => projectsPart(screen, (project) => projectDialog(screen, project))],
    ["notes", [about, not_read, screen.prices_checked, screen.newer_prices], () => notesPart(screen)],
    ["monthly", question, () => monthlyPart(question)],
    ["advice", [advice, set_aside, older && 1, stage, screen.month], () => advicePart(screen)],
    ["sources", [sources, screen.here, stage], () => sourcesPart(screen)],
    ...(months.length ? [sheet(stage === "ready" && !older)] : []),
    report,
  ]);
}

function first(): HTMLElement {
  return make("div", { className: "card first" },
    make("h2", { text: "What am I getting for the money I'm spending on AI?" }),
    make("p", { text: "Cherry Meter shows what each of your projects cost. It works from the usage that Claude Code and Codex keep on this computer." }),
    make("p", { text: "It opens none of your files before you say so." }),
    make("button", { id: "find", text: "Find my AI tools", click: () => void act("find") }),
  );
}

function found(): HTMLElement {
  const all = screen.found ?? [];
  const again = make("button", { id: "find", className: "quiet", text: "Look again", click: () => void act("find") });
  if (!all.length) {
    return make("div", { className: "card first" },
      make("h2", { text: "Meter found no AI tools" }),
      make("p", { text: "It looked for the folders of Claude Code and Codex in your own folder. Use one of them on this computer first, and then look again." }),
      make("div", { className: "buttons" }, again),
    );
  }
  return make("div", { className: "card first" },
    make("h2", { text: "Meter found these folders" }),
    make("ul", { className: "found" }, ...all.map((source) => make("li", {},
      make("strong", { text: `${PROGRAM[source.tool]} ${source.system ? `in ${source.system}` : `on ${screen.here}`}` }),
      ...source.folders.map((folder) => make("span", { className: "path", text: folder })),
    ))),
    make("p", { text: "Meter keeps only usage numbers, dates, models and project names. It never keeps your conversations." }),
    make("div", { className: "buttons" }, make("button", { id: "read", text: "Read these", click: () => void act("read") }), again),
  );
}

/** Which days are on the screen. */
function time(): HTMLElement | null {
  if (!screen.months.length) return null;
  const select = make("select", { id: "time" });
  const add = (value: string, text: string) => {
    const option = make("option", { text });
    option.value = value;
    option.selected = value === (screen.month ?? "");
    select.append(option);
  };
  add("", "Last 30 days");
  for (const month of screen.months) add(month, monthYear(month) + (month === screen.this_month ? " so far" : ""));
  select.addEventListener("change", () => {
    look.month = select.value || null;
    look.paying = false;
    void refresh();
  });
  const label = make("label", { text: "Show" });
  label.htmlFor = "time";
  return make("p", { className: "time" }, label, select);
}

function reading(): HTMLElement | null {
  const recent = screen.stage === "reading";
  const files = recent ? screen.read : screen.older;
  // The last 30 days are finished on their own. Only the older months wait for the rest.
  if (!files || (!recent && !screen.month)) return null;
  const [read, all] = files;
  const bar = make("progress");
  bar.setAttribute("aria-label", "How far the reading is");
  if (all) [bar.max, bar.value] = [all, read];
  return make("div", { id: "reading", className: "notice" },
    make("p", {}, make("strong", { text: recent ? "Still reading" : "Still reading older months" })),
    bar,
    make("p", { text: `${all ? `${read.toLocaleString("en-US")} of ${count(all, "file")}. ` : ""}${recent ? "The numbers below are what Meter found so far." : "The numbers below can still grow."}` }),
    ...(screen.slow ? [make("p", { text: "This can take a few minutes." })] : []),
  );
}

const report: Part = ["report", 0, () =>
  make("p", { className: "bottom" }, make("button", { id: "report", className: "link", text: "Report a problem", click: () => void reportDialog() }))];

/** It holds every month, so it waits until all of them are read. */
const sheet = (complete: boolean): Part => ["sheet", complete, () => {
  if (!complete) return make("p", { className: "small", text: "You can save a spreadsheet when everything is read." });
  const saved = make("p", { className: "small" });
  saved.setAttribute("role", "status");
  const save = make("button", { id: "save", className: "quiet", text: "Save as spreadsheet", click: async () => {
    saved.replaceChildren();
    const file = await act<{ name: string }>("save-sheet");
    if (!file) return;
    saved.append(`Saved in your Downloads folder as “${file.name}”. `, make("button", { id: "show-sheet", className: "link", text: "Show it", click: () => void act("show-sheet") }));
  } });
  return make("div", {}, save, saved);
}];

await start({ beforeRemoval: "Save a spreadsheet first if you want to keep your numbers." });
await refresh();
