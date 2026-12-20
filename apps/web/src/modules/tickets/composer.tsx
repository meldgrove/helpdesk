import { useId, useState, type FormEvent, type KeyboardEvent } from "react";
import { toast } from "sonner";
import { Lock, MessageSquareReply, Send } from "lucide-react";
import { z } from "zod";
import { attachmentSchema, type Attachment } from "@helpdesk/shared/api/tickets";
import { AttachmentPicker } from "@/components/attachments";
import { Button } from "@meldgrove/ui/button";
import { Spinner } from "@meldgrove/ui/spinner";
import { Tabs, TabsList, TabsTrigger } from "@meldgrove/ui/tabs";
import { Textarea } from "@meldgrove/ui/textarea";
import { useT } from "@/i18n";
import { errorMessage } from "@/lib/api";
import { cn } from "@meldgrove/ui/utils";
import { useSendMessage } from "./api";
import { useSuggestions, type Mention } from "./suggestions";
import type { ReplyContext } from "../templates/placeholders";
import { useMe } from "@/hooks/use-me";
import { messages } from "./messages";

type Visibility = "public" | "internal";
type Draft = { body: string; visibility: Visibility; files: Attachment[]; mentions: Mention[] };

const EMPTY: Draft = { body: "", visibility: "public", files: [], mentions: [] };
const draftSchema = z.object({
  body: z.string(),
  visibility: z.enum(["public", "internal"]),
  files: z.array(attachmentSchema),
  mentions: z.array(z.object({ id: z.uuid(), name: z.string(), email: z.string() })).default([]),
});

function readDraft(key: string, visibility: Visibility): Draft {
  const empty = { ...EMPTY, visibility };
  try {
    const raw = window.sessionStorage.getItem(key);
    const parsed = draftSchema.safeParse(raw ? JSON.parse(raw) : null);
    return parsed.success && parsed.data.visibility === visibility ? parsed.data : empty;
  } catch {
    return empty;
  }
}

function writeDraft(key: string, draft: Draft) {
  try {
    if (draft.body === "" && draft.files.length === 0) {
      window.sessionStorage.removeItem(key);
    } else {
      window.sessionStorage.setItem(key, JSON.stringify(draft));
    }
  } catch {
    // Storage may be full or blocked; the draft still lives in this page.
  }
}

/**
 * The draft of a reply or note: it lives in the page (refreshes of the
 * ticket don't touch it) and in the tab's session storage (a reload keeps it).
 */
function useDraft(number: number, visibility: Visibility, viewerId: string) {
  const key = `helpdesk.ticket-draft.${viewerId}.${number}.${visibility}`;
  const [draft, setDraft] = useState<Draft>(() => readDraft(key, visibility));
  const update = (patch: Partial<Draft>) =>
    setDraft((current) => {
      const next = { ...current, ...patch };
      writeDraft(key, next);
      return next;
    });
  return [draft, update] as const;
}

