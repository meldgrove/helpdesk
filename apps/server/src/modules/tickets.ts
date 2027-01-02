import { Hono } from "hono";
import {
  boardQuerySchema,
  staffMessageSchema,
  linkChangeSchema,
  viewDateSchema,
  staffTicketCreateSchema,
  ticketListQuerySchema,
  ticketMoveSchema,
  ticketPatchSchema,
} from "@helpdesk/shared/api/tickets";
import { getDb } from "../db/client";
import { longJson } from "../http/compress";
import type { AppEnv } from "../http/env";
import { notFound } from "../http/errors";
import { idParam, jsonBody, numberParam, queryOf, requireStaff } from "../http/middleware";
import { viewCounts, listTickets, loadBoard, loadTicketDetail } from "../tickets/queries";
import {
  changeLink,
  readMention,
  addStaffMessage,
  createByStaff,
  moveTicket,
  updateTicket,
} from "../tickets/service";

/** Staff work on tickets: the board, the list, a ticket's page. */
const router = new Hono<AppEnv>();

router.get("/board", async (c) => {
  const viewer = requireStaff(c);
  return longJson(c, await loadBoard(getDb(), queryOf(c, boardQuerySchema), viewer));
});

router.get("/tickets", async (c) => {
  const viewer = requireStaff(c);
  return longJson(c, await listTickets(getDb(), queryOf(c, ticketListQuerySchema), viewer));
});

router.post("/tickets", async (c) => {
  const actor = requireStaff(c);
  const input = await jsonBody(c, staffTicketCreateSchema);
  return c.json(await createByStaff(actor, input), 201);
});

async function detail(number: number, viewerId: string) {
  const ticket = await loadTicketDetail(getDb(), number, viewerId);
  if (!ticket) throw notFound("Ticket not found");
  return ticket;
}

router.get("/tickets/:number", async (c) => {
  const actor = requireStaff(c);
  return longJson(c, await detail(numberParam(c), actor.id));
});

router.patch("/tickets/:number", async (c) => {
  const actor = requireStaff(c);
  const number = numberParam(c);
  await updateTicket(actor, number, await jsonBody(c, ticketPatchSchema));
  return c.json(await detail(number, actor.id));
});

router.post("/tickets/:number/move", async (c) => {
  const actor = requireStaff(c);
  const revision = await moveTicket(actor, numberParam(c), await jsonBody(c, ticketMoveSchema));
  return c.json({ revision });
});

router.post("/tickets/:number/messages", async (c) => {
  const actor = requireStaff(c);
  const number = numberParam(c);
  await addStaffMessage(actor, number, await jsonBody(c, staffMessageSchema));
  return c.json(await detail(number, actor.id), 201);
});

router.get("/ticket-views", async (c) => {
  const actor = requireStaff(c);
  return c.json(await viewCounts(getDb(), actor.id, queryOf(c, viewDateSchema).today));
});
router.post("/mentions/:id/read", async (c) => {
  const actor = requireStaff(c);
  await readMention(actor, idParam(c));
  return c.json({ ok: true });
});
router.post("/tickets/:number/links", async (c) => {
  const actor = requireStaff(c);
  const number = numberParam(c);
  await changeLink(actor, number, await jsonBody(c, linkChangeSchema));
  return c.json(await detail(number, actor.id));
});

export default router;
