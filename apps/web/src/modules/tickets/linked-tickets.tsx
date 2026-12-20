import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Unlink, Link2 } from "lucide-react";
import { toast } from "sonner";
import {
  linkKindSchema,
  type LinkKind,
  type LinkChange,
  type TicketDetail,
} from "@helpdesk/shared/api/tickets";
import { Button } from "@meldgrove/ui/button";
import { Input } from "@meldgrove/ui/input";
import { NativeSelect, NativeSelectOption } from "@meldgrove/ui/native-select";
import { api, errorMessage } from "@/lib/api";
import { useStatusLabel } from "@/lib/labels";
import { ticketKeys, TICKET_WRITES } from "./api";

const labels: Record<LinkKind, string> = {
  related: "Related to",
  duplicate: "Duplicate of",
  original: "Duplicated by",
  parent: "Parent of",
  child: "Child of",
};

export function LinkedTickets({ ticket }: { ticket: TicketDetail }) {
  const [adding, setAdding] = useState(false);
  const [kind, setKind] = useState<LinkKind>("related");
  const client = useQueryClient();
  const status = useStatusLabel();
  const update = useMutation({
    scope: TICKET_WRITES,
    mutationFn: (input: LinkChange) => api.post<TicketDetail>(`/tickets/${ticket.number}/links`, input),
    onSuccess: (detail) => {
      client.setQueryData(ticketKeys.detail(detail.number), detail);
      setAdding(false);
    },
    onError: (error) => toast.error(errorMessage(error)),
    onSettled: (_, error, input) => {
      if (error) void client.invalidateQueries({ queryKey: ticketKeys.detail(ticket.number) });
      void client.invalidateQueries({ queryKey: ticketKeys.detail(input.number) });
      void client.invalidateQueries({ queryKey: ticketKeys.lists });
      void client.invalidateQueries({ queryKey: ticketKeys.boards });
    },
  });
  return (
    <section className="bg-card mt-3 grid gap-3 rounded-lg border p-4 text-sm shadow-xs">
      <div className="flex items-center justify-between">
        <h2 className="font-medium">Linked tickets</h2>
        {!adding ? (
          <Button variant="outline" size="sm" onClick={() => setAdding(true)}>
            <Link2 />
            Link ticket
          </Button>
        ) : null}
      </div>
      {ticket.links.map((link) => (
        <div key={link.number} className="flex min-w-0 items-center gap-2">
          <div className="min-w-0 flex-1">
            <p className="text-muted-foreground text-xs">
              {labels[link.kind]} · {status(link.status)}
            </p>
            <Link
              to="/tickets/$number"
              params={{ number: String(link.number) }}
              className="break-words underline underline-offset-2"
            >
              #{link.number} {link.title}
            </Link>
          </div>
          <Button
            variant="ghost"
            size="icon"
            disabled={update.isPending}
            aria-label={"Unlink ticket #" + link.number}
            onClick={() => update.mutate({ number: link.number, kind: null, revision: ticket.revision })}
          >
            <Unlink />
          </Button>
        </div>
      ))}
      {adding ? (
        <form
          className="grid gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            const number = Number(
              String(new FormData(event.currentTarget).get("number")).trim().replace(/^#/, ""),
            );
            update.mutate({ kind, number, revision: ticket.revision });
          }}
        >
          <NativeSelect
            aria-label="This ticket is"
            value={kind}
            onChange={(event) => setKind(linkKindSchema.parse(event.target.value))}
          >
            {linkKindSchema.options.map((value) => (
              <NativeSelectOption key={value} value={value}>
                {labels[value]}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <Input
            name="number"
            aria-label="Ticket number"
            required
            inputMode="numeric"
            pattern="#?[1-9][0-9]{0,9}"
            placeholder="Ticket number"
          />
          <div className="flex justify-end gap-2">
            <Button variant="ghost" type="button" size="sm" onClick={() => setAdding(false)}>
              Cancel
            </Button>
            <Button size="sm" disabled={update.isPending}>
              Add link
            </Button>
          </div>
        </form>
      ) : null}
    </section>
  );
}
