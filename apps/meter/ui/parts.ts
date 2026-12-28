// The parts of the main screen, from top to bottom.

import { make } from "../../../shared/ui/shared.ts";
import { act, look, refresh, say } from "./act.ts";
import type { Answer, Project, Screen, ToolView } from "./meter.ts";
import { PLAN, PROGRAM, cents, count, date, day, dollars, estimate, list, model, month, monthYear, part, share, typed } from "./words.ts";

export const ANSWERS: Record<Answer, string> = {
  "worth-it": "Worth it",
  "not-worth-it": "Not worth it",
  "too-early": "Too early",
};

const p = (text: string, className?: string) => make("p", { text, className });

/** The answer to the one question that this app is for, in one sentence. */
export function titlePart({ view, stage, month: chosen, so_far, from, to }: Screen): HTMLElement {
  const days = `${day(from)} to ${day(to)}`;
  const when = chosen ? monthYear(chosen) + (so_far ? " so far" : "") : "Last 30 days";
  const top = view.projects.find((project) => !project.hidden && project.paid);
  const paid = view.paid ?? 0;
  let title = "Enter what you pay, and see what each project cost.";
  if (stage === "reading") title = "Meter is finding your projects";
  else if (!view.tokens && view.paid === null) title = "No usage in this time.";
  else if (view.paid !== null) {
    const verb = chosen && !so_far ? "You paid" : "You pay";
    const how = chosen ? `in ${month(chosen)}` : "a month";
    title = `${verb} ${dollars(paid)} ${how}.`;
    if (top?.paid) title += top.paid * 2 > paid ? ` Most of it went to ${top.name}.` : ` The most went to ${top.name}.`;
  }
  return make("div", { className: "title" }, make("h2", { text: title }), p(chosen ? when : `${when}: ${days}`, "small"));
}

/** "What do you pay each month?", with one field for each tool. */
export function paymentPart(screen: Screen): HTMLElement | null {
  const { view, month: chosen, so_far, stage, sources } = screen;
  if (stage !== "ready") return null;
  const used = (tool: ToolView) => tool.tokens > 0 || sources.some((source) => source.tool === tool.tool);
  const missing = view.tools.some((tool) => tool.cents === null && !tool.left_empty && used(tool));
  const over = chosen && !so_far;
  if (!missing && !look.paying) {
    return make("p", { className: "payment" }, make("button", {
      id: "change-payment", className: "link", text: over ? `Change what you paid in ${month(chosen)}` : "Change what you pay",
      click: () => ((look.paying = true), void refresh()),
    }));
  }
  const problem = p("", "small");
  problem.setAttribute("role", "status");
  const fields = view.tools.map((tool) => {
    const field = make("input", { id: `pay-${tool.tool}` });
    field.inputMode = "decimal";
    field.autocomplete = "off";
    field.placeholder = "0";
    if (tool.cents !== null) field.value = typed(tool.cents).slice(1);
    const name = `${PLAN[tool.tool]}, in dollars`;
    const label = make("label", { text: name });
    label.htmlFor = field.id;
    field.setAttribute("aria-label", name);
    return { tool, field, row: make("div", { className: "field" }, label, field) };
  });
  const form = make("form", { className: "card" },
    make("h2", { text: over ? `What did you pay in ${month(chosen)}?` : "What do you pay each month?" }),
    make("div", { className: "fields" }, ...fields.map(({ row }) => row), make("button", { id: "save-payment", text: "Save" })),
    problem,
    p("Leave a field empty for a tool that you don't pay for. Do you pay in another currency? Type about the same in US dollars.", "small"),
  );
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const amounts = fields.map(({ tool, field }) => ({ tool, field, amount: cents(field.value) }));
    if (amounts.every(({ tool, field }) => !field.value.trim() && tool.cents === null)) {
      problem.textContent = "Type what you pay for at least one of them.";
      fields[0]?.field.focus();
      return;
    }
    const wrong = amounts.find(({ amount }) => amount === undefined);
    if (wrong) {
      problem.textContent = `“${wrong.field.value}” is no amount. Type a number like 20 or 19.99.`;
      wrong.field.focus();
      return;
    }
    look.paying = false;
    for (const { tool, amount } of amounts) {
      // An empty field is an answer too: nobody pays for this tool.
      if (amount !== tool.cents || (!amount && !tool.left_empty)) await act("pay", { tool: tool.tool, month: chosen, cents: amount });
    }
    await refresh();
  });
  return form;
}

