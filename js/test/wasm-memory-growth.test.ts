/// <reference types="node" />
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { WasmBridge, type WasmExports } from "../src/wasm";

async function growingBridge() {
  const { instance } = await WebAssembly.instantiate(
    readFileSync(new URL("../../dist/xgecu_web.wasm", import.meta.url)), {}
  );
  const abi = instance.exports as unknown as WasmExports;
  const mp_alloc = vi.fn((len: number) => {
    abi.memory.grow(1);
    return abi.mp_alloc(len);
  });
  const mp_free = vi.fn(abi.mp_free);
  return { abi, bridge: new WasmBridge({ ...abi, mp_alloc, mp_free }), mp_alloc, mp_free };
}

describe("Wasm-backed bridge input", () => {
  it.each([[7, "t48"], [6, "t56"]] as const)("identifies model %i across allocator growth", async (model, kind) => {
    const { abi, bridge, mp_alloc, mp_free } = await growingBridge();
    const ptr = abi.mp_alloc(80);
    try {
      const reply = bridge.memoryBytes(ptr, 80);
      reply.fill(0);
      reply[4] = 1;
      reply[6] = model;
      await expect(bridge.identifyProgrammer(async (transfer) => {
        if (transfer.direction === "in") return reply;
      })).resolves.toBe(kind);
      expect(mp_free).toHaveBeenCalledTimes(mp_alloc.mock.calls.length);
    } finally {
      abi.mp_free(ptr, 80);
    }
  });

  it("retains a write image while allocating the device name", async () => {
    const { abi, bridge } = await growingBridge();
    const ptr = abi.mp_alloc(8192);
    try {
      const data = bridge.memoryBytes(ptr, 8192);
      data.fill(0x5a);
      const handle = bridge.startWriteROM({
        programmer: "t48", device: "AT28C64B", memory: "code", data,
        erase: true, eraseNumFuses: 0, erasePld: 0, verify: true,
        skipIdCheck: false, continueOnIdMismatch: false, unprotectBefore: false, protectAfter: false
      });
      bridge.disposeOperation(handle);
    } finally {
      abi.mp_free(ptr, 8192);
    }
  });
});
