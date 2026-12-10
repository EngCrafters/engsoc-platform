// The default event communication templates (ADR 0042). Migration 0052 seeds the same designs as
// published Society templates (purpose "event"), one per kind, and 0058 the three review kinds
// (ADR 0047); tests keep the two identical.
// Organizers can choose any other published template, or design their own in the Template Studio.

import type { Block, Design } from "@/lib/email/design";
import { EVENT_COMM_KINDS, type EventCommKind } from "./kinds";

type Text = { en: string; ar: string };

type Content = {
  name: string;
  subject: Text;
  heading: Text;
  message: Text;
  /** The date, time and location below the message (not for a cancellation or a thank-you). */
  details: Text | null;
  /** The button's label; "View the event" unless given (the review kinds also serve forms). */
  button?: Text;
};

const VIEW_DETAILS: Text = { en: "View details", ar: "عرض التفاصيل" };

const DETAILS: Text = {
  en: "**Date:** {{eventDate}}\n**Time:** {{eventTime}}\n**Location:** {{eventLocation}}",
  ar: "**التاريخ:** {{eventDate}}\n**الوقت:** {{eventTime}}\n**المكان:** {{eventLocation}}",
};

const CONTENT: Record<EventCommKind, Content> = {
  date_changed: {
    name: "Event: date or time changed",
    subject: {
      en: "New date for {{eventName}}",
      ar: "موعد جديد لفعالية {{eventName}}",
    },
    heading: { en: "The event has a new date", ar: "تغيّر موعد الفعالية" },
    message: {
      en: "Dear {{recipientName}},\n\n**{{eventName}}** has moved from {{previousEventDate}} at {{previousEventTime}} to a new date. Your registration is kept, and your status is **{{registrationStatus}}**.",
      ar: "عزيزنا {{recipientName}}،\n\nتغيّر موعد **{{eventName}}** من {{previousEventDate}} الساعة {{previousEventTime}} إلى موعد جديد. تسجيلك محفوظ، وحالتك: **{{registrationStatus}}**.",
    },
    details: {
      en: "**New date:** {{eventDate}}\n**Time:** {{eventTime}}\n**Location:** {{eventLocation}}",
      ar: "**الموعد الجديد:** {{eventDate}}\n**الوقت:** {{eventTime}}\n**المكان:** {{eventLocation}}",
    },
  },
  location_changed: {
    name: "Event: location changed",
    subject: {
      en: "New location for {{eventName}}",
      ar: "مكان جديد لفعالية {{eventName}}",
    },
    heading: { en: "The event has a new location", ar: "تغيّر مكان الفعالية" },
    message: {
      en: "Dear {{recipientName}},\n\n**{{eventName}}** will now take place at **{{eventLocation}}** instead of {{previousEventLocation}}. The date and time are unchanged, and your registration is kept.",
      ar: "عزيزنا {{recipientName}}،\n\nستُقام **{{eventName}}** الآن في **{{eventLocation}}** بدلًا من {{previousEventLocation}}. الموعد لم يتغيّر، وتسجيلك محفوظ.",
    },
    details: DETAILS,
  },
  reminder: {
    name: "Event: reminder",
    subject: {
      en: "Reminder: {{eventName}} on {{eventDate}}",
      ar: "تذكير: {{eventName}} بتاريخ {{eventDate}}",
    },
    heading: { en: "See you soon", ar: "نراك قريبًا" },
    message: {
      en: "Dear {{recipientName}},\n\nThis is a reminder that **{{eventName}}** is coming up. We look forward to seeing you there.",
      ar: "عزيزنا {{recipientName}}،\n\nنذكّرك بأن موعد **{{eventName}}** يقترب. نتطلع إلى رؤيتك.",
    },
    details: DETAILS,
  },
  registration_confirmation: {
    name: "Event: registration confirmed",
    subject: {
      en: "You're registered: {{eventName}}",
      ar: "تم تسجيلك: {{eventName}}",
    },
    heading: {
      en: "Your registration is confirmed",
      ar: "تم تأكيد تسجيلك",
    },
    message: {
      en: "Dear {{recipientName}},\n\nThank you for registering for **{{eventName}}**. Your seat is confirmed.",
      ar: "عزيزنا {{recipientName}}،\n\nشكرًا لتسجيلك في **{{eventName}}**. تم تأكيد مقعدك.",
    },
    details: DETAILS,
  },
  waitlist: {
    name: "Event: added to the waitlist",
    subject: {
      en: "You're on the waitlist: {{eventName}}",
      ar: "أنت في قائمة الانتظار: {{eventName}}",
    },
    heading: { en: "You're on the waitlist", ar: "أنت في قائمة الانتظار" },
    message: {
      en: "Dear {{recipientName}},\n\n**{{eventName}}** is full, so you have been added to the waitlist. We will email you if a seat becomes available.",
      ar: "عزيزنا {{recipientName}}،\n\nاكتمل العدد في **{{eventName}}**، لذا أُضفت إلى قائمة الانتظار. سنراسلك إذا توفر مقعد.",
    },
    details: DETAILS,
  },
  promoted: {
    name: "Event: seat from the waitlist",
    subject: {
      en: "A seat is yours: {{eventName}}",
      ar: "حصلت على مقعد: {{eventName}}",
    },
    heading: { en: "You have a seat", ar: "حصلت على مقعد" },
    message: {
      en: "Dear {{recipientName}},\n\nGood news: a seat became available at **{{eventName}}**, and your registration is now confirmed.",
      ar: "عزيزنا {{recipientName}}،\n\nخبر سار: توفر مقعد في **{{eventName}}**، وتأكد تسجيلك الآن.",
    },
    details: DETAILS,
  },
  cancellation: {
    name: "Event: cancelled",
    subject: { en: "Cancelled: {{eventName}}", ar: "إلغاء: {{eventName}}" },
    heading: { en: "The event is cancelled", ar: "أُلغيت الفعالية" },
    message: {
      en: "Dear {{recipientName}},\n\nWe are sorry to tell you that **{{eventName}}**, planned for {{eventDate}}, will not take place. Thank you for your interest.",
      ar: "عزيزنا {{recipientName}}،\n\nنأسف لإبلاغك بأن **{{eventName}}** المقررة في {{eventDate}} لن تُقام. شكرًا لاهتمامك.",
    },
    details: null,
  },
  postponed: {
    name: "Event: postponed",
    subject: { en: "Postponed: {{eventName}}", ar: "تأجيل: {{eventName}}" },
    heading: { en: "The event is postponed", ar: "تأجّلت الفعالية" },
    message: {
      en: "Dear {{recipientName}},\n\n**{{eventName}}** is postponed. Your registration is kept, and we will email you when the new date is set.",
      ar: "عزيزنا {{recipientName}}،\n\nتأجّلت **{{eventName}}**. تسجيلك محفوظ، وسنراسلك عند تحديد الموعد الجديد.",
    },
    details: null,
  },
  reopened: {
    name: "Event: registration reopened",
    subject: {
      en: "Registration is open again: {{eventName}}",
      ar: "التسجيل متاح من جديد: {{eventName}}",
    },
    heading: {
      en: "Registration is open again",
      ar: "التسجيل متاح من جديد",
    },
    message: {
      en: "Dear {{recipientName}},\n\nRegistration for **{{eventName}}** is open again. Visit the event page for the details.",
      ar: "عزيزنا {{recipientName}}،\n\nعاد التسجيل في **{{eventName}}** متاحًا. زر صفحة الفعالية للاطلاع على التفاصيل.",
    },
    details: DETAILS,
  },
  announcement: {
    name: "Event: announcement",
    subject: {
      en: "{{eventName}}: an update",
      ar: "{{eventName}}: مستجدات",
    },
    heading: { en: "{{eventName}}", ar: "{{eventName}}" },
    message: {
      en: "Dear {{recipientName}},",
      ar: "عزيزنا {{recipientName}}،",
    },
    details: DETAILS,
  },
  attendance_reminder: {
    name: "Event: check-in reminder",
    subject: {
      en: "Remember to check in: {{eventName}}",
      ar: "تذكّر تسجيل حضورك: {{eventName}}",
    },
    heading: { en: "Remember to check in", ar: "تذكّر تسجيل حضورك" },
    message: {
      en: "Dear {{recipientName}},\n\nWhen you arrive at **{{eventName}}**, remember to check in so that your attendance is recorded.",
      ar: "عزيزنا {{recipientName}}،\n\nعند وصولك إلى **{{eventName}}**، تذكّر تسجيل حضورك ليُحتسب.",
    },
    details: DETAILS,
  },
  post_event: {
    name: "Event: thank you",
    subject: {
      en: "Thank you for attending {{eventName}}",
      ar: "شكرًا لحضورك {{eventName}}",
    },
    heading: { en: "Thank you for coming", ar: "شكرًا لحضورك" },
    message: {
      en: "Dear {{recipientName}},\n\nThank you for attending **{{eventName}}**. We hope you enjoyed it, and we look forward to seeing you at our next event.",
      ar: "عزيزنا {{recipientName}}،\n\nشكرًا لحضورك **{{eventName}}**. نأمل أنها نالت إعجابك، ونتطلع إلى رؤيتك في فعالياتنا القادمة.",
    },
    details: null,
  },
  submission_received: {
    name: "Form: registration received",
    subject: {
      en: "We received your registration: {{eventName}}",
      ar: "استلمنا تسجيلك: {{eventName}}",
    },
    heading: { en: "We received your registration", ar: "استلمنا تسجيلك" },
    message: {
      en: "Dear {{recipientName}},\n\nThank you for registering for **{{eventName}}**. The organizers will review your registration and let you know.",
      ar: "عزيزنا {{recipientName}}،\n\nشكرًا لتسجيلك في **{{eventName}}**. سيراجع المنظمون تسجيلك ويبلغونك بالنتيجة.",
    },
    details: DETAILS,
    button: VIEW_DETAILS,
  },
  accepted: {
    name: "Form: registration accepted",
    subject: {
      en: "You're accepted: {{eventName}}",
      ar: "تم قبولك: {{eventName}}",
    },
    heading: { en: "Your registration is accepted", ar: "تم قبول تسجيلك" },
    message: {
      en: "Dear {{recipientName}},\n\nGood news: your registration for **{{eventName}}** has been accepted.",
      ar: "عزيزنا {{recipientName}}،\n\nخبر سار: تم قبول تسجيلك في **{{eventName}}**.",
    },
    details: DETAILS,
    button: VIEW_DETAILS,
  },
  rejected: {
    name: "Form: registration not accepted",
    subject: {
      en: "About your registration: {{eventName}}",
      ar: "بخصوص تسجيلك: {{eventName}}",
    },
    heading: { en: "About your registration", ar: "بخصوص تسجيلك" },
    message: {
      en: "Dear {{recipientName}},\n\nThank you for your interest in **{{eventName}}**. We are sorry that we cannot accept your registration this time.",
      ar: "عزيزنا {{recipientName}}،\n\nشكرًا لاهتمامك بـ **{{eventName}}**. نأسف لعدم تمكننا من قبول تسجيلك هذه المرة.",
    },
    details: null,
    button: VIEW_DETAILS,
  },
};

