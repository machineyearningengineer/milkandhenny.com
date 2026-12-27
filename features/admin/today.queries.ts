import { queryOptions } from "@tanstack/react-query";
import { getAdminTodayFn } from "./today.functions";

export const adminTodayQuery = queryOptions({
  queryKey: ["admin", "today"] as const,
  queryFn: () => getAdminTodayFn(),
  staleTime: 5_000,
});
