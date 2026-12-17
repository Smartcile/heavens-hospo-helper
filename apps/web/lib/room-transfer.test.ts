import { describe, expect, it } from 'vitest'
import { planRoomTransfer, type RoomTransferSnapshot } from './room-transfer'

function makeSnapshot(
  overrides: {
    room?: Partial<RoomTransferSnapshot['room']>
    sourceVenue?: Partial<RoomTransferSnapshot['sourceVenue']>
    targetVenue?: Partial<RoomTransferSnapshot['targetVenue']>
    keepSourceAsShare?: boolean
    clearIvvyMapping?: boolean
    floorPlan?: Partial<RoomTransferSnapshot['floorPlan']>
    feeds?: Partial<RoomTransferSnapshot['feeds']>
    counts?: Partial<RoomTransferSnapshot['counts']>
    receivers?: RoomTransferSnapshot['receivers']
    ivvy?: Partial<RoomTransferSnapshot['ivvy']>
    combinations?: Partial<RoomTransferSnapshot['combinations']>
  } = {},
): RoomTransferSnapshot {
  return {
    room: {
      id: 'a1',
      name: 'FUNCTION ROOM',
      venueId: 'v1',
      floorPlanId: null,
      ivvySpaceId: null,
      ...(overrides.room ?? {}),
    },
    sourceVenue: { id: 'v1', name: 'VENUE ONE', isDemo: false, ...(overrides.sourceVenue ?? {}) },
    targetVenue: {
      id: 'v2',
      name: 'VENUE TWO',
      isDemo: false,
      roomsShareEnabled: true,
      ...(overrides.targetVenue ?? {}),
    },
    keepSourceAsShare: overrides.keepSourceAsShare ?? false,
    clearIvvyMapping: overrides.clearIvvyMapping ?? false,
    floorPlan: { linkedPlanVenueId: null, foreignSetups: 0, ...(overrides.floorPlan ?? {}) },
    feeds: { ids: [], crossVenueFloorPlanIds: [], importedEvents: 0, ...(overrides.feeds ?? {}) },
    counts: { weatherRules: 0, bookings: 0, beoEvents: 0, manualEvents: 0, ...(overrides.counts ?? {}) },
    receivers: overrides.receivers ?? [],
    ivvy: { conflictingRoom: null, staleDeletedTargetRoomId: null, ...(overrides.ivvy ?? {}) },
    combinations: { links: [], liveComponentCounts: {}, ...(overrides.combinations ?? {}) },
  }
}

describe('planRoomTransfer — ownership + old owner access (rule C)', () => {
  it('moves ownership to the target and removes the old owner by default', () => {
    const plan = planRoomTransfer(makeSnapshot())
    expect(plan.roomId).toBe('a1')
    expect(plan.sourceVenue).toEqual({ id: 'v1', name: 'VENUE ONE' })
    expect(plan.targetVenue).toEqual({ id: 'v2', name: 'VENUE TWO' })
    expect(plan.keepSourceAsShare).toBe(false)
    expect(plan.blockers).toEqual([])
    expect(plan.warnings).toEqual([])
    expect(plan.summary).toContain('TRANSFER FUNCTION ROOM FROM VENUE ONE TO VENUE TWO.')
    expect(plan.summary).toContain('VENUE TWO BECOMES OWNER. VENUE ONE LOSES ACCESS.')
    expect(plan.auditReason).toBe(
      'ROOM TRANSFERRED: FUNCTION ROOM — FROM VENUE ONE TO VENUE TWO',
    )
  })

  it('keeps the old owner as a shared venue when requested', () => {
    const plan = planRoomTransfer(makeSnapshot({ keepSourceAsShare: true }))
    expect(plan.keepSourceAsShare).toBe(true)
    expect(plan.summary).toContain('VENUE ONE IS KEPT AS A SHARED VENUE.')
    expect(plan.auditReason).toBe(
      'ROOM TRANSFERRED: FUNCTION ROOM — FROM VENUE ONE TO VENUE TWO (VENUE ONE KEPT AS SHARED VENUE)',
    )
  })

  it('keeps other receiver venues, warns when target sharing is off, and stays quiet when it is on', () => {
    const receivers = [{ venueId: 'v3', name: 'VENUE THREE', isActive: true }]
    const blocked = planRoomTransfer(
      makeSnapshot({ receivers, targetVenue: { roomsShareEnabled: false } }),
    )
    expect(blocked.receivers).toEqual([{ venueId: 'v3', name: 'VENUE THREE' }])
    expect(blocked.summary).toContain('EXISTING SHARED VENUES KEPT: VENUE THREE.')
    expect(blocked.warnings).toContainEqual(
      expect.stringContaining('1 SHARED VENUE WILL LOSE ACCESS'),
    )
    expect(blocked.warnings).toContainEqual(expect.stringContaining('SETTINGS → SHARING'))

    const keepShare = planRoomTransfer(
      makeSnapshot({
        keepSourceAsShare: true,
        targetVenue: { roomsShareEnabled: false },
      }),
    )
    expect(keepShare.warnings).toContainEqual(
      expect.stringContaining('VENUE ONE WILL LOSE ACCESS TO THIS ROOM'),
    )

    const sharingOn = planRoomTransfer(makeSnapshot({ receivers }))
    expect(sharingOn.warnings).toEqual([])
  })

  it('mentions the demo venue in the warnings', () => {
    const targetDemo = planRoomTransfer(makeSnapshot({ targetVenue: { isDemo: true } }))
    expect(targetDemo.warnings).toContainEqual(expect.stringContaining('DEMO VENUE'))
    const sourceDemo = planRoomTransfer(makeSnapshot({ sourceVenue: { isDemo: true } }))
    expect(sourceDemo.warnings).toContainEqual(expect.stringContaining('DEMO VENUE'))
  })
})

