import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  MPI_RECALLS_CHALLENGE_HTML,
  MPI_RECALLS_EMPTY_HTML,
  MPI_RECALLS_LIST_HTML,
} from './__fixtures__/mpi-pages'
import { MPI_RECALLS_LAYOUT_WARNING } from './mpi-recalls'
import { fetchMpiRecalls, resetMpiRecallsCache } from './mpi-recalls.server'

const fetchMock = vi.fn()

function htmlResponse(body: string, status = 200): Response {
  return new Response(body, { status, headers: { 'content-type': 'text/html' } })
}

describe('fetchMpiRecalls', () => {
  beforeEach(() => {
    resetMpiRecallsCache()
    fetchMock.mockReset()
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('parses a healthy list and caches the healthy result', async () => {
    fetchMock.mockImplementation(async () => htmlResponse(MPI_RECALLS_LIST_HTML))

    const first = await fetchMpiRecalls({ now: 1_000 })
    expect(first.status).toBe('OK')
    expect(first.recalls).toHaveLength(3)
    expect(first.cached).toBeUndefined()

    const second = await fetchMpiRecalls({ now: 2_000 })
    expect(second).toMatchObject({ status: 'OK', cached: true })
    expect(second.recalls).toHaveLength(3)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    const forced = await fetchMpiRecalls({ force: true, now: 3_000 })
    expect(forced.cached).toBeUndefined()
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('caches a healthy empty page as EMPTY', async () => {
    fetchMock.mockImplementation(async () => htmlResponse(MPI_RECALLS_EMPTY_HTML))

    const first = await fetchMpiRecalls({ now: 1_000 })
    expect(first).toMatchObject({ recalls: [], status: 'EMPTY' })
    expect(first.warning).toBeUndefined()

    const second = await fetchMpiRecalls({ now: 2_000 })
    expect(second).toMatchObject({ recalls: [], status: 'EMPTY', cached: true })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('reports an unexpected page (Incapsula challenge) with a warning and does not cache it', async () => {
    fetchMock.mockImplementation(async () => htmlResponse(MPI_RECALLS_CHALLENGE_HTML))

    const first = await fetchMpiRecalls({ now: 1_000 })
    expect(first.status).toBe('UNEXPECTED')
    expect(first.recalls).toEqual([])
    expect(first.warning).toBe(MPI_RECALLS_LAYOUT_WARNING)
    expect(first.error).toBeUndefined()

    const second = await fetchMpiRecalls({ now: 2_000 })
    expect(second.status).toBe('UNEXPECTED')
    expect(second.warning).toBe(MPI_RECALLS_LAYOUT_WARNING)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('does not cache an HTTP error and keeps the HTTP error message', async () => {
    fetchMock.mockImplementation(async () => htmlResponse('unavailable', 503))

    const first = await fetchMpiRecalls({ now: 1_000 })
    expect(first.status).toBe('UNEXPECTED')
    expect(first.error).toBe('THE MPI RECALLS PAGE RETURNED HTTP 503')

    await fetchMpiRecalls({ now: 2_000 })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('reports a network failure without caching', async () => {
    fetchMock.mockRejectedValue(new Error('offline'))

    const first = await fetchMpiRecalls({ now: 1_000 })
    expect(first.status).toBe('UNEXPECTED')
    expect(first.error).toBe('COULD NOT CONTACT THE MPI RECALLS PAGE - TRY AGAIN')
    expect(first.recalls).toEqual([])
  })
})
