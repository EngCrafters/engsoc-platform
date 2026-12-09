import { existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import postgres from "postgres";
import sharp from "sharp";

// The shared media library, the visual Email Template Studio, library images in the Certificate
// Studio and recipient selection in the Email Centre (ADR 0043), in the browser on the local
// two-app harness: a fresh database, real restricted-role routines, synthetic Auth, and the local
// test media storage (MEDIA_STORAGE=test; Vercel Blob is never contacted). Every person is synthetic.
// Library files are served only through Core's routes, as with the private Blob store (ADR 0045):
// the web copy publicly, every file to the dashboard. With EVENT_FLOW_EMAIL=test a test email is
// delivered through the recording adapter and its library image loads with no session.
const CORE = "http://127.0.0.1:3600";
const SENDING = process.env.EVENT_FLOW_EMAIL === "test";
const OUTBOX = join(tmpdir(), "essqu-event-flow-email.jsonl");
const outbox = (): { to: string; html: string }[] =>
  existsSync(OUTBOX)
    ? readFileSync(OUTBOX, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    : [];
const password = "Synthetic-test-password-42!";
const BOARD = "91000000-0000-4000-8000-000000000006";
const BANNER = "Synthetic banner";

async function adminLogin(page: Page, email: string) {
  await page.goto(`${CORE}/admin/login`);
  await page.getByLabel("Email address", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/admin/login"));
}

/** `next dev` may reload a page while compiling it; retry an aborted navigation once. */
async function open(page: Page, url: string) {
  try {
    await page.goto(url);
  } catch (error) {
    if (!String(error).includes("ERR_ABORTED")) throw error;
    await page.goto(url);
  }
}

/** Drops onto the lower edge of a target, so the canvas inserts after it. */
async function dropBelow(page: Page, source: string, target: string) {
  const from = page.locator(source).first();
  const to = page.locator(target).first();
  const box = await to.boundingBox();
  await from.dragTo(to, {
    targetPosition: { x: 40, y: Math.max(1, (box?.height ?? 10) - 3) },
  });
}

test("images go into the shared library and are used in the email and certificate studios; recipients are chosen one by one", async ({
  browser,
}) => {
  test.setTimeout(480_000);
  const db = postgres(process.env.TEST_DATABASE_URL!, {
    prepare: false,
    max: 2,
  });
  const contexts: BrowserContext[] = [];
  try {
    const context = await browser.newContext();
    contexts.push(context);
    const board = await context.newPage();
    await adminLogin(board, "board-admin@example.test");

    // 1. Administration → Storage & media: an unsafe SVG is refused; a PNG is checked, stored in
    // the local test storage with a web copy and a thumbnail, and listed; the same file again is
    // recognized as a duplicate.
    await expect(
      board.locator('a[href="/admin/administration/media"]').first()
    ).toBeAttached();
    await open(board, `${CORE}/admin/administration/media`);
    await expect(
      board.getByRole("heading", { name: "Storage & media", level: 1 })
    ).toBeVisible();
    await expect(
      board.getByText(/^0 images\. Each image is stored/)
    ).toBeVisible();
    const file = board.getByLabel("Image file", { exact: true });
    await file.setInputFiles({
      name: "unsafe.svg",
      mimeType: "image/svg+xml",
      buffer: Buffer.from(
        '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><rect width="10" height="10"/></svg>'
      ),
    });
    await expect(board.locator("#up-name")).toHaveValue("unsafe");
    await board.getByRole("button", { name: "Upload", exact: true }).click();
    await expect(
      board.getByText(/^This SVG contains scripts, links or embedded content/)
    ).toBeVisible();
    expect(
      (await db`SELECT count(*)::int AS n FROM private.media_assets`)[0].n
    ).toBe(0);

    const banner = await sharp({
      create: {
        width: 1200,
        height: 300,
        channels: 4,
        background: { r: 10, g: 60, b: 120, alpha: 0.9 },
      },
    })
      .png()
      .toBuffer();
    await file.setInputFiles({
      name: "banner.png",
      mimeType: "image/png",
      buffer: banner,
    });
    await board.locator("#up-name").fill(BANNER);
    await board.locator("#up-category").selectOption("header");
    await board.locator("#up-alt-en").fill("Engineering Society banner");
    await board.locator("#up-alt-ar").fill("لافتة الجماعة الهندسية");
    await board.getByRole("button", { name: "Upload", exact: true }).click();
    await expect(
      board.getByText("Image added to the library.", { exact: true })
    ).toBeVisible();
    const [asset] =
      await db`SELECT id, status, storage, mime, width, height, url, web_url, thumb_url, alt_ar, committee_id
        FROM private.media_assets`;
    expect(asset).toMatchObject({
      status: "ready",
      storage: "test",
      mime: "image/png",
      width: 1200,
      height: 300,
      alt_ar: "لافتة الجماعة الهندسية",
      committee_id: null,
    });
    // Served by Core, never from storage: the dashboard gets every file; without a session only
    // the web copy (emails) is served, and the storage address itself is not.
    const outsider = await browser.newContext();
    contexts.push(outsider);
    for (const [path, type, anonymous] of [
      [`/admin/media/${asset.id}/original`, "image/png", 404],
      [`/admin/media/${asset.id}/web`, "image/png", 404],
      [`/admin/media/${asset.id}/thumb`, "image/webp", 404],
      [`/v1/media/${asset.id}/web`, "image/png", 200],
    ] as const) {
      const served = await board.request.get(`${CORE}${path}`);
      expect(served.status(), path).toBe(200);
      expect(served.headers()["content-type"]).toBe(type);
      expect(
        (await outsider.request.get(`${CORE}${path}`)).status(),
        path
      ).toBe(anonymous);
    }
    const publicCopy = await outsider.request.get(
      `${CORE}/v1/media/${asset.id}/web`
    );
    expect(publicCopy.headers()["cache-control"]).toBe(
      "public, max-age=31536000, immutable"
    );
    expect((await sharp(await publicCopy.body()).metadata()).width).toBe(1200);
    for (const path of [
      `/v1/media/${asset.id}/original`,
      `/v1/media/${asset.id}/thumb`,
      asset.url,
    ])
      expect(
        (await outsider.request.get(`${CORE}${path}`)).status(),
        path
      ).toBe(404);
    const library = board.getByRole("list", { name: "Library" });
    await expect(
      library.getByRole("button", { name: /^Synthetic banner/ })
    ).toContainText("Not used");
    await expect(
      board.getByText(/^1 image\. Each image is stored/)
    ).toBeVisible();

    await file.setInputFiles({
      name: "banner-again.png",
      mimeType: "image/png",
      buffer: banner,
    });
    await board.getByRole("button", { name: "Upload", exact: true }).click();
    await expect(
      board.getByText(
        `This image is already in the library. It is called “${BANNER}”.`
      )
    ).toBeVisible();
    expect(
      (await db`SELECT count(*)::int AS n FROM private.media_assets`)[0].n
    ).toBe(1);

    // 2. Storage settings: turning uploads off is saved, audited and stops uploads; back on.
    const uploads = board.getByRole("switch", { name: "Uploads are on" });
    await uploads.click();
    await board
      .getByRole("button", { name: "Save settings", exact: true })
      .click();
    await expect(
      board.getByText("Storage settings saved.", { exact: true })
    ).toBeVisible();
    await expect(
      board.getByText("Uploads are turned off in the storage settings.", {
        exact: true,
      })
    ).toBeVisible();
    await expect(
      board.getByRole("button", { name: "Choose a file", exact: true })
    ).toBeDisabled();
    expect(
      (await db`SELECT uploads_enabled FROM private.media_settings`)[0]
        .uploads_enabled
    ).toBe(false);
    await uploads.click();
    await board
      .getByRole("button", { name: "Save settings", exact: true })
      .click();
    await expect(
      board.getByRole("button", { name: "Choose a file", exact: true })
    ).toBeEnabled();
    expect(
      (
        await db`SELECT count(*)::int AS n FROM private.uc02_audit WHERE action = 'media.settings_changed'`
      )[0].n
    ).toBe(2);

    // 3. The Email Template Studio: drag a button and a library image onto the canvas, save, and
    // preview English and Arabic together (shared header once, English then Arabic body).
    await open(board, `${CORE}/admin/communications/email/templates`);
    await board.locator("#new-name").fill("Synthetic studio email");
    await board
      .getByRole("button", { name: "Create and open", exact: true })
      .click();
    await board.waitForURL(
      /\/admin\/communications\/email\/templates\/[0-9a-f-]{36}$/
    );
    const templateId = new URL(board.url()).pathname.split("/").pop()!;
    const canvas = board.getByTestId("email-canvas");
    await expect(
      canvas.getByRole("button", { name: "Text block" })
    ).toBeVisible();

    await dropBelow(
      board,
      'aside button[title="Drag onto the email, or click to add"]:has-text("Button")',
      '[data-testid="email-canvas"] [aria-label="Text block"]'
    );
    const button = canvas.getByRole("button", { name: "Button block" });
    await expect(button).toHaveAttribute("aria-pressed", "true");
    await board
      .getByLabel("Link", { exact: true })
      .fill("https://example.org/join");

    await board.getByRole("tab", { name: "Images", exact: true }).click();
    const picked = board
      .locator("aside")
      .getByRole("button", { name: /^Synthetic banner/ });
    await expect(picked).toBeVisible();
    const logo = canvas
      .getByRole("button", { name: "Image or logo block" })
      .first();
    const logoBox = await logo.boundingBox();
    await picked.dragTo(logo, {
      targetPosition: { x: 40, y: Math.max(1, (logoBox?.height ?? 10) - 3) },
    });
    await expect(
      canvas.getByRole("button", { name: "Image or logo block" })
    ).toHaveCount(2);
    await board
      .getByRole("button", { name: "Save draft", exact: true })
      .click();
    type Saved = {
      sections: {
        role: string;
        blocks: {
          type: string;
          src?: { kind: string; id?: string };
          url?: string;
        }[];
      }[];
    };
    await expect
      .poll(
        async () =>
          (
            (
              await db`SELECT design FROM private.email_templates WHERE id = ${templateId}`
            )[0].design as Saved
          ).sections[0].blocks.map(
            (b) => `${b.type}:${b.src?.kind}:${b.src?.id ?? ""}`
          ),
        { timeout: 30_000 }
      )
      .toEqual(["image:logo:", `image:media:${asset.id}`]);
    const saved = (
      await db`SELECT design FROM private.email_templates WHERE id = ${templateId}`
    )[0].design as Saved;
    expect(saved.sections[1].blocks.map((b) => b.type)).toEqual([
      "heading",
      "text",
      "button",
    ]);
    expect(saved.sections[1].blocks[2].url).toBe("https://example.org/join");

    await board.getByRole("radio", { name: "Both", exact: true }).click();
    await expect(canvas.locator('[dir="rtl"]').first()).toContainText(
      "اكتب رسالتك هنا."
    );
    await board.getByRole("radio", { name: /Preview/ }).click();
    const frame = board.frameLocator('iframe[title="Email preview"]');
    await expect(frame.locator("body")).toContainText(
      "Write your message here."
    );
    await expect(
      frame.locator('[dir="rtl"]', { hasText: "اكتب رسالتك هنا." })
    ).toBeVisible();
    // The shared header, then the English body, then the Arabic body, right to left.
    const sent = (await board
      .locator('iframe[title="Email preview"]')
      .getAttribute("srcdoc"))!;
    expect(sent.indexOf(`/v1/media/${asset.id}/web`)).toBeLessThan(
      sent.indexOf("Write your message here.")
    );
    expect(sent.indexOf("Write your message here.")).toBeLessThan(
      sent.indexOf("اكتب رسالتك هنا.")
    );
    // The header's images appear once, not once per language.
    const library_image = frame.locator(
      `img[src*="/v1/media/${asset.id}/web"]`
    );
    await expect(library_image).toHaveCount(1);
    await expect
      .poll(() =>
        library_image.evaluate((img) => (img as HTMLImageElement).naturalWidth)
      )
      .toBeGreaterThan(0);
    await board.getByRole("radio", { name: "Phone", exact: true }).click();
    await expect(
      board.locator('iframe[title="Email preview"]')
    ).toHaveAttribute("style", /width: 375px/);

    // 4. The Certificate Studio uses the same library: drag the image onto the page.
    await open(board, `${CORE}/admin/certificates/templates`);
    await board
      .getByRole("button", { name: "New template", exact: true })
      .click();
    await board.locator("#new-name").fill("Synthetic library certificate");
    await board.locator("#new-starter").selectOption("classic");
    await board
      .getByRole("button", { name: "Create and open the studio", exact: true })
      .click();
    await board.waitForURL(/\/admin\/certificates\/templates\/[0-9a-f-]{36}$/);
    const certificateId = new URL(board.url()).pathname.split("/").pop()!;
    const page = board
      .getByTestId("studio-viewport")
      .locator(".konvajs-content")
      .first();
    await expect(page).toBeVisible();
    await board.getByRole("tab", { name: "Images", exact: true }).click();
    await board
      .getByRole("button", { name: /^Synthetic banner/ })
      .dragTo(page, { targetPosition: { x: 200, y: 120 } });
    await expect(
      board.getByRole("heading", { name: "Selected element", exact: true })
    ).toBeVisible();
    await board
      .getByRole("button", { name: "Save draft", exact: true })
      .click();
    await expect(
      board.getByText("Draft saved.", { exact: true })
    ).toBeVisible();
    const [{ draft }] =
      await db`SELECT draft FROM private.certificate_templates WHERE id = ${certificateId}`;
    const media = (
      draft as {
        elements: { type: string; asset?: { id: string; url: string } }[];
      }
    ).elements.filter((e) => e.type === "media");
    expect(media).toEqual([
      expect.objectContaining({
        asset: { id: asset.id, url: `/admin/media/${asset.id}/original` },
      }),
    ]);
    // The studio's canvas shows the original, and the server renders it by asset id.
    await expect
      .poll(() =>
        board.evaluate(
          (src) =>
            performance
              .getEntriesByType("resource")
              .some((e) => e.name.endsWith(src)),
          `/admin/media/${asset.id}/original`
        )
      )
      .toBe(true);
    const rendered = await board.request.get(
      `${CORE}/admin/certificates/templates/${certificateId}/thumbnail`
    );
    expect(rendered.status()).toBe(200);
    expect(rendered.headers()["content-type"]).toBe("image/png");

    // 5. An image in use cannot be deleted; the library says where it is used.
    await open(board, `${CORE}/admin/administration/media`);
    await library.getByRole("button", { name: /^Synthetic banner/ }).click();
    const dialog = board.getByRole("dialog", { name: BANNER });
    await expect(dialog).toContainText("Synthetic studio email");
    await expect(dialog).toContainText("Synthetic library certificate");
    await dialog.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(dialog).toContainText(
      "This image is used by 2 templates or items. Remove or replace it there before deleting it."
    );
    expect(
      (await db`SELECT count(*)::int AS n FROM private.media_assets`)[0].n
    ).toBe(1);
    await board.keyboard.press("Escape");
    await expect(dialog).toBeHidden();

    // 6. The Email Centre: everyone matching is selected; untick one, then choose people one by
    // one. The count shown is the server's own count of the final recipients.
    await open(board, `${CORE}/admin/communications/email`);
    await board.getByRole("button", { name: "New message" }).click();
    await expect(
      board.getByRole("heading", { name: "Write a message" })
    ).toBeVisible();
    const count = board.getByText(
      /^\d+ selected of \d+ listed; each receives an individual message\.$/
    );
    await expect(count).toBeVisible();
    const [, all] = /^(\d+) selected of (\d+)/.exec(
      (await count.textContent()) ?? ""
    )!;
    const total = Number(all);
    expect(total).toBeGreaterThanOrEqual(3);
    const list = board.getByRole("list", { name: "Recipients" });
    const first = list.getByRole("checkbox").first();
    const firstLabel = (await first.getAttribute("aria-label"))!;
    await first.uncheck();
    await expect(count).toHaveText(
      `${total - 1} selected of ${total} listed; each receives an individual message.`
    );
    await board.getByLabel("Show", { exact: true }).selectOption("unselected");
    await expect(list.getByRole("checkbox")).toHaveCount(1);
    await expect(list.getByRole("checkbox")).toHaveAttribute(
      "aria-label",
      firstLabel
    );
    await board.getByLabel("Show", { exact: true }).selectOption("all");
    await board
      .getByRole("button", { name: "Clear (tick people one by one)" })
      .click();
    await expect(count).toHaveText(
      `0 selected of ${total} listed; each receives an individual message.`
    );
    await list.getByRole("checkbox").nth(0).check();
    await list.getByRole("checkbox").nth(1).check();
    await expect(count).toHaveText(
      `2 selected of ${total} listed; each receives an individual message.`
    );
    await board.getByLabel("Subject (English)").fill("Synthetic selection");
    await board.getByLabel("Message (English)").fill("Hello {{name}}.");
    await board.getByRole("button", { name: "Save draft" }).click();
    await expect(board.getByText("Draft saved.")).toBeVisible();
    const [campaign] =
      await db`SELECT audience FROM private.email_campaigns WHERE subject_en = 'Synthetic selection'`;
    expect(campaign.audience).toMatchObject({ selection: ["chosen"] });
    expect(campaign.audience.include).toHaveLength(2);
    const [{ n }] =
      await db`SELECT (private.email_audience_preview(${BOARD}::uuid, ${db.json(campaign.audience)}::jsonb, NULL, 0, NULL) ->> 'count')::int AS n`;
    expect(n).toBe(2);
    await board.getByRole("button", { name: "Select all matching" }).click();
    await expect(count).toHaveText(
      `${total} selected of ${total} listed; each receives an individual message.`
    );

    // 7. A delivered email: publish the studio template, send a test of it, and load its library
    // image the way a mail client does, from Core's public address with no session.
    if (SENDING) {
      rmSync(OUTBOX, { force: true });
      await open(
        board,
        `${CORE}/admin/communications/email/templates/${templateId}`
      );
      await board.getByRole("button", { name: "Publish", exact: true }).click();
      await expect
        .poll(
          async () =>
            (
              await db`SELECT published_version_id FROM private.email_templates WHERE id = ${templateId}`
            )[0].published_version_id
        )
        .not.toBeNull();
      await open(board, `${CORE}/admin/communications/email`);
      await board.getByRole("button", { name: "New message" }).click();
      await board
        .getByRole("button", { name: "Designed template", exact: true })
        .click();
      await board
        .getByLabel("Subject (English)")
        .fill("Synthetic library email");
      await board
        .getByRole("button", { name: "Send me a test", exact: true })
        .click();
      await expect
        .poll(() => outbox().filter((m) => m.to === "board-admin@example.test"))
        .toHaveLength(1);
      const [mail] = outbox();
      const src = `${CORE}/v1/media/${asset.id}/web`;
      expect(mail.html).toContain(`src="${src}"`);
      expect(mail.html).not.toContain("blob.vercel-storage.com");
      expect(mail.html).not.toContain("/v1/media/test/");
      const delivered = await outsider.request.get(src);
      expect(delivered.status()).toBe(200);
      expect(delivered.headers()["content-type"]).toBe("image/png");
    }
  } finally {
    for (const c of contexts) await c.close();
    await db.end();
  }
});
