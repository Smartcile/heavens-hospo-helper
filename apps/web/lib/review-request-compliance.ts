// Compliance checker for review-request copy (#537). Pure and Prisma-free.
//
// Hard blocks (server returns 422 on template save and request create/send):
//  - rating gating: "5 stars", "5/5", "positive review", "only if you leave a
//    review", selective "if you enjoyed your visit, leave a review" copy;
//  - incentive conditional on a review: a discount/gift/voucher/freebie tied to
//    leaving a review or rating.
//
// A gift voucher offered as a review request thank-you is UNCONDITIONAL and is
// never described as conditional on a review. Neutral copy (like the default
// template constant) passes.

export interface ReviewRequestCopyViolation {
  code: string
  phrase: string
}

export interface ReviewRequestComplianceResult {
  ok: boolean
  violations: ReviewRequestCopyViolation[]
  message: string | null
}

interface ComplianceRule {
  code: string
  pattern: RegExp
}

export const REVIEW_REQUEST_COMPLIANCE_RULES: readonly ComplianceRule[] = [
  {
    // "5 stars", "5-star", "five star", "4 star review"
    code: 'RATING_SCORE',
    pattern: /\b(?:[1-5]|one|two|three|four|five)[\s-]*stars?\b/gi,
  },
  {
    // "5/5", "5 out of 5", "10/10", "10 out of 10"
    code: 'RATING_SCORE',
    pattern: /\b\d{1,3}(?:\.\d+)?\s*(?:\/|out\s+of)\s*(?:5|10|100)\b/gi,
  },
  {
    // "5* review", "5* rating", "5*"
    code: 'RATING_SCORE',
    pattern: /\b[1-5]\s*\*\s*(?:review|rating|stars?)\b/gi,
  },
  {
    // "positive review", "good rating", "glowing feedback"
    code: 'DIRECTED_RATING',
    pattern:
      /\b(?:positive|good|great|glowing|favou?rable|high)[\s-]+(?:review|rating|feedback)\b/gi,
  },
  {
    // "only if you leave a review", "if you post a review", "when you review"
    code: 'CONDITIONAL_REVIEW',
    pattern:
      /\b(?:only\s+if|provided\s+(?:that\s+)?you|conditional\s+(?:up)?on|in\s+exchange\s+for|in\s+return\s+for|when\s+you|if\s+you)\s+(?:leave|post|write|share|give|submit)\b[^.!?\n]{0,60}\b(?:review|rating|stars?|feedback)\b/gi,
  },
  {
    // "leave a review to receive/claim/get ..." / "review and get a discount"
    code: 'INCENTIVE_FOR_REVIEW',
    pattern:
      /\b(?:review|rating)\b[^.!?\n]{0,80}\b(?:to\s+(?:receive|claim|get|win|unlock)|(?:and|for)\s+(?:receive|get|win|claim)|in\s+exchange\s+for|in\s+return\s+for|for\s+a\s+(?:free|discount|voucher|gift|reward))\b/gi,
  },
  {
    // "free voucher ... review", "discount ... rating", "gift card for a review"
    code: 'INCENTIVE_FOR_REVIEW',
    pattern:
      /\b(?:free|discount|voucher|gift\s*card|giftcard|prize|reward|cash|credit|coupon|giveaway|complimentary)\b[^.!?\n]{0,100}\b(?:review|rating)\b/gi,
  },
  {
    // review gating: only asking happy/satisfied customers
    code: 'REVIEW_GATING',
    pattern:
      /\bif\s+you\s+(?:had\s+a\s+(?:good|great|positive)|enjoyed|were\s+(?:happy|satisfied)|loved)\b[^.!?\n]{0,80}\b(?:review|rating|feedback)\b/gi,
  },
  {
    // "leave a review only if ..." conditional solicitation
    code: 'REVIEW_GATING',
    pattern:
      /\b(?:leave|post|write|share|give)\b[^.!?\n]{0,40}\b(?:review|rating|feedback)\b[^.!?\n]{0,40}\bonly\s+if\b/gi,
  },
  {
    code: 'REVIEW_GATING',
    pattern:
      /\b(?:only\s+(?:ask|send|contact|request)[^.!?\n]{0,40}(?:happy|satisfied|positive)\s+(?:customers|guests|people))\b/gi,
  },
  {
    // explicit "review gating" / "buy reviews" style copy
    code: 'REVIEW_GATING',
    pattern: /\b(?:review\s+gating|buy\s+reviews?|fake\s+reviews?)\b/gi,
  },
]

function copyText(input: string | { subject?: string | null; body?: string | null }): string {
  if (typeof input === 'string') return input
  return `${input.subject ?? ''}\n${input.body ?? ''}`
}

/**
 * Check free text (or a subject/body pair) for rating-gating or
 * incentive-conditional wording. Any violation is a hard block (422).
 */
export function checkReviewRequestCopy(
  input: string | { subject?: string | null; body?: string | null },
): ReviewRequestComplianceResult {
  const text = copyText(input)
  if (!text.trim()) return { ok: true, violations: [], message: null }

  const violations: ReviewRequestCopyViolation[] = []
  const seen = new Set<string>()
  for (const rule of REVIEW_REQUEST_COMPLIANCE_RULES) {
    // Each rule is global; reset lastIndex so repeated checks are stable.
    rule.pattern.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = rule.pattern.exec(text)) !== null) {
      const phrase = match[0].replace(/\s+/g, ' ').trim()
      if (!phrase) continue
      const key = `${rule.code}:${phrase.toLowerCase()}`
      if (seen.has(key)) continue
      seen.add(key)
      violations.push({ code: rule.code, phrase })
      if (match.index === rule.pattern.lastIndex) rule.pattern.lastIndex += 1
    }
  }

  if (violations.length === 0) return { ok: true, violations: [], message: null }
  const shown = violations
    .slice(0, 4)
    .map((violation) => `"${violation.phrase.toUpperCase()}"`)
    .join(', ')
  return {
    ok: false,
    violations,
    message: `REVIEW REQUEST COPY BLOCKED (NO REVIEW GATING OR INCENTIVE-CONDITIONAL WORDING): ${shown}. KEEP THE COPY NEUTRAL.`,
  }
}
