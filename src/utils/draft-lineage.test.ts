import { describe, expect, it } from 'vitest';

import {
  asElementCode,
  asElementId,
  asEntryId,
  asLeagueEntryId,
  type DraftChoice,
  type DraftInfo,
  type ElementCode,
  type ElementId,
  type ElementStatus,
  type EntryId,
  type LeagueEntryId,
} from '@/interfaces/fpl';
import {
  acquisitionFor,
  buildCodeByElement,
  draftForGameweek,
  draftInForce,
  draftRecord,
  ownershipSpeaksFor,
  planDraftSeeds,
  snapshotDueGameweeks,
  toDraftPickRow,
  toDraftPickRows,
  toOwnershipSnapshotRow,
  toOwnershipSnapshotRows,
} from './draft-lineage';

/**
 * The pure half of the draft-to-waiver lineage.
 *
 * Two fixtures do all the work, straight from `agents/API.md`: the August
 * draft (id 8911, event 1) and the scheduled re-draft (id 32922, event 24).
 * Every selector test is a question about which of the two a gameweek
 * belongs to — and the trap being pinned is reading `drafts[0]`, which
 * answers "August" for a gameweek played in March.
 */

function draft(id: number, event: number, started = true): DraftInfo {
  return {
    id,
    event,
    draft_started: started,
    draft_completed: started ? '2026-08-12T19:56:25.910800Z' : null,
  };
}

/** The observed `drafts[]` list: August plus the GW24 re-draft. */
const AUGUST_DRAFT = draft(8911, 1);
const REDRAFT = draft(32922, 24, false);
const DRAFTS: DraftInfo[] = [AUGUST_DRAFT, REDRAFT];

function choice(overrides: Partial<DraftChoice> = {}): DraftChoice {
  return {
    element: asElementId(101),
    entry: asEntryId(39781),
    round: 1,
    pick: 3,
    index: 3,
    was_auto: false,
    seconds_to_pick: 42,
    ...overrides,
  };
}

function status(owner: EntryId | null): ElementStatus {
  return {
    element: asElementId(101),
    owner,
    status: owner === null ? 'a' : 'o',
    in_accepted_trade: false,
  };
}

const SAKA_CODE = asElementCode(223094);

function codeByElement(
  entries: [number, ElementCode][] = [[101, SAKA_CODE]],
): Map<ElementId, ElementCode> {
  return new Map(entries.map(([id, code]) => [asElementId(id), code]));
}

function leagueEntryByEntry(
  entries: [number, LeagueEntryId][] = [[39781, asLeagueEntryId(39837)]],
): Map<EntryId, LeagueEntryId> {
  return new Map(
    entries.map(([id, leagueEntry]) => [asEntryId(id), leagueEntry]),
  );
}

describe('draftForGameweek', () => {
  it('attributes a pre re-draft gameweek to the August draft', () => {
    expect(draftForGameweek(DRAFTS, 10)?.id).toBe(8911);
  });

  it('attributes the re-draft gameweek and later ones to the GW24 draft', () => {
    expect(draftForGameweek(DRAFTS, 24)?.id).toBe(32922);
    expect(draftForGameweek(DRAFTS, 30)?.id).toBe(32922);
  });

  it('returns null for gameweek 0 and for an empty drafts list', () => {
    // Gameweek 0 is before every draft; defaulting to the first draft would
    // attribute a gameweek played under no draft to the August one.
    expect(draftForGameweek(DRAFTS, 0)).toBeNull();
    expect(draftForGameweek([], 10)).toBeNull();
  });

  it('resolves by event, not by input order', () => {
    // The payload order is not the contract — `drafts[0]` happens to be the
    // August draft today, and the selector must not notice if it stops.
    const reversed: DraftInfo[] = [REDRAFT, AUGUST_DRAFT];

    expect(draftForGameweek(reversed, 10)?.id).toBe(8911);
    expect(draftForGameweek(reversed, 30)?.id).toBe(32922);
  });

  it('attributes a gameweek between two draft events to the earlier draft', () => {
    expect(draftForGameweek(DRAFTS, 15)?.id).toBe(8911);
    expect(draftForGameweek(DRAFTS, 23)?.id).toBe(8911);
  });

  it('returns null below the earliest draft event rather than throwing', () => {
    // A gameweek before any draft is unattributable. Callers treat null as
    // "no draft to seed or snapshot against" — never an exception.
    const lateStarters: DraftInfo[] = [draft(55, 5), draft(56, 24)];

    expect(draftForGameweek(lateStarters, 3)).toBeNull();
  });
});

