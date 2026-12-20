import { describe, expect, it } from "vitest";
import { editReceiptLine, type EditReceipt } from "./editReceipt";

const edit = (locality?: EditReceipt["locality"], name?: string): EditReceipt => ({
  anchorJobId: "h3-a", edited: [{ subjectId: "actor-b", ...(name ? { name } : {}), change: "changed" }], path: "masked",
  ...(locality ? { locality } : {}),
});

describe("editReceiptLine", () => {
  it("says how much was regenerated, of whom, how much else changed and the seam", () => {
    expect(editReceiptLine(edit({ maskShare: 0.08, leakOut: 0.0003, madOut: 1.33, madIn: 30, lpipsOut: null, seamExcess: 0.4, seamShare: 0.012 }, "B")))
      .toBe("보존 영수증 · 다시 만든 영역 8.00% (B) · 그 밖의 픽셀 변화 0.03% · 경계 이음매 1.20%");
  });

  it("names the subject by id and leaves out the seam in an older receipt, and says nothing before the job measured", () => {
    expect(editReceiptLine(edit({ maskShare: 0.08, leakOut: null, madOut: null, madIn: null, lpipsOut: null })))
      .toBe("보존 영수증 · 다시 만든 영역 8.00% (actor-b) · 그 밖의 픽셀 변화 잴 수 없음");
    expect(editReceiptLine(edit())).toBeUndefined();
  });
});
