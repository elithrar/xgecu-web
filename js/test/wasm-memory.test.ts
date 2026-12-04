import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { WasmBridge, type WasmExports } from "../src/wasm";

async function growingBridge() {
  const module = await WebAssembly.instantiate(await readFile(new URL("../../dist/xgecu_web.wasm", import.meta.url)));
  const abi = module.instance.exports as unknown as WasmExports;
  // Force a valid allocator behavior on each bridge allocation, independent of heap layout.
  const bridge = new WasmBridge({
    ...abi,
    mp_alloc(length) {
      abi.memory.grow(1);
      return abi.mp_alloc(length);
    }
  });
  return { abi, bridge };
}

it("identifies a T56 from a linear-memory view across allocation growth", async () => {
  const { abi, bridge } = await growingBridge();
  const ptr = abi.mp_alloc(63);
  try {
    const info = bridge.memoryBytes(ptr, 63);
    info[4] = 1;
    info[6] = 6;
    expect(bridge.programmerFromSystemInfo(info)).toBe("t56");
  } finally {
    abi.mp_free(ptr, 63);
  }
});

it("retains a write image in linear memory while allocating the device name", async () => {
  const { abi, bridge } = await growingBridge();
  const ptr = abi.mp_alloc(1);
  try {
    const data = bridge.memoryBytes(ptr, 1);
    data[0] = 0xab;
    const handle = bridge.startWriteROM({
      programmer: "t48", device: "AT28C64B", memory: "code", data,
      erase: false, eraseNumFuses: 0, erasePld: 0, verify: true,
      skipIdCheck: false, continueOnIdMismatch: false, unprotectBefore: false, protectAfter: false
    });
    bridge.disposeOperation(handle);
  } finally {
    abi.mp_free(ptr, 1);
  }
});
