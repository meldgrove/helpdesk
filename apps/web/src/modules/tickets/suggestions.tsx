import { useId, useState, useRef, type KeyboardEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@meldgrove/ui/button";
import { peopleQuery } from "@/components/person-picker";
import { useDebounced } from "@/hooks/use-debounced";
import { templatesQuery } from "../templates/api";
import { expandReply, type ReplyContext } from "../templates/placeholders";

export type Mention = { id: string; name: string; email: string };
type Option = { id: string; label: string; detail: string; value: string; person?: Mention };

export function useSuggestions(
  ticket: ReplyContext,
  internal: boolean,
  viewerId: string,
  insert: (value: string, person?: Mention) => void,
) {
  const id = useId();
  const ref = useRef<HTMLTextAreaElement>(null);
  const [trigger, setTrigger] = useState<{ start: number; end: number; q: string } | null>(null);
  const [selected, setSelected] = useState(0);
  const close = () => setTrigger(null);
  const detect = (el: HTMLTextAreaElement) => {
    const end = el.selectionStart;
    const before = el.value.slice(0, end);
    const match = (internal ? /(?:^|\s)(@([^@\s]{0,80}))$/ : /(::([^:\n]{0,80}))$/).exec(before);
    setTrigger(
      match && el.selectionEnd === end ? { start: end - match[1]!.length, end, q: match[2]!.trim() } : null,
    );
    setSelected(0);
  };
  const q = trigger?.q ?? "";
  const debounced = useDebounced(q, 150);
  const people = useQuery({ ...peopleQuery("staff", debounced), enabled: internal && !!trigger });
  const templates = useQuery({ ...templatesQuery, enabled: !internal && !!trigger });
  const options: Option[] = internal
    ? (debounced === q ? (people.data?.items.filter((person) => person.id !== viewerId) ?? []) : []).map(
        (person) => {
          const name = person.name.trim() || person.email;
          return {
            id: person.id,
            label: name,
            detail: person.email,
            value: "@" + name + " ",
            person: { id: person.id, name, email: person.email },
          };
        },
      )
    : (templates.data?.items ?? []).flatMap(({ id, definition, personal }) =>
        definition.kind === "reply" && definition.name.toLowerCase().includes(q.toLowerCase())
          ? [
              {
                id,
                label: definition.name,
                detail: (personal ? "Private · " : "Shared · ") + definition.body,
                value: expandReply(definition.body, ticket),
              },
            ]
          : [],
      );
  const choose = (option: Option) => {
    const el = ref.current;
    if (!el || !trigger) return;
    const text = el.value.slice(0, trigger.start) + option.value + el.value.slice(trigger.end);
    if (text.length > 10000) {
      toast.error("This would make your message too long.");
      return;
    }
    insert(text, option.person);
    close();
    const next = trigger.start + option.value.length;
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(next, next);
    });
  };
  const keyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!trigger || event.nativeEvent.isComposing) return false;
    if (["ArrowLeft", "ArrowRight", "Home", "End", "Tab"].includes(event.key)) {
      close();
      return false;
    }
    if (event.key === "Escape") close();
    else if (event.key === "Enter" && !event.shiftKey && options[selected]) choose(options[selected]);
    else if ((event.key === "ArrowDown" || event.key === "ArrowUp") && options.length) {
      const index = (selected + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length;
      setSelected(index);
      document.getElementById(id + index)?.scrollIntoView?.({ block: "nearest" });
    } else return false;
    event.preventDefault();
    return true;
  };
  const query = internal ? people : templates;
  const empty = query.isError
    ? "Could not load suggestions."
    : query.isPending || (internal && debounced !== q)
      ? "Loading…"
      : internal
        ? "No staff found."
        : "No matching reply templates.";
  const menu = trigger ? (
    <div
      role="listbox"
      id={id}
      aria-label={internal ? "Mention a colleague" : "Insert a reply"}
      className="bg-popover text-popover-foreground mt-1 max-h-56 overflow-y-auto rounded-md border p-1 shadow-sm"
    >
      {options.length === 0 ? (
        <p className="text-muted-foreground p-2 text-sm">{empty}</p>
      ) : (
        options.map((option, i) => (
          <Button
            id={id + i}
            key={option.id}
            type="button"
            tabIndex={-1}
            role="option"
            aria-selected={selected === i}
            variant={selected === i ? "secondary" : "ghost"}
            className="flex h-auto w-full flex-col items-start gap-0"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => choose(option)}
          >
            <span className="max-w-full truncate">{option.label}</span>
            <span className="text-muted-foreground max-w-full truncate text-xs font-normal">
              {option.detail}
            </span>
          </Button>
        ))
      )}
    </div>
  ) : null;
  return {
    ref,
    detect,
    keyDown,
    close,
    menu,
    attributes: trigger
      ? { "aria-controls": id, "aria-activedescendant": options[selected] ? id + selected : undefined }
      : {},
  };
}
