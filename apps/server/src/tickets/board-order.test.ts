import { describe, expect, it } from "vitest";
import { changedRanks } from "./board-order";

type Ranks = Record<string, number | null>;

/** The column after the move, as the board sorts it: by rank, without a rank last, then in the given order. */
function after(order: string, ranks: Ranks, moved: string) {
  const current = new Map(Object.entries(ranks));
  const changed = changedRanks([...order], current, moved);
  const rank = (id: string) => changed.get(id) ?? current.get(id) ?? Infinity;
  const column = [...current.keys()].sort((a, b) => (rank(a) === rank(b) ? 0 : rank(a) - rank(b))).join("");
  return { column, written: [...changed.keys()].join("") };
}

describe("changedRanks", () => {
  it("writes only the moved ticket in a ranked column", () => {
    const ranks = { a: 1, b: 2, c: 3, d: 4 };
    expect(after("adbc", ranks, "d")).toEqual({ column: "adbc", written: "d" });
    expect(after("dabc", ranks, "d")).toEqual({ column: "dabc", written: "d" });
    expect(after("bcda", ranks, "a")).toEqual({ column: "bcda", written: "a" });
  });

  it("writes nothing when the ticket is already in its place", () => {
    expect(after("abc", { a: 1, b: 2, c: 3 }, "b")).toEqual({ column: "abc", written: "" });
  });

  it("gives ranks to tickets without one only up to the moved ticket", () => {
    const ranks = { a: null, b: null, c: null, d: null };
    expect(after("dabc", ranks, "d")).toEqual({ column: "dabc", written: "d" });
    expect(after("adbc", ranks, "d")).toEqual({ column: "adbc", written: "ad" });
  });

  it("ranks a ticket that arrives from another column", () => {
    expect(after("x", { x: null }, "x")).toEqual({ column: "x", written: "x" });
    expect(after("axb", { a: 1, b: 2, x: null }, "x")).toEqual({ column: "axb", written: "x" });
    expect(after("abx", { a: 1, b: 2, x: null }, "x")).toEqual({ column: "abx", written: "x" });
  });

  it("stays next to the tickets the person saw when others are hidden", () => {
    // h and i are filtered out.
    expect(after("abx", { a: 1, b: 2, h: 3, x: null }, "x").column).toBe("abxh");
    expect(after("xab", { i: 1, a: 2, b: 3, x: null }, "x").column).toBe("ixab");
  });

  it("keeps a ticket someone else just moved to the top", () => {
    // Only b has a rank; the person moving c saw the column before b arrived.
    expect(after("ac", { a: null, b: 1, c: null }, "c").column).toBe("bac");
  });

  it("renumbers a column whose ranks contradict the order or leave no room", () => {
    expect(after("bacx", { a: 1, b: 2, c: 3, x: null }, "x").column).toBe("bacx");
    expect(after("abxc", { a: 1, b: 2, c: 2, x: null }, "x").column).toBe("abxc");
    expect(after("axb", { a: 1, b: 1 + Number.EPSILON, x: null }, "x").column).toBe("axb");
  });

  it("keeps the order through many moves to the same place", () => {
    let order = [..."abcdefgh"];
    const ranks = new Map<string, number | null>(order.map((id) => [id, null]));
    for (let move = 0; move < 500; move++) {
      const moved = order.at(-1)!;
      order = [order[0]!, moved, ...order.slice(1, -1)];
      for (const [id, rank] of changedRanks(order, ranks, moved)) ranks.set(id, rank);
      const rank = (id: string) => ranks.get(id) ?? Infinity;
      for (let i = 1; i < order.length; i++) {
        if (rank(order[i]!) !== Infinity) expect(rank(order[i - 1]!)).toBeLessThan(rank(order[i]!));
      }
    }
  });

  it("ignores tickets that left the column", () => {
    expect(after("agb", { a: 1, b: 2 }, "b").column).toBe("ab");
  });
});
