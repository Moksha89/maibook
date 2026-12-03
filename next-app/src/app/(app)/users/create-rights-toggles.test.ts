import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { CreateRightsToggles } from "./create-rights-toggles";
import { USER_RIGHT_KEYS } from "@/lib/auth/create-rights";

const html = (props: Parameters<typeof CreateRightsToggles>[0]) => renderToStaticMarkup(createElement(CreateRightsToggles, props));
const ALL = [...USER_RIGHT_KEYS];

describe("Create rights toggles (Add user / Edit user / detail editor)", () => {
  it("shows the exact create labels plus access and manage, and the marker", () => {
    const out = html({ roleHeld: [], editorHolds: ALL });
    for (const label of ["Can create companies", "Can create sites", "Can create upline groups", "Can access sites", "Can access upline groups", "Can manage companies", "Can manage sites", "Can manage upline groups", "Can create employees", "Can manage employees"]) expect(out).toContain(label);
    expect(out).toContain('name="createRightsPresent"');
  });

  it("locks create and manage of sites or groups until the matching access toggle is on", () => {
    const out = html({ roleHeld: [], editorHolds: ALL });
    expect(out).toContain("Turn on Can access sites first");
    expect(out).toContain("Turn on Can access upline groups first");
  });

  it("ticks the personally granted rights", () => {
    const out = html({ roleHeld: [], editorHolds: ALL, initial: ["sites.read", "sites.create"] });
    expect((out.match(/checked=""/g) ?? []).length).toBeGreaterThanOrEqual(2);
  });

  it("rights the role includes are ticked, locked and not submitted", () => {
    const out = html({ roleHeld: ALL, editorHolds: ALL });
    expect(out).toContain("Included in the role");
    expect(out).not.toContain('name="createRights"');
  });

  it("an editor cannot switch on a right they do not hold, but an already granted one is carried through", () => {
    const out = html({ roleHeld: [], editorHolds: ["companies.create"], initial: ["companies.create"] });
    expect(out).toContain("You do not hold this right");
    expect(out).toContain('name="createRights" checked="" value="companies.create"');
  });
});
