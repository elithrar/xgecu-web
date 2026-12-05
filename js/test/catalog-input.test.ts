// SPDX-License-Identifier: Apache-2.0

import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

function generateProfile(name: string, edit: (profile: Record<string, unknown>) => void) {
  const root = mkdtempSync(join(tmpdir(), "xgecu-catalog-"));
  try {
    for (const dir of ["tools", "data", "docs", "src/catalog"]) mkdirSync(join(root, dir), { recursive: true });
    const generator = join(root, "tools/generate-catalog.mjs");
    copyFileSync(new URL("../../tools/generate-catalog.mjs", import.meta.url), generator);
    copyFileSync(new URL("../../docs/catalog.schema.json", import.meta.url), join(root, "docs/catalog.schema.json"));
    const catalog = JSON.parse(readFileSync(new URL("../../data/catalog.json", import.meta.url), "utf8"));
    const fixture = catalog.devices.find((device: { canonicalName: string }) => device.canonicalName === name);
    edit(fixture);
    writeFileSync(join(root, "data/catalog.json"), JSON.stringify({ ...catalog, devices: [fixture] }));

    return spawnSync(process.execPath, [generator], { encoding: "utf8" });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

it.each(["missing", "unexpected"])("rejects profiles with a chip ID that is %s for the profile's ID capability", (issue) => {
  const generated = generateProfile("M27C64A@DIP28", (fixture) => {
    if (issue === "missing") delete fixture.chipId;
    else fixture.flagsRaw = Number(fixture.flagsRaw) & ~0x20;
  });
  expect(generated.status).toBe(1);
  expect(generated.stderr).toContain("chipId");
});

it("rejects a misspelled blank-check requirement before generating a profile", () => {
  const generated = generateProfile("W27C257@DIP28", (fixture) => {
    fixture.requireBlankBeforeWrite = fixture.requiresBlankBeforeWrite;
    delete fixture.requiresBlankBeforeWrite;
  });
  expect(generated.status).toBe(1);
  expect(generated.stderr).toContain("devices[0].requireBlankBeforeWrite is not a recognized catalog field");
});

it.each([["requiresBlankBeforeWrite", null], ["canAdjustClock", "false"]] as const)(
  "rejects a non-boolean %s in a programmer profile", (field, value) => {
    const generated = generateProfile("W27C257@DIP28", (fixture) => { fixture[field] = value; });
    expect(generated.status).toBe(1);
    expect(generated.stderr).toContain(`devices[0].${field} must be a boolean`);
  }
);
