import {
  asElementId,
  asEntryId,
  type DraftChoice,
  type DraftInfo,
  type ElementCode,
  type ElementId,
  type ElementStatus,
  type EntryId,
  type LeagueEntryId,
} from '@/interfaces/fpl';
import type {
  DraftPickRow,
  NewDraftPickRow,
  NewOwnershipSnapshotRow,
} from '@/server/db/schema';

/**
 * The pure half of the draft-to-waiver lineage: which draft a gameweek
 * belongs to, and payload in, rows out.
 *
 * **No database and no fetch in this file**, deliberately — the same split
 * that made `reference-mapping.ts` testable. Every rule here fails silently
 * when broken: a gameweek attributed to the wrong draft, a pick stored
 * against a null code that can never join, a snapshot that re-resolves its
 * owner live instead of carrying the answer. The DAL moves these rows; this
 * module gives them meaning.
 *
 * ## Why the selector exists
 *
 * The season holds two drafts: the August draft at `event` 1 and the re-draft
 * at `event` 24. The choices endpoint is league-scoped, but each row names its
 * draft (`draft`, equal to `league.drafts[].id`), so picks are attributed by
 * that field alone. A gameweek carries no such field: which draft it was
 * played under comes from the draft's `event`, and `draftForGameweek` is the
 * one place that decision lives.
 */

type DraftPickContext = {
  leagueId: number;
  draftId: number;
  draftEvent: number;
  /**
   * The choice's element resolved to its stable code, or null when the
   * element lookup cannot name it. Null drops the row rather than storing a
   * pick that can never join — see `toDraftPickRow`.
   */
  elementCode: ElementCode | null | undefined;
};

type OwnershipSnapshotContext = {
  leagueId: number;
  gameweek: number;
  /**
   * The status row's element resolved to its stable code, or null when the
   * element lookup cannot name it. Null drops the row: `element_code` is the
   * snapshot key, and a row keyed on nothing answers no question.
   */
  elementCode: ElementCode | null | undefined;
  /**
   * The owner's `entry_id` resolved against the same run's league entries, or
   * null for a free agent — and for an owned element whose entry appears in
   * no entry list, where keeping the season-scoped id while resolving nothing
   * is the honest row. Resolved by the caller so this module never fetches.
   */
  ownerLeagueEntry: LeagueEntryId | null | undefined;
};

/**
 * Which draft a gameweek attributes to: the draft with the greatest `event`
 * at or below the gameweek.
 *
 * Returns null when no draft qualifies — an empty list, or a gameweek below
 * the earliest draft event — and callers treat that as unattributable rather
 * than throwing. Defaulting to the first draft would silently attribute
 * pre-draft gameweeks to a draft that had not happened.
 *
 * Input order is irrelevant; the comparison is on `event`, never position.
 * Do not read `drafts[0]` — see `agents/API.md`.
 */
export function draftForGameweek(
  drafts: readonly DraftInfo[],
  gameweek: number,
): DraftInfo | null {
  let winner: DraftInfo | null = null;

  for (const draft of drafts) {
    if (draft.event > gameweek) continue;
    if (winner !== null && draft.event <= winner.event) continue;
    winner = draft;
  }

  return winner;
}

/**
 * One draft choice plus its resolved codes to a draft pick fact.
 *
 * Returns null when the element has no resolvable code. A pick stored with a
 * null code could never join at render time — every read joins on stable
 * codes — so the seed set drops it instead of persisting a row that reads as
 * coverage while answering nothing. No derived values: every column is the
 * choice's own field or an already-resolved identity.
 */
export function toDraftPickRow(
  choice: DraftChoice,
  context: DraftPickContext,
): NewDraftPickRow | null {
  if (context.elementCode == null) return null;

  return {
    leagueId: context.leagueId,
    draftId: context.draftId,
    draftIndex: choice.index,
    draftEvent: context.draftEvent,
    round: choice.round,
    pick: choice.pick,
    entry: choice.entry,
    elementId: choice.element,
    elementCode: context.elementCode,
    wasAuto: choice.was_auto,
    secondsToPick: choice.seconds_to_pick,
  };
}

