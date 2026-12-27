import { createFileRoute } from "@tanstack/react-router";

import { lineupBoardQuery } from "@/features/lineup/lineup.queries";
import { LINEUP_PATH } from "@/features/lineup/types";
import { LineupPage } from "@/features/lineup/ui/LineupPage";
import { buildSeoHead } from "@/lib/shared/seo";

/** Unlisted: anyone with the address can read it, and nothing on the site links to it. */
export const Route = createFileRoute("/shiny-shokoto_/lineup")({
  loader: async ({ context }) => {
    await context.queryClient.fetchQuery(lineupBoardQuery);
  },
  preload: false,
  component: LineupPage,
  head: () =>
    buildSeoHead({
      title: "Shiny Shokoto line-up",
      description: "Who is on when, and what they are playing.",
      path: LINEUP_PATH,
      robots: "noindex, nofollow",
      referrer: "no-referrer",
    }),
});
