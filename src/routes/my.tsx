import { createFileRoute } from "@tanstack/react-router";

import { requireAttendeeAccountFn } from "@/features/attendee-access/access.functions";
import { myAccountQuery } from "@/features/attendee-access/account.queries";
import {
  type AccountStep,
  accountStep,
  MyAccountPage,
} from "@/features/attendee-access/ui/MyAccountPage";
import { SITE_NAME } from "@/lib/shared/config";
import { buildSeoHead } from "@/lib/shared/seo";

export const Route = createFileRoute("/my")({
  validateSearch: (search: Record<string, unknown>): { show?: AccountStep; passkey?: string } => {
    const show = accountStep(search.show);
    if (!show) return {};
    return show === "passkey" && typeof search.passkey === "string"
      ? { show, passkey: search.passkey }
      : { show };
  },
  // Moving between steps stays on this page, so it neither asks who they are again nor waits for the server.
  beforeLoad: async ({ cause }) => {
    if (cause !== "stay") await requireAttendeeAccountFn();
  },
  shouldReload: ({ cause }) => cause !== "stay",
  loader: {
    handler: async ({ context }) => {
      await context.queryClient.fetchQuery(myAccountQuery);
    },
    staleReloadMode: "blocking",
  },
  preloadStaleTime: 0,
  staleTime: 0,
  gcTime: 0,
  preload: false,
  head: () =>
    buildSeoHead({
      title: `Account — ${SITE_NAME}`,
      description: "Your Milk & Henny tickets, staff access and event details.",
      path: "/my",
      robots: "noindex, nofollow",
      referrer: "no-referrer",
    }),
  component: MyAccountRoute,
});

function MyAccountRoute() {
  return <MyAccountPage {...Route.useSearch()} />;
}
