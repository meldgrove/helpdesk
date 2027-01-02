import { useState, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { Plus, Pencil, Trash2 } from "lucide-react";
import {
  templateDefinitionSchema,
  type Template,
  type TemplateDefinition,
} from "@helpdesk/shared/api/templates";
import type { Form } from "@helpdesk/shared/api/form";
import { Button } from "@meldgrove/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@meldgrove/ui/card";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@meldgrove/ui/dialog";
import { ConfirmDialog } from "@meldgrove/ui/confirm-dialog";
import { Field, FieldLabel, FieldDescription } from "@meldgrove/ui/field";
import { Input } from "@meldgrove/ui/input";
import { NativeSelect, NativeSelectOption } from "@meldgrove/ui/native-select";
import { Textarea } from "@meldgrove/ui/textarea";
import { LoadingState, ErrorState } from "@meldgrove/ui/states";
import { QueryView } from "@/components/query-view";
import { formQuery, useFormQuery } from "../form-editor/api";
import { allQuestions } from "../form-editor/editor-state";
import { ConditionEditor } from "../form-editor/condition-editor";
import { templatesQuery, useSaveTemplate } from "./api";
import { placeholders } from "./placeholders";

type Kind = TemplateDefinition["kind"];
type ChecklistDefinition = Extract<TemplateDefinition, { kind: "checklist" }>;

type RulesProps = { value: ChecklistDefinition; change: (next: ChecklistDefinition) => void };

function ChecklistRules(props: RulesProps) {
  return <QueryView query={useFormQuery()}>{(form) => <FormRules {...props} form={form} />}</QueryView>;
}

function FormRules({ value, change, form }: RulesProps & { form: Form }) {
  const categories = form.categories.map((category) => ({ ...category, isActive: true }));
  const questions = allQuestions(form.definition).filter((item) => item.question.system !== "category");
  return (
    <>
      <Field>
        <FieldLabel htmlFor="template-category">Apply automatically</FieldLabel>
        <NativeSelect
          id="template-category"
          value={value.categoryId ?? ""}
          onChange={(event) =>
            change({
              ...value,
              categoryId: event.target.value || null,
              condition: event.target.value ? value.condition : null,
            })
          }
        >
          <NativeSelectOption value="">Manual only</NativeSelectOption>
          {value.categoryId && !categories.some((c) => c.id === value.categoryId) ? (
            <NativeSelectOption value={value.categoryId}>Inactive category</NativeSelectOption>
          ) : null}
          {categories.map((category) => (
            <NativeSelectOption key={category.id} value={category.id}>
              {category.name}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <FieldDescription>Staff can also add this checklist to any ticket.</FieldDescription>
      </Field>
      {value.categoryId ? (
        <ConditionEditor
          ctx={{ categories, activeCategoryIds: categories.map((c) => c.id) }}
          condition={value.condition}
          onChange={(condition) => change({ ...value, condition })}
          legend="When to add items in this category"
          available={questions}
          problems={undefined}
          emptyHint="Add a question to the request form first."
          labels={["Always", "Only if answers match"]}
        />
      ) : null}
    </>
  );
}

function TemplateEditor({
  kind,
  personal,
  previous,
  close,
}: {
  kind: Kind;
  personal: boolean;
  previous?: Template | undefined;
  close: () => void;
}) {
  const [draft, setDraft] = useState<TemplateDefinition>(
    () =>
      previous?.definition ??
      (kind === "reply"
        ? { name: "", kind, body: "" }
        : { name: "", kind, categoryId: null, condition: null, items: [] }),
  );
  const body = useRef<HTMLTextAreaElement>(null);
  const save = useSaveTemplate(personal, close);
  const [problem, setProblem] = useState("");
  const insert = (token: string) => {
    const el = body.current;
    if (!el || draft.kind !== "reply") return;
    const start = el.selectionStart;
    setDraft({ ...draft, body: draft.body.slice(0, start) + token + draft.body.slice(el.selectionEnd) });
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + token.length, start + token.length);
    });
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !save.isPending) close();
      }}
    >
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {previous ? "Edit" : "New"} {kind} template
          </DialogTitle>
          <DialogDescription>
            {personal
              ? "Only you can use this reply."
              : kind === "reply"
                ? "All staff can insert and edit this reply before sending."
                : "Changes apply to new checklists. Existing tickets keep their items."}
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid min-w-0 gap-5"
          onSubmit={(event) => {
            event.preventDefault();
            const result = templateDefinitionSchema.safeParse(
              draft.kind === "checklist"
                ? { ...draft, items: draft.items.filter((item) => item.trim()) }
                : draft,
            );
            if (!result.success) {
              setProblem(
                kind === "checklist"
                  ? "Enter 1 to 100 items, up to 200 characters each, and check the matching rules."
                  : "Enter a name and a reply of up to 10,000 characters.",
              );
              return;
            }
            save.mutate({
              definition: result.data,
              ...(previous ? { previous: { id: previous.id, revision: previous.revision } } : {}),
            });
          }}
        >
          <Field>
            <FieldLabel htmlFor="template-name">Template name</FieldLabel>
            <Input
              id="template-name"
              required
              maxLength={200}
              value={draft.name}
              onChange={(event) => setDraft({ ...draft, name: event.target.value })}
            />
          </Field>
          {draft.kind === "reply" ? (
            <Field>
              <FieldLabel htmlFor="template-text">Reply</FieldLabel>
              <Textarea
                id="template-text"
                required
                ref={body}
                rows={5}
                maxLength={10000}
                value={draft.body}
                onChange={(event) => setDraft({ ...draft, body: event.target.value })}
              />
              <FieldDescription>
                Insert a placeholder at the cursor. Helpdesk fills it in when you use the reply.
              </FieldDescription>
              <div className="flex flex-wrap gap-1">
                {placeholders.map((key) => (
                  <Button
                    key={key}
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => insert("{{" + key + "}}")}
                  >
                    {key}
                  </Button>
                ))}
              </div>
            </Field>
          ) : (
            <>
              <Field>
                <FieldLabel htmlFor="template-items">Checklist items</FieldLabel>
                <Textarea
                  id="template-items"
                  required
                  rows={5}
                  placeholder={"Prepare laptop\nGrant access"}
                  value={draft.items.join("\n")}
                  onChange={(event) => setDraft({ ...draft, items: event.target.value.split("\n") })}
                />
                <FieldDescription>One item per line, up to 100 items.</FieldDescription>
              </Field>
              <ChecklistRules value={draft} change={setDraft} />
            </>
          )}
          {problem ? (
            <p role="alert" className="text-sm text-destructive">
              {problem}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={save.isPending} onClick={close}>
              Cancel
            </Button>
            <Button disabled={save.isPending} type="submit">
              Save template
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function TemplateLibrary({ kind, personal = false }: { kind: Kind; personal?: boolean }) {
  const templates = useQuery(templatesQuery);
  const form = useQuery({ ...formQuery, enabled: kind === "checklist" });
  const categoryNames = new Map(form.data?.categories.map((c) => [c.id, c.name]));
  const [editor, setEditor] = useState<Template | "new" | null>(null);
  const [removing, setRemoving] = useState<Template | null>(null);
  const remove = useSaveTemplate(personal, () => setRemoving(null));
  const items = templates.data?.items.filter((t) => t.personal === personal && t.definition.kind === kind);
  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle>
          {personal
            ? "Private reply templates"
            : kind === "reply"
              ? "Reply templates"
              : "Checklist templates"}
        </CardTitle>
        <CardDescription>
          {personal
            ? "Only you can use these replies. Type :: in a reply to insert one."
            : kind === "reply"
              ? "Staff can type :: to insert a shared reply."
              : "Add tasks to new tickets by category and form answers, or let staff choose a checklist."}
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        {templates.isLoading ? (
          <LoadingState />
        ) : templates.isError || !templates.data ? (
          <ErrorState error={templates.error} onRetry={() => void templates.refetch()} />
        ) : null}
        {items?.map((item) => (
          <div key={item.id} className="flex min-w-0 items-center gap-2 border-b pb-3 text-sm">
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium">{item.definition.name}</p>
              {item.definition.kind === "checklist" ? (
                <p className="text-muted-foreground text-xs">
                  {item.definition.categoryId
                    ? (categoryNames.get(item.definition.categoryId) ?? "Inactive category")
                    : "Manual only"}
                  {item.definition.condition ? " · Conditional" : null}
                </p>
              ) : null}
              <p className="text-muted-foreground truncate">
                {item.definition.kind === "reply" ? item.definition.body : item.definition.items.join(" · ")}
              </p>
            </div>
            <Button
              variant="outline"
              size="sm"
              aria-label={"Edit " + item.definition.name}
              onClick={() => setEditor(item)}
            >
              <Pencil />
              Edit
            </Button>
            <Button
              variant="ghost"
              size="icon"
              aria-label={"Delete " + item.definition.name}
              onClick={() => setRemoving(item)}
            >
              <Trash2 />
            </Button>
          </div>
        ))}
        <Button className="justify-self-start" variant="outline" onClick={() => setEditor("new")}>
          <Plus />
          New {kind} template
        </Button>
      </CardContent>
      {editor ? (
        <TemplateEditor
          kind={kind}
          personal={personal}
          previous={editor === "new" ? undefined : editor}
          close={() => setEditor(null)}
        />
      ) : null}
      <ConfirmDialog
        open={!!removing}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
        title={"Delete " + (removing?.definition.name ?? "") + "?"}
        description="Existing tickets will stay the same."
        confirmLabel="Delete template"
        destructive
        onConfirm={() => {
          if (removing) remove.mutate({ remove: removing });
        }}
      />
    </Card>
  );
}
