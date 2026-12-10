# Local member-profile workflow

`npm run test:profile-flow` drives the website and Core together on the event-flow harness
(`tests/event-flow/setup.ts`): a fresh local database, real restricted-role routines, and the
synthetic Auth and S3 adapters. Its prerequisites are the same as `tests/event-flow`.

The browser:

1. registers with a synthetic ID card, is refused sign-in until it confirms its email, and then
   uses the link from the synthetic inbox;
2. sees the pending account menu without member privileges;
3. is approved, then sees its avatar and opens My profile;
4. edits its details, with validation and cancel;
5. uploads a photo, and the navbar follows;
6. asks for a correction to a verified field, which a reviewer approves on the dashboard;
7. refreshes and finds everything persisted, then signs out back to the original navbar;
8. checks the Community menu in both states, the API's authorization, and Arabic at phone width.

Other specs in this folder cover leadership, permissions and the Email Centre, membership
settings, smart attendance and certificates. `certificates.spec.ts` (ADR 0033) designs a template
in the studio (drag and drop, fields, undo and redo, a background, save, reload, publish, load a
version), issues to one person and to an Excel list, turns on automatic attendance certificates
as a committee manager, checks in a member with the event QR, and follows the certificate to the
member's profile, the Certificates Center, an external recipient's link, public verification by
QR and number, a reissue and a revocation. Run it with `EVENT_FLOW_EMAIL=test` to send its emails
through the recording test adapter.

`registration-forms.spec.ts` (ADR 0046) starts a team competition from a template, publishes it
and changes its settings in the dashboard; registers a guest on the website in English (a
condition, two pages, a PDF) and a team in Arabic (right to left); accepts one, rejects the other
and exports the active and the full views. It then registers through an event's custom form from
the event page, registers for a plain event in its panel, follows a project page to its form,
signs a member in to a members-only form to join its waitlist, edit and withdraw, and checks that
another committee's manager sees none of these forms. It compiles Core's form routes first, since
the website waits only 4 s for Core.
