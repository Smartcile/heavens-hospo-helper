import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  MPI_REGISTER_CHANGED_MARKUP_HTML,
  MPI_REGISTER_EMPTY_RESULTS_HTML,
  MPI_REGISTER_FCP_FORM_HTML,
  MPI_REGISTER_FCP_GET_WITH_NAV_HTML,
  MPI_REGISTER_FCP_LINKED_RESULTS_HTML,
  MPI_REGISTER_FCP_RESULTS_HTML,
  MPI_REGISTER_IMPORTER_FORM_HTML,
  MPI_REGISTER_IMPORTER_RESULTS_HTML,
  MPI_REGISTER_REGISTRATION_DETAIL_HTML,
  MPI_REGISTER_REGISTRATION_DETAIL_INVALID_EXPIRY_HTML,
  MPI_REGISTER_REGISTRATION_DETAIL_MISSING_EXPIRY_HTML,
  MPI_REGISTER_SITE_DETAIL_HTML,
  MPI_REGISTER_SITE_DETAIL_MISSING_LINK_HTML,
  MPI_REGISTER_SITE_DETAIL_OFF_ORIGIN_FORM_HTML,
} from './__fixtures__/mpi-pages'
import { MPI_REGISTER_LINKS, MPI_REGISTER_LAYOUT_ERROR } from './mpi-register'
import { MPI_DETAIL_TIMEOUT_MS, lookupMpiRegister, resetMpiRegisterCache } from './mpi-register.server'

function htmlResponse(body: string, status = 200): Response {
  return new Response(body, { status, headers: { 'content-type': 'text/html' } })
}

function isImporterUrl(url: string): boolean {
  return url.includes('FoodImporterSearch')
}

function isFcpPost(url: string): boolean {
  return url.includes('PublicRegisterSearch')
}

function mockRegisterFetch(resultFor: (register: 'FOOD_IMPORTER' | 'FOOD_CONTROL_PLAN') => string | Response) {
  return vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    if (method === 'GET') {
      return htmlResponse(isImporterUrl(url) ? MPI_REGISTER_IMPORTER_FORM_HTML : MPI_REGISTER_FCP_FORM_HTML)
    }
    const register = isFcpPost(url) ? 'FOOD_CONTROL_PLAN' : 'FOOD_IMPORTER'
    const result = resultFor(register)
    return typeof result === 'string' ? htmlResponse(result) : result
  })
}

