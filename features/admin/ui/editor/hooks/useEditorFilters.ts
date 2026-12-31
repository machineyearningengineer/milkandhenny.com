"use client";

import { useCallback, useMemo, useState } from "react";
import { EMPTY_ADMIN_EDITOR_FILTERS } from "@/features/words/admin-editor.queries";
import type { AdminEditorWordFilters } from "@/features/words/admin-editor.functions";
import { WORD_TYPE_TABS } from "@/features/words/types";
import { WORD_VISIBILITIES } from "@/features/words/content-types";
import { useAdminChoice, useAdminFilterKey, useAdminToggle } from "../../hooks/useAdminChoice";
import type { NoteVisibility, ShareStateFilter, WordType } from "../types";

const VISIBILITIES = ["all", ...WORD_VISIBILITIES] as const;
const SHARE_STATES = ["all", "active", "expired", "revoked"] as const;

/** `linked` is true when the address names a word, which has to be in the list to open. */
export function useEditorFilters(linked: boolean) {
  const [showPreview, setShowPreview] = useAdminToggle("editor-preview");
  const [newShareExpiryDays, setNewShareExpiryDays] = useState<number>(7);
  const [shareStateFilter, setShareStateFilter] = useAdminChoice<ShareStateFilter>(
    "word-shares-show",
    "all",
    SHARE_STATES,
  );
  const [searchQuery, setSearchQuery] = useState("");
  const [appliedTag, setAppliedTag] = useAdminFilterKey("words-tag", linked);
  const [pickedTag, setFilterTag] = useState<string>();
  const filterTag = pickedTag ?? appliedTag;
  const [appliedType, setAppliedType] = useAdminChoice<WordType | "all">(
    "words-type",
    "all",
    WORD_TYPE_TABS,
    linked ? "all" : undefined,
  );
  const [appliedVisibility, setAppliedVisibility] = useAdminChoice<NoteVisibility | "all">(
    "words-visibility",
    "all",
    VISIBILITIES,
    linked ? "all" : undefined,
  );
  const [appliedText, setAppliedText] = useState("");
  // Picked but not applied yet.
  const [pickedType, setFilterType] = useState<WordType | "all">();
  const [pickedVisibility, setFilterVisibility] = useState<NoteVisibility | "all">();
  const filterType = pickedType ?? appliedType;
  const filterVisibility = pickedVisibility ?? appliedVisibility;
  const [mediaSearchQuery, setMediaSearchQuery] = useState("");

  const appliedFilters: AdminEditorWordFilters = useMemo(
    () => ({ q: appliedText, tag: appliedTag, type: appliedType, visibility: appliedVisibility }),
    [appliedText, appliedTag, appliedType, appliedVisibility],
  );

  const applyFilters = useCallback(
    (filters: AdminEditorWordFilters) => {
      setAppliedText(filters.q);
      setAppliedTag(filters.tag);
      setFilterTag(undefined);
      setAppliedType(filters.type);
      setAppliedVisibility(filters.visibility);
      setFilterType(undefined);
      setFilterVisibility(undefined);
    },
    [setAppliedType, setAppliedVisibility, setAppliedTag],
  );

  function clearFilters() {
    setSearchQuery("");
    setFilterTag("");
    applyFilters(EMPTY_ADMIN_EDITOR_FILTERS);
  }

  return {
    showPreview,
    setShowPreview,
    newShareExpiryDays,
    setNewShareExpiryDays,
    shareStateFilter,
    setShareStateFilter,
    searchQuery,
    setSearchQuery,
    filterType,
    setFilterType,
    filterVisibility,
    setFilterVisibility,
    filterTag,
    setFilterTag,
    mediaSearchQuery,
    setMediaSearchQuery,
    appliedFilters,
    applyFilters,
    clearFilters,
  };
}
