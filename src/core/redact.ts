export interface RedactResult {
  text: string;
  redactedCount: number;
}

const REDACTION_RULES: Array<{ re: RegExp; replacer: string | ((...args: string[]) => string) }> = [
  {
    re: /-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY(?: BLOCK)?-----/g,
    replacer: '<REDACTED_PRIVATE_KEY>',
  },
  {
    re: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g,
    replacer: '<REDACTED>',
  },
  {
    re: /(?:(?<=[^A-Za-z0-9-])|^)sk-(?:proj-|ant-)[A-Za-z0-9_-]{20,}\b/g,
    replacer: '<REDACTED>',
  },
  {
    re: /\bsk-[A-Za-z0-9_-]{20,}\b/g,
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
    re: /\bptl[ca]_[A-Za-z0-9]{10,}\b/g,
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
    re: /\b\d{8,11}:AA[A-Za-z0-9_-]{30,}\b/g,
    replacer: '<REDACTED>',
  },
  {
    re: /\b(?:hf|npm)_[A-Za-z0-9]{25,}\b/g,
    replacer: '<REDACTED>',
  },
  {
    re: /\bglpat-[A-Za-z0-9_-]{18,}\b/g,
    replacer: '<REDACTED>',
  },
  {
    re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
    replacer: '<REDACTED_JWT>',
  },
  {
    re: /\bbearer\s+[A-Za-z0-9._~+/-]{20,}=*/gi,
    replacer: 'Bearer <REDACTED>',
  },
  {
    re: /\bbasic\s+[A-Za-z0-9+/]{12,}={0,2}\b/gi,
    replacer: 'Basic <REDACTED>',
  },
  {
    re: /([a-z][a-z0-9+.-]*:\/\/[^:\s/]*:)[^@\s]+(@)/gi,
    replacer: '$1<REDACTED>$2',
  },
  {
    re: /((?:[A-Za-z0-9_-]*[_-])?(?:password|passwd|pwd|secret|api[-_]?key|apikey|access[-_]?token|auth[-_]?token|bot[-_]?token|private[-_]?key|token)["']?\s*[:=]\s*)(?:"([^"\r\n]{4,})"|'([^'\r\n]{4,})'|([^\s"'`,;]{4,}))/gi,
    replacer: (_m: string, p1: string, dq?: string, sq?: string, bare?: string) => {
      const val = dq ?? sq ?? bare ?? '';
      const isPwd = /(?:password|passwd|pwd)["']?\s*[:=]\s*$/i.test(p1);
      if (!isPwd && val.length < 6) return _m;
      if (
        val.startsWith('<REDACTED') ||
        /^(?:true|false|null|undefined)$/i.test(val) ||
        /^(?:\$\{|process\.env\.)/.test(val)
      ) {
        return _m;
      }
      if (dq !== undefined) return `${p1}"<REDACTED>"`;
      if (sq !== undefined) return `${p1}'<REDACTED>'`;
      return `${p1}<REDACTED>`;
    },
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