describe('MPI register server lookup', () => {
  const fetchMock = vi.fn()

  beforeEach(() => {
    resetMpiRegisterCache()
    fetchMock.mockReset()
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('posts keyword + AJAXREQUEST + out-of-form ViewState to both captured forms and caches healthy results', async () => {
    fetchMock.mockImplementation(
      mockRegisterFetch((register) =>
        register === 'FOOD_CONTROL_PLAN' ? MPI_REGISTER_FCP_RESULTS_HTML : MPI_REGISTER_IMPORTER_RESULTS_HTML,
      ),
    )

    const first = await lookupMpiRegister('Tasti')
    expect(first.query).toBe('Tasti')
    expect(first.registers.map((r) => r.register)).toEqual(['FOOD_IMPORTER', 'FOOD_CONTROL_PLAN'])
    for (const group of first.registers) {
      expect(group.status).toBe('OK')
      expect(group.results).toHaveLength(3)
      expect(group.error).toBeUndefined()
      expect(group.cached).toBe(false)
      expect(typeof group.fetchedAt).toBe('string')
      expect(group.fetchedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    }
    expect(first.registers[0].results[0]).toMatchObject({ registrationNumber: 'FIMP000345' })
    expect(first.registers[1].results[0]).toMatchObject({ registrationNumber: 'AKC001793/1' })

    const posts = fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === 'POST')
    expect(posts).toHaveLength(2)
    const importerPost = posts.find(([url]) => isImporterUrl(String(url)))!
    const fcpPost = posts.find(([url]) => isFcpPost(String(url)))!
    const importerBody = String((importerPost[1] as RequestInit).body)
    expect(importerBody).toContain('j_id0%3Aj_id2%3AsearchParams%3Asearchcriteria%3Aj_id10%3Akeyword=Tasti')
    expect(importerBody).toContain('AJAXREQUEST=_viewRoot')
    expect(importerBody).toContain('com.salesforce.visualforce.ViewState=IMP-VIEWSTATE')
    expect(importerBody).toContain('j_id0%3Aj_id2%3AsearchParams%3Aj_id5%3Aj_id6=Search')
    const fcpBody = String((fcpPost[1] as RequestInit).body)
    expect(fcpBody).toContain('j_id0%3Aj_id2%3AsearchParams%3Aj_id7%3Aj_id10%3Akeyword=Tasti')
    expect(fcpBody).toContain('AJAXREQUEST=_viewRoot')
    expect(fcpBody).toContain('com.salesforce.visualforce.ViewState=FCP-VIEWSTATE')
    expect(fcpBody).toContain('j_id0%3Aj_id2%3AsearchParams%3Aj_id4%3Aj_id5=Search')

    expect(first.diagnostics).toHaveLength(2)
    expect(first.diagnostics[0]).toMatchObject({
      register: 'FOOD_IMPORTER',
      lastStatus: 'OK',
      resultCount: 3,
      lastError: null,
      lastErrorAt: null,
    })
    expect(typeof first.diagnostics[0].lastSuccessAt).toBe('string')
    expect(first.diagnostics[1]).toMatchObject({
      register: 'FOOD_CONTROL_PLAN',
      lastStatus: 'OK',
      resultCount: 3,
      lastError: null,
    })

    const callCount = fetchMock.mock.calls.length
    const second = await lookupMpiRegister('Tasti')
    expect(fetchMock.mock.calls.length).toBe(callCount)
    for (const group of second.registers) {
      expect(group.cached).toBe(true)
      expect(group.status).toBe('OK')
      expect(group.fetchedAt).toBe(first.registers.find((r) => r.register === group.register)?.fetchedAt)
    }
  })

  it('returns EMPTY with no error for a genuine empty-results page and caches it', async () => {
    fetchMock.mockImplementation(mockRegisterFetch(() => MPI_REGISTER_EMPTY_RESULTS_HTML))

    const first = await lookupMpiRegister('zzqqxxyy')
    for (const group of first.registers) {
      expect(group).toMatchObject({ status: 'EMPTY', results: [], cached: false })
      expect(group.error).toBeUndefined()
    }
    expect(first.diagnostics[0]).toMatchObject({
      register: 'FOOD_IMPORTER',
      lastStatus: 'EMPTY',
      resultCount: 0,
      lastError: null,
    })
    expect(typeof first.diagnostics[0].lastSuccessAt).toBe('string')

    const calls = fetchMock.mock.calls.length
    const second = await lookupMpiRegister('zzqqxxyy')
    expect(fetchMock.mock.calls.length).toBe(calls)
    expect(second.registers.every((group) => group.cached && group.status === 'EMPTY')).toBe(true)
  })

  it('flags a changed-markup 200 as UNEXPECTED, records failure diagnostics and does not cache it', async () => {
    fetchMock.mockImplementation(mockRegisterFetch(() => MPI_REGISTER_CHANGED_MARKUP_HTML))

    const first = await lookupMpiRegister('Tasti')
    for (const group of first.registers) {
      expect(group).toMatchObject({
        status: 'UNEXPECTED',
        results: [],
        error: MPI_REGISTER_LAYOUT_ERROR,
        cached: false,
      })
    }
    expect(first.diagnostics[0]).toMatchObject({
      register: 'FOOD_IMPORTER',
      lastStatus: 'UNEXPECTED',
      lastError: MPI_REGISTER_LAYOUT_ERROR,
      lastSuccessAt: null,
    })
    expect(typeof first.diagnostics[0].lastErrorAt).toBe('string')

    const calls = fetchMock.mock.calls.length
    const second = await lookupMpiRegister('Tasti')
    expect(fetchMock.mock.calls.length).toBe(calls * 2)
    expect(second.registers.every((group) => group.status === 'UNEXPECTED' && !group.cached)).toBe(true)
  })

  it('keeps per-register HTTP failures isolated with UNEXPECTED status + diagnostics', async () => {
    fetchMock.mockImplementation(async () => new Response('error', { status: 500 }))

    const result = await lookupMpiRegister('Tasti')
    for (const group of result.registers) {
      expect(group).toMatchObject({
        results: [],
        error: 'THE REGISTER RETURNED HTTP 500',
        status: 'UNEXPECTED',
        cached: false,
      })
    }
    expect(result.diagnostics[0]).toMatchObject({
      register: 'FOOD_IMPORTER',
      lastStatus: 'UNEXPECTED',
      lastError: 'THE REGISTER RETURNED HTTP 500',
      lastSuccessAt: null,
    })
  })
})

describe('MPI register server same-origin guard', () => {
  const FORM_HTML = `<html><body>
<form id="f" action="https://evil.example/steal" method="post">
  <input type="hidden" name="com.salesforce.visualforce.ViewState" value="VS" />
  <input type="text" name="search:keyword" value="" />
  <input type="submit" name="search:go" value="Search" />
</form></body></html>`

  const RESULT_HTML = `<html><body><table id="searchResultsTable">
<tr class="dataRow"><td class="dataCell"><a>FIMP000345</a></td><td class="dataCell">Registered</td><td class="dataCell">02/08/2027</td><td class="dataCell">Tasti Products Limited</td><td class="dataCell">Tasti</td><td class="dataCell">9421000000000</td><td class="dataCell">1 Road</td><td class="dataCell">Auckland</td><td class="dataCell">-</td></tr>
</table></body></html>`

  const fetchMock = vi.fn()

  beforeEach(() => {
    resetMpiRegisterCache()
    fetchMock.mockReset()
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if ((init?.method ?? 'GET') === 'GET') {
        return new Response(FORM_HTML, { status: 200, headers: { 'content-type': 'text/html' } })
      }
      return new Response(RESULT_HTML, { status: 200, headers: { 'content-type': 'text/html' } })
    })
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('ignores an off-origin form action and POSTs back to the register URL', async () => {
    await lookupMpiRegister('Tasti')

    const posts = fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === 'POST')
    expect(posts.length).toBeGreaterThan(0)
    const allowed = new Set<string>([MPI_REGISTER_LINKS.importerRegister, MPI_REGISTER_LINKS.fcpRegister])
    for (const [url, init] of posts) {
      expect(allowed.has(String(url))).toBe(true)
      expect(String(url)).not.toContain('evil.example')
      expect((init as RequestInit).headers).toMatchObject({
        Origin: 'https://mpi.my.salesforce-sites.com',
      })
    }
  })
})

function isDetailSitePost(url: string, body: string): boolean {
  return url.includes('PublicRegisterSearch') && !body.includes('AJAXREQUEST=')
}

function isRegistrationDetailPost(url: string): boolean {
  return url.includes('PublicRegisterSiteDetails')
}

function isFcpSearchPost(url: string, body: string): boolean {
  return url.includes('PublicRegisterSearch') && body.includes('AJAXREQUEST=')
}

function detailRequests(fetchMock: ReturnType<typeof vi.fn>) {
  return fetchMock.mock.calls.filter(([url, init]) => {
    const method = (init as RequestInit | undefined)?.method ?? 'GET'
    if (method !== 'POST') return false
    const body = String((init as RequestInit | undefined)?.body ?? '')
    return isDetailSitePost(String(url), body) || isRegistrationDetailPost(String(url))
  })
}

function makeLinkedFetch(
  detailHandler?: (url: string, body: string, init: RequestInit) => Response | Promise<Response>,
) {
  return vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    if (method === 'GET') {
      return htmlResponse(isImporterUrl(url) ? MPI_REGISTER_IMPORTER_FORM_HTML : MPI_REGISTER_FCP_GET_WITH_NAV_HTML)
    }
    const body = String(init?.body ?? '')
    if (isImporterUrl(url)) return htmlResponse(MPI_REGISTER_IMPORTER_RESULTS_HTML)
    if (isDetailSitePost(url, body) || isRegistrationDetailPost(url)) {
      if (detailHandler) return detailHandler(url, body, init ?? {})
    }
    if (isRegistrationDetailPost(url)) return htmlResponse(MPI_REGISTER_REGISTRATION_DETAIL_HTML)
    if (isDetailSitePost(url, body)) return htmlResponse(MPI_REGISTER_SITE_DETAIL_HTML)
    if (isFcpSearchPost(url, body)) return htmlResponse(MPI_REGISTER_FCP_LINKED_RESULTS_HTML)
    return new Response('not found', { status: 404 })
  })
}

