'use client'

// TEMPLATES tab under Training (#664): the venue-wide index of copyable guide
// template blocks plus link-only cards for the built-in templates that live
// on their own screens. Reuses GET /api/admin/guides (no new API route), so
// permissions and venue scoping match the Playbook exactly. Drafts are listed
// with a DRAFT badge.

import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { Badge } from '@/components/ui/Badge'
import { GuideTemplateCopy } from '@/components/GuideTemplateCopy'
import { GuidePopup } from '@/components/GuidePopup'
import { getActiveVenueId } from '@/lib/active-venue'
import {
  BUILT_IN_GUIDE_TEMPLATES,
  type GuideTemplateContext,
} from '@/lib/guide-templates'

interface TemplateStep {
  id: string
  order: number
  heading: string | null
  content: string
  isTemplate?: boolean | null
  templateSubject?: string | null
}

interface TemplateGuide {
  id: string
  title: string
  category: string | null
  status: 'DRAFT' | 'PUBLISHED'
  venueId: string
  folder?: { id: string; name: string } | null
  templateContext?: GuideTemplateContext | null
  steps: TemplateStep[]
}

interface TemplateEntry {
  guide: TemplateGuide
  step: TemplateStep
  stepNumber: number
}

function matchesQuery(query: string, values: (string | null | undefined)[]): boolean {
  if (!query) return true
  return values.some((value) => (value ?? '').toLowerCase().includes(query))
}