/**
 * One draft's choices to their rows, dropping choices whose element has no
 * resolvable code rather than storing them with a null key.
 *
 * The caller passes only the choices belonging to this draft, and decides
 * whether a shortened set may be stored at all — see `planDraftSeeds`, which
 * never lets one through.
 */
export function toDraftPickRows(
  choices: readonly DraftChoice[],
  context: {
    leagueId: number;
    draftId: number;
    draftEvent: number;
    codeByElement: ReadonlyMap<ElementId, ElementCode>;
  },
): NewDraftPickRow[] {
  return choices.flatMap((choice) => {
    const row = toDraftPickRow(choice, {
      leagueId: context.leagueId,
      draftId: context.draftId,
      draftEvent: context.draftEvent,
      elementCode: context.codeByElement.get(choice.element) ?? null,
    });

    return row === null ? [] : [row];
  });
}

/**
 * One element-status row plus its resolved owner to an ownership snapshot
 * fact.
 *
 * An unowned element snapshots with both owner columns null — a free agent
 * is a fact, not a gap. An owned element keeps its season-scoped `entry_id`
 * as `ownerEntry` whatever the entries list says; only the resolved
 * `ownerLeagueEntry` may be null, when the entry appears in no entry list.
 * `element-status` reflects the present, so the caller snapshots only newly
 * finalised gameweeks — re-reading present ownership against an old gameweek
 * would misattribute, and no mapping helper can guard against being called
 * with the wrong week.
 */
export function toOwnershipSnapshotRow(
  status: ElementStatus,
  context: OwnershipSnapshotContext,
): NewOwnershipSnapshotRow | null {
  if (context.elementCode == null) return null;

  return {
    leagueId: context.leagueId,
    gameweek: context.gameweek,
    elementCode: context.elementCode,
    elementId: status.element,
    ownerEntry: status.owner,
    ownerLeagueEntry:
      status.owner === null ? null : (context.ownerLeagueEntry ?? null),
  };
}

/**
 * Resolve a payload's elements to their stable codes, dropping whatever the
 * lookup cannot name.
 *
 * One place for the loop both cron lineage steps ran inline: the seed step
 * over choices and the snapshot step over element-status build the same map
 * from the same callback, and an unresolvable element is dropped from the
 * seed set in both rather than stored with a null code.
 */
export function buildCodeByElement(
  elements: readonly ElementId[],
  codeOf: (element: ElementId) => ElementCode | null,
): Map<ElementId, ElementCode> {
  const codeByElement = new Map<ElementId, ElementCode>();

  for (const element of elements) {
    const code = codeOf(element);
    if (code !== null) codeByElement.set(element, code);
  }

  return codeByElement;
}

/**
 * How far behind the live gameweek auto-retry still reaches.
 *
 * A coinciding lineage failure — the writes succeeded but the snapshots did
 * not — leaves the next run an empty diff, so coverage derives from stored
 * minus snapshotted rather than from one run's diff. The window bounds that
 * derivation, and the bound is correctness, not preference: `element-status`
 * reflects the present, so snapshotting a long-settled week would freeze
 * today's ownership as its settlement fact. Pre-feature weeks (finalised
 * before snapshots existed) are therefore never due — their absence is
 * honest. Two gameweeks is roughly two weeks of element-status outage while
 * the rest of the sync succeeds; past that the gap stays visible instead of
 * going wrong quietly. Tune here, not at the call site.
 */
export const SNAPSHOT_RETRY_WINDOW_GAMEWEEKS = 2;

/**
 * Which finalised gameweeks still need an ownership snapshot.
 *
 * Always the weeks this run newly stored (fresh, present-tense ownership
 * applies), plus any finalised-but-unsnapshotted week inside the retry
 * window above. Weeks already snapshotted are never due — snapshot writes
 * are first-write-wins, so re-covering one stores nothing and must not read
 * as a failure.
 */
