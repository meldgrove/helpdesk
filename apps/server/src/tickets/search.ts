import { sql, type SQL } from "drizzle-orm";
import type { BoardQuery } from "@helpdesk/shared/api/tickets";
import { ticketMessages, tickets, users } from "../db/schema";

const contains = (text: string) => `%${text.replace(/[\\%_]/g, (character) => `\\${character}`)}%`;

/**
 * Tickets that contain a text (in any case), or have it as their number.
 * Each place a text can be in is its own query, so that each uses its trigram
 * index: one condition over several tables would read every ticket.
 */
export function matchesText(q: string, scope: BoardQuery["scope"]): SQL {
  const pattern = contains(q);
  const number = /^#?(\d{1,9})$/.exec(q)?.[1];
  const fields = [
    sql`select ${tickets.id} from ${tickets} where ${tickets.title} ilike ${pattern}`,
    sql`select ${tickets.id} from ${tickets} where ${tickets.requesterId} in (
      select ${users.id} from ${users} where ${users.name} ilike ${pattern} or ${users.email} ilike ${pattern})`,
    ...(number
      ? [sql`select ${tickets.id} from ${tickets} where ${tickets.number} = ${Number(number)}`]
      : []),
  ];
  // The index has the answers as JSON text, so the first condition looks for the
  // text as JSON writes it (\" and \n). It may also find keys; the second decides.
  // Not for a Greek sigma: its lower case depends on the character before it,
  // which can differ between the JSON text and the answer.
  const indexed = /[Σσς]/.test(q)
    ? sql`true`
    : sql`${tickets.answers}::text ilike ${contains(JSON.stringify(q).slice(1, -1))}`;
  const answers = sql`select ${tickets.id} from ${tickets}
    where ${indexed}
      and exists(select 1 from jsonb_array_elements(${tickets.answers}) a
        left join lateral jsonb_array_elements_text(a->'display') d(value) on true
        where a->>'label' ilike ${pattern} or d.value ilike ${pattern})`;
  const visibility =
    scope === "notes"
      ? sql`and ${ticketMessages.visibility} = 'internal'`
      : scope === "replies"
        ? sql`and ${ticketMessages.visibility} = 'public'`
        : sql.empty();
  const messages = sql`select ${ticketMessages.ticketId} from ${ticketMessages}
    where ${ticketMessages.body} ilike ${pattern} ${visibility}`;
  const places =
    scope === "ticket"
      ? fields
      : scope === "answers"
        ? [answers]
        : scope
          ? [messages]
          : [...fields, answers, messages];
  return sql`${tickets.id} in (${sql.join(places, sql` union all `)})`;
}
