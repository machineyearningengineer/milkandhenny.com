import { createServerFn } from "@tanstack/react-start";

import { getRequest } from "@tanstack/react-start/server";
import { getClientIp } from "@/features/auth/auth.server";
import { getSurveyExperience, reserveSurveySubmission, submitSurvey } from "./surveys.server";

export const getPublicSurveyFn = createServerFn({ method: "GET" })
  .validator((data: { slug: string; invite?: string }) => data)
  .handler(async ({ data }) => getSurveyExperience(data.slug, data.invite));

export const submitSurveyFn = createServerFn({ method: "POST" })
  .validator(
    (data: {
      slug: string;
      respondentName?: string;
      respondentEmail?: string;
      invitationToken?: string;
      submitAnonymously?: boolean;
      answers: Record<string, unknown>;
    }) => data,
  )
  .handler(async ({ data }) => {
    const limit = await reserveSurveySubmission(data.slug, getClientIp(getRequest()));
    if (!limit.allowed) {
      throw new Error("Too many survey responses from this network. Try again in a little while.");
    }
    return submitSurvey(data);
  });
