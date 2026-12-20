import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { Template, TemplateList, TemplateSave } from "@helpdesk/shared/api/templates";
import { api, errorMessage } from "@/lib/api";

export const templatesQuery = {
  queryKey: ["templates"] as const,
  queryFn: () => api.get<TemplateList>("/templates"),
};
export function useSaveTemplate(personal: boolean, onSaved: () => void) {
  const client = useQueryClient();
  const path = personal ? "/templates/private" : "/templates/shared";
  return useMutation({
    mutationFn: (change: TemplateSave | { remove: Template }) =>
      "remove" in change
        ? api.post(path + "/delete", { id: change.remove.id, revision: change.remove.revision })
        : api.post(path, change),
    onSuccess: () => onSaved(),
    onError: (error) => toast.error(errorMessage(error)),
    onSettled: () => client.invalidateQueries({ queryKey: templatesQuery.queryKey }),
  });
}
