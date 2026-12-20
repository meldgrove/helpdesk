import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ListChecks, Plus, X } from "lucide-react";
import { Button } from "@meldgrove/ui/button";
import { Card, CardHeader, CardTitle, CardContent } from "@meldgrove/ui/card";
import { Checkbox } from "@meldgrove/ui/checkbox";
import { ConfirmDialog } from "@meldgrove/ui/confirm-dialog";
import { Input } from "@meldgrove/ui/input";
import { NativeSelect, NativeSelectOption } from "@meldgrove/ui/native-select";
import { isClosed, type Status } from "@helpdesk/shared/tickets";
import type { Checklist } from "@helpdesk/shared/api/templates";
import type { TicketDetail, TicketSummary } from "@helpdesk/shared/api/tickets";
import { templatesQuery } from "../templates/api";
import { useUpdateTicket } from "./api";

/** Shared by card menu moves, drag and drop, and the detail page. */
export function useCheckBeforeClosing() {
  const [pending, setPending] = useState<{ number: number; proceed: () => void } | null>(null);
  function check(ticket: TicketSummary, status: Status, proceed: () => void) {
    if (
      isClosed(status) &&
      !isClosed(ticket.status) &&
      ticket.progress &&
      ticket.progress.done < ticket.progress.total
    ) {
      setPending({ number: ticket.number, proceed });
    } else proceed();
  }
  const dialog = (
    <ConfirmDialog
      open={!!pending}
      onOpenChange={(open) => {
        if (!open) setPending(null);
      }}
      title={`Close #${pending?.number} with unfinished tasks?`}
      description="Some checklist items are still open."
      confirmLabel="Close anyway"
      onConfirm={() => {
        pending?.proceed();
        setPending(null);
      }}
    />
  );
  return { check, dialog };
}

type Edit = { revision: number; items: Checklist };
export function TicketChecklist({ ticket }: { ticket: TicketDetail }) {
  const [edit, setEdit] = useState<Edit | null>(null);
  const templates = useQuery({ ...templatesQuery, enabled: !!edit });
  const update = useUpdateTicket();
  const items = edit?.items ?? ticket.checklist;
  const save = (checklist: Checklist) =>
    update.mutate(
      { number: ticket.number, revision: edit?.revision ?? ticket.revision, change: { checklist } },
      { onSuccess: () => setEdit(null) },
    );
  const setItems = (items: Checklist) => setEdit({ items, revision: edit?.revision ?? ticket.revision });
  const lists =
    templates.data?.items.flatMap((t) =>
      t.definition.kind === "checklist" ? [{ id: t.id, ...t.definition }] : [],
    ) ?? [];
  const done = items.filter((item) => item.done).length;
  if (!edit && !items.length)
    return (
      <Button variant="outline" className="justify-self-start" onClick={() => setItems([])}>
        <ListChecks />
        Add checklist
      </Button>
    );
  return (
    <Card className="gap-3">
      <CardHeader className="flex items-center justify-between gap-2">
        <CardTitle className="flex items-center gap-2">
          Checklist{" "}
          <span className="text-muted-foreground text-sm font-normal tabular-nums">
            {done}/{items.length}
          </span>
        </CardTitle>
        {!edit ? (
          <Button size="sm" variant="outline" disabled={update.isPending} onClick={() => setItems(items)}>
            Edit checklist
          </Button>
        ) : null}
      </CardHeader>
      <CardContent className="grid gap-3">
        {edit ? (
          <NativeSelect
            aria-label="Add from template"
            value=""
            disabled={update.isPending || !lists.length}
            onChange={(event) => {
              const list = lists.find((item) => item.id === event.target.value);
              if (list) setItems([...items, ...list.items.map((text) => ({ text, done: false }))]);
            }}
          >
            <NativeSelectOption value="">
              {templates.isError
                ? "Could not load templates"
                : templates.isPending
                  ? "Loading templates…"
                  : lists.length
                    ? "Add from template…"
                    : "No checklist templates"}
            </NativeSelectOption>
            {lists.map((list) => (
              <NativeSelectOption value={list.id} key={list.id}>
                {list.name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        ) : null}
        {items.map((item, index) => (
          <div key={index} className="flex min-w-0 items-center gap-2">
            {edit ? (
              <>
                <Input
                  aria-label={"Task " + (index + 1)}
                  maxLength={200}
                  disabled={update.isPending}
                  value={item.text}
                  onChange={(event) =>
                    setItems(
                      items.map((entry, i) => (i === index ? { ...entry, text: event.target.value } : entry)),
                    )
                  }
                />
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={"Remove task " + (index + 1)}
                  disabled={update.isPending}
                  onClick={() => setItems(items.filter((_, i) => i !== index))}
                >
                  <X />
                </Button>
              </>
            ) : (
              <label className="flex min-w-0 cursor-pointer items-start gap-2 text-sm">
                <Checkbox
                  className="mt-0.5"
                  checked={item.done}
                  disabled={update.isPending}
                  onCheckedChange={(value) =>
                    save(items.map((entry, i) => (i === index ? { ...entry, done: value === true } : entry)))
                  }
                />
                <span
                  className={
                    item.done
                      ? "text-muted-foreground line-through break-words min-w-0"
                      : "break-words min-w-0"
                  }
                >
                  {item.text}
                </span>
              </label>
            )}
          </div>
        ))}
        {edit ? (
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              className="mr-auto"
              variant="ghost"
              disabled={update.isPending}
              onClick={() => setItems([...items, { text: "", done: false }])}
            >
              <Plus />
              Add task
            </Button>
            <Button size="sm" variant="outline" disabled={update.isPending} onClick={() => setEdit(null)}>
              Cancel
            </Button>
            <Button
              size="sm"
              disabled={update.isPending || items.some((item) => !item.text.trim())}
              onClick={() => save(items)}
            >
              Save checklist
            </Button>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
