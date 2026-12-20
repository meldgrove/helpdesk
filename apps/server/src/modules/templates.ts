import { Hono } from "hono";
import { and, asc, desc, eq, isNull, or, sql } from "drizzle-orm";
import { templateKeySchema, templateSaveSchema, type TemplateList } from "@helpdesk/shared/api/templates";
import { conditionProblems } from "@helpdesk/shared/form";
import { getDb } from "../db/client";
import { categories, formVersions, templates } from "../db/schema";
import { audit } from "../core/audit";
import type { AppEnv } from "../http/env";
import { badRequest, conflict } from "../http/errors";
import { jsonBody, requireStaff, requireAdmin } from "../http/middleware";

const router = new Hono<AppEnv>();

router.get("/templates", async (c) => {
  const actor = requireStaff(c);
  const rows = await getDb()
    .select()
    .from(templates)
    .where(or(isNull(templates.ownerId), eq(templates.ownerId, actor.id)))
    .orderBy(asc(sql`${templates.definition}->>'name'`), asc(templates.id));
  return c.json({
    items: rows.map(({ ownerId, ...template }) => ({ ...template, personal: ownerId !== null })),
  } satisfies TemplateList);
});

const changed = () => conflict("This template changed. Reload and try again.", "template_changed");

for (const personal of [true, false]) {
  const path = personal ? "/templates/private" : "/templates/shared";
  const ownedBy = (id: string) => (personal ? eq(templates.ownerId, id) : isNull(templates.ownerId));
  router.post(path, async (c) => {
    const actor = personal ? requireStaff(c) : requireAdmin(c);
    const { previous, definition } = await jsonBody(c, templateSaveSchema);
    await getDb().transaction(async (tx) => {
      if (definition.kind === "checklist") {
        if (personal) throw badRequest("Checklists must be shared");
        if (definition.categoryId) {
          const [category] = await tx
            .select()
            .from(categories)
            .where(eq(categories.id, definition.categoryId));
          if (!category?.isActive) throw badRequest("Choose an active category");
        }
        if (definition.condition) {
          if (!definition.categoryId) throw badRequest("Choose a category for this condition");
          const [form] = await tx.select().from(formVersions).orderBy(desc(formVersions.version)).limit(1);
          const questions = new Map(
            form!.definition.pages.flatMap((page) => page.questions.map((q) => [q.id, q] as const)),
          );
          const [problem] = conditionProblems(definition.condition, questions, []);
          if (problem) throw badRequest(problem.message);
        }
      }
      const [saved] = previous
        ? await tx
            .update(templates)
            .set({ definition, revision: previous.revision + 1 })
            .where(
              and(
                eq(templates.id, previous.id),
                ownedBy(actor.id),
                eq(templates.revision, previous.revision),
              ),
            )
            .returning()
        : await tx
            .insert(templates)
            .values({ definition, ownerId: personal ? actor.id : null })
            .returning();
      if (!saved) throw changed();
      if (!personal)
        await audit(tx, actor, {
          action: previous ? "template.updated" : "template.created",
          entityType: "template",
          entityId: saved.id,
          summary: `${previous ? "Updated" : "Added"} a shared ${definition.kind} template`,
        });
    });
    return c.json({ ok: true });
  });
  router.post(path + "/delete", async (c) => {
    const actor = personal ? requireStaff(c) : requireAdmin(c);
    const { id, revision } = await jsonBody(c, templateKeySchema);
    await getDb().transaction(async (tx) => {
      const [deleted] = await tx
        .delete(templates)
        .where(and(eq(templates.id, id), ownedBy(actor.id), eq(templates.revision, revision)))
        .returning();
      if (!deleted) throw changed();
      if (!personal)
        await audit(tx, actor, {
          action: "template.deleted",
          entityType: "template",
          entityId: id,
          summary: `Deleted a shared ${deleted.definition.kind} template`,
        });
    });
    return c.json({ ok: true });
  });
}

export default router;