describe('toDraftPickRow', () => {
  it('turns one choice plus resolved codes into a draft pick fact', () => {
    const row = toDraftPickRow(choice(), {
      leagueId: 8337,
      draftId: 8911,
      draftEvent: 1,
      elementCode: SAKA_CODE,
    });

    expect(row).toMatchObject({
      leagueId: 8337,
      draftId: 8911,
      draftIndex: 3,
      draftEvent: 1,
      round: 1,
      pick: 3,
      entry: 39781,
      elementId: 101,
      elementCode: 223094,
      wasAuto: false,
      secondsToPick: 42,
    });
  });

  it('stores a null seconds_to_pick as-is', () => {
    // Upstream sends null often enough that the column is nullable; the
    // mapping must carry it through rather than inventing a zero.
    const row = toDraftPickRow(choice({ seconds_to_pick: null }), {
      leagueId: 8337,
      draftId: 8911,
      draftEvent: 1,
      elementCode: SAKA_CODE,
    });

    expect(row?.secondsToPick).toBeNull();
  });

  it('drops a choice whose element has no resolvable code', () => {
    // A pick stored with a null code could never join — every read joins on
    // stable codes — so the seed set drops it instead of persisting a row
    // that reads as coverage while answering nothing.
    expect(
      toDraftPickRow(choice(), {
        leagueId: 8337,
        draftId: 8911,
        draftEvent: 1,
        elementCode: null,
      }),
    ).toBeNull();
  });

  it('seeds a batch while dropping only the unresolvable choices', () => {
    const rows = toDraftPickRows(
      [choice(), choice({ element: asElementId(102), index: 4 })],
      {
        leagueId: 8337,
        draftId: 8911,
        draftEvent: 1,
        codeByElement: codeByElement(),
      },
    );

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ elementId: 101, draftIndex: 3 });
  });
});

describe('toOwnershipSnapshotRow', () => {
  it('turns one owned status plus its resolved owner into a snapshot fact', () => {
    const row = toOwnershipSnapshotRow(status(asEntryId(39781)), {
      leagueId: 8337,
      gameweek: 5,
      elementCode: SAKA_CODE,
      ownerLeagueEntry: asLeagueEntryId(39837),
    });

    expect(row).toMatchObject({
      leagueId: 8337,
      gameweek: 5,
      elementCode: 223094,
      elementId: 101,
      ownerEntry: 39781,
      ownerLeagueEntry: 39837,
    });
  });

  it('snapshots a free agent with both owner columns null', () => {
    // Unowned is a fact, not a gap: the row says who did not own the player
    // as loudly as an owned row says who did.
    const row = toOwnershipSnapshotRow(status(null), {
      leagueId: 8337,
      gameweek: 5,
      elementCode: SAKA_CODE,
      ownerLeagueEntry: asLeagueEntryId(39837),
    });

    expect(row).toMatchObject({ ownerEntry: null, ownerLeagueEntry: null });
  });

  it('keeps the entry id when the owner resolves to no league entry', () => {
    // The entries list is read live at snapshot time; an owner it does not
    // name keeps its season-scoped id with a null resolution rather than
    // dropping the fact.
    const row = toOwnershipSnapshotRow(status(asEntryId(39781)), {
      leagueId: 8337,
      gameweek: 5,
      elementCode: SAKA_CODE,
      ownerLeagueEntry: null,
    });

    expect(row).toMatchObject({
      ownerEntry: 39781,
      ownerLeagueEntry: null,
    });
  });

  it('drops a status whose element has no resolvable code', () => {
    expect(
      toOwnershipSnapshotRow(status(null), {
        leagueId: 8337,
        gameweek: 5,
        elementCode: null,
        ownerLeagueEntry: null,
      }),
    ).toBeNull();
  });

  it('snapshots a batch, resolving owners through the same run’s entries', () => {
    const rows = toOwnershipSnapshotRows(
      [status(asEntryId(39781)), status(null)],
      {
        leagueId: 8337,
        gameweek: 5,
        codeByElement: codeByElement(),
        leagueEntryByEntry: leagueEntryByEntry(),
      },
    );

    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      ownerEntry: 39781,
      ownerLeagueEntry: 39837,
    });
    expect(rows[1]).toMatchObject({
      ownerEntry: null,
      ownerLeagueEntry: null,
    });
  });

  it('keeps an unknown owner’s entry id in the batch instead of dropping it', () => {
    const rows = toOwnershipSnapshotRows([status(asEntryId(39999))], {
      leagueId: 8337,
      gameweek: 5,
      codeByElement: codeByElement(),
      leagueEntryByEntry: leagueEntryByEntry(),
    });

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      ownerEntry: 39999,
      ownerLeagueEntry: null,
    });
  });
});

