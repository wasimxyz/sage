import { type KeyboardEvent, memo, useCallback, useMemo } from "react";
import type { JournalEntryMeta } from "@/bridge";
import {
  ListEmpty,
  ListRow,
  ListRows,
  ListRowsSkeleton,
  useAgeGroups,
} from "@/components/list-row";
import { ContextMenuItem } from "@/components/ui/context-menu";
import { useAppearingIds } from "@/hooks/use-appearing-ids";
import { focusNeighborRow, isDeleteKey } from "@/lib/row-keys";

function entryDay(entry: JournalEntryMeta): string {
  return entry.date;
}

/** The journal's entries in the sidebar, under the day each is for. */
export function EntriesList({
  entries,
  selectedId,
  loading,
  onDelete,
  onSelect,
}: {
  entries: JournalEntryMeta[];
  selectedId: number | null;
  loading: boolean;
  onDelete: (id: number) => void;
  onSelect: (id: number) => void;
}) {
  const ids = useMemo(() => entries.map((entry) => entry.id), [entries]);
  const appearing = useAppearingIds(ids);
  const groups = useAgeGroups(entries, entryDay);
  if (loading) {
    return <ListRowsSkeleton label="Loading journal entries" />;
  }

  // The list stays mounted when the last row goes, so that row can finish
  // leaving. The empty line shows beside it.
  return (
    <>
      <ListRows label="Journal entries">
        {groups.flatMap((group, index) => [
          <ListRow.Heading first={index === 0} key={`day-${group.label}`}>
            {group.label}
          </ListRow.Heading>,
          ...group.rows.map((entry) => (
            <EntryRow
              animateIn={appearing.has(entry.id)}
              entry={entry}
              key={entry.id}
              onDelete={onDelete}
              onSelect={onSelect}
              selected={entry.id === selectedId}
            />
          )),
        ])}
      </ListRows>
      {entries.length === 0 ? <ListEmpty>No entries yet.</ListEmpty> : null}
    </>
  );
}

function EntryRowView({
  animateIn,
  entry,
  selected,
  onDelete,
  onSelect,
}: {
  animateIn: boolean;
  entry: JournalEntryMeta;
  selected: boolean;
  onDelete: (id: number) => void;
  onSelect: (id: number) => void;
}) {
  const handleClick = useCallback(() => {
    onSelect(entry.id);
  }, [entry.id, onSelect]);

  const handleDelete = useCallback(() => {
    onDelete(entry.id);
  }, [entry.id, onDelete]);

  // ⌘⌫ deletes, as in Finder. Focus moves to a neighboring row first.
  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLElement>) => {
      if (isDeleteKey(event)) {
        event.preventDefault();
        focusNeighborRow(event.currentTarget);
        onDelete(entry.id);
      }
    },
    [entry.id, onDelete]
  );

  return (
    <ListRow.Root animateIn={animateIn}>
      <ListRow.Trigger
        onClick={handleClick}
        onKeyDown={handleKeyDown}
        selected={selected}
      >
        <ListRow.Title>{entry.title}</ListRow.Title>
        <ListRow.Date date={entry.date} />
      </ListRow.Trigger>
      <ListRow.Menu>
        <ContextMenuItem onClick={handleDelete} variant="destructive">
          Delete
        </ContextMenuItem>
      </ListRow.Menu>
    </ListRow.Root>
  );
}

// Memoized: typing in the open entry changes the title and save label many
// times a second, and none of that should touch the rest of the list.
const EntryRow = memo(EntryRowView);
