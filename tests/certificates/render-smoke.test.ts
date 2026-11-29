import { writeFileSync } from "node:fs";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { SAMPLE_VALUES, starterDesign } from "../../lib/certificates/design";
import {
  renderCertificatePdf,
  renderCertificatePng,
} from "../../lib/certificates/render";

const OUT = process.env.CERT_PREVIEW_DIR;
describe("certificate render smoke", () => {
  for (const kind of ["classic", "modern", "bilingual"] as const)
    it(`renders the ${kind} starter`, async () => {
      const design = starterDesign(kind);
      const input = {
        design,
        values: SAMPLE_VALUES,
        qrUrl: "https://essqu.com/certificates/verify/ES-26-0142-K7QDX",
        title: "Test",
      };
      const pdf = await renderCertificatePdf(input);
      const doc = await PDFDocument.load(pdf);
      expect(doc.getPageCount()).toBe(1);
      const png = await renderCertificatePng(input, 1400);
      if (OUT) {
        writeFileSync(`${OUT}/${kind}.pdf`, pdf);
        writeFileSync(`${OUT}/${kind}.png`, png);
      }
    });
});