export function snapshotDueGameweeks(args: {
  finalised: readonly number[];
  snapshotted: readonly number[];
  newlyStored: readonly number[];
  currentGameweek: number;
}): number[] {
  const snapshottedSet = new Set(args.snapshotted);
  const due = new Set<number>();

  for (const gameweek of args.newlyStored) {
    if (!snapshottedSet.has(gameweek)) due.add(gameweek);
  }

  for (const gameweek of args.finalised) {
    if (
      !snapshottedSet.has(gameweek) &&
      gameweek <= args.currentGameweek &&
      args.currentGameweek - gameweek <= SNAPSHOT_RETRY_WINDOW_GAMEWEEKS
    ) {
      due.add(gameweek);
    }
  }

  return [...due].sort((a, b) => a - b);
}

/**
 * An element-status payload to its snapshot rows for one gameweek.
 *
 * Owner resolution is a lookup against the same run's league entries, passed
 * in — this module never fetches. A free agent resolves to null without
 * touching the map; an owner absent from the map keeps its `entry_id` with a
 * null league entry rather than dropping the row.
 */
export function toOwnershipSnapshotRows(
  statuses: readonly ElementStatus[],
  context: {
    leagueId: number;
    gameweek: number;
    codeByElement: ReadonlyMap<ElementId, ElementCode>;
    leagueEntryByEntry: ReadonlyMap<EntryId, LeagueEntryId>;
  },
): NewOwnershipSnapshotRow[] {
  return statuses.flatMap((status) => {
    const row = toOwnershipSnapshotRow(status, {
      leagueId: context.leagueId,
      gameweek: context.gameweek,
      elementCode: context.codeByElement.get(status.element) ?? null,
      ownerLeagueEntry:
        status.owner === null
          ? null
          : (context.leagueEntryByEntry.get(status.owner) ?? null),
    });

    return row === null ? [] : [row];
  });
}

/**
 * The draft whose picks current ownership started from: the completed draft
 * with the latest `event`, or null before any has completed.
 *
 * Not `draftForGameweek(drafts, currentGameweek)`. The re-draft completes
 * before its own gameweek starts, and squads change the moment it does.
 */
export function draftInForce(drafts: readonly DraftInfo[]): DraftInfo | null {
  return draftForGameweek(
    drafts.filter((draft) => Boolean(draft.draft_completed)),
    Number.POSITIVE_INFINITY,
  );
}

/**
 * Whether present-tense ownership can still speak for a gameweek.
 *
 * A draft resets every squad, so once a later one has started, ownership says
 * nothing about a gameweek played before it. Snapshotting it then would freeze
 * February's squads as an earlier week's fact.
 */
export function ownershipSpeaksFor(
  drafts: readonly DraftInfo[],
  gameweek: number,
): boolean {
  const played = draftForGameweek(drafts, gameweek);

  if (played === null) return false;

  return !drafts.some(
    (draft) => draft.draft_started && draft.event > played.event,
  );
}

export interface DraftSeedPlan {
  /** Drafts whose whole record is ready to store. */
  seeds: { draftId: number; rows: NewDraftPickRow[] }[];
  /** Drafts upstream holds no choices for. Nothing to do, and not a failure. */
  empty: number[];
  /** Drafts whose choices are there but cannot be stored whole. */
  refused: { draftId: number; reason: string }[];
  /** Choices naming no draft, which are attributed to none. */
  unattributed: number;
}

/**
 * Which drafts to seed now, and with what.
 *
 * The seed is first write wins and a seeded draft id is never revisited, so a
 * partial record would be frozen for good. A draft is therefore stored whole
 * or not at all: it must have completed, every choice must resolve to a code,
 * and every league entry must hold the same number of picks.
 *
 * Each draft is judged on its own choices, so one that can no longer be seeded
 * never blocks another.
 */
