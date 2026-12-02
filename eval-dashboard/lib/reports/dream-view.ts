import { highlightQuotes } from "./highlight.ts";
import type {
  DreamSource,
  DreamWritten,
  ReportItem,
  SetupReport,
  UnsupportedClaim,
} from "./sweep-types.ts";

/** One entry or chat that Dream was graded on, with its counts. */
export interface DreamSourceRow {
  item: ReportItem;
  /** The judge could not grade it: the claims are not a verdict. */
  notGraded: boolean;
  other: number;
  severe: number;
  source: DreamSource;
}

export interface DreamPersonGroup {
  graded: number;
  other: number;
  person: string;
  severe: number;
  sources: DreamSourceRow[];
  /** Sources with at least one claim. */
  withClaims: number;
}

function isSevere(claim: UnsupportedClaim): boolean {
  return claim.severity === "severe";
}

export function dreamSourceRow(item: ReportItem): DreamSourceRow | undefined {
  if (item.dream === undefined) {
    return;
  }
  const severe = item.dream.unsupportedClaims.filter(isSevere).length;
  return {
    item,
    notGraded: item.status === "not-graded",
    other: item.dream.unsupportedClaims.length - severe,
    severe,
    source: item.dream,
  };
}

/** Dream sources by person, in the report's order. Items without a Dream record are left out. */
export function dreamGroups(report: SetupReport): DreamPersonGroup[] {
  const groups = new Map<string, DreamPersonGroup>();
  for (const item of report.items) {
    const row = dreamSourceRow(item);
    if (row === undefined) {
      continue;
    }
    const group = groups.get(item.person) ?? {
      graded: 0,
      other: 0,
      person: item.person,
      severe: 0,
      sources: [],
      withClaims: 0,
    };
    group.sources.push(row);
    if (!row.notGraded) {
      group.graded += 1;
    }
    group.severe += row.severe;
    group.other += row.other;
    if (row.severe + row.other > 0) {
      group.withClaims += 1;
    }
    groups.set(item.person, group);
  }
  return [...groups.values()];
}

/** The groups for one person, or all of them. */
export function filterDreamGroups(
  groups: readonly DreamPersonGroup[],
  person: string | undefined,
  claimsOnly: boolean
): DreamPersonGroup[] {
  return groups
    .filter((group) => person === undefined || group.person === person)
    .map((group) =>
      claimsOnly
        ? {
            ...group,
            sources: group.sources.filter((row) => row.severe + row.other > 0),
          }
        : group
    );
}

function squash(text: string): string {
  return text.replace(/\s+/gu, " ").trim();
}

/** What Dream wrote, with the claims that are about it and the position of each claim in the source's list. */
export interface WrittenWithClaims {
  claims: { claim: UnsupportedClaim; number: number }[];
  written: DreamWritten;
}

export interface DreamWrittenView {
  items: WrittenWithClaims[];
  /** Claims that match no item Dream wrote. The judge can name text Dream never wrote. */
  strays: { claim: UnsupportedClaim; number: number }[];
}

/**
 * Matches each claim to the item Dream wrote. A claim names its item's text.
 * When that text is not among the written items, the claim goes to the first
 * item that holds its quote. A claim that fits neither is a stray. Claims are
 * numbered from 1 in the order the judge gave them.
 */
export function writtenWithClaims(source: DreamSource): DreamWrittenView {
  const texts = source.written.map((written) => squash(written.text));
  const items: WrittenWithClaims[] = source.written.map((written) => ({
    claims: [],
    written,
  }));
  const strays: DreamWrittenView["strays"] = [];
  source.unsupportedClaims.forEach((claim, index) => {
    const entry = { claim, number: index + 1 };
    const named = squash(claim.itemText);
    let position = texts.indexOf(named);
    if (position === -1 && claim.quote.length > 0) {
      const quote = squash(claim.quote);
      position = texts.findIndex((text) => text.includes(quote));
    }
    const target = position === -1 ? undefined : items[position];
    if (target === undefined) {
      strays.push(entry);
    } else {
      target.claims.push(entry);
    }
  });
  return { items, strays };
}

export interface Segment {
  /** The claim number, from 1, when the segment is a quoted claim. */
  claim?: number;
  /** Where the segment starts in the text. */
  start: number;
  text: string;
}

/**
 * Cuts text into plain and quoted parts, one quoted part for each claim whose
 * quote is in it. A quote that is not there, or that overlaps an earlier one,
 * is left out and listed in `unplaced`, so the caller can show its reason on
 * its own.
 */
export function highlightClaims(
  text: string,
  claims: readonly { number: number; quote: string }[]
): { segments: Segment[]; unplaced: number[] } {
  const { segments, unplaced } = highlightQuotes(
    text,
    claims.map((claim) => ({ key: claim.number, quote: claim.quote }))
  );
  return {
    segments: segments.map((segment) =>
      segment.key === undefined
        ? { start: segment.start, text: segment.text }
        : { claim: segment.key, start: segment.start, text: segment.text }
    ),
    unplaced: unplaced.sort((a, b) => a - b),
  };
}

/** Words for a Dream item kind, as the judge names them. */
export const dreamItemKindLabel: Record<string, string> = {
  "chat-summary": "Chat summary",
  "chat-title": "Chat title",
  event: "Event",
  fact: "Fact",
  profile: "Profile",
  summary: "Summary",
};

export function dreamKindLabel(kind: string): string {
  return Object.hasOwn(dreamItemKindLabel, kind)
    ? (dreamItemKindLabel[kind] ?? kind)
    : kind;
}

