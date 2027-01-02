import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useCardWindow } from "./use-card-window";

const ids = (count: number) => Array.from({ length: count }, (_, index) => `t${index + 1}`);
let reachEnd: () => void;
let visit = 0;

beforeEach(() => {
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
        reachEnd = () => callback([{ isIntersecting: true }]);
      }
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => vi.unstubAllGlobals());

function open(list: string[], activeId: string | null = null, place = `${visit++}:new`) {
  return renderHook(
    (props: { list: string[]; activeId: string | null }) => {
      const cards = useCardWindow(props.list, props.activeId, place);
      cards.endRef.current ??= document.createElement("span");
      return cards;
    },
    { initialProps: { list, activeId } },
  );
}

it("shows a short column whole", () => {
  const { result } = open(ids(12));
  expect(result.current.shown).toEqual(ids(12));
  expect(result.current.more).toBe(false);
});

it("shows more of a long column as its end comes near, until all cards are there", () => {
  const { result } = open(ids(40));
  expect(result.current.shown).toEqual(ids(12));
  act(() => reachEnd());
  expect(result.current.shown).toEqual(ids(36));
  act(() => reachEnd());
  expect(result.current.shown).toEqual(ids(40));
  expect(result.current.more).toBe(false);
});

it("keeps the dragged card rendered wherever it is in the column", () => {
  const { result, rerender } = open(ids(40), "t40");
  expect(result.current.shown).toEqual([...ids(12), "t40"]);
  rerender({ list: ids(40), activeId: "elsewhere" });
  expect(result.current.shown).toEqual(ids(12));
});

it("shows as many cards as before after going back to the board", () => {
  const first = open(ids(100), null, "back:new");
  act(() => reachEnd());
  first.unmount();
  expect(open(ids(100), null, "back:new").result.current.shown).toHaveLength(36);
  expect(open(ids(100), null, "back:in_progress").result.current.shown).toHaveLength(12);
});
