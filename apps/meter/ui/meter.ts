// What the app's own part answers, and how the screens ask it. See `Ask` in `core/src/lib.rs`.

import { invoke } from "@tauri-apps/api/core";
import type { Tool } from "./words.ts";

export interface Sum {
  estimate: number;
  tokens: number;
  unpriced: number;
}

export type Answer = "worth-it" | "not-worth-it" | "too-early";

export interface Verdict {
  month: string;
  answer: Answer;
  reason: string;
}

export interface Project extends Sum {
  id: number;
  name: string;
  renamed: boolean;
  hidden: boolean;
  copies: { id: number; path: string; system: string }[];
  paid: number | null;
  not_entered: number;
  no_price: "never" | "part" | "all";
  parts: ({ tool: Tool; paid: number | null } & Sum)[];
  verdict: Verdict | null;
}

export interface ToolView extends Sum {
  tool: Tool;
  state: "not-entered" | "still-reading" | "not-used" | "not-split" | "split";
  cents: number | null;
  paid: number | null;
  left_empty: boolean;
}

export type Advice =
  | { rule: "not-worth-it"; project: string; month: string; paid: number | null; not_entered: number; all: number | null }
  | { rule: "barely-used"; tool: Tool; cents: number; estimate: number }
  | { rule: "small-jobs"; tool: Tool; short: number; expensive: number; model: string; cheaper: string };

export interface Source {
  tool: Tool;
  folders: string[];
  system: string;
}

export interface Screen {
  stage: "start" | "found" | "reading" | "ready";
  here: string;
  found: Source[] | null;
  read: [number, number];
  older: [number, number] | null;
  slow: boolean;
  month: string | null;
  from: string;
  to: string;
  so_far: boolean;
  months: string[];
  this_month: string;
  view: { tools: ToolView[]; projects: Project[]; paid: number | null; without_price: string[]; crosses: boolean } & Sum;
  not_read: { tool: Tool; version: string; files: number }[];
  question: { month: string; seen_from: string | null; projects: Project[] } | null;
  advice: Advice | null;
  set_aside: string | null;
  sources: (Source & { first: string | null; last: string | null })[];
  prices_checked: string;
  newer_prices: boolean;
}

export interface Letter {
  to: string;
  subject: string;
  text: string;
}

export type Problem = "newer-data" | "no-data" | "not-understood" | "not-opened" | "not-saved" | "still-reading";

/** Ask the app's own part. A problem is thrown as one of the words above. */
export const ask = <T = null>(what: string, more: Record<string, unknown> = {}): Promise<T> =>
  invoke<T>("meter", { ask: { ask: what, ...more } });