function linkedFcpResultsHtml(count: number): string {
  const rows = Array.from({ length: count }, (_, index) => {
    const parent = `MPI${String(index + 1).padStart(6, '0')}`
    const component = `j_id0:j_id30:searchResults:j_id31:${index}:j_id41`
    const siteId = `a1O6F00000CRngH${String(index).padStart(3, '0')}`
    const onclick = `jsfcljs(document.getElementById('j_id0:j_id30'),'${component},${component},paramSiteId,${siteId}','')`
    return `<tr class="dataRow"><td class="dataCell"><a onclick="${onclick}">${parent}/1</a></td><td class="dataCell">Template FCP</td><td class="dataCell">MPI Issued Template (s.39)</td><td class="dataCell">Registered</td><td class="dataCell">Test Legal ${index}</td><td class="dataCell">Test Trading ${index}</td><td class="dataCell">1 Road</td><td class="dataCell">Auckland</td></tr>`
  }).join('')
  return `<table id="searchResultsTable"><tbody>${rows}</tbody></table>`
}

describe('MPI register FCP expiry detail chain (#660)', () => {
  const fetchMock = vi.fn()

  beforeEach(() => {
    resetMpiRegisterCache()
    fetchMock.mockReset()
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('resolves FCP expiry from the parent registration detail with one chain per parent', async () => {
    fetchMock.mockImplementation(makeLinkedFetch())

    const result = await lookupMpiRegister('Bidfood')
    const [importer, fcp] = result.registers
    expect(importer.status).toBe('OK')
    expect(importer.results[0]).toMatchObject({
      registrationNumber: 'FIMP000345',
      expiryDate: '02/08/2027',
      expiresOn: '2027-08-02',
    })
    expect(fcp.status).toBe('OK')
    expect(fcp.error).toBeUndefined()
    expect(fcp.cached).toBe(false)
    expect(fcp.results).toHaveLength(3)
    expect(fcp.results.map((row) => row.registrationNumber)).toEqual(['MPI000631/1', 'MPI000631/2', 'MPI000631/3'])
    for (const row of fcp.results) {
      expect(row).toMatchObject({
        register: 'FOOD_CONTROL_PLAN',
        expiryDate: '7/08/2027',
        expiresOn: '2027-08-07',
      })
    }
    expect(result.diagnostics.find((d) => d.register === 'FOOD_CONTROL_PLAN')).toMatchObject({
      register: 'FOOD_CONTROL_PLAN',
      lastStatus: 'OK',
      resultCount: 3,
      lastError: null,
      lastErrorAt: null,
    })
    expect(JSON.stringify(result)).not.toContain('a1O6F00000CRngHUAT')

    const details = detailRequests(fetchMock)
    expect(details).toHaveLength(2)
    const sitePost = details.find(([url, init]) =>
      isDetailSitePost(String(url), String((init as RequestInit).body)),
    )!
    const regPost = details.find(([url]) => isRegistrationDetailPost(String(url)))!
    expect(String(sitePost[0])).toBe('https://mpi.my.salesforce-sites.com/publicregister/PublicRegisterSearch')
    expect(String(regPost[0])).toBe('https://mpi.my.salesforce-sites.com/publicregister/PublicRegisterSiteDetails')

    const siteBody = String((sitePost[1] as RequestInit).body)
    expect(siteBody).toContain('j_id0%3Aj_id30=j_id0%3Aj_id30')
    expect(siteBody).toContain('com.salesforce.visualforce.ViewState=FCP-SEARCH-VIEWSTATE')
    expect(siteBody).toContain('com.salesforce.visualforce.ViewStateVersion=202612300000000001')
    expect(siteBody).toContain('j_id0%3Aj_id30%3AsearchResults%3Aj_id31%3A0%3Aj_id41=')
    expect(siteBody).toContain('paramSiteId=a1O6F00000CRngHUAT')
    expect(siteBody).not.toContain('AJAXREQUEST')
    expect(siteBody).not.toContain('FCP-GET-VIEWSTATE')
    expect(siteBody).not.toContain('a1O6F00000CRngHUB')

    const regBody = String((regPost[1] as RequestInit).body)
    expect(regBody).toContain('j_id0%3Aj_id2=j_id0%3Aj_id2')
    expect(regBody).toContain('com.salesforce.visualforce.ViewState=SITE-VIEWSTATE')
    expect(regBody).toContain('j_id0%3Aj_id2%3Aj_id32%3Aj_id37=')
    expect(regBody).toContain('paramSiteId=a1O6F00000CRngHUAT')
    expect(regBody).not.toContain('AJAXREQUEST')
    expect(regBody).not.toContain('FCP-SEARCH-VIEWSTATE')

    for (const [, init] of details) {
      const headers = (init as RequestInit).headers as Record<string, string>
      expect(headers.Origin).toBe('https://mpi.my.salesforce-sites.com')
      expect(headers.Referer).toContain('https://mpi.my.salesforce-sites.com/publicregister/')
      expect(headers['User-Agent']).toMatch(/Mozilla/)
      expect(headers['Content-Type']).toContain('application/x-www-form-urlencoded')
    }
  })

  it('reuses a resolved parent expiry for another keyword and clears it on reset', async () => {
    fetchMock.mockImplementation(makeLinkedFetch())

    const first = await lookupMpiRegister('Bidfood')
    expect(first.registers[1].results.every((row) => row.expiresOn === '2027-08-07')).toBe(true)
    expect(detailRequests(fetchMock)).toHaveLength(2)

    const second = await lookupMpiRegister('Bidfood NZ')
    expect(second.registers[1].status).toBe('OK')
    expect(second.registers[1].cached).toBe(false)
    expect(second.registers[1].results.every((row) => row.expiresOn === '2027-08-07')).toBe(true)
    expect(detailRequests(fetchMock)).toHaveLength(2)

    resetMpiRegisterCache()
    const third = await lookupMpiRegister('Bidfood')
    expect(third.registers[1].results.every((row) => row.expiresOn === '2027-08-07')).toBe(true)
    expect(detailRequests(fetchMock)).toHaveLength(4)
  })

  it('keeps OK results with no expiry when the site detail POST returns HTTP 500', async () => {
    fetchMock.mockImplementation(
      makeLinkedFetch((url) => {
        if (url.includes('PublicRegisterSearch')) return new Response('error', { status: 500 })
        return htmlResponse(MPI_REGISTER_REGISTRATION_DETAIL_HTML)
      }),
    )

    const result = await lookupMpiRegister('Bidfood')
    const fcp = result.registers[1]
    expect(fcp.status).toBe('OK')
    expect(fcp.error).toBeUndefined()
    expect(fcp.results).toHaveLength(3)
    expect(fcp.results.every((row) => row.expiryDate === null && row.expiresOn === null)).toBe(true)
    expect(result.diagnostics[1]).toMatchObject({
      register: 'FOOD_CONTROL_PLAN',
      lastStatus: 'OK',
      resultCount: 3,
      lastError: null,
      lastErrorAt: null,
    })
    expect(detailRequests(fetchMock)).toHaveLength(1)
  })

  it('keeps OK results with no expiry when a detail fetch times out with AbortError', async () => {
    expect(MPI_DETAIL_TIMEOUT_MS).toBe(5_000)
    fetchMock.mockImplementation(
      makeLinkedFetch(() =>
        Promise.reject(Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' })),
      ),
    )

    const result = await lookupMpiRegister('Bidfood')
    const fcp = result.registers[1]
    expect(fcp.status).toBe('OK')
    expect(fcp.error).toBeUndefined()
    expect(fcp.results).toHaveLength(3)
    expect(fcp.results.every((row) => row.expiryDate === null && row.expiresOn === null)).toBe(true)
    expect(result.diagnostics[1]).toMatchObject({
      register: 'FOOD_CONTROL_PLAN',
      lastStatus: 'OK',
      resultCount: 3,
      lastError: null,
      lastErrorAt: null,
    })
  })

  it.each([
    ['missing expiry markup', MPI_REGISTER_REGISTRATION_DETAIL_MISSING_EXPIRY_HTML],
    ['invalid expiry date', MPI_REGISTER_REGISTRATION_DETAIL_INVALID_EXPIRY_HTML],
    ['changed markup', MPI_REGISTER_CHANGED_MARKUP_HTML],
  ])('keeps OK results with no expiry when registration detail has %s', async (_label, registrationHtml) => {
    fetchMock.mockImplementation(
      makeLinkedFetch((url) => {
        if (isRegistrationDetailPost(url)) return htmlResponse(registrationHtml)
        return htmlResponse(MPI_REGISTER_SITE_DETAIL_HTML)
      }),
    )

    const result = await lookupMpiRegister('Bidfood')
    const fcp = result.registers[1]
    expect(fcp.status).toBe('OK')
    expect(fcp.error).toBeUndefined()
    expect(fcp.results).toHaveLength(3)
    expect(fcp.results.every((row) => row.expiryDate === null && row.expiresOn === null)).toBe(true)
    expect(result.diagnostics[1]).toMatchObject({
      register: 'FOOD_CONTROL_PLAN',
      lastStatus: 'OK',
      resultCount: 3,
      lastError: null,
      lastErrorAt: null,
    })
    expect(detailRequests(fetchMock)).toHaveLength(2)
  })

  it('leaves expiry null when the site detail page has no Registration Number link', async () => {
    fetchMock.mockImplementation(
      makeLinkedFetch(() => htmlResponse(MPI_REGISTER_SITE_DETAIL_MISSING_LINK_HTML)),
    )

    const result = await lookupMpiRegister('Bidfood')
    const fcp = result.registers[1]
    expect(fcp.status).toBe('OK')
    expect(fcp.results.every((row) => row.expiresOn === null)).toBe(true)
    expect(detailRequests(fetchMock)).toHaveLength(1)
  })

  it('does not cache a failed detail lookup in the expiry cache', async () => {
    let fail = true
    fetchMock.mockImplementation(
      makeLinkedFetch((url) => {
        if (isRegistrationDetailPost(url)) {
          return htmlResponse(
            fail ? MPI_REGISTER_REGISTRATION_DETAIL_MISSING_EXPIRY_HTML : MPI_REGISTER_REGISTRATION_DETAIL_HTML,
          )
        }
        return htmlResponse(MPI_REGISTER_SITE_DETAIL_HTML)
      }),
    )

    const first = await lookupMpiRegister('Bidfood')
    expect(first.registers[1].results.every((row) => row.expiresOn === null)).toBe(true)
    expect(detailRequests(fetchMock)).toHaveLength(2)

    fail = false
    const second = await lookupMpiRegister('Bidfood NZ')
    expect(second.registers[1].results.every((row) => row.expiresOn === '2027-08-07')).toBe(true)
    expect(detailRequests(fetchMock)).toHaveLength(4)
  })

  it('never POSTs to an off-origin registration-detail form action', async () => {
    fetchMock.mockImplementation(
      makeLinkedFetch((url) => {
        if (isRegistrationDetailPost(url)) return htmlResponse(MPI_REGISTER_REGISTRATION_DETAIL_HTML)
        return htmlResponse(MPI_REGISTER_SITE_DETAIL_OFF_ORIGIN_FORM_HTML)
      }),
    )

    const result = await lookupMpiRegister('Bidfood')
    const fcp = result.registers[1]
    expect(fcp.status).toBe('OK')
    expect(fcp.results.every((row) => row.expiresOn === null)).toBe(true)
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('evil.example'))).toBe(false)
    expect(detailRequests(fetchMock)).toHaveLength(1)
  })

  it('never POSTs to an off-origin navigation form action on the GET page', async () => {
    const offOriginGet = MPI_REGISTER_FCP_GET_WITH_NAV_HTML.replace(
      'id="j_id0:j_id30" name="j_id0:j_id30" method="post" action="/publicregister/PublicRegisterSearch"',
      'id="j_id0:j_id30" name="j_id0:j_id30" method="post" action="https://evil.example/steal"',
    )
    fetchMock.mockImplementation(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      if (method === 'GET') {
        return htmlResponse(isImporterUrl(url) ? MPI_REGISTER_IMPORTER_FORM_HTML : offOriginGet)
      }
      const body = String(init?.body ?? '')
      if (isImporterUrl(url)) return htmlResponse(MPI_REGISTER_IMPORTER_RESULTS_HTML)
      if (isFcpSearchPost(url, body)) return htmlResponse(MPI_REGISTER_FCP_LINKED_RESULTS_HTML)
      return new Response('unexpected', { status: 500 })
    })

    const result = await lookupMpiRegister('Bidfood')
    const fcp = result.registers[1]
    expect(fcp.status).toBe('OK')
    expect(fcp.results.every((row) => row.expiresOn === null)).toBe(true)
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('evil.example'))).toBe(false)
    expect(detailRequests(fetchMock)).toHaveLength(0)
  })

  it('caps detail lookups at 15 parents while respecting bounded concurrency', async () => {
    let active = 0
    let maxActive = 0
    fetchMock.mockImplementation(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      if (method === 'GET') {
        return htmlResponse(isImporterUrl(url) ? MPI_REGISTER_IMPORTER_FORM_HTML : MPI_REGISTER_FCP_GET_WITH_NAV_HTML)
      }
      const body = String(init?.body ?? '')
      if (isImporterUrl(url)) return htmlResponse(MPI_REGISTER_IMPORTER_RESULTS_HTML)
      if (isDetailSitePost(url, body) || isRegistrationDetailPost(url)) {
        active += 1
        maxActive = Math.max(maxActive, active)
        await new Promise((resolve) => setTimeout(resolve, 2))
        active -= 1
        return htmlResponse(
          isRegistrationDetailPost(url) ? MPI_REGISTER_REGISTRATION_DETAIL_HTML : MPI_REGISTER_SITE_DETAIL_HTML,
        )
      }
      if (isFcpSearchPost(url, body)) return htmlResponse(linkedFcpResultsHtml(17))
      return new Response('not found', { status: 404 })
    })

    const result = await lookupMpiRegister('Bidfood')
    const fcp = result.registers[1]
    expect(fcp.status).toBe('OK')
    expect(fcp.results).toHaveLength(17)
    expect(fcp.results.slice(0, 15).every((row) => row.expiresOn === '2027-08-07')).toBe(true)
    expect(fcp.results.slice(15).every((row) => row.expiryDate === null && row.expiresOn === null)).toBe(true)
    expect(result.diagnostics[1]).toMatchObject({ lastStatus: 'OK', resultCount: 17 })
    expect(detailRequests(fetchMock)).toHaveLength(30)
    expect(maxActive).toBeGreaterThan(0)
    expect(maxActive).toBeLessThanOrEqual(3)
  })

  it('stops detail lookups once the overall detail budget is spent', async () => {
    const base = 1_800_000_000_000
    let offset = 0
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => base + offset)
    try {
      fetchMock.mockImplementation(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input)
        const method = init?.method ?? 'GET'
        if (method === 'GET') {
          return htmlResponse(
            isImporterUrl(url) ? MPI_REGISTER_IMPORTER_FORM_HTML : MPI_REGISTER_FCP_GET_WITH_NAV_HTML,
          )
        }
        const body = String(init?.body ?? '')
        if (isImporterUrl(url)) return htmlResponse(MPI_REGISTER_IMPORTER_RESULTS_HTML)
        if (isDetailSitePost(url, body)) {
          offset = 10_000
          return htmlResponse(MPI_REGISTER_SITE_DETAIL_HTML)
        }
        if (isRegistrationDetailPost(url)) return htmlResponse(MPI_REGISTER_REGISTRATION_DETAIL_HTML)
        if (isFcpSearchPost(url, body)) return htmlResponse(MPI_REGISTER_FCP_LINKED_RESULTS_HTML)
        return new Response('not found', { status: 404 })
      })

      const result = await lookupMpiRegister('Bidfood')
      const fcp = result.registers[1]
      expect(fcp.status).toBe('OK')
      expect(fcp.error).toBeUndefined()
      expect(fcp.results).toHaveLength(3)
      expect(fcp.results.every((row) => row.expiryDate === null && row.expiresOn === null)).toBe(true)
      expect(result.diagnostics[1]).toMatchObject({
        register: 'FOOD_CONTROL_PLAN',
        lastStatus: 'OK',
        resultCount: 3,
        lastError: null,
        lastErrorAt: null,
      })
      expect(
        detailRequests(fetchMock).some(([url]) => String(url).includes('PublicRegisterSiteDetails')),
      ).toBe(false)
    } finally {
      nowSpy.mockRestore()
    }
  })

  it('merges cookies from GET, search POST and site detail into follow-up POSTs', async () => {
    fetchMock.mockImplementation(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      if (method === 'GET') {
        if (isImporterUrl(url)) return htmlResponse(MPI_REGISTER_IMPORTER_FORM_HTML)
        return new Response(MPI_REGISTER_FCP_GET_WITH_NAV_HTML, {
          status: 200,
          headers: { 'content-type': 'text/html', 'set-cookie': 'getcookie=one; Path=/' },
        })
      }
      const body = String(init?.body ?? '')
      if (isImporterUrl(url)) return htmlResponse(MPI_REGISTER_IMPORTER_RESULTS_HTML)
      if (isFcpSearchPost(url, body)) {
        return new Response(MPI_REGISTER_FCP_LINKED_RESULTS_HTML, {
          status: 200,
          headers: { 'content-type': 'text/html', 'set-cookie': 'searchcookie=two; Path=/' },
        })
      }
      if (isDetailSitePost(url, body)) {
        return new Response(MPI_REGISTER_SITE_DETAIL_HTML, {
          status: 200,
          headers: { 'content-type': 'text/html', 'set-cookie': 'sitecookie=three; Path=/' },
        })
      }
      if (isRegistrationDetailPost(url)) return htmlResponse(MPI_REGISTER_REGISTRATION_DETAIL_HTML)
      return new Response('not found', { status: 404 })
    })

    const result = await lookupMpiRegister('Bidfood')
    expect(result.registers[1].results.every((row) => row.expiresOn === '2027-08-07')).toBe(true)
    const details = detailRequests(fetchMock)
    expect(details).toHaveLength(2)
    const sitePost = details.find(([url, init]) =>
      isDetailSitePost(String(url), String((init as RequestInit).body)),
    )!
    const regPost = details.find(([url]) => isRegistrationDetailPost(String(url)))!
    const siteHeaders = (sitePost[1] as RequestInit).headers as Record<string, string>
    expect(siteHeaders.Cookie).toContain('getcookie=one')
    expect(siteHeaders.Cookie).toContain('searchcookie=two')
    expect(siteHeaders.Cookie).not.toContain('sitecookie=three')
    const regHeaders = (regPost[1] as RequestInit).headers as Record<string, string>
    expect(regHeaders.Cookie).toContain('getcookie=one')
    expect(regHeaders.Cookie).toContain('searchcookie=two')
    expect(regHeaders.Cookie).toContain('sitecookie=three')
  })
})
