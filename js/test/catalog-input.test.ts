// SPDX-License-Identifier: Apache-2.0

import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

it.each(["missing", "unexpected"])("rejects profiles with a chip ID that is %s for the profile's ID capability", (issue) => {
  const root = mkdtempSync(join(tmpdir(), "xgecu-catalog-"));
  try {
    for (const dir of ["tools", "data", "src/catalog"]) mkdirSync(join(root, dir), { recursive: true });
    const generator = join(root, "tools/generate-catalog.mjs");
    copyFileSync(new URL("../../tools/generate-catalog.mjs", import.meta.url), generator);
    const catalog = JSON.parse(readFileSync(new URL("../../data/catalog.json", import.meta.url), "utf8"));
    const fixture = catalog.devices.find((device: { canonicalName: string }) => device.canonicalName === "M27C64A@DIP28");
    if (issue === "missing") {
      delete fixture.chipId;
    } else {
      fixture.flagsRaw = Number(fixture.flagsRaw) & ~0x20;
    }
    writeFileSync(join(root, "data/catalog.json"), JSON.stringify({ ...catalog, devices: [fixture] }));

    const generated = spawnSync(process.execPath, [generator], { encoding: "utf8" });
    expect(generated.status).toBe(1);
    expect(generated.stderr).toContain("chipId");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
