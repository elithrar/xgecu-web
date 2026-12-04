import { readFileSync } from "node:fs";
import { build } from "vite";
import { expect, it } from "vitest";

it("ships the SDK Wasm with the production demo", async () => {
  const result = await build({ build: { write: false }, logLevel: "silent" });
  const outputs = (Array.isArray(result) ? result : [result]).flatMap((bundle) => bundle.output);
  const wasm = outputs.find((asset) => asset.type === "asset" && asset.fileName.endsWith(".wasm"));
  expect(wasm?.type).toBe("asset");
  if (wasm?.type === "asset") {
    expect(Buffer.from(wasm.source)).toEqual(readFileSync(new URL("../../../dist/xgecu_web.wasm", import.meta.url)));
  }
});