/** Writes a reply to the requester or an internal note. Mount with `key={number}`. */
export function Composer({
  number,
  requesterName,
  title = "",
  category = null,
  assignee = null,
}: Pick<ReplyContext, "number" | "requesterName"> & Partial<ReplyContext>) {
  const [visibility, setVisibility] = useState<Visibility>("public");
  const viewerId = useMe().id;
  const reply = useDraft(number, "public", viewerId);
  const note = useDraft(number, "internal", viewerId);
  const t = useT(messages);
  const id = useId();
  const [draft, update] = visibility === "public" ? reply : note;
  const [uploading, setUploading] = useState(false);
  const send = useSendMessage(number);
  const internal = draft.visibility === "internal";
  const edit = (body: string, person?: Mention) => {
    const mentions = draft.mentions.filter((m) => body.includes("@" + m.name));
    if (person && !mentions.some((m) => m.id === person.id)) mentions.push(person);
    update({ body, mentions });
  };
  const suggestions = useSuggestions(
    { number, requesterName, title, category, assignee },
    internal,
    viewerId,
    edit,
  );
  const empty = draft.body.trim() === "" && draft.files.length === 0;
  const disabled = empty || uploading || send.isPending;

  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    if (disabled) return;
    send.mutate(
      {
        body: draft.body.trim(),
        visibility: draft.visibility,
        ...(internal && draft.mentions.length ? { mentions: draft.mentions.map((m) => m.id) } : {}),
        attachmentIds: draft.files.map((file) => file.id),
      },
      {
        onSuccess: () => {
          suggestions.close();
          update({ body: "", files: [], mentions: [] });
          toast.success(internal ? t("noteSaved") : t("replySent"));
        },
        onError: (error) => toast.error(errorMessage(error)),
      },
    );
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (suggestions.keyDown(event)) return;
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) submit();
  };

  return (
    <form
      onSubmit={submit}
      aria-label={internal ? t("internalNote") : t("replyToRequester")}
      className={cn(
        "rounded-lg border p-3 shadow-xs transition-colors sm:p-4",
        internal ? "border-amber-500/40 bg-amber-500/10 dark:bg-amber-400/10" : "bg-card",
      )}
    >
      <Tabs
        value={draft.visibility}
        onValueChange={(value) => {
          if (!uploading && !send.isPending) {
            suggestions.close();
            setVisibility(value as Visibility);
          }
        }}
      >
        <TabsList className="w-full sm:w-fit">
          <TabsTrigger value="public">
            <MessageSquareReply aria-hidden />
            {t("replyToRequester")}
          </TabsTrigger>
          <TabsTrigger
            value="internal"
            className="data-[state=active]:bg-amber-100 data-[state=active]:text-amber-900 dark:data-[state=active]:border-amber-500/40 dark:data-[state=active]:bg-amber-500/20 dark:data-[state=active]:text-amber-200"
          >
            <Lock aria-hidden />
            {t("internalNote")}
          </TabsTrigger>
        </TabsList>
      </Tabs>
      <Textarea
        id={`${id}-body`}
        value={draft.body}
        ref={suggestions.ref}
        {...suggestions.attributes}
        disabled={send.isPending}
        onClick={() => suggestions.close()}
        onChange={(event) => {
          edit(event.target.value);
          suggestions.detect(event.target);
        }}
        onKeyDown={onKeyDown}
        maxLength={10_000}
        rows={4}
        aria-label={internal ? t("internalNote") : t("replyToRequester")}
        aria-describedby={`${id}-hint`}
        placeholder={
          internal
            ? t("notePlaceholder")
            : requesterName
              ? t("replyPlaceholder", { name: requesterName })
              : t("replyPlaceholderAnonymous")
        }
        className="bg-background mt-3 min-h-28 dark:bg-transparent"
      />
      {suggestions.menu}
      {internal && draft.mentions.length ? (
        <div className="mt-2 flex flex-wrap items-center gap-1 text-xs">
          Notify
          {draft.mentions.map((person) => (
            <Button
              type="button"
              variant="outline"
              size="sm"
              key={person.id}
              aria-label={"Remove mention of " + person.email}
              onClick={() => update({ mentions: draft.mentions.filter((m) => m.id !== person.id) })}
            >
              {person.email} ×
            </Button>
          ))}
        </div>
      ) : null}
      <p id={`${id}-hint`} className="text-muted-foreground mt-2 text-xs">
        {internal ? t("noteHint") : t("replyHint")}
      </p>
      <div className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <AttachmentPicker
          value={draft.files}
          onChange={(files) => update({ files })}
          onBusyChange={setUploading}
          disabled={send.isPending}
        />
        <Button
          type="submit"
          disabled={disabled}
          title={t("sendShortcut")}
          className={cn(
            "self-end",
            internal && "bg-amber-600 text-white hover:bg-amber-600/90 dark:bg-amber-500 dark:text-amber-950",
          )}
        >
          {send.isPending ? <Spinner /> : <Send />}
          {internal ? t("saveNote") : t("send")}
        </Button>
      </div>
    </form>
  );
}