describe('buildCodeByElement', () => {
  const codeOf = (element: ElementId): ElementCode | null =>
    element === asElementId(101) ? SAKA_CODE : null;

  it('resolves every element through the lookup callback', () => {
    const map = buildCodeByElement([asElementId(101)], codeOf);

    expect(map.get(asElementId(101))).toBe(SAKA_CODE);
  });

  it('drops elements the lookup cannot name', () => {
    const map = buildCodeByElement(
      [asElementId(101), asElementId(102)],
      codeOf,
    );

    expect(map.has(asElementId(102))).toBe(false);
    expect(map.size).toBe(1);
  });

  it('resolves an empty input to an empty map', () => {
    expect(buildCodeByElement([], codeOf).size).toBe(0);
  });

  it('collapses duplicate elements to one entry', () => {
    const map = buildCodeByElement(
      [asElementId(101), asElementId(101)],
      codeOf,
    );

    expect(map.size).toBe(1);
  });
});

describe('snapshotDueGameweeks', () => {
  it('covers this run’s newly stored weeks', () => {
    expect(
      snapshotDueGameweeks({
        finalised: [7],
        snapshotted: [],
        newlyStored: [7],
        currentGameweek: 8,
      }),
    ).toEqual([7]);
  });

  it('retries a missed week inside the window', () => {
    // Stored by an earlier run whose lineage step failed; the next diff is
    // empty, so without the retry the gap would be permanent.
    expect(
      snapshotDueGameweeks({
        finalised: [7],
        snapshotted: [],
        newlyStored: [],
        currentGameweek: 8,
      }),
    ).toEqual([7]);
  });

  it('never backfills a pre-feature week far behind', () => {
    // Weeks finalised before snapshots existed stay absent: present-tense
    // ownership cannot speak for them.
    expect(
      snapshotDueGameweeks({
        finalised: [1, 2, 3, 4, 5, 6, 7],
        snapshotted: [],
        newlyStored: [],
        currentGameweek: 20,
      }),
    ).toEqual([]);
  });

  it('skips weeks already snapshotted, even if newly stored', () => {
    // Re-covering one stores nothing (first-write-wins) and must not read
    // as a lineage failure.
    expect(
      snapshotDueGameweeks({
        finalised: [7],
        snapshotted: [7],
        newlyStored: [7],
        currentGameweek: 8,
      }),
    ).toEqual([]);
  });

  it('closes the window two gameweeks back', () => {
    expect(
      snapshotDueGameweeks({
        finalised: [5, 6],
        snapshotted: [],
        newlyStored: [],
        currentGameweek: 8,
      }),
    ).toEqual([6]);
  });
});

const ALICE = asEntryId(39781);
const BOB = asEntryId(39782);
const FEBRUARY_DONE = draft(32922, 24);
const BOTH_DONE: DraftInfo[] = [AUGUST_DRAFT, FEBRUARY_DONE];

/** Two rounds between two managers: the smallest whole draft. */
function wholeDraft(draftId: number | undefined): DraftChoice[] {
  return [ALICE, BOB, BOB, ALICE].map((entry, i) =>
    choice({
      draft: draftId,
      entry,
      element: asElementId(101 + i),
      index: i + 1,
      round: Math.floor(i / 2) + 1,
    }),
  );
}

const ALL_CODES = codeByElement(
  [101, 102, 103, 104].map((id) => [id, asElementCode(id * 1000)]),
);

function plan(
  choices: DraftChoice[],
  overrides: Partial<Parameters<typeof planDraftSeeds>[0]> = {},
) {
  return planDraftSeeds({
    leagueId: 8337,
    drafts: BOTH_DONE,
    choices,
    seededDraftIds: new Set(),
    entries: [ALICE, BOB],
    codeByElement: ALL_CODES,
    ...overrides,
  });
}

const storedPick = (draftId: number, element: number, entry: EntryId) => ({
  leagueId: 8337,
  draftId,
  draftIndex: element,
  draftEvent: draftId === 8911 ? 1 : 24,
  round: 1,
  pick: 1,
  entry,
  elementId: element,
  elementCode: element * 1000,
  wasAuto: false,
  secondsToPick: null,
});

describe('draftInForce', () => {
  it('is the latest completed draft, even before its gameweek', () => {
    expect(draftInForce(BOTH_DONE)?.id).toBe(32922);
  });

  it('ignores a draft that has not completed', () => {
    const inProgress = { ...REDRAFT, draft_started: true };

    expect(draftInForce([AUGUST_DRAFT, inProgress])?.id).toBe(8911);
    expect(draftInForce([REDRAFT])).toBeNull();
  });
});

