import {
  and,
  asc,
  between,
  count,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  lte,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type {
  Answer,
  Board,
  BoardQuery,
  Message,
  PersonRef,
  RequestDetail,
  RequestSummary,
  TicketDetail,
  TicketEvent,
  TicketSummary,
  ticketListQuerySchema,
} from "@helpdesk/shared/api/tickets";
import {
  BOARD_CLOSED_DAYS,
  CLOSED_STATUSES,
  requesterCanReply,
  STATUSES,
  statusSchema,
  urgencySchema,
  type Status,
} from "@helpdesk/shared/tickets";
import type { z } from "zod";
import { EVENT_KINDS, reverseLink, type ViewCounts } from "@helpdesk/shared/api/tickets";
import type { DbOrTx } from "../db/client";
import {
  attachments,
  categories,
  formVersions,
  mentions,
  ticketLinks,
  ticketEvents,
  ticketMessages,
  tickets,
  users,
} from "../db/schema";
import { toAttachment } from "../attachments/storage";
import type { UserPrincipal } from "../auth/principal";
import { iso, isoRequired } from "../modules/util";
import { identityRequestsOf } from "../identity/service";
import { matchesText } from "./search";

const requesters = alias(users, "requester");
const assignees = alias(users, "assignee");
const creators = alias(users, "creator");

const OPEN_LIMIT = 300;
const CLOSED_LIMIT = 50;

const messageCount = sql<number>`(select count(*) from ${ticketMessages} where ${ticketMessages.ticketId} = ${tickets.id})::int`;

// Built once: making them for every ticket took longer than loading the board.
const storedStatus = statusSchema.catch("new");
const storedUrgency = urgencySchema.catch("normal");

/** What a card or list row shows. Not the answers: they are most of a ticket's size. */
const summaryTicket = {
  id: tickets.id,
  number: tickets.number,
  title: tickets.title,
  status: tickets.status,
  urgency: tickets.urgency,
  categoryId: tickets.categoryId,
  requesterId: tickets.requesterId,
  assigneeId: tickets.assigneeId,
  dueDate: tickets.dueDate,
  createdAt: tickets.createdAt,
  updatedAt: tickets.updatedAt,
  closedAt: tickets.closedAt,
  revision: tickets.revision,
  checklist: tickets.checklist,
};

const summaryColumns = {
  ticket: summaryTicket,
  categoryName: categories.name,
  requesterName: requesters.name,
  requesterEmail: requesters.email,
  assigneeName: assignees.name,
  assigneeEmail: assignees.email,
  messageCount,
};

type SummaryRow = {
  ticket: Pick<typeof tickets.$inferSelect, keyof typeof summaryTicket>;
  categoryName: string | null;
  requesterName: string | null;
  requesterEmail: string | null;
  assigneeName: string | null;
  assigneeEmail: string | null;
  messageCount: number;
};

function ref(id: string | null, name: string | null, email: string | null): PersonRef | null {
  if (!id || email === null) return null;
  return { id, name: name?.trim() || email, email };
}

function toSummary(row: SummaryRow): TicketSummary {
  const ticket = row.ticket;
  return {
    id: ticket.id,
    number: ticket.number,
    title: ticket.title,
    status: storedStatus.parse(ticket.status),
    urgency: storedUrgency.parse(ticket.urgency),
    category:
      ticket.categoryId && row.categoryName ? { id: ticket.categoryId, name: row.categoryName } : null,
    requester: ref(ticket.requesterId, row.requesterName, row.requesterEmail),
    assignee: ref(ticket.assigneeId, row.assigneeName, row.assigneeEmail),
    dueDate: ticket.dueDate,
    createdAt: isoRequired(ticket.createdAt),
    updatedAt: isoRequired(ticket.updatedAt),
    closedAt: iso(ticket.closedAt),
    revision: ticket.revision,
    messageCount: row.messageCount,
    ...(ticket.checklist.length
      ? {
          progress: {
            done: ticket.checklist.filter((item) => item.done).length,
            total: ticket.checklist.length,
          },
        }
      : {}),
  };
}

function baseSummaryQuery<T extends Record<string, SQL.Aliased>>(db: DbOrTx, extra: T) {
  return db
    .select({ ...summaryColumns, ...extra })
    .from(tickets)
    .leftJoin(categories, eq(categories.id, tickets.categoryId))
    .leftJoin(requesters, eq(requesters.id, tickets.requesterId))
    .leftJoin(assignees, eq(assignees.id, tickets.assigneeId));
}

const openTickets = inArray(
  tickets.status,
  STATUSES.filter((status) => !CLOSED_STATUSES.includes(status)),
);
const closedTickets = inArray(tickets.status, [...CLOSED_STATUSES]);

function viewConditions(userId: string, today?: string) {
  const mine = eq(tickets.assigneeId, userId);
  const overdue = sql`${tickets.dueDate} < ${today ?? sql`current_date`}`;
  const unanswered = sql`(select ${ticketMessages.fromRequester} from ${ticketMessages}
   where ${ticketMessages.ticketId}=${tickets.id} and ${ticketMessages.visibility}='public'
   order by ${ticketMessages.createdAt} desc limit 1)`;
  // An array, not a join or `exists`: PostgreSQL looks these few tickets up by
  // id and combines them with the open ones, instead of reading every ticket.
  const mentioned = sql`${tickets.id} = any(array(select ${ticketMessages.ticketId} from ${mentions}
   join ${ticketMessages} on ${ticketMessages.id}=${mentions.messageId}
   where ${mentions.userId}=${userId} and ${mentions.readAt} is null))`;
  return {
    mentioned,
    mine: and(openTickets, mine)!,
    unassigned: and(openTickets, isNull(tickets.assigneeId))!,
    overdue: and(openTickets, overdue)!,
    // Closing a ticket does not acknowledge another person's mention.
    attention: or(mentioned, and(openTickets, mine, or(eq(tickets.status, "new"), overdue, unanswered)))!,
  };
}

export async function viewCounts(db: DbOrTx, userId: string, today?: string): Promise<ViewCounts> {
  const conditions = viewConditions(userId, today);
  const total = (condition: SQL) => sql<number>`count(*) filter (where ${condition})::int`;
  const [counts] = await db
    .select({
      mine: total(conditions.mine),
      attention: total(conditions.attention),
      unassigned: total(conditions.unassigned),
      overdue: total(conditions.overdue),
    })
    .from(tickets)
    .where(or(openTickets, conditions.mentioned));
  return counts!;
}

/** Filters shared by the board and the list. */
function filters(query: BoardQuery, viewer: UserPrincipal): SQL[] {
  const where: SQL[] = [];
  if (query.view) where.push(viewConditions(viewer.id, query.today)[query.view]);
  if (query.categoryId) where.push(eq(tickets.categoryId, query.categoryId));
  if (query.urgency) where.push(eq(tickets.urgency, query.urgency));
  if (query.assignee === "me") where.push(eq(tickets.assigneeId, viewer.id));
  else if (query.assignee === "none") where.push(isNull(tickets.assigneeId));
  else if (query.assignee) where.push(eq(tickets.assigneeId, query.assignee));
  const q = query.q?.trim();
  if (q) where.push(matchesText(q, query.scope));
  return where;
}

/**
 * The matching tickets' ids, each with its place in its group and the group's
 * size. One pass over the matches gives both the rows to load and the total.
 */
function ranked(db: DbOrTx, where: SQL | undefined, order: SQL[], partition?: SQL) {
  const by = partition ? sql`partition by ${partition}` : sql.empty();
  return db
    .select({
      id: sql<string>`${tickets.id}`.as("ranked_id"),
      place: sql<number>`row_number() over (${by} order by ${sql.join(order, sql`, `)})`.as("place"),
      total: sql<number>`(count(*) over (${by}))::int`.as("total"),
    })
    .from(tickets)
    .where(where)
    .as("ranked");
}

/** Closed columns: closed last first. Open ones: as arranged, then oldest first. */
const boardOrder = [
  sql`case when ${closedTickets} then ${tickets.closedAt} end desc`,
  sql`${tickets.boardRank} asc nulls last`,
  asc(tickets.createdAt),
];

/** The board: one column per status; done and cancelled show recently closed tickets only. */
export async function loadBoard(db: DbOrTx, query: BoardQuery, viewer: UserPrincipal): Promise<Board> {
  const closedSince = new Date(Date.now() - BOARD_CLOSED_DAYS * 24 * 60 * 60_000);
  const shown =
    query.view === "attention"
      ? undefined
      : or(openTickets, and(closedTickets, gte(tickets.closedAt, closedSince)));
  const places = ranked(db, and(shown, ...filters(query, viewer)), boardOrder, sql`${tickets.status}`);
  const rows = await baseSummaryQuery(db, { total: places.total })
    .innerJoin(places, eq(places.id, tickets.id))
    .where(
      lte(
        places.place,
        sql`case when ${closedTickets} then ${CLOSED_LIMIT}::int else ${OPEN_LIMIT}::int end`,
      ),
    )
    .orderBy(asc(places.place));
  return {
    columns: STATUSES.map((status) => {
      const column = rows.filter((row) => row.ticket.status === status);
      return { status, tickets: column.map(toSummary), total: column[0]?.total ?? 0 };
    }),
  };
}

const URGENCY_ORDER = sql`case ${tickets.urgency} when 'very_urgent' then 0 when 'urgent' then 1 when 'normal' then 2 else 3 end`;

export async function listTickets(
  db: DbOrTx,
  query: z.infer<typeof ticketListQuerySchema>,
  viewer: UserPrincipal,
): Promise<{ items: TicketSummary[]; total: number }> {
  const where = filters(query, viewer);
  const status = query.status ?? (query.view === "attention" ? "all" : "open");
  if (status === "open") where.push(openTickets);
  else if (status === "closed") where.push(closedTickets);
  else if (status !== "all") where.push(eq(tickets.status, status));
  const order =
    query.sort === "created"
      ? [desc(tickets.createdAt)]
      : query.sort === "number"
        ? [desc(tickets.number)]
        : query.sort === "urgency"
          ? [URGENCY_ORDER, desc(tickets.updatedAt)]
          : [desc(tickets.updatedAt)];
  const countAll = async () => {
    const [total] = await db
      .select({ value: count() })
      .from(tickets)
      .where(and(...where));
    return total?.value ?? 0;
  };
  if (query.q?.trim()) {
    // A search costs more than sorting what it finds: run it once.
    const places = ranked(db, and(...where), order);
    const rows = await baseSummaryQuery(db, { total: places.total })
      .innerJoin(places, eq(places.id, tickets.id))
      .where(between(places.place, query.offset + 1, query.offset + query.limit))
      .orderBy(asc(places.place));
    // A page after the last one has no row that carries the total.
    const total = rows[0]?.total ?? (query.offset > 0 ? await countAll() : 0);
    return { items: rows.map(toSummary), total };
  }
  const [rows, total] = await Promise.all([
    baseSummaryQuery(db, {})
      .where(and(...where))
      .orderBy(...order)
      .limit(query.limit)
      .offset(query.offset),
    countAll(),
  ]);
  return { items: rows.map(toSummary), total };
}

async function attachmentsOf(db: DbOrTx, ticketId: string) {
  return db
    .select()
    .from(attachments)
    .where(eq(attachments.ticketId, ticketId))
    .orderBy(asc(attachments.createdAt));
}

function answersWithFiles(
  ticket: typeof tickets.$inferSelect,
  files: (typeof attachments.$inferSelect)[],
): Answer[] {
  const byId = new Map(files.map((file) => [file.id, file]));
  return ticket.answers.map((answer) => ({
    questionId: answer.questionId,
    label: answer.label,
    type: answer.type,
    display: answer.display,
    attachments: answer.attachmentIds
      .map((id) => byId.get(id))
      .filter((file): file is NonNullable<typeof file> => Boolean(file))
      .map(toAttachment),
  }));
}

function messagesOf(db: DbOrTx, ticketId: string, onlyPublic: boolean) {
  return db
    .select({ message: ticketMessages, name: users.name, email: users.email })
    .from(ticketMessages)
    .leftJoin(users, eq(users.id, ticketMessages.authorId))
    .where(
      and(
        eq(ticketMessages.ticketId, ticketId),
        ...(onlyPublic ? [eq(ticketMessages.visibility, "public")] : []),
      ),
    )
    .orderBy(asc(ticketMessages.createdAt));
}

function messagesWithFiles(
  rows: Awaited<ReturnType<typeof messagesOf>>,
  files: (typeof attachments.$inferSelect)[],
): Message[] {
  return rows.map(({ message, name, email }) => ({
    id: message.id,
    author: ref(message.authorId, name, email),
    visibility: message.visibility === "internal" ? "internal" : "public",
    fromRequester: message.fromRequester,
    body: message.body,
    createdAt: isoRequired(message.createdAt),
    attachments: files.filter((file) => file.messageId === message.id).map(toAttachment),
  }));
}

/** Everything staff see of a ticket. */
export async function loadTicketDetail(
  db: DbOrTx,
  number: number,
  viewerId: string,
): Promise<TicketDetail | null> {
  const [row] = await db
    .select({
      ...summaryColumns,
      ticket: tickets,
      creatorName: creators.name,
      creatorEmail: creators.email,
      version: formVersions.version,
    })
    .from(tickets)
    .leftJoin(categories, eq(categories.id, tickets.categoryId))
    .leftJoin(requesters, eq(requesters.id, tickets.requesterId))
    .leftJoin(assignees, eq(assignees.id, tickets.assigneeId))
    .leftJoin(creators, eq(creators.id, tickets.createdById))
    .leftJoin(formVersions, eq(formVersions.id, tickets.formVersionId))
    .where(eq(tickets.number, number));
  if (!row) return null;
  const ticket = row.ticket;
  const [files, messages, eventRows, identity, links, unread] = await Promise.all([
    attachmentsOf(db, ticket.id),
    messagesOf(db, ticket.id, false),
    db
      .select({ event: ticketEvents, name: users.name, email: users.email })
      .from(ticketEvents)
      .leftJoin(users, eq(users.id, ticketEvents.actorId))
      .where(eq(ticketEvents.ticketId, ticket.id))
      .orderBy(asc(ticketEvents.seq)),
    identityRequestsOf(db, ticket.id),
    db
      .select({
        first: ticketLinks.first,
        kind: ticketLinks.kind,
        number: tickets.number,
        title: tickets.title,
        status: tickets.status,
      })
      .from(ticketLinks)
      .innerJoin(
        tickets,
        sql`${tickets.number}=case when ${ticketLinks.first}=${number} then ${ticketLinks.second} else ${ticketLinks.first} end`,
      )
      .where(or(eq(ticketLinks.first, number), eq(ticketLinks.second, number)))
      .orderBy(asc(tickets.number)),
    db
      .select({ id: mentions.messageId })
      .from(mentions)
      .innerJoin(ticketMessages, eq(ticketMessages.id, mentions.messageId))
      .where(
        and(eq(ticketMessages.ticketId, ticket.id), eq(mentions.userId, viewerId), isNull(mentions.readAt)),
      ),
  ]);
  const events: TicketEvent[] = eventRows.flatMap(({ event, name, email }) => {
    const kind = (EVENT_KINDS as readonly string[]).includes(event.kind)
      ? (event.kind as TicketEvent["kind"])
      : null;
    if (!kind) return [];
    return [
      {
        id: event.id,
        actor: ref(event.actorId, name, email),
        kind,
        data: event.data,
        createdAt: isoRequired(event.createdAt),
      },
    ];
  });
  return {
    ...toSummary(row),
    source: ticket.source === "staff" ? "staff" : "form",
    createdBy: ref(ticket.createdById, row.creatorName, row.creatorEmail),
    formVersion: row.version ?? null,
    answers: answersWithFiles(ticket, files),
    messages: messagesWithFiles(messages, files),
    events,
    identityRequests: identity,
    checklist: ticket.checklist,
    links: links.map(({ first, kind, status, ...link }) => ({
      ...link,
      kind: first === number ? kind : reverseLink[kind],
      status: statusSchema.parse(status),
    })),
    unreadMentions: unread.map((row) => row.id),
  };
}

/** A requester's own tickets. */
export async function listRequests(
  db: DbOrTx,
  requesterId: string,
  query: { status: "open" | "closed" | "all"; limit: number; offset: number },
): Promise<{ items: RequestSummary[]; total: number }> {
  const where = and(
    eq(tickets.requesterId, requesterId),
    query.status === "open" ? openTickets : query.status === "closed" ? closedTickets : undefined,
  );
  const [rows, [total]] = await Promise.all([
    db
      .select({ ticket: summaryTicket, categoryName: categories.name })
      .from(tickets)
      .leftJoin(categories, eq(categories.id, tickets.categoryId))
      .where(where)
      .orderBy(desc(tickets.createdAt))
      .limit(query.limit)
      .offset(query.offset),
    db.select({ value: count() }).from(tickets).where(where),
  ]);
  return {
    items: rows.map(({ ticket, categoryName }) => requestSummary(ticket, categoryName)),
    total: total?.value ?? 0,
  };
}

function requestSummary(ticket: SummaryRow["ticket"], categoryName: string | null): RequestSummary {
  return {
    id: ticket.id,
    number: ticket.number,
    title: ticket.title,
    status: storedStatus.parse(ticket.status),
    category: categoryName,
    createdAt: isoRequired(ticket.createdAt),
    updatedAt: isoRequired(ticket.updatedAt),
    closedAt: iso(ticket.closedAt),
  };
}

/** What a requester sees of their own ticket: no internal notes, no activity. */
export async function loadRequestDetail(
  db: DbOrTx,
  requesterId: string,
  number: number,
): Promise<RequestDetail | null> {
  const [row] = await db
    .select({
      ticket: tickets,
      categoryName: categories.name,
      assigneeName: assignees.name,
      assigneeEmail: assignees.email,
    })
    .from(tickets)
    .leftJoin(categories, eq(categories.id, tickets.categoryId))
    .leftJoin(assignees, eq(assignees.id, tickets.assigneeId))
    .where(and(eq(tickets.number, number), eq(tickets.requesterId, requesterId)));
  if (!row) return null;
  const ticket = row.ticket;
  // Files of internal notes stay out: messages are public ones only, and answers name their own files.
  const [files, messages] = await Promise.all([
    attachmentsOf(db, ticket.id),
    messagesOf(db, ticket.id, true),
  ]);
  const status = storedStatus.parse(ticket.status) as Status;
  const canReply = requesterCanReply({ status, closedAt: ticket.closedAt });
  return {
    ...requestSummary(ticket, row.categoryName),
    urgency: storedUrgency.parse(ticket.urgency),
    assigneeName: ticket.assigneeId ? row.assigneeName?.trim() || row.assigneeEmail || null : null,
    answers: answersWithFiles(ticket, files),
    messages: messagesWithFiles(messages, files),
    canReply,
    replyReopens: canReply && status === "done",
  };
}
