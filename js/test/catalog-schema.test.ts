// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("declares the fields used by each checked-in device profile", () => {
  const { devices } = JSON.parse(readFileSync(new URL("../../data/catalog.json", import.meta.url), "utf8"));
  const schema = JSON.parse(readFileSync(new URL("../../docs/catalog.schema.json", import.meta.url), "utf8"));
  const fields = schema.properties.devices.items.properties;

  for (const device of devices) {
    const undeclared = Object.keys(device).filter((field) => !Object.hasOwn(fields, field));
    expect(undeclared, device.canonicalName).toEqual([]);
  }
});
