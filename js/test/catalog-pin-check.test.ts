// SPDX-License-Identifier: Apache-2.0

import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

it("rejects a string pin masking the numeric ground driver before generating a T48 map", () => {
  const root = mkdtempSync(join(tmpdir(), "xgecu-catalog-"));
  try {
    for (const dir of ["tools", "data", "docs", "src/catalog"]) mkdirSync(join(root, dir), { recursive: true });
    const generator = join(root, "tools/generate-catalog.mjs");
    copyFileSync(new URL("../../tools/generate-catalog.mjs", import.meta.url), generator);
    copyFileSync(new URL("../../docs/catalog.schema.json", import.meta.url), join(root, "docs/catalog.schema.json"));
    const catalog = JSON.parse(readFileSync(new URL("../../data/catalog.json", import.meta.url), "utf8"));
    const fixture = catalog.devices.find((device: { canonicalName: string }) => device.canonicalName === "AT28C64B@DIP28");
    fixture.pinCheck.gndPins = [14];
    fixture.pinCheck.mask = ["14"];
    writeFileSync(join(root, "data/catalog.json"), JSON.stringify({ ...catalog, devices: [fixture] }));

    const generated = spawnSync(process.execPath, [generator], { encoding: "utf8" });
    expect(generated.status).toBe(1);
    expect(generated.stderr).toContain("pinCheck.mask[0]");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
