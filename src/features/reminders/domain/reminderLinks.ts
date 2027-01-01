export type ReminderMessageSegment =
  { type: 'text'; text: string } | { type: 'link'; label: string; href: string };

const SCHEME_RE = /^[a-zA-Z][a-zA-Z\d+\-.]*:/;
const TRAILING_PUNCTUATION = new Set(['.', ',', ';', ':', '!', '?', '"', "'"]);

const isUrlStopChar = (char: string): boolean => char === '<' || char === '>' || /\s/.test(char);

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

const findNextBareUrlStart = (message: string, fromIndex: number): number => {
  const httpsIndex = message.indexOf('https://', fromIndex);
  const httpIndex = message.indexOf('http://', fromIndex);
  if (httpsIndex === -1) return httpIndex;
  if (httpIndex === -1) return httpsIndex;
  return Math.min(httpsIndex, httpIndex);
};

/**
 * Linear-time (`O(n)`) scanner that splits a reminder message into safe plain-text and http(s)
 * link segments without backtracking. Supports both `[Label](https://...)` and bare `https://...`.
 */
export const parseReminderMessageSegments = (message: string): ReminderMessageSegment[] => {
  if (!message) return [];
  const segments: ReminderMessageSegment[] = [];
  let cursor = 0;

  while (cursor < message.length) {
    const bracketIndex = message.indexOf('[', cursor);
    const bareUrlIndex = findNextBareUrlStart(message, cursor);

    if (bracketIndex === -1 && bareUrlIndex === -1) {
      pushText(segments, message.slice(cursor));
      break;
    }

    const useBracket = bracketIndex !== -1 && (bareUrlIndex === -1 || bracketIndex < bareUrlIndex);
    if (useBracket) {
      if (bracketIndex > cursor) pushText(segments, message.slice(cursor, bracketIndex));
      const closeBracket = message.indexOf(']', bracketIndex + 1);
      const rawLabel = closeBracket !== -1 ? message.slice(bracketIndex + 1, closeBracket) : '';
      const hasValidLabel =
        closeBracket !== -1 &&
        !rawLabel.includes('\n') &&
        !rawLabel.includes('\r') &&
        !rawLabel.includes('[') &&
        message[closeBracket + 1] === '(';

      if (hasValidLabel) {
        const urlStart = closeBracket + 2;
        const startsHttp =
          message.startsWith('https://', urlStart) || message.startsWith('http://', urlStart);
        if (startsHttp) {
          let depth = 0;
          let pos = urlStart;
          while (pos < message.length) {
            const ch = message[pos] ?? '';
            if (isUrlStopChar(ch)) break;
            if (ch === '(') {
              depth += 1;
            } else if (ch === ')') {
              if (depth === 0) break;
              depth -= 1;
            }
            pos += 1;
          }
          if (message[pos] === ')' && depth === 0) {
            const href = normalizeReminderLinkHref(message.slice(urlStart, pos));
            const cleanLabel = rawLabel.trim();
            if (href && cleanLabel) {
              segments.push({ type: 'link', label: cleanLabel, href });
              cursor = pos + 1;
              continue;
            }
          }
        }
      }
      pushText(segments, '[');
      cursor = bracketIndex + 1;
      continue;
    }

    if (bareUrlIndex > cursor) pushText(segments, message.slice(cursor, bareUrlIndex));
    let pos = bareUrlIndex;
    while (pos < message.length && !isUrlStopChar(message[pos] ?? '')) {
      pos += 1;
    }
    const rawCandidate = message.slice(bareUrlIndex, pos);
    const { url, trailing } = splitTrailingPunctuation(rawCandidate);
    const href = normalizeReminderLinkHref(url);
    if (href) {
      segments.push({ type: 'link', label: url, href });
      pushText(segments, trailing);
    } else {
      pushText(segments, rawCandidate);
    }
    cursor = pos;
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
    const safeHref = href.replace(/\(/g, '%28').replace(/\)/g, '%29');
    return `[${cleanLabel}](${safeHref})`;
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
