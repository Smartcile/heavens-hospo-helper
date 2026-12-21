import { describe, expect, it } from 'vitest'
import {
  MAX_EMAIL_BODY_CHARS,
  decodeEncodedWords,
  htmlToText,
  parseEmailMessage,
  parseEmailPaste,
} from '@/lib/feedback-email'

describe('feedback email parser', () => {
  it('rejects empty input', () => {
    expect(parseEmailMessage('')).toEqual({ message: null, error: 'PASTE AN EMAIL OR LOAD A .EML FILE FIRST' })
    expect(parseEmailPaste('   \n  ').error).toBe('PASTE AN EMAIL OR LOAD A .EML FILE FIRST')
  })

  it('accepts a plain pasted review without headers', () => {
    const result = parseEmailMessage('  Lovely meal,\r\n\r\nthank you!  ')
    expect(result.error).toBeNull()
    const message = result.message!
    expect(message.body).toBe('Lovely meal,\n\nthank you!')
    expect(message.fromName).toBeNull()
    expect(message.fromEmail).toBeNull()
    expect(message.issues).toContain('NO EMAIL HEADERS FOUND - USING THE TEXT AS THE REVIEW BODY')
  })

  it('parses headers, folded values and RFC 2047 encoded words', () => {
    const raw = [
      'From: "Doe, Jane" <Jane@Example.com>',
      'Subject: =?UTF-8?Q?Great_meal_=E2=80=93_thanks?=',
      'Date: Mon, 21 Dec 2026 10:00:00 +1300',
      'Message-ID: <abc@example.com>',
      'Content-Type: text/plain; charset=utf-8',
      '',
      '  The food was excellent.  ',
    ].join('\r\n')
    const result = parseEmailMessage(raw)
    expect(result.error).toBeNull()
    const message = result.message!
    expect(message.fromName).toBe('Doe, Jane')
    expect(message.fromEmail).toBe('jane@example.com')
    expect(message.subject).toBe('Great meal – thanks')
    expect(message.dateHeader).toBe('Mon, 21 Dec 2026 10:00:00 +1300')
    expect(message.messageId).toBe('<abc@example.com>')
    expect(message.body).toBe('The food was excellent.')
    expect(message.issues).toEqual([])
  })

  it('joins folded header continuation lines', () => {
    const raw = [
      'From: Jane <jane@example.com>',
      'Subject: A very long',
      ' subject line',
      '',
      'Body text',
    ].join('\n')
    expect(parseEmailMessage(raw).message?.subject).toBe('A very long subject line')
  })

  it('prefers the plain-text part of multipart/alternative over HTML', () => {
    const raw = [
      'From: Jane <jane@example.com>',
      'Subject: Feedback',
      'Content-Type: multipart/alternative; boundary="b123"',
      '',
      '--b123',
      'Content-Type: text/plain; charset=utf-8',
      '',
      'Plain text review.',
      '--b123',
      'Content-Type: text/html; charset=utf-8',
      '',
      '<p>HTML <strong>review</strong></p>',
      '--b123--',
      '',
    ].join('\r\n')
    const message = parseEmailMessage(raw).message!
    expect(message.body).toBe('Plain text review.')
    expect(message.issues).toEqual([])
  })

  it('strips HTML-only multipart bodies and flags the conversion', () => {
    const raw = [
      'From: Jane <jane@example.com>',
      'Content-Type: multipart/mixed; boundary="mix"',
      '',
      '--mix',
      'Content-Type: multipart/alternative; boundary="alt"',
      '',
      '--alt',
      'Content-Type: text/html; charset=utf-8',
      '',
      '<style>.x{color:red}</style><div>Lovely <b>meal</b>&amp; view<br>Thanks</div>',
      '--alt--',
      '--mix',
      'Content-Type: application/pdf',
      'Content-Disposition: attachment; filename="receipt.pdf"',
      '',
      'JVBERi0xLjQ=',
      '--mix--',
    ].join('\r\n')
    const message = parseEmailMessage(raw).message!
    expect(message.body).toBe('Lovely meal & view\nThanks')
    expect(message.issues).toContain('HTML-ONLY EMAIL - TAGS STRIPPED TO PLAIN TEXT')
  })

  it('decodes a quoted-printable body', () => {
    const raw = [
      'From: jane@example.com',
      'Content-Type: text/plain; charset=utf-8',
      'Content-Transfer-Encoding: quoted-printable',
      '',
      'Caf=C3=A9 was great and the bill was fair=',
      '!',
    ].join('\r\n')
    expect(parseEmailMessage(raw).message?.body).toBe('Café was great and the bill was fair!')
  })

  it('decodes a base64 body', () => {
    const body = Buffer.from('Lovely dinner, thank you.', 'utf8').toString('base64')
    const raw = [
      'From: jane@example.com',
      'Content-Type: text/plain; charset=utf-8',
      'Content-Transfer-Encoding: base64',
      '',
      body,
    ].join('\r\n')
    expect(parseEmailMessage(raw).message?.body).toBe('Lovely dinner, thank you.')
  })

  it('strips a top-level HTML email and flags it', () => {
    const raw = [
      'From: jane@example.com',
      'Content-Type: text/html; charset=utf-8',
      '',
      '<html><head><title>Hi</title></head><body><p>Great&nbsp;night</p><p>Thanks</p></body></html>',
    ].join('\r\n')
    const message = parseEmailMessage(raw).message!
    expect(message.body).toBe('Great night\nThanks')
    expect(message.issues).toContain('HTML EMAIL - TAGS STRIPPED TO PLAIN TEXT')
  })

  it('returns an error when the email has no readable body', () => {
    const raw = [
      'From: jane@example.com',
      'Content-Type: application/pdf',
      'Content-Disposition: attachment; filename="review.pdf"',
      '',
      'JVBERi0xLjQ=',
    ].join('\r\n')
    expect(parseEmailMessage(raw)).toEqual({ message: null, error: 'THE EMAIL BODY IS EMPTY' })
  })

  it('truncates oversized bodies with a note', () => {
    const long = 'a'.repeat(MAX_EMAIL_BODY_CHARS + 50)
    const message = parseEmailMessage(long).message!
    expect(message.body).toHaveLength(MAX_EMAIL_BODY_CHARS)
    expect(message.issues.some((issue) => issue.includes('BODY TRUNCATED'))).toBe(true)
  })

  it('handles encoded words and HTML entities helpers directly', () => {
    expect(decodeEncodedWords('=?UTF-8?B?Sm9zw6k=?=')).toBe('José')
    expect(decodeEncodedWords('=?ISO-8859-1?Q?Caf=E9?=')).toBe('Café')
    expect(htmlToText('<ul><li>One</li><li>Two &amp; three</li></ul>')).toBe('- One\n- Two & three')
  })
})
