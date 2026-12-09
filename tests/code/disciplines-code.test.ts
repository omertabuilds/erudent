import { afterEach, describe, expect, test, vi } from "vitest";

// The code discipline exists but stays off until NEXT_PUBLIC_FEATURE_CODE=1.

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

const load = async () => import("@/lib/disciplines");

describe("code discipline", () => {
  test("is listed, math stays the default live discipline", async () => {
    const { DISCIPLINES, isDiscipline } = await load();
    expect(DISCIPLINES[0]).toMatchObject({ id: "math", live: true });
    expect(isDiscipline("code")).toBe(true);
    expect(DISCIPLINES.find((d) => d.id === "code")).toMatchObject({ name: "Code", live: false });
  });

  test("is off by default", async () => {
    vi.stubEnv("NEXT_PUBLIC_FEATURE_CODE", "");
    const { isDisciplineEnabled, enabledDisciplines } = await load();
    expect(isDisciplineEnabled("code")).toBe(false);
    expect(enabledDisciplines().map((d) => d.id)).not.toContain("code");
    expect(isDisciplineEnabled("math")).toBe(true);
  });

  test("turns on with its flag", async () => {
    vi.stubEnv("NEXT_PUBLIC_FEATURE_CODE", "1");
    const { isDisciplineEnabled } = await load();
    expect(isDisciplineEnabled("code")).toBe(true);
  });
});