/** What stands beside a project: its share of the payments, and an estimate where nobody entered one. */
export function amount(project: Project): string {
  const words = [];
  if (project.paid !== null) words.push(share(project.paid));
  if (project.not_entered > 0) words.push(estimate(project.not_entered));
  return words.join(" and ") || "no price yet";
}

export function projectsPart(screen: Screen, open: (project: Project) => void): HTMLElement | null {
  const { view, stage } = screen;
  if (!view.projects.length) return null;
  const visible = view.projects.filter((project) => !project.hidden);
  const hidden = view.projects.filter((project) => project.hidden);
  const size = (project: Project) => (project.paid ?? 0) + project.not_entered;
  const most = Math.max(...visible.map(size), 0);

  const row = (project: Project) => {
    const bar = make("span", { className: "bar" });
    bar.style.width = `${most ? Math.min(100, (size(project) / most) * 100) : 0}%`;
    const more = [];
    if (project.verdict) more.push(`${ANSWERS[project.verdict.answer]} (${month(project.verdict.month)})`);
    if (project.no_price === "part") more.push("no price yet for part of this");
    if (project.verdict?.reason) more.push(`“${project.verdict.reason}”`);
    const name = make("button", { id: `project-${project.id}`, className: "link name", text: project.name, click: () => open(project) });
    return make("li", {},
      name,
      make("span", { className: "amount", text: amount(project) }),
      make("span", { className: "track" }, bar),
      ...(more.length ? [make("span", { className: "more", text: more.join(" · ") })] : []),
      ...(look.estimates ? [make("span", { className: "more", text: estimates(project) })] : []),
    );
  };

  const items = [...visible, ...(look.hidden ? hidden : [])].map(row);
  const foot = [];
  if (hidden.length) {
    const paid = hidden.reduce((sum, project) => sum + (project.paid ?? 0), 0);
    const open = hidden.reduce((sum, project) => sum + project.not_entered, 0);
    const sums = [...(hidden.some((project) => project.paid !== null) ? [share(paid)] : []), ...(open ? [estimate(open)] : [])];
    foot.push(make("p", {},
      `${count(hidden.length, "hidden project")}: ${sums.join(" and ") || "no price yet"}. `,
      make("button", { id: "show-hidden", className: "link", text: look.hidden ? "Hide them" : "Show them", click: () => ((look.hidden = !look.hidden), void refresh()) }),
    ));
  }
  if (stage === "ready") foot.push(...view.tools.flatMap(toolLine));
  if (stage === "ready" && view.paid !== null) {
    const exact = view.tools.reduce((sum, tool) => sum + (tool.cents ?? 0), 0);
    const rounded = exact !== view.paid * 100 ? `, rounded from ${typed(exact)}` : "";
    foot.push(make("p", { className: "together" }, make("strong", { text: `Together ${dollars(view.paid)}${rounded}` })));
  }
  const toggle = make("button", {
    id: "estimates", className: "link", text: look.estimates ? "Hide the estimate at list prices" : "Show the estimate at list prices",
    click: () => ((look.estimates = !look.estimates), void refresh()),
  });
  toggle.setAttribute("aria-expanded", String(look.estimates));
  return make("div", { className: "card" },
    make("h2", { text: stage === "reading" ? "Found so far" : "Your projects" }),
    make("ul", { id: "projects" }, ...items),
    ...foot,
    ...(stage === "ready" ? [make("p", {}, toggle)] : []),
  );
}

function estimates(project: Project): string {
  const of = project.parts.map(({ tool, estimate: sum, unpriced, tokens }) =>
    `${PROGRAM[tool]} ${unpriced === tokens ? "no price yet" : estimate(sum)}`);
  return `At list prices: ${of.join(", ")}`;
}