function design(c: Content): Design {
  const blocks: Block[] = [
    { id: "title", type: "heading", level: 1, text: c.heading },
    { id: "message", type: "text", text: c.message },
    {
      id: "custom",
      type: "text",
      text: { en: "{{customText}}", ar: "{{customText}}" },
    },
  ];
  if (c.details)
    blocks.push({
      id: "details",
      type: "text",
      size: 15,
      color: "#334155",
      text: c.details,
    });
  blocks.push(
    {
      id: "button",
      type: "button",
      label: c.button ?? { en: "View the event", ar: "عرض الفعالية" },
      url: "{{eventLink}}",
      background: "#1d4ed8",
      color: "#ffffff",
      align: "start",
      radius: 6,
    },
    {
      id: "signature",
      type: "text",
      size: 14,
      color: "#475569",
      text: {
        en: "{{committeeName}}, Engineering Society",
        ar: "{{committeeName}}، الجماعة الهندسية",
      },
    }
  );
  return {
    version: 1,
    theme: {
      font: "system",
      fontSize: 16,
      textColor: "#1f2937",
      linkColor: "#1d4ed8",
      background: "#f1f5f9",
      contentBackground: "#ffffff",
    },
    sections: [
      {
        id: "header",
        role: "header",
        background: "#0f2a4a",
        padding: 24,
        blocks: [
          {
            id: "logo",
            type: "image",
            src: { kind: "logo", logo: "squ-college-of-engineering-white" },
            alt: {
              en: "Sultan Qaboos University, College of Engineering",
              ar: "جامعة السلطان قابوس، كلية الهندسة",
            },
            width: 60,
            align: "center",
          },
        ],
      },
      { id: "body", role: "body", padding: 32, blocks },
    ],
  };
}

/** Template and version ids seeded by 0052 and 0058, by kind (…0101 to …0115 and …0201 to …0215). */
export function defaultTemplateIds(kind: EventCommKind) {
  const n = String(EVENT_COMM_KINDS.indexOf(kind) + 1).padStart(2, "0");
  return {
    templateId: `0e000000-0000-4000-8000-0000000001${n}`,
    versionId: `0e000000-0000-4000-8000-0000000002${n}`,
  };
}

export const EVENT_TEMPLATES: Record<
  EventCommKind,
  { name: string; subjectEn: string; subjectAr: string; design: Design }
> = Object.fromEntries(
  EVENT_COMM_KINDS.map((kind) => {
    const c = CONTENT[kind];
    return [
      kind,
      {
        name: c.name,
        subjectEn: c.subject.en,
        subjectAr: c.subject.ar,
        design: design(c),
      },
    ];
  })
) as Record<
  EventCommKind,
  { name: string; subjectEn: string; subjectAr: string; design: Design }
>;
