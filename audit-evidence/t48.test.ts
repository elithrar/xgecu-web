import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { WasmBridge, type WasmExports } from "../js/src/wasm";

it("checks all 256 READID formats for every T48 ROM with a catalog ID", async () => {
  const { instance } = await WebAssembly.instantiate(
    readFileSync("dist/xgecu_web.wasm"),
    {},
  );
  const bridge = new WasmBridge(instance.exports as unknown as WasmExports);
  const targets = bridge
    .deviceList({ programmer: "t48" })
    .filter((d) => d.chipId !== 0 && d.chipIdBytesCount > 0);
  let cases = 0;
  for (const d of targets)
    for (let type = 0; type <= 255; type++) {
      const idValid = type >= 1 && type <= 5;
      const id = new Uint8Array(32);
      id[0] = type;
      for (let i = 0; i < d.chipIdBytesCount; i++) {
        const pos = type === 3 || type === 4 ? i : d.chipIdBytesCount - 1 - i;
        id[2 + i] = d.chipId >>> (8 * pos);
      }
      const handle = bridge.startWriteROM({
        programmer: "t48",
        device: d.name,
        erase: d.canErase,
        verify: true,
        memory: "code",
        erasePld: 0,
        eraseNumFuses: 0,
        unprotectBefore: false,
        protectAfter: false,
        skipIdCheck: false,
        continueOnIdMismatch: false,
        data: new Uint8Array(d.codeMemorySize),
      });
      let last = -1;
      let sawID = false;
      let postIDBegin = false;
      let sawErase = false;
      const run = bridge.runOperation(handle, async (transfer) => {
        if (transfer.direction === "out") {
          last = transfer.data[0]!;
          if (last === 0x05) sawID = true;
          if (last === 0x0e) sawErase = true;
          if (sawID && last === 0x03) {
            postIDBegin = true;
            throw Error("Completed ID check");
          }
        } else {
          if (last === 0x05) return id;
          const reply = new Uint8Array(transfer.length);
          if (last === 0) {
            reply[4] = 1;
            reply[6] = 7;
          }
          return reply;
        }
      });
      if (idValid) await expect(run).rejects.toThrow("Completed ID check");
      else await expect(run).rejects.toMatchObject({ code: "ChipIdMismatch" });
      expect(sawID).toBe(true);
      expect(postIDBegin).toBe(idValid);
      expect(sawErase).toBe(false);
      cases++;
    }
  console.log(targets.length, "ID-bearing T48 profiles;", cases, "operations");
}, 30000);
