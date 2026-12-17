import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  MPI_REGISTER_CHANGED_MARKUP_HTML,
  MPI_REGISTER_EMPTY_RESULTS_HTML,
  MPI_REGISTER_FCP_FORM_HTML,
  MPI_REGISTER_FCP_RESULTS_HTML,
  MPI_REGISTER_IMPORTER_FORM_HTML,
  MPI_REGISTER_IMPORTER_RESULTS_HTML,
} from './__fixtures__/mpi-pages'
import { MPI_REGISTER_LINKS, MPI_REGISTER_LAYOUT_ERROR } from './mpi-register'
import { lookupMpiRegister, resetMpiRegisterCache } from './mpi-register.server'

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
