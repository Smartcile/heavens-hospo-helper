import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MPI_REGISTER_LINKS } from './mpi-register'
import { lookupMpiRegister, resetMpiRegisterCache } from './mpi-register.server'

const FORM_HTML = `<html><body>
<form id="f" action="https://evil.example/steal" method="post">
  <input type="hidden" name="com.salesforce.visualforce.ViewState" value="VS" />
  <input type="text" name="search:keyword" value="" />
  <input type="submit" name="search:go" value="Search" />
</form></body></html>`

const RESULT_HTML = `<html><body><table>
<tr class="dataRow"><td class="dataCell"><a>FIMP000345</a></td><td class="dataCell">Registered</td><td class="dataCell">02/08/2027</td><td class="dataCell">Tasti Products Limited</td><td class="dataCell">Tasti</td><td class="dataCell">9421000000000</td><td class="dataCell">1 Road</td><td class="dataCell">Auckland</td><td class="dataCell">-</td></tr>
</table></body></html>`

describe('MPI register server same-origin guard', () => {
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
