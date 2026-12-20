import { isNull, asc } from "drizzle-orm";
import {
  conditionMatches,
  conditionProblems,
  type FormDefinition,
  type Answers,
  type VisiblePage,
} from "@helpdesk/shared/form";
import type { Checklist } from "@helpdesk/shared/api/templates";
import type { DbOrTx } from "../db/client";
import { templates } from "../db/schema";

/** Copy matching items at submission time. Later template edits never change a ticket. */
export async function initialChecklist(
  db: DbOrTx,
  categoryId: string,
  form?: { definition: FormDefinition; visible: VisiblePage[]; values: Answers },
): Promise<Checklist> {
  const rows = await db
    .select({ definition: templates.definition })
    .from(templates)
    .where(isNull(templates.ownerId))
    .orderBy(asc(templates.id));
  const questions = new Map(
    form?.definition.pages.flatMap((page) => page.questions.map((q) => [q.id, q] as const)),
  );
  const visible = new Map(form?.visible.flatMap((page) => page.questions.map((q) => [q.id, q] as const)));
  return rows.flatMap(({ definition }) => {
    if (definition.kind !== "checklist" || definition.categoryId !== categoryId) return [];
    // Skip rules that refer to questions or choices removed since the template was saved.
    if (
      definition.condition &&
      (!form ||
        conditionProblems(definition.condition, questions, []).length ||
        !conditionMatches(definition.condition, visible, form.values))
    )
      return [];
    return definition.items.map((text) => ({ text, done: false }));
  });
}
