import { createFileRoute, redirect } from "@tanstack/react-router";

import { LINEUP_PATH } from "@/features/lineup/types";

/** The short address people are given. Temporary, so it can point at a later party. */
export const Route = createFileRoute("/lineup")({
  server: {
    handlers: {
      GET: () => {
        throw redirect({ to: LINEUP_PATH, statusCode: 302 });
      },
    },
  },
});
