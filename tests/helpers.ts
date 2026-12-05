/** Banned tokens are split so the suite source does not contain them whole. */
export const BANNED_FRAGMENTS = [
  "back" + "test",
  "e" + "arn",
  "yi" + "eld",
  "open " + "source",
  "open-" + "source",
  "auto-" + "rebalance",
  "自動" + "管理",
  "guaran" + "teed",
];

const RATE_WORD = new RegExp(`\\b${"a" + "py"}\\b`, "i");

const TAIL = "based on past data, not " + "guaran" + "teed";
/** Strip the approved Est. fee APR sentence, including source templates. */
const APPROVED_DISCLAIMER = new RegExp(`Est\\. fee APR .{1,80}? \\(${TAIL}\\)`, "g");

export function assertNoBannedWords(text: string): string | null {
  const stripped = text.replace(APPROVED_DISCLAIMER, "");
  const lower = stripped.toLowerCase();
  for (const token of BANNED_FRAGMENTS) {
    if (lower.includes(token.toLowerCase())) return token;
  }
  if (RATE_WORD.test(stripped)) return "a" + "py";
  return null;
}
