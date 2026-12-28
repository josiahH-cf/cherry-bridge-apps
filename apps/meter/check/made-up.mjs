// Makes up what Claude Code and Codex would write down, with known totals. No real file is used.
import { mkdirSync, writeFileSync, utimesSync, appendFileSync } from "node:fs";
import path from "node:path";

/** This sentence stands in every made-up conversation. The app must never keep it. */
export const SECRET = "the purple giraffe pays for lunch on Thursday";

/** So many tokens of output cost exactly this much at list prices. */
const OUTPUT_PRICE = { "claude-opus-5-5": 20, "claude-sonnet-5-5": 10, "claude-haiku-5-5": 0.5, "gpt-6.2-sol": 10, "gpt-6.1-terra": 5 };
export function worth(dollars, model) {
  if (!OUTPUT_PRICE[model]) throw new Error(`The made-up history knows no price for ${model}.`);
  return Math.round((dollars / OUTPUT_PRICE[model]) * 1_000_000);
}

export class History {
  #files = new Map();
  #number = 0;
  #totals = new Map();

  constructor(home) {
    this.home = home;
  }

  #row(file, at, row) {
    const time = new Date(at);
    const { rows, last } = this.#files.get(file) ?? { rows: [], last: 0 };
    rows.push(JSON.stringify(row));
    this.#files.set(file, { rows, last: Math.max(last, time.getTime()) });
  }

  /** One answer of Claude Code. The same `id` in two sessions is the same answer. */
  claude({ folder, at, model = "claude-opus-5-5", output = 100, input = 0, read = 0, session = "chat", id, version = "2.4.1", usage = {}, branch = "main" }) {
    const number = ++this.#number;
    const time = new Date(at).toISOString();
    const file = path.join(this.home, ".claude/projects", folder.replace(/[^a-zA-Z0-9]/g, "-"), `${session}.jsonl`);
    const common = { sessionId: session, cwd: folder, version, gitBranch: branch, userType: "external", isSidechain: false };
    this.#row(file, at, { parentUuid: null, ...common, type: "user", message: { role: "user", content: `Remember: ${SECRET}.` }, uuid: `u-${number}`, timestamp: time });
    this.#row(file, at, {
      parentUuid: `u-${number}`, ...common,
      message: {
        model, id: id ?? `msg_${session}_${number}`, type: "message", role: "assistant",
        content: [{ type: "text", text: `I will remember that ${SECRET}.` }],
        usage: {
          input_tokens: input, cache_creation_input_tokens: 0, cache_read_input_tokens: read, output_tokens: output,
          service_tier: "standard", cache_creation: { ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 0 },
          inference_geo: "global", speed: "standard", ...usage,
        },
      },
      requestId: `req_${id ?? `${session}_${number}`}`, type: "assistant", uuid: `a-${number}`, timestamp: time,
    });
    return this;
  }

  /** One answer of Codex. */
  codex({ folder, at, model = "gpt-6.2-sol", output = 100, input = 0, cached = 0, session = "thread", version = "0.179.0", origin, archived = false }) {
    const time = new Date(at).toISOString();
    const day = time.slice(0, 10).replaceAll("-", "/");
    const place = archived ? ".codex/archived_sessions" : `.codex/sessions/${day}`;
    let known = this.#totals.get(session);
    if (!known) {
      known = { file: path.join(this.home, place, `rollout-${session}.jsonl`), total: { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0 } };
      this.#totals.set(session, known);
      this.#row(known.file, at, { timestamp: time, type: "session_meta", payload: { id: session, session_id: session, timestamp: time, cwd: folder, originator: "codex_cli_rs", cli_version: version, ...(origin && { git: { repository_url: origin } }) } });
    }
    const usage = { input_tokens: input, cached_input_tokens: cached, output_tokens: output };
    for (const [name, count] of Object.entries(usage)) known.total[name] += count;
    const whole = (counts) => ({ ...counts, cache_write_input_tokens: 0, reasoning_output_tokens: 0, total_tokens: counts.input_tokens + counts.output_tokens });
    this.#row(known.file, at, { timestamp: time, type: "turn_context", payload: { turn_id: "t", cwd: folder, model } });
    this.#row(known.file, at, { timestamp: time, type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: `Yes, ${SECRET}.` }] } });
    this.#row(known.file, at, { timestamp: time, type: "event_msg", payload: { type: "token_count", info: { total_token_usage: whole(known.total), last_token_usage: whole(usage), model_context_window: 400000 } } });
    return this;
  }

  /** A row that is none of the usual ones, in a file of Claude Code. */
  strange({ folder, at, session, version = "2.4.1" }) {
    const file = path.join(this.home, ".claude/projects", folder.replace(/[^a-zA-Z0-9]/g, "-"), `${session}.jsonl`);
    this.#row(file, at, { type: "assistant", version, timestamp: new Date(at).toISOString(), cwd: folder, message: { id: "x", model: "claude-opus-5-5", usage: { tokens: [1, 2] } } });
    return this;
  }

  /** Write everything. Each file changed when its last row was written. */
  write() {
    for (const [file, { rows, last }] of this.#files) {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, rows.join("\n") + "\n");
      utimesSync(file, last / 1000, last / 1000);
    }
    return this;
  }
}

/** The example that the founders worked out: Website $80 and Quotes $40, together $120. */
export function workedExample(home, { website, quotes, at }) {
  return new History(home)
    .claude({ folder: website, at, session: "c1", output: worth(150, "claude-opus-5-5") })
    .claude({ folder: quotes, at, session: "c2", output: worth(50, "claude-opus-5-5") })
    .codex({ folder: website, at, session: "x1", output: worth(10, "gpt-6.2-sol") })
    .codex({ folder: quotes, at, session: "x2", output: worth(30, "gpt-6.2-sol") });
}

/**
 * A long history: many files with a lot of conversation and little usage, like real ones. Returns
 * how many bytes were written, and the known totals.
 */
export function longHistory(home, { bytes, folders, now, days = 29, fileSize = 24 << 20 }) {
  const filler = JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "tool_result", content: `${SECRET} `.repeat(1400) }] } });
  const block = `${filler}\n`.repeat(3);
  let written = 0;
  let answers = 0;
  for (let number = 0; written < bytes; number++) {
    const folder = folders[number % folders.length];
    const place = path.join(home, ".claude/projects", folder.replace(/[^a-zA-Z0-9]/g, "-"));
    const file = path.join(place, `long-${number}.jsonl`);
    const time = new Date(now - (number % days) * 86_400_000 - 3_600_000);
    mkdirSync(place, { recursive: true });
    writeFileSync(file, "");
    for (let size = 0; size < fileSize && written < bytes; ) {
      let piece = "";
      for (let part = 0; part < 40; part++) {
        const id = `${number}-${answers++}`;
        piece += block + JSON.stringify({
          type: "assistant", sessionId: `long-${number}`, cwd: folder, version: "2.4.1", requestId: `req-${id}`, uuid: id, timestamp: time.toISOString(),
          message: { id: `msg-${id}`, model: "claude-opus-5-5", role: "assistant", content: [{ type: "text", text: SECRET }], usage: { input_tokens: 10, output_tokens: 1000, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } },
        }) + "\n";
      }
      appendFileSync(file, piece);
      size += piece.length;
      written += piece.length;
    }
    utimesSync(file, time, time);
  }
  return { written, answers, tokens: answers * 1010 };
}