describe('planRoomTransfer — moves vs detaches (rules A, B, E)', () => {
  it('moves feeds, their imported events and weather rules with the room', () => {
    const plan = planRoomTransfer(
      makeSnapshot({
        feeds: {
          ids: ['f1', 'f2'],
          crossVenueFloorPlanIds: ['f2'],
          importedEvents: 5,
        },
        counts: { weatherRules: 2 },
      }),
    )
    expect(plan.moves).toEqual({
      feedIds: ['f1', 'f2'],
      feeds: 2,
      importedEvents: 5,
      weatherRules: 2,
    })
    expect(plan.clears.feedFloorPlanIds).toEqual(['f2'])
    expect(plan.clears.feedFloorPlans).toBe(1)
    expect(plan.summary).toContain('MOVES WITH THE ROOM: 2 CALENDARS, 5 IMPORTED EVENTS, 2 WEATHER RULES.')
    expect(plan.summary).toContain('1 CALENDAR TABLE PLAN CLEARED (NOT OWNED BY VENUE TWO).')
  })

  it('plans detaches for source bookings, BEO events and manual calendar events', () => {
    const plan = planRoomTransfer(
      makeSnapshot({
        counts: { bookings: 2, beoEvents: 3, manualEvents: 1 },
      }),
    )
    expect(plan.detaches).toEqual({ bookings: 2, beoEvents: 3, manualEvents: 1 })
    expect(plan.summary).toContain(
      'DETACHED AND KEPT IN VENUE ONE: 2 BOOKINGS, 3 BEO EVENTS, 1 MANUAL CALENDAR EVENT.',
    )
  })
})

describe('planRoomTransfer — table plan + setups', () => {
  it('clears a table plan owned by the old venue and reports foreign setups', () => {
    const plan = planRoomTransfer(
      makeSnapshot({
        room: { floorPlanId: 'p1' },
        floorPlan: { linkedPlanVenueId: 'v1', foreignSetups: 2 },
      }),
    )
    expect(plan.clears.floorPlan).toBe(true)
    expect(plan.clears.foreignSetups).toBe(2)
    expect(plan.summary).toContain('TABLE PLAN CLEARED — IT BELONGS TO VENUE ONE.')
    expect(plan.summary).toContain(
      '2 ROOM SETUPS ON A TABLE PLAN NOT OWNED BY VENUE TWO UNLINKED — SETUPS STAY WITH THEIR PLAN.',
    )
  })

  it('keeps a table plan already owned by the target', () => {
    const plan = planRoomTransfer(
      makeSnapshot({
        room: { floorPlanId: 'p1' },
        floorPlan: { linkedPlanVenueId: 'v2', foreignSetups: 0 },
      }),
    )
    expect(plan.clears.floorPlan).toBe(false)
    expect(plan.summary).toContain('TABLE PLAN KEPT — IT BELONGS TO VENUE TWO.')
  })

  it('clears a stale plan id when the plan is missing or deleted', () => {
    const plan = planRoomTransfer(
      makeSnapshot({ room: { floorPlanId: 'gone' }, floorPlan: { linkedPlanVenueId: null } }),
    )
    expect(plan.clears.floorPlan).toBe(true)
  })
})

