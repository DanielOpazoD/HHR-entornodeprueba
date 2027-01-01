export type ReminderMessageSegment =
  { type: 'text'; text: string } | { type: 'link'; label: string; href: string };

const SCHEME_RE = /^[a-zA-Z][a-zA-Z\d+\-.]*:/;
const TRAILING_PUNCTUATION = new Set(['.', ',', ';', ':', '!', '?', '"', "'"]);
const TOKEN_RE =
  /\[([^\]\r\n]+)\]\((https?:\/\/(?:[^\s()<>]+|\([^\s()<>]*\))+)\)|(https?:\/\/[^\s<>]+)/g;

const countChar = (value: string, target: string): number => {
  let count = 0;
  for (let i = 0; i < value.length; i += 1) {
    if (value[i] === target) count += 1;
  }
  return count;
};

/** Validates an explicit http(s) URL before rendering it as a clickable link. */
export const normalizeReminderLinkHref = (raw: string): string | null => {
  const trimmed = raw.trim();
  if (!trimmed || /\s/.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    if (!parsed.hostname) return null;
    return parsed.href;
  } catch {
    return null;
  }
};

/**
 * Normalizes a URL typed or pasted in the admin link composer.
 * Adds `https://` when the user omits the protocol for a domain (e.g. `github.com/...`),
 * while rejecting unsafe schemes like `javascript:` or `data:`.
 */
export const normalizeUserEnteredReminderUrl = (raw: string): string | null => {
  const trimmed = raw.trim();
  if (!trimmed || /\s/.test(trimmed)) return null;
  if (SCHEME_RE.test(trimmed)) return normalizeReminderLinkHref(trimmed);
  if (!trimmed.includes('.')) return null;
  return normalizeReminderLinkHref(`https://${trimmed}`);
};

/** Trims trailing sentence punctuation and unbalanced closing brackets from a bare URL. */
const splitTrailingPunctuation = (rawUrl: string): { url: string; trailing: string } => {
  let end = rawUrl.length;
  while (end > 0) {
    const last = rawUrl[end - 1] ?? '';
    if (TRAILING_PUNCTUATION.has(last)) {
      end -= 1;
      continue;
    }
    const slice = rawUrl.slice(0, end);
    if (last === ')' && countChar(slice, ')') > countChar(slice, '(')) {
      end -= 1;
      continue;
    }
    if (last === ']' && countChar(slice, ']') > countChar(slice, '[')) {
      end -= 1;
      continue;
    }
    if (last === '}' && countChar(slice, '}') > countChar(slice, '{')) {
      end -= 1;
      continue;
    }
    break;
  }
  return { url: rawUrl.slice(0, end), trailing: rawUrl.slice(end) };
};

const pushText = (segments: ReminderMessageSegment[], text: string) => {
  if (!text) return;
  const previous = segments[segments.length - 1];
  if (previous?.type === 'text') {
    previous.text += text;
    return;
  }
  segments.push({ type: 'text', text });
};

/**
 * Splits a reminder message into safe plain-text and http(s) link segments.
 * Supports both `[Label](https://...)` links and plain `https://...` URLs.
 */
export const parseReminderMessageSegments = (message: string): ReminderMessageSegment[] => {
  if (!message) return [];
  const segments: ReminderMessageSegment[] = [];
  let cursor = 0;
  TOKEN_RE.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = TOKEN_RE.exec(message)) !== null) {
    const [fullMatch, markdownLabel, markdownUrl, bareUrl] = match;
    if (match.index > cursor) {
      pushText(segments, message.slice(cursor, match.index));
    }

    if (markdownLabel !== undefined && markdownUrl !== undefined) {
      const href = normalizeReminderLinkHref(markdownUrl);
      const cleanLabel = markdownLabel.trim();
      if (href && cleanLabel) {
        segments.push({ type: 'link', label: cleanLabel, href });
      } else {
        pushText(segments, fullMatch);
      }
    } else if (bareUrl !== undefined) {
      const { url, trailing } = splitTrailingPunctuation(bareUrl);
      const href = normalizeReminderLinkHref(url);
      if (href) {
        segments.push({ type: 'link', label: url, href });
        pushText(segments, trailing);
      } else {
        pushText(segments, fullMatch);
      }
    }

    cursor = match.index + fullMatch.length;
  }

  if (cursor < message.length) {
    pushText(segments, message.slice(cursor));
  }

  return segments;
};

/** Builds a link snippet (`[Texto](https://...)` or raw `https://...`) ready to insert into a message. */
export const formatReminderLinkToken = (rawUrl: string, rawLabel?: string): string | null => {
  const href = normalizeUserEnteredReminderUrl(rawUrl);
  if (!href) return null;
  const cleanLabel = (rawLabel ?? '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/[[\]]/g, '')
    .trim();
  if (cleanLabel && cleanLabel !== href) {
    return `[${cleanLabel}](${href})`;
  }
  return href;
};

/** Inserts a link snippet at the current textarea selection/cursor position without exceeding maxLength. */
export const insertReminderLinkIntoMessage = ({
  message,
  selectionStart,
  selectionEnd,
  token,
  maxLength,
}: {
  message: string;
  selectionStart: number;
  selectionEnd: number;
  token: string;
  maxLength: number;
}): { nextMessage: string; caretPosition: number } | null => {
  const start = Math.max(0, Math.min(selectionStart, message.length));
  const end = Math.max(start, Math.min(selectionEnd, message.length));
  const before = message.slice(0, start);
  const after = message.slice(end);
  const leadingSpace = before.length > 0 && !/\s$/.test(before) ? ' ' : '';
  const trailingSpace = after.length > 0 && !/^\s/.test(after) ? ' ' : '';
  const nextMessage = `${before}${leadingSpace}${token}${trailingSpace}${after}`;
  if (nextMessage.length > maxLength) return null;
  return {
    nextMessage,
    caretPosition: before.length + leadingSpace.length + token.length,
  };
};
