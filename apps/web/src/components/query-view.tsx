import type { ReactNode } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import { ErrorState, LoadingState } from "@meldgrove/ui/states";

/**
 * What a query loaded; until then its loading or error state. Once loaded,
 * the content stays: a background refresh that fails must not take away what
 * someone is typing in it. Use it around everything with input. Offline, a
 * first load waits for the connection: that shows the error state too.
 */
export function QueryView<T>({
  query,
  loading = <LoadingState />,
  children,
}: {
  query: UseQueryResult<T>;
  loading?: ReactNode;
  children: (data: T) => ReactNode;
}) {
  if (query.data !== undefined) return children(query.data);
  if (query.isLoading) return loading;
  // The retry button has no type: inside a form its click would submit the form.
  return (
    <div className="contents" onClick={(event) => event.preventDefault()}>
      <ErrorState error={query.error} onRetry={() => void query.refetch()} />
    </div>
  );
}
