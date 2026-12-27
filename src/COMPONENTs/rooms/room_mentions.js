// CJK prose can touch a mention. Elsewhere, word characters keep @ inside words.
const word = /[\p{L}\p{M}\p{N}_]/u.source;
const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.source;
const start = `(?:(?<!${word}|[@＠])|(?<=${cjk}))[@＠]`;
const end = `(?:(?!${word}|[.@＠-]${word})|(?<!${cjk})(?=${cjk}))`;
const triggerStart = new RegExp(`${start}$`, "u");
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export const detectMentionTrigger = (text, caret = text.length) => {
  const before = text.slice(0, caret);
  const index = Math.max(before.lastIndexOf("@"), before.lastIndexOf("＠"));
  if (index < 0 || !triggerStart.test(before.slice(0, index + 1))) return null;
  const query = before.slice(index);
  return /[\r\n]/.test(query) ? null : { start: index, query };
};

/* "#" opens the topics the same way; a topic's name has no spaces. */
const topicStart = /(?<![A-Za-z0-9_/&#＃=?.\\-])[#＃]$/u;

export const detectTopicTrigger = (text, caret = text.length) => {
  const before = text.slice(0, caret);
  const index = Math.max(before.lastIndexOf("#"), before.lastIndexOf("＃"));
  if (index < 0 || !topicStart.test(before.slice(0, index + 1))) return null;
  const query = before.slice(index);
  return /\s/.test(query) ? null : { start: index, query };
};

export const mentionPattern = (tokens) => {
  if (!tokens.length) return null;
  const names = tokens
    .map((token) => token.slice(1))
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp);
  return new RegExp(`${start}(?:${names.join("|")})${end}`, "giu");
};

export const mentionKey = (token) => token.slice(1).toLowerCase();