describe('planRoomTransfer — combinations', () => {
  const link = {
    id: 'l1',
    combinationAreaId: 'r1',
    componentAreaId: 'a1',
    combinationName: 'RESTAURANT',
    componentName: 'FUNCTION ROOM',
    otherVisibleToTarget: false,
  }

  it('keeps links whose other room is visible to the target', () => {
    const plan = planRoomTransfer(
      makeSnapshot({
        combinations: {
          links: [{ ...link, otherVisibleToTarget: true }],
          liveComponentCounts: { r1: 2 },
        },
      }),
    )
    expect(plan.combinations.keepIds).toEqual(['l1'])
    expect(plan.combinations.detachIds).toEqual([])
    expect(plan.combinations.combinationsAffected).toBe(0)
    expect(plan.combinations.incomplete).toEqual([])
    expect(plan.summary).toContain('COMBINATIONS: 1 LINK STAY')
  })

  it('detaches links whose other room is not visible and reports affected + incomplete', () => {
    const plan = planRoomTransfer(
      makeSnapshot({
        combinations: {
          links: [link],
          liveComponentCounts: { r1: 2 },
        },
      }),
    )
    expect(plan.combinations.keepIds).toEqual([])
    expect(plan.combinations.detachIds).toEqual(['l1'])
    expect(plan.combinations.combinationsAffected).toBe(1)
    expect(plan.combinations.incomplete).toEqual(['RESTAURANT'])
    expect(plan.summary).toContain('COMBINATIONS: 1 AFFECTED, 1 LINK DETACHED — LEFT INCOMPLETE: RESTAURANT.')
  })

  it('reports a moved combination that loses a component and drops to one room', () => {
    const plan = planRoomTransfer(
      makeSnapshot({
        combinations: {
          links: [
            {
              id: 'l1',
              combinationAreaId: 'a1',
              componentAreaId: 'c1',
              combinationName: 'FUNCTION ROOM',
              componentName: 'MAIN DINING',
              otherVisibleToTarget: true,
            },
            {
              id: 'l2',
              combinationAreaId: 'a1',
              componentAreaId: 'c2',
              combinationName: 'FUNCTION ROOM',
              componentName: 'BAR',
              otherVisibleToTarget: false,
            },
          ],
          liveComponentCounts: { a1: 2 },
        },
      }),
    )
    expect(plan.combinations.keepIds).toEqual(['l1'])
    expect(plan.combinations.detachIds).toEqual(['l2'])
    expect(plan.combinations.combinationsAffected).toBe(1)
    expect(plan.combinations.incomplete).toEqual(['FUNCTION ROOM'])
  })

  it('does not mark a combination incomplete while it keeps two or more rooms', () => {
    const plan = planRoomTransfer(
      makeSnapshot({
        combinations: {
          links: [link],
          liveComponentCounts: { r1: 3 },
        },
      }),
    )
    expect(plan.combinations.detachIds).toEqual(['l1'])
    expect(plan.combinations.incomplete).toEqual([])
    expect(plan.summary).toContain('COMBINATIONS: 1 AFFECTED, 1 LINK DETACHED.')
  })

  it('reports NONE when there are no combination links', () => {
    const plan = planRoomTransfer(makeSnapshot())
    expect(plan.summary).toContain('COMBINATIONS: NONE.')
  })
})

describe('planRoomTransfer — iVvy mapping (rule D)', () => {
  it('moves the mapping when the target has no conflict', () => {
    const plan = planRoomTransfer(makeSnapshot({ room: { ivvySpaceId: 5 } }))
    expect(plan.blockers).toEqual([])
    expect(plan.ivvy).toEqual({
      spaceId: 5,
      decision: 'MOVE',
      conflictRoomId: null,
      conflictRoomName: null,
      staleTargetRoomId: null,
    })
    expect(plan.summary).toContain('IVVY MAPPING: SPACE #5 STAYS ON THE ROOM')
  })

  it('blocks a conflict naming the target room, and clears it when clearIvvyMapping is set', () => {
    const conflict = planRoomTransfer(
      makeSnapshot({
        room: { ivvySpaceId: 5 },
        ivvy: { conflictingRoom: { id: 'x1', name: 'BALLROOM' } },
      }),
    )
    expect(conflict.blockers).toHaveLength(1)
    expect(conflict.blockers[0]).toMatchObject({
      code: 'IVVY_SPACE_CONFLICT',
      spaceId: 5,
      roomId: 'x1',
      roomName: 'BALLROOM',
    })
    expect(conflict.blockers[0].message).toBe(
      'SPACE #5 IS ALREADY MAPPED TO BALLROOM IN VENUE TWO',
    )
    expect(conflict.ivvy.decision).toBe('CONFLICT')
    expect(conflict.summary).toContain('TICK CLEAR IVVY MAPPING TO MOVE WITHOUT IT.')

    const cleared = planRoomTransfer(
      makeSnapshot({
        room: { ivvySpaceId: 5 },
        clearIvvyMapping: true,
        ivvy: { conflictingRoom: { id: 'x1', name: 'BALLROOM' } },
      }),
    )
    expect(cleared.blockers).toEqual([])
    expect(cleared.ivvy.decision).toBe('CLEAR')
    expect(cleared.summary).toContain('IVVY MAPPING CLEARED (SPACE #5).')
  })

  it('schedules a stale deleted target room holding the unique key for clearing', () => {
    const plan = planRoomTransfer(
      makeSnapshot({
        room: { ivvySpaceId: 5 },
        ivvy: { staleDeletedTargetRoomId: 'dead-room' },
      }),
    )
    expect(plan.blockers).toEqual([])
    expect(plan.ivvy.decision).toBe('MOVE')
    expect(plan.ivvy.staleTargetRoomId).toBe('dead-room')
    expect(plan.summary).toContain('STALE DELETED VENUE TWO ROOM HOLDING SPACE #5 IS CLEARED FIRST.')
  })

  it('treats an unmapped room as NONE with no ivvy summary', () => {
    const plan = planRoomTransfer(makeSnapshot({ clearIvvyMapping: true }))
    expect(plan.ivvy.decision).toBe('NONE')
    expect(plan.blockers).toEqual([])
    expect(plan.summary).not.toContain('IVVY')
  })
})