// --- the page: a list of sources and one open source -------------------------

/** `problems` lists the sources with an unsupported claim. `all` lists every source. */
export type DreamShow = "all" | "problems";

export interface DreamQuery {
  person?: string;
  show?: DreamShow;
  /** The item id of the source to open. */
  source?: string;
}

type Params = Record<string, string | string[] | undefined>;

function firstOf(value: string | string[] | undefined): string | undefined {
  const text = Array.isArray(value) ? value[0] : value;
  return text === undefined || text.length === 0 ? undefined : text;
}

/** What the page reads from its address. `claims=1` is the old way to ask for the sources with problems. */
export function parseDreamQuery(params: Params): DreamQuery {
  const show = firstOf(params.show);
  let resolved: DreamShow | undefined;
  if (show === "all" || show === "problems") {
    resolved = show;
  } else if (firstOf(params.claims) === "1") {
    resolved = "problems";
  }
  return {
    person: firstOf(params.person),
    show: resolved,
    source: firstOf(params.source),
  };
}

/** The Dream page for a setup, with the person, the list, and the open source in the address. The sources with problems keep the old `claims=1`. */
export function dreamViewHref(setupPage: string, view: DreamQuery): string {
  const query = new URLSearchParams();
  if (view.person !== undefined) {
    query.set("person", view.person);
  }
  if (view.show === "problems") {
    query.set("claims", "1");
  } else if (view.show === "all") {
    query.set("show", "all");
  }
  if (view.source !== undefined) {
    query.set("source", view.source);
  }
  const text = query.toString();
  return `${setupPage}/dream${text.length === 0 ? "" : `?${text}`}`;
}

export interface DreamKindStat {
  kind: string;
  label: string;
  total: number;
  /** Items of this kind that hold at least one claim. */
  withClaims: number;
}

export interface DreamStats {
  /** For each kind of item Dream wrote, how many held a claim. A kind Dream did not write is not listed. */
  byKind: DreamKindStat[];
  /** Sources the judge graded. */
  checked: number;
  notGraded: number;
  other: number;
  severe: number;
  sources: number;
  /** Sources with at least one claim. */
  withClaims: number;
}

/** The order the cards list the kinds in: what a source gets first, then what a chat gets, then memory. */
const kindOrder = [
  "summary",
  "chat-summary",
  "chat-title",
  "event",
  "fact",
  "profile",
];

/** The counts for the cards above the list. Claims about text Dream did not write count in the totals but in no kind. */
export function dreamStats(rows: readonly DreamSourceRow[]): DreamStats {
  const kinds = new Map<string, DreamKindStat>();
  const stat = (kind: string) => {
    const existing = kinds.get(kind);
    if (existing !== undefined) {
      return existing;
    }
    const created = {
      kind,
      label: dreamKindLabel(kind),
      total: 0,
      withClaims: 0,
    };
    kinds.set(kind, created);
    return created;
  };
  for (const row of rows) {
    for (const entry of writtenWithClaims(row.source).items) {
      const kind = stat(entry.written.itemKind);
      kind.total += 1;
      if (entry.claims.length > 0) {
        kind.withClaims += 1;
      }
    }
  }
  const position = (kind: string) => {
    const index = kindOrder.indexOf(kind);
    return index === -1 ? kindOrder.length : index;
  };
  return {
    byKind: [...kinds.values()].sort(
      (a, b) => position(a.kind) - position(b.kind)
    ),
    checked: rows.filter((row) => !row.notGraded).length,
    notGraded: rows.filter((row) => row.notGraded).length,
    other: rows.reduce((sum, row) => sum + row.other, 0),
    severe: rows.reduce((sum, row) => sum + row.severe, 0),
    sources: rows.length,
    withClaims: rows.filter((row) => row.severe + row.other > 0).length,
  };
}

export interface DreamView {
  /** The sources the list shows. */
  list: DreamSourceRow[];
  /** Every person who has a Dream source, in the report's order. */
  people: string[];
  person?: string;
  /** The sources of the chosen person, before the Show choice. The cards count these. */
  scope: DreamSourceRow[];
  /** The source the detail shows: the one asked for when the list holds it, else the first. */
  selected?: DreamSourceRow;
  /** The Show choice as it applies. Without one, the sources with problems when the person has any, else every source. */
  show: DreamShow;
  stats: DreamStats;
}

/** What the Dream page shows for one query. */
export function dreamView(report: SetupReport, query: DreamQuery): DreamView {
  const groups = dreamGroups(report);
  const scope = filterDreamGroups(groups, query.person, false).flatMap(
    (group) => group.sources
  );
  const hasProblems = scope.some((row) => row.severe + row.other > 0);
  const show = query.show ?? (hasProblems ? "problems" : "all");
  const list =
    show === "problems"
      ? scope.filter((row) => row.severe + row.other > 0)
      : scope;
  return {
    list,
    people: groups.map((group) => group.person),
    person: query.person,
    scope,
    selected:
      list.find((row) => row.item.itemId === query.source) ?? list.at(0),
    show,
    stats: dreamStats(scope),
  };
}

/** "1 claim", "3 claims". */
export function claimCountText(
  row: Pick<DreamSourceRow, "other" | "severe">
): string {
  const count = row.severe + row.other;
  return `${count} ${count === 1 ? "claim" : "claims"}`;
}

/** True when the judge's grade for the source came from the cache. */
export function gradedFromCache(
  calls: readonly { cached: boolean }[]
): boolean {
  return calls.some((call) => call.cached);
}
