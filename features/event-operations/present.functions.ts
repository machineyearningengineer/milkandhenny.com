import { createServerFn } from "@tanstack/react-start";

import { LOOKS } from "@/features/invitation/email-frame.server";
import type { InvitationDesign } from "@/features/invitation/types";
import { presentsOpen } from "./present.server";

export const getPresentPageFn = createServerFn({ method: "GET" })
  .validator((data: { design?: InvitationDesign }) => data)
  .handler(({ data }) => {
    const look = data.design && LOOKS[data.design];
    return {
      open: presentsOpen(),
      look: look && { page: look.page, text: look.text, quiet: look.quiet },
    };
  });