describe('ownershipSpeaksFor', () => {
  it('covers weeks under the latest started draft only', () => {
    expect(ownershipSpeaksFor(DRAFTS, 23)).toBe(true);
    expect(ownershipSpeaksFor(BOTH_DONE, 23)).toBe(false);
    expect(ownershipSpeaksFor(BOTH_DONE, 24)).toBe(true);
    expect(
      ownershipSpeaksFor(
        [AUGUST_DRAFT, { ...REDRAFT, draft_started: true }],
        23,
      ),
    ).toBe(false);
  });
});

describe('planDraftSeeds', () => {
  it('seeds February although August is unseeded and has no rows', () => {
    const result = plan(wholeDraft(32922));

    expect(result.seeds.map((seed) => seed.draftId)).toEqual([32922]);
    expect(result.seeds[0]?.rows).toHaveLength(4);
    expect(result.empty).toEqual([8911]);
    expect(result.refused).toEqual([]);
  });

  it('seeds two drafts independently', () => {
    const result = plan([...wholeDraft(8911), ...wholeDraft(32922)]);

    expect(result.seeds.map((seed) => seed.draftId)).toEqual([8911, 32922]);
  });

  it('leaves a draft in progress alone', () => {
    const result = plan(wholeDraft(32922), {
      drafts: [AUGUST_DRAFT, { ...REDRAFT, draft_started: true }],
    });

    expect(result.seeds).toEqual([]);
    expect(result.empty).toEqual([8911]);
  });

  it('skips a draft already seeded', () => {
    const result = plan(wholeDraft(32922), {
      seededDraftIds: new Set([8911, 32922]),
    });

    expect(result).toMatchObject({ seeds: [], empty: [], refused: [] });
  });

  it('never attributes choices that name no draft', () => {
    const result = plan(wholeDraft(undefined));

    expect(result.seeds).toEqual([]);
    expect(result.unattributed).toBe(4);
  });

  it('stores nothing for a draft with one unresolvable code', () => {
    const result = plan(wholeDraft(32922), {
      codeByElement: codeByElement(
        [101, 102, 103].map((id) => [id, asElementCode(id)]),
      ),
    });

    expect(result.seeds).toEqual([]);
    expect(result.refused).toEqual([
      { draftId: 32922, reason: 'no code for element(s) 104' },
    ]);
  });

  it('stores nothing for an incomplete or uneven round', () => {
    const short = wholeDraft(32922).slice(0, 3);
    const uneven = wholeDraft(32922).map((c) => ({ ...c, entry: ALICE }));
    const repeated = wholeDraft(32922).map((c) => ({ ...c, index: 1 }));

    for (const choices of [short, uneven, repeated]) {
      const result = plan(choices);

      expect(result.seeds).toEqual([]);
      expect(result.refused.map((r) => r.draftId)).toEqual([32922]);
    }
  });
});

describe('draftRecord and acquisitionFor', () => {
  const read = (
    args: Partial<Parameters<typeof draftRecord>[0]> = {},
    element = 101,
  ) =>
    acquisitionFor(
      draftRecord({
        draft: FEBRUARY_DONE,
        drafts: BOTH_DONE,
        stored: [],
        live: [],
        ...args,
      }),
      asElementId(element),
      ALICE,
    );

  it('trusts stored picks: an undrafted owned player is a free agent', () => {
    const stored = [storedPick(32922, 101, ALICE)];

    expect(read({ stored, live: wholeDraft(32922) }, 102)).toEqual({
      kind: 'free-agent',
    });
  });

  it('reads only the draft in force when two are stored', () => {
    const stored = [
      storedPick(8911, 101, ALICE),
      storedPick(32922, 101, BOB),
      storedPick(8911, 102, ALICE),
    ];

    expect(read({ stored })).toMatchObject({ kind: 'acquired' });
    expect(read({ stored }, 102)).toEqual({ kind: 'free-agent' });
  });

  it('does not show August picks as February’s', () => {
    const stored = [storedPick(8911, 101, ALICE)];

    expect(read({ stored, live: wholeDraft(8911) })).toEqual({
      kind: 'unknown',
    });
    expect(read({ stored, live: wholeDraft(undefined) })).toEqual({
      kind: 'unknown',
    });
  });

  it('falls back to this draft’s live choices until it is stored', () => {
    expect(
      read({ live: [...wholeDraft(8911), ...wholeDraft(32922)] }),
    ).toMatchObject({ kind: 'drafted' });
  });

  it('is unknown when August is missing everywhere', () => {
    expect(read({ draft: AUGUST_DRAFT, drafts: DRAFTS })).toEqual({
      kind: 'unknown',
    });
  });

  it('accepts idless live choices while only one draft has completed', () => {
    expect(
      read({
        draft: AUGUST_DRAFT,
        drafts: DRAFTS,
        live: wholeDraft(undefined),
      }),
    ).toMatchObject({ kind: 'drafted' });
  });
});