/** The tools whose payment isn't in the list above say why. */
function toolLine({ tool, state, cents, left_empty, tokens }: ToolView): HTMLElement[] {
  if (!cents) return left_empty && tokens ? [p(`${PLAN[tool]}: You don't pay for it, so its usage stays an estimate.`)] : [];
  const amount = typed(cents);
  if (state === "not-used") return [p(`${PLAN[tool]}: Not used. You pay ${amount}.`)];
  if (state === "not-split") return [p(`${PLAN[tool]}: ${amount}, not split yet. None of its usage has a price yet.`)];
  return [];
}

/** What a person has to know to read the numbers right. */
export function notesPart(screen: Screen): HTMLElement | null {
  const { view, not_read, stage, prices_checked } = screen;
  const notes = [];
  if (look.estimates && stage === "ready" && view.tokens && view.unpriced === view.tokens) {
    notes.push(p(`Nothing here has a price yet, so there is no estimate. The prices were checked on ${date(prices_checked)}.`));
  } else if (look.estimates && stage === "ready" && view.tokens) {
    notes.push(p(`${estimate(view.estimate)} at list prices for everything${view.unpriced ? " that has a price" : " here"}. This is what the same usage would cost at the makers' list prices. Nobody billed it. Fees for web search are left out. The prices were checked on ${date(prices_checked)}.`));
  }
  if (view.unpriced > 0) {
    notes.push(p(`No price yet: ${list(view.without_price.map(model))}. That is ${part(view.unpriced, view.tokens)} of the usage, counted in tokens. It is left out of every amount.`));
  }
  if (screen.newer_prices) notes.push(p("There is a newer price list. Update Cherry Meter to use it."));
  const files = not_read.map(({ tool, version, files }) => `${count(files, "file")} from ${`${PROGRAM[tool]} ${version}`.trim()}`);
  if (files.length) notes.push(p(`Meter couldn't read ${list(files)}. The numbers here are incomplete.`, "notice"));
  if (view.crosses) notes.push(p("Some usage began before these days, and nobody knows how much of it. It is left out, so the numbers are incomplete."));
  return notes.length ? make("div", { id: "notes" }, ...notes) : null;
}

/** The three answers as one choice, and a reason. */
export function judgeFields(project: Pick<Project, "id" | "name">, before: { answer: Answer; reason: string } | null, place: string) {
  const name = `${place}-${project.id}`;
  const options = (Object.keys(ANSWERS) as Answer[]).map((answer) => {
    const radio = make("input", { id: `${name}-${answer}` });
    Object.assign(radio, { type: "radio", name, value: answer, checked: before?.answer === answer });
    radio.setAttribute("aria-label", `${project.name}: ${ANSWERS[answer]}`);
    return make("label", { className: "choice" }, radio, make("span", { text: ANSWERS[answer] }));
  });
  const reason = make("input", { id: `${name}-reason` });
  reason.maxLength = 500;
  reason.value = before?.reason ?? "";
  reason.placeholder = "Why? You can leave this empty.";
  reason.setAttribute("aria-label", `Why? (${project.name})`);
  return {
    parts: [make("div", { className: "choices" }, ...options), reason],
    read: () => {
      const chosen = options.map((option) => option.querySelector("input")!).find((radio) => radio.checked);
      return { answer: (chosen?.value as Answer | undefined) ?? null, reason: reason.value };
    },
  };
}

/** Once a month: were the costliest projects worth it? */
export function monthlyPart(question: Screen["question"]): HTMLElement | null {
  if (!question) return null;
  const { month: ended, seen_from, projects } = question;
  const said = p("", "small");
  said.setAttribute("role", "status");
  const rows = projects.map((project) => {
    const fields = judgeFields(project, project.verdict, "judge");
    const legend = make("legend", {}, make("strong", { text: project.name }), `: ${amount(project)}`);
    return { project, fields, row: make("fieldset", {}, legend, ...fields.parts) };
  });
  const save = async () => {
    const answers = rows.map(({ project, fields }) => ({ project: project.id, month: ended, ...fields.read() }));
    if (!answers.some(({ answer }) => answer)) {
      said.textContent = "Choose an answer first, or skip this month.";
      return;
    }
    for (const answer of answers) if (answer.answer) await act("judge", answer);
    const left = answers.filter(({ answer }) => !answer).length;
    say(left ? `Saved. ${count(left, "project")} without an answer.` : "Saved. You can change an answer in its project.");
  };
  return make("div", { id: "monthly", className: "card" },
    make("h2", { text: `Was it worth it in ${month(ended)}?` }),
    p(`${projects.length === 1 ? "This was your costliest project" : `These were your ${projects.length} costliest projects`}. Meter asks once a month.`),
    ...(seen_from ? [p(`Meter has seen ${month(ended)} only from ${day(seen_from)} on.`)] : []),
    ...rows.map(({ row }) => row),
    make("div", { className: "buttons" },
      make("button", { id: "save-answers", text: "Save my answers", click: () => void save() }),
      make("button", { id: "skip", className: "quiet", text: "Skip this month", click: () => void act("skip", { month: ended }) }),
    ),
    said,
  );
}

