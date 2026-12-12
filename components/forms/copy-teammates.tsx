"use client";

import { CopyButton } from "@/components/ui/copy-button";
import type { Language, Structure } from "@/lib/forms/structure";
import { teammateQuestions, teammateText } from "@/lib/forms/teammates";
import type { ParticipationMode, TeamMembers } from "@/lib/forms/types";

/** The website's own words (its registration-forms dictionary). */
const T = {
  en: {
    copy: "Copy required details",
    copied: "Copied. Paste it into WhatsApp or any message.",
    failed: "Your browser didn’t allow copying.",
  },
  ar: {
    copy: "نسخ البيانات المطلوبة",
    copied: "تم النسخ. ألصقه في واتساب أو في أي رسالة.",
    failed: "لم يسمح المتصفح بالنسخ.",
  },
} as const;

type Team = {
  /** What the event or the form is called. */
  name: string;
  structure: Structure;
  participation: ParticipationMode;
  teamMin: number | null;
  teamMax: number | null;
  teamMembers: TeamMembers;
  language: Language;
};

/** The text itself, from the form's own questions. */
export const teammateMessage = ({ name, participation, ...team }: Team) =>
  teammateText({
    ...team,
    title: name,
    questions: teammateQuestions(team.structure, participation),
  });

/**
 * The button a team leader has on the website (ADR 0053): copies what to collect from teammates, as
 * a message with blank fields.
 */
export function CopyTeammates(team: Team) {
  const t = T[team.language];
  return (
    <CopyButton
      text={() => teammateMessage(team)}
      copied={t.copied}
      failed={t.failed}
    >
      {t.copy}
    </CopyButton>
  );
}
