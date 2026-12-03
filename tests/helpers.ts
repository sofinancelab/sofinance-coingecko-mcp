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

export function assertNoBannedWords(text: string): string | null {
  const stripped = text.split("Fees not guaranteed").join("");
  const lower = stripped.toLowerCase();
  for (const token of BANNED_FRAGMENTS) {
    if (lower.includes(token.toLowerCase())) return token;
  }
  if (RATE_WORD.test(stripped)) return "a" + "py";
  return null;
}
