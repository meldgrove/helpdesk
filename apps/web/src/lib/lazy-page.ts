import type { ReactNode } from "react";
import { lazyRouteComponent, type AsyncRouteComponent } from "@tanstack/react-router";

/**
 * A page whose code loads when it is first needed, or when the pointer is on
 * a link to it. After an update of the app, an open tab can ask for a file
 * that no longer exists; TanStack Router then reloads the tab once.
 */
export const lazyPage = lazyRouteComponent;

/** A route's component that shows a lazy page: the router loads the page's code with the route. */
export function withPreload(
  page: Pick<AsyncRouteComponent<never>, "preload">,
  component: () => ReactNode,
): AsyncRouteComponent<object> {
  return Object.assign(component, { preload: page.preload });
}
