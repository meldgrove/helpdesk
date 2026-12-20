import switcher from "./switcher/routes";
import attachments from "./attachments";
import form from "./form";
import identity from "./identity";
import integrations from "./integrations";
import meta from "./meta";
import people from "./people";
import requests from "./requests";
import tickets from "./tickets";
import templates from "./templates";
import updates from "./updates";

/** Routers mounted under /api/v1. */
export const API_MODULES = [
  switcher,
  meta,
  form,
  requests,
  tickets,
  templates,
  identity,
  attachments,
  people,
  integrations,
  updates,
];
