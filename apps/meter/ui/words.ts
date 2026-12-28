// The words for amounts, days, models and tools. Every screen uses the same ones.

export type Tool = "claude" | "codex";

/** What a person pays for, and the program that uses it. */
export const PLAN: Record<Tool, string> = { claude: "Claude", codex: "ChatGPT" };
export const PROGRAM: Record<Tool, string> = { claude: "Claude Code", codex: "Codex" };

const whole = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const exact = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

/** Whole dollars. Something small never looks like nothing. */
export function dollars(amount: number): string {
  return amount > 0 && amount < 0.5 ? "under $1" : whole.format(amount);
}

/** An amount that nobody billed always says so. */
export const estimate = (amount: number) => `${dollars(amount)} estimate`;

/** A person's share of a payment. A small share is rounded to 0, but it isn't nothing. */
export const share = (paid: number) => (paid === 0 ? "under $1" : whole.format(paid));

/** What the person typed: `$20`, or `$19.99`. */
export const typed = (cents: number) => (cents % 100 ? exact : whole).format(cents / 100);

/** Cents from what somebody types, `null` for nothing, or `undefined` when it is no amount. */
export function cents(text: string): number | null | undefined {
  const plain = text.replace(/[\s$]/g, "");
  if (!plain) return null;
  const amount = /^\d{1,3}(,\d{3})+(\.\d{1,2})?$/.test(plain) ? plain.replaceAll(",", "") : plain.replace(",", ".");
  if (!/^\d{1,6}(\.\d{1,2})?$/.test(amount)) return undefined;
  return Math.round(Number(amount) * 100);
}

const format = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", ...options });
const dayFormat = format({ month: "long", day: "numeric" });
const dateFormat = format({ month: "long", day: "numeric", year: "numeric" });
const monthFormat = format({ month: "long" });
const monthYearFormat = format({ month: "long", year: "numeric" });

/** `2026-12-27` as "December 27". */
export const day = (date: string) => dayFormat.format(new Date(date));
export const date = (date: string) => dateFormat.format(new Date(date));
/** `2026-12` as "December". */
export const month = (month: string) => monthFormat.format(new Date(`${month}-01`));
export const monthYear = (month: string) => monthYearFormat.format(new Date(`${month}-01`));

/** A part of all as "4%". A small part never looks like none, and a large one never like all. */
export function part(of: number, all: number): string {
  const percent = (of / all) * 100;
  if (percent > 0 && percent < 1) return "under 1%";
  if (percent > 99 && percent < 100) return "over 99%";
  return `${Math.round(percent)}%`;
}

/** `claude-opus-5-6` as "Claude Opus 5.6", and `gpt-6.2-sol` as "GPT-6.2 Sol". */
export function model(id: string): string {
  const claude = id.match(/^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/);
  if (claude) return `Claude ${capital(claude[1])} ${[claude[2], claude[3]].filter(Boolean).join(".")}`;
  const gpt = id.match(/^gpt-([\d.]+)((?:-[a-z]+)*)$/);
  if (gpt) return `GPT-${gpt[1]}${gpt[2].split("-").map(capital).join(" ")}`;
  return id;
}
const capital = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

/** "a", "a and b", "a, b and c". */
export const list = (words: string[]) =>
  words.length < 2 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;

export const count = (number: number, one: string, more = `${one}s`) =>
  `${number.toLocaleString("en-US")} ${number === 1 ? one : more}`;
