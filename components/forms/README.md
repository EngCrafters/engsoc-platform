# Registration form components

The dashboard's pieces for registration forms ([ADR 0046](../../docs/adr/0046-registration-forms.md)),
used by the pages in `app/admin/(protected)/forms/` and by the event editor.

| File                     | What it does                                                                                                                                                                                                     |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `form-builder.tsx`       | The builder: palette, the list of items, and the selected item's properties, including whether a question is collected from teammates ("About teammates", ADR 0053)                                              |
| `form-preview.tsx`       | What participants see, in English or Arabic, on a desktop or a phone: the form's own heading and introduction, the fields, the team section with "Copy required details", and the confirmation after registering |
| `form-tabs.tsx`          | The tabs of a form's workspace                                                                                                                                                                                   |
| `copy-teammates.tsx`     | "Copy required details": the message a team leader sends teammates, made by `lib/forms/teammates.ts` from the form's own questions ([ADR 0053](../../docs/adr/0053-event-registration-methods.md))               |
| `registration-state.tsx` | Where registration stands on the website now, with the manual close or reopen (`forms.publish`, `formStatusAction`); shown by the event editor and a form's settings                                             |

The website renders the same forms with its own components (ESWebsite `components/pages/forms/`);
the rules both follow are `lib/forms/structure.ts` here and `lib/forms/rules.ts` there, and the
teammate message is tested against the same example in both repositories
(`tests/fixtures/teammate-message.json`).
