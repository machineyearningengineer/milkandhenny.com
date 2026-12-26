import { createServerFn } from "@tanstack/react-start";

import { presentsOpen } from "./present.server";

export const getPresentPageFn = createServerFn({ method: "GET" }).handler(() => ({
  open: presentsOpen(),
}));