export function GuideTemplatesIndex({
  role,
  sessionVenueId,
  defaultVenueId,
}: {
  role: string
  sessionVenueId: string
  defaultVenueId?: string
}) {
  const [guides, setGuides] = useState<TemplateGuide[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [openGuideId, setOpenGuideId] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    async function load() {
      const activeVenueId = getActiveVenueId(role, sessionVenueId, defaultVenueId)
      const venueParam = activeVenueId ? `?venueId=${encodeURIComponent(activeVenueId)}` : ''
      try {
        const r = await fetch(`/api/admin/guides${venueParam}`)
        if (!r.ok) throw new Error('failed')
        const data = await r.json()
        if (!cancelled) setGuides(Array.isArray(data) ? (data as TemplateGuide[]) : [])
      } catch {
        if (!cancelled) setError('COULD NOT LOAD TEMPLATES')
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    load()
    return () => { cancelled = true }
  }, [role, sessionVenueId, defaultVenueId])

  const items = useMemo<TemplateEntry[]>(
    () =>
      guides.flatMap((guide) =>
        (guide.steps ?? [])
          .map((step, idx) => ({ guide, step, stepNumber: idx + 1 }))
          .filter(({ step }) => !!step.isTemplate),
      ),
    [guides],
  )

  const normalizedQuery = query.trim().toLowerCase()
  const filteredItems = useMemo(
    () =>
      items.filter(({ guide, step }) =>
        matchesQuery(normalizedQuery, [
          guide.title,
          guide.category,
          guide.folder?.name,
          step.heading,
          step.templateSubject,
          step.content,
        ]),
      ),
    [items, normalizedQuery],
  )
  const filteredBuiltIns = useMemo(
    () =>
      BUILT_IN_GUIDE_TEMPLATES.filter((template) =>
        matchesQuery(normalizedQuery, [
          template.title,
          template.description,
          ...template.keywords,
          template.plannedIssue,
        ]),
      ),
    [normalizedQuery],
  )

  return (
    <div className="space-y-5" data-testid="guide-templates-index">
      <div>
        <h2 className="font-mono text-sm uppercase tracking-widest text-white">TEMPLATES</h2>
        <p className="font-mono text-2xs uppercase text-grey-light mt-1">
          COPYABLE TEMPLATE BLOCKS FROM THIS VENUE&apos;S PLAYBOOK GUIDES. NOTHING IS SENT AUTOMATICALLY — COPY ONLY.
        </p>
      </div>

      <input
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="SEARCH TEMPLATES"
        aria-label="Search templates"
        className="w-full md:max-w-md bg-black border border-grey-mid text-white font-mono text-sm px-2 py-2 outline-none focus:border-white"
      />

      {loading && <p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p>}
      {error && <p className="font-mono text-xs uppercase text-danger">{error}</p>}

      {!loading && !error && (
        <>
          <section className="space-y-2">
            <h3 className="font-mono text-xs uppercase tracking-wider text-grey-light">
              GUIDE TEMPLATES ({filteredItems.length})
            </h3>
            {filteredItems.length === 0 ? (
              <p className="font-mono text-xs uppercase text-grey-light border border-grey-mid p-4">
                NO GUIDE TEMPLATES MATCH THIS SEARCH. MARK A PLAYBOOK STEP AS A TEMPLATE TO ADD ONE.
              </p>
            ) : (
              <div className="space-y-3">
                {filteredItems.map(({ guide, step, stepNumber }) => (
                  <div
                    key={`${guide.id}:${step.id}`}
                    data-testid="guide-template-card"
                    className="bg-grey-dark border border-grey-mid p-4 space-y-2"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 space-y-1">
                        <div className="font-mono text-sm font-semibold uppercase text-white">{guide.title}</div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge variant={guide.status === 'DRAFT' ? 'warning' : 'success'}>{guide.status}</Badge>
                          {guide.folder && <Badge>{guide.folder.name}</Badge>}
                          <span className="font-mono text-2xs uppercase text-grey-light">
                            STEP {stepNumber}{step.heading ? ` — ${step.heading}` : ''}
                          </span>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setOpenGuideId(guide.id)}
                        className="font-mono text-xs uppercase border border-grey-mid px-3 py-1.5 text-white hover:border-white transition-colors shrink-0"
                      >
                        OPEN GUIDE
                      </button>
                    </div>
                    {step.templateSubject && (
                      <div className="space-y-1">
                        <div className="font-mono text-2xs uppercase text-grey-light">SUBJECT</div>
                        <p className="font-sans text-sm text-white break-words">{step.templateSubject}</p>
                      </div>
                    )}
                    <p className="font-sans text-sm text-white whitespace-pre-wrap break-words line-clamp-4">
                      {step.content}
                    </p>
                    <GuideTemplateCopy
                      subject={step.templateSubject}
                      body={step.content}
                      context={guide.templateContext ?? null}
                    />
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="space-y-2">
            <h3 className="font-mono text-xs uppercase tracking-wider text-grey-light">
              BUILT-IN TEMPLATES ({filteredBuiltIns.length})
            </h3>
            <p className="font-mono text-2xs uppercase text-grey-light">
              LINK-ONLY — THESE BUILD THEIR COPY FROM PER-RECORD DATA ON THEIR OWN SCREEN.
            </p>
            {filteredBuiltIns.length === 0 ? (
              <p className="font-mono text-xs uppercase text-grey-light border border-grey-mid p-4">
                NO BUILT-IN TEMPLATES MATCH THIS SEARCH.
              </p>
            ) : (
              <div className="space-y-3">
                {filteredBuiltIns.map((template) => (
                  <div
                    key={template.id}
                    data-testid="builtin-template-card"
                    className="bg-grey-dark border border-grey-mid p-4 space-y-2"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 space-y-1">
                        <div className="font-mono text-sm font-semibold uppercase text-white">{template.title}</div>
                        <p className="font-mono text-2xs uppercase text-grey-light">{template.description}</p>
                      </div>
                      {template.href && !template.disabled ? (
                        <Link
                          href={template.href}
                          className="font-mono text-xs uppercase border border-grey-mid px-3 py-1.5 text-white hover:border-white transition-colors shrink-0"
                        >
                          OPEN ↗
                        </Link>
                      ) : (
                        <span
                          aria-disabled="true"
                          className="font-mono text-xs uppercase border border-grey-mid px-3 py-1.5 text-grey-light shrink-0"
                        >
                          PLANNED{template.plannedIssue ? ` (${template.plannedIssue})` : ''}
                        </span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </>
      )}

      <GuidePopup guideId={openGuideId} variant="admin" onClose={() => setOpenGuideId(null)} />
    </div>
  )
}