export function planDraftSeeds(args: {
  leagueId: number;
  drafts: readonly DraftInfo[];
  choices: readonly DraftChoice[];
  seededDraftIds: ReadonlySet<number>;
  entries: readonly EntryId[];
  codeByElement: ReadonlyMap<ElementId, ElementCode>;
}): DraftSeedPlan {
  const plan: DraftSeedPlan = {
    seeds: [],
    empty: [],
    refused: [],
    unattributed: args.choices.filter((choice) => choice.draft == null).length,
  };

  for (const draft of args.drafts) {
    if (!draft.draft_completed || args.seededDraftIds.has(draft.id)) continue;

    const choices = args.choices.filter((choice) => choice.draft === draft.id);

    if (choices.length === 0) {
      plan.empty.push(draft.id);
      continue;
    }

    const reason = refusalFor(choices, args.entries, args.codeByElement);

    if (reason !== null) {
      plan.refused.push({ draftId: draft.id, reason });
      continue;
    }

    plan.seeds.push({
      draftId: draft.id,
      rows: toDraftPickRows(choices, {
        leagueId: args.leagueId,
        draftId: draft.id,
        draftEvent: draft.event,
        codeByElement: args.codeByElement,
      }),
    });
  }

  return plan;
}

/** Why one draft's choices cannot be stored, or null if they can. */
function refusalFor(
  choices: readonly DraftChoice[],
  entries: readonly EntryId[],
  codeByElement: ReadonlyMap<ElementId, ElementCode>,
): string | null {
  const rounds = choices.length / entries.length;
  const whole =
    Number.isInteger(rounds) &&
    entries.every(
      (entry) =>
        choices.filter((choice) => choice.entry === entry).length === rounds,
    ) &&
    // The primary key: a repeated index would be dropped silently on insert.
    new Set(choices.map((choice) => choice.index)).size === choices.length;

  if (!whole) {
    return `${choices.length} choice(s) are not whole rounds for ${entries.length} entries`;
  }

  const unresolved = choices
    .filter((choice) => !codeByElement.has(choice.element))
    .map((choice) => choice.element);

  return unresolved.length > 0
    ? `no code for element(s) ${unresolved.join(', ')}`
    : null;
}

/**
 * The record of one draft, keyed by element: stored picks first, and the live
 * choices only while nothing is stored for it. Null when neither has it, which
 * means "not known", never "nobody was drafted".
 *
 * A live choice naming no draft is accepted only while a single draft has
 * completed, where there is nothing to confuse it with.
 */
export function draftRecord(args: {
  draft: DraftInfo;
  drafts: readonly DraftInfo[];
  stored: readonly DraftPickRow[];
  live: readonly DraftChoice[];
}): Map<ElementId, DraftChoice> | null {
  const { draft, drafts } = args;
  const stored = args.stored.filter((pick) => pick.draftId === draft.id);
  const onlyCompleted =
    drafts.filter((other) => other.draft_completed).length === 1;

  const choices: readonly DraftChoice[] =
    stored.length > 0
      ? stored.map((pick) => ({
          draft: pick.draftId,
          element: asElementId(pick.elementId),
          entry: asEntryId(pick.entry),
          round: pick.round,
          pick: pick.pick,
          index: pick.draftIndex,
          was_auto: pick.wasAuto,
          seconds_to_pick: pick.secondsToPick,
        }))
      : args.live.filter(
          (choice) =>
            choice.draft === draft.id ||
            (choice.draft == null && onlyCompleted),
        );

  return choices.length > 0
    ? new Map(choices.map((choice) => [choice.element, choice]))
    : null;
}

export type Acquisition =
  /** Drafted by this manager, and still theirs. */
  | { kind: 'drafted'; round: number; pick: number; wasAuto: boolean }
  /** Drafted by somebody else — so it changed hands. */
  | { kind: 'acquired'; draftedRound: number }
  /** Not taken in the draft: picked up from the free-agent pool. */
  | { kind: 'free-agent' }
  /** There is no record of the draft in force, so nothing can be said. */
  | { kind: 'unknown' };

/** How an owned element reached its owner, according to one draft's record. */
export function acquisitionFor(
  record: ReadonlyMap<ElementId, DraftChoice> | null,
  element: ElementId,
  owner: EntryId,
): Acquisition {
  if (record === null) return { kind: 'unknown' };

  const choice = record.get(element);

  if (!choice) return { kind: 'free-agent' };

  return choice.entry === owner
    ? {
        kind: 'drafted',
        round: choice.round,
        pick: choice.pick,
        wasAuto: choice.was_auto,
      }
    : { kind: 'acquired', draftedRound: choice.round };
}
