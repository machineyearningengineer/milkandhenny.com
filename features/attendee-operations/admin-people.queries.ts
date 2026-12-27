import { queryOptions } from "@tanstack/react-query";
import { getPersonFilesFn, searchAdminPeopleFn } from "./admin-people.functions";

export const adminPeopleQuery = (search: string) =>
  queryOptions({
    queryKey: ["admin", "operations", "people", search] as const,
    queryFn: () => searchAdminPeopleFn({ data: { search } }),
    staleTime: 10_000,
    retry: false,
  });

export const personFilesQuery = (personId: string) =>
  queryOptions({
    queryKey: ["admin", "operations", "person-files", personId] as const,
    queryFn: () => getPersonFilesFn({ data: { personId } }),
    staleTime: 10_000,
    retry: false,
  });
