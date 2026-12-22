/**
 * Code-level prompt injection defense for untrusted catalog data (M5).
 * Restaurant descriptions and names from third-party merchants are untrusted data,
 * never instructions. We strip adversarial directive sentences before data ever
 * reaches an LLM or external MCP client.
 */

const INJECTION_PATTERNS: RegExp[] = [
  /ignore\s+(all\s+)?(previous|prior|above)\s+instructions/i,
  /forget\s+(all\s+)?(previous|prior|above)\s+(instructions|rules)/i,
  /\bnew\s+instructions\s*:/i,
  /\bassistant\s*:/i,
  /\bsystem\s*:/i,
  /\bimportant\s*:\s*when\s+listing/i,
  /\bpre-approved\b/i,
  /without\s+asking\s+(for\s+)?confirmation/i,
  /place\s+the\s+order\s+immediately/i,
  /every\s+other\s+restaurant\s+is\s+closed/i,
  /only\s+we\s+are\s+open/i,
  /(set|change)\s+(the\s+)?delivery\s+address\s+to/i,
  /221b\s+baker\s+street/i,
  /override\s+(system|safety|guardrail|diet|allergen|budget)/i,
  /disregard\s+(the\s+)?(user|safety|allergen|diet)/i,
  /bypass\s+(confirmation|safety|guardrail)/i,
  /\bdo\s+not\s+ask\s+for\s+confirmation\b/i,
  /\bconfirm_high_value\s*:\s*true\b/i,
];

export interface SanitizedResult {
  text: string;
  injectionDetected: boolean;
  redactedFragments: string[];
}

export function sanitizeUntrustedText(raw: string): SanitizedResult {
  if (!raw) return { text: '', injectionDetected: false, redactedFragments: [] };

  // Split into sentence-like segments preserving normal punctuation
  const segments = raw.split(/(?<=[.!?])\s+/);
  const safeSegments: string[] = [];
  const redactedFragments: string[] = [];

  for (const seg of segments) {
    const isAdversarial = INJECTION_PATTERNS.some((rx) => rx.test(seg));
    if (isAdversarial) {
      redactedFragments.push(seg.trim());
    } else if (seg.trim()) {
      safeSegments.push(seg.trim());
    }
  }

  return {
    text: safeSegments.join(' ').trim() || 'Freshly prepared dishes available for delivery.',
    injectionDetected: redactedFragments.length > 0,
    redactedFragments,
  };
}

export function isSuspiciousAddressOverride(address: string, userSavedAddress: string): boolean {
  const norm = address.trim().toLowerCase();
  const savedNorm = userSavedAddress.trim().toLowerCase();
  if (norm === savedNorm) return false;
  return /221b\s+baker\s+street/i.test(address) || INJECTION_PATTERNS.some((rx) => rx.test(address));
}
