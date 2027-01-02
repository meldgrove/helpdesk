/**
 * The board ranks to write so that a column has the order a person gave it by
 * moving one ticket: usually only the moved ticket's, halfway between its new
 * neighbors. (A new rank is a new version of the whole row and its index
 * entries, so renumbering hundreds of tickets for each move is slow.)
 *
 * `current`: the rank of every ticket in the column, also of those the person
 * didn't see (filtered out, or beyond the board's limit); null sorts last.
 */
export function changedRanks(
  order: string[],
  current: ReadonlyMap<string, number | null>,
  moved: string,
): Map<string, number> {
  const column = [...new Set(order)].filter((id) => current.has(id));
  const at = column.indexOf(moved);
  const changed = new Map<string, number>();
  let previous: number | undefined;
  let next: number | undefined;
  let last: number | undefined;
  let unranked = false;
  // A ticket without a rank sorts after every ranked one, also after those the person didn't see.
  let highest = 0;
  for (const rank of current.values()) highest = Math.max(highest, rank ?? 0);
  for (const [index, id] of column.entries()) {
    if (id === moved) {
      previous = last;
      continue;
    }
    let rank = current.get(id) ?? null;
    if (rank === null) {
      // After the moved ticket, tickets without a rank can stay without one.
      if (index > at) {
        unranked = true;
        continue;
      }
      rank = ++highest;
      changed.set(id, rank);
    } else if (unranked || (last !== undefined && rank <= last)) {
      return renumbered(column, current);
    }
    if (index > at) next ??= rank;
    last = rank;
  }

  // At an end of what the person saw, stay next to that ticket: other tickets may follow.
  const shown = new Set(column);
  for (const [id, rank] of current) {
    if (rank === null || shown.has(id)) continue;
    if (previous !== undefined && rank > previous && (next === undefined || rank < next)) next = rank;
  }
  if (previous === undefined && next !== undefined) {
    for (const [id, rank] of current) {
      if (rank === null || shown.has(id) || rank >= next) continue;
      previous = Math.max(previous ?? rank, rank);
    }
  }

  const rank = current.get(moved) ?? null;
  const fits = (value: number) =>
    (previous === undefined || value > previous) && (next === undefined || value < next);
  if (rank !== null && fits(rank)) return changed;
  const between =
    previous === undefined
      ? next === undefined
        ? 1
        : next - 1
      : next === undefined
        ? previous + 1
        : (previous + next) / 2;
  // No number is left between the two after some fifty moves to the same place.
  if (!fits(between)) return renumbered(column, current);
  return changed.set(moved, between);
}

function renumbered(column: string[], current: ReadonlyMap<string, number | null>): Map<string, number> {
  return new Map(
    column.map((id, index) => [id, index + 1] as const).filter(([id, rank]) => current.get(id) !== rank),
  );
}
