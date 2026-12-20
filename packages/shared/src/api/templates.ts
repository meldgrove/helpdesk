import { z } from "zod";
import { conditionSchema } from "../form";
import { idSchema } from "./common";

const label = z.string().trim().min(1).max(200);
export const checklistSchema = z.array(z.object({ text: label, done: z.boolean() }));
export type Checklist = z.infer<typeof checklistSchema>;

export const replySchema = z.object({
  kind: z.literal("reply"),
  name: label,
  body: z.string().trim().min(1).max(10_000),
});
export const templateDefinitionSchema = z.discriminatedUnion("kind", [
  replySchema,
  z.object({
    kind: z.literal("checklist"),
    name: label,
    items: z.array(label).min(1).max(100),
    // No category means that staff apply the template manually.
    categoryId: idSchema.nullable(),
    condition: conditionSchema.nullable(),
  }),
]);
export type TemplateDefinition = z.infer<typeof templateDefinitionSchema>;
export const templateKeySchema = z.object({ id: idSchema, revision: z.number().int().positive() });
export const templateSaveSchema = z.object({
  previous: templateKeySchema.optional(),
  definition: templateDefinitionSchema,
});
export const templateSchema = templateKeySchema.extend({
  definition: templateDefinitionSchema,
  personal: z.boolean(),
});
export type Template = z.infer<typeof templateSchema>;
export type TemplateSave = z.infer<typeof templateSaveSchema>;
export const templateListSchema = z.object({ items: z.array(templateSchema) });
export type TemplateList = z.infer<typeof templateListSchema>;
