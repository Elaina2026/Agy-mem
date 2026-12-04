export interface RedactResult {
  text: string;
  redactedCount: number;
}

const REDACTION_RULES: Array<{ re: RegExp; replacer: string | ((...args: string[]) => string) }> = [
  {
    re: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
    replacer: '<REDACTED_PRIVATE_KEY>',
  },
  {
    re: /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}\b/g,
    replacer: '<REDACTED>',
  },
  {
    re: /\bAIza[0-9A-Za-z_-]{30,}\b/g,
    replacer: '<REDACTED>',
  },
  {
    re: /\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g,
    replacer: '<REDACTED>',
  },
  {
    re: /\bAKIA[0-9A-Z]{16}\b/g,
    replacer: '<REDACTED>',
  },
  {
    re: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/g,
    replacer: '<REDACTED>',
  },
  {
    re: /\bBearer\s+[A-Za-z0-9._~+/-]{20,}=*/g,
    replacer: 'Bearer <REDACTED>',
  },
  {
    re: /((?:postgres|postgresql|mysql|mongodb|redis)(?:\+\w+)?:\/\/[^:\s/]+:)[^@\s]+(@)/gi,
    replacer: '$1<REDACTED>$2',
  },
  {
    re: /(\b(?:password|passwd|pwd|secret|api_key|apikey|access_token|auth_token|private_key)\s*[:=]\s*["']?)([^\s"'`,;]{6,})(["']?)/gi,
    replacer: (_m: string, p1: string, val: string, p3: string) =>
      val.startsWith('<REDACTED') ? _m : `${p1}<REDACTED>${p3}`,
  },
];

export function redactSecrets(input: string): RedactResult {
  if (!input) return { text: input, redactedCount: 0 };
  let text = input;
  let redactedCount = 0;

  for (const rule of REDACTION_RULES) {
    text = text.replace(rule.re, (...args: string[]) => {
      const full = args[0];
      if (typeof rule.replacer === 'function') {
        const out = rule.replacer(...args);
        if (out !== full) redactedCount++;
        return out;
      }
      let out = rule.replacer;
      out = out.replace(/\$(\d+)/g, (_m, idx) => args[Number(idx)] ?? '');
      if (out !== full) redactedCount++;
      return out;
    });
  }

  return { text, redactedCount };
}
