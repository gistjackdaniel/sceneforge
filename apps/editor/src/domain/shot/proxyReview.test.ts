import { describe, expect, it } from "vitest";
import { proxyReviewLine } from "./proxyReview";

describe("proxyReviewLine", () => {
  it("says nothing before the job reviewed", () => {
    expect(proxyReviewLine({ attempts: 2 })).toBeUndefined();
  });

  it("says a clip passed, and which attempt was kept when there were more", () => {
    expect(proxyReviewLine({ attempts: 2, verdict: "PASS", kept: 1, tried: 1 })).toBe("프록시 검토 · 통과");
    expect(proxyReviewLine({ attempts: 2, verdict: "PASS", kept: 2, tried: 2 })).toBe("프록시 검토 · 통과 (2번 만들어 2번째를 남김)");
  });

  it("names the first defect that is left, when and to whom", () => {
    const defect = { subject: "B", check: "performance", errorType: "facing_flip", seconds: 2.5, reason: "B faces the camera; the proxy shows his back." };
    expect(proxyReviewLine({ attempts: 2, verdict: "REWORK", kept: 1, tried: 2, defects: [defect, { ...defect, subject: null }] }))
      .toBe("프록시 검토 · 고칠 곳 남음 · B, 2.5초: B faces the camera; the proxy shows his back. 외 1건 (2번 만들어 1번째를 남김)");
  });

  it("says why there is no verdict", () => {
    expect(proxyReviewLine({ attempts: 2, verdict: null, kept: 1, tried: 1, error: "Claude가 503으로 답했습니다." }))
      .toBe("프록시 검토 · 판정 없음: Claude가 503으로 답했습니다.");
  });
});