/** At most one suggestion, with its numbers. */
export function advicePart({ advice, set_aside, older, stage, month: chosen }: Screen): HTMLElement | null {
  if (stage !== "ready" || chosen) return null;
  const head = make("h2", { text: "Next step" });
  if (!advice) {
    let text = "Nothing to change this month.";
    if (older) text = "Meter looks for a next step when the older months are read too.";
    else if (set_aside) text = `Set aside until ${day(set_aside)}.`;
    return make("div", { id: "advice", className: "card" }, head, p(text));
  }
  let step = "";
  let why = "";
  if (advice.rule === "not-worth-it") {
    const paid = advice.paid !== null && `${share(advice.paid)}${advice.all !== null ? ` of the ${dollars(advice.all)} that you paid` : ""}`;
    const open = advice.not_entered > 0 && `${dollars(advice.not_entered)} at list prices (estimate)`;
    step = `Decide how “${advice.project}” goes on.`;
    why = `In ${month(advice.month)} it cost ${[paid, open].filter(Boolean).join(", and ")}. You said that it wasn't worth it.`;
  } else if (advice.rule === "barely-used") {
    step = `See if a smaller plan for ${PLAN[advice.tool]} is enough.`;
    why = `You pay ${typed(advice.cents)} a month. At list prices, your last 30 days in ${PROGRAM[advice.tool]} come to ${dollars(advice.estimate)} (estimate). That is under a quarter of it.`;
  } else {
    step = `Try ${model(advice.cheaper)} for small jobs.`;
    why = `You had ${advice.short} short conversations in ${PROGRAM[advice.tool]} in the last 30 days. ${advice.expensive} of them used an expensive model, mostly ${model(advice.model)}. At list prices, ${model(advice.cheaper)} costs half as much or less.`;
  }
  const help = make("a", { id: "help", text: "Get help with this", click: () => void act("help") });
  help.href = "https://cherrybridge.ai/services/ai-integration";
  help.addEventListener("click", (event) => event.preventDefault());
  return make("div", { id: "advice", className: "card" },
    head,
    p(step, "step"),
    p(why),
    make("div", { className: "buttons" },
      make("button", { id: "guide", text: "Read the short guide", click: () => void act("guide", { rule: advice.rule }) }),
      make("button", { id: "not-now", className: "quiet", text: "Not now", click: () => void act("not-now", { rule: advice.rule }) }),
      help,
    ),
  );
}

/** Where the numbers come from, with the first and the last day of each place. */
export function sourcesPart({ sources, here, stage }: Screen): HTMLElement | null {
  if (stage !== "ready") return null;
  const rows = sources.map(({ tool, system, folders, first, last }) => make("li", {},
    make("strong", { text: `${PROGRAM[tool]} ${system ? `in ${system}` : `on ${here}`}` }),
    make("span", { text: first && last ? `${date(first)} to ${date(last)}` : "No usage yet" }),
    ...folders.map((folder) => make("span", { className: "path", text: folder })),
  ));
  return make("div", { id: "sources", className: "card" },
    make("h2", { text: "What Meter read" }),
    make("ul", { className: "found" }, ...rows),
    make("p", {}, make("button", { id: "more-tools", className: "link", text: "Look for more AI tools", click: () => void act("find") })),
  );
}
