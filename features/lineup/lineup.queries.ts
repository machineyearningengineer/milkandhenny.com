import { queryOptions } from "@tanstack/react-query";

import { getLineupBoardFn } from "./lineup.functions";

/** Includes which slot this browser may edit, never the key that proves it. */
export const lineupBoardQuery = queryOptions({
  queryKey: ["lineup", "shiny-shokoto"] as const,
  queryFn: () => getLineupBoardFn(),
  staleTime: 5_000,
  retry: false,
});
