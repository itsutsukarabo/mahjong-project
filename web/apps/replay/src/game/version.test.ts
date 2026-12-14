import { describe, expect, it } from "vitest";
import { versionText } from "./version";

describe("versionText", () => {
  it("shows the screen and the engine commit, 7 digits each, + when built with local changes", () => {
    expect(versionText("981f1c1", { sources_commit: "9ea8913aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", dirty: false })).toBe("画面 981f1c1・エンジン 9ea8913");
    expect(versionText("981f1c1+", { sources_commit: "9ea8913aaaa", dirty: true })).toBe("画面 981f1c1+・エンジン 9ea8913+");
  });
  it("shows — when a commit is not known", () => {
    expect(versionText(null, null)).toBe("画面 —・エンジン —");
    expect(versionText("", { sources_commit: null })).toBe("画面 —・エンジン —");
  });
});
