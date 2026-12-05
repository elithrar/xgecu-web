import { describe, expect, it, vi } from "vitest";
import { XgecuWebUSBError, xgecuErrorCodeFromAbi } from "../src/errors";
import { WasmBridge } from "../src/wasm";
import type { UsbTransfer, WasmExports } from "../src/wasm";

describe("WasmBridge", () => {
  it("requests the full catalog for an empty device search", () => {
    const fake = fakeExports();
    fake.result = new TextEncoder().encode("[]");
    const bridge = new WasmBridge(fake);

    bridge.deviceList({ programmer: "t48", search: "" });

    expect(fake.mp_device_list).toHaveBeenCalledWith(expect.any(Number), 0, 1, 0xffff_ffff);
  });

  it("keeps nonempty device searches bounded by default", () => {
    const fake = fakeExports();
    fake.result = new TextEncoder().encode("[]");
    const bridge = new WasmBridge(fake);

    bridge.deviceList({ programmer: "t48", search: "AT28" });

    expect(fake.mp_device_list).toHaveBeenCalledWith(expect.any(Number), 4, 1, 100);
  });

  it("maps the mandatory verification ABI error", () => {
    expect(xgecuErrorCodeFromAbi(29)).toBe("VerifyRequired");
  });

  it("maps parsed system info to a concrete programmer kind", () => {
    const fake = fakeExports();
    fake.mp_programmer_from_system_info = vi.fn(() => 2);
    const bridge = new WasmBridge(fake);

    expect(bridge.programmerFromSystemInfo(new Uint8Array(63))).toBe("t56");
    expect(fake.mp_programmer_from_system_info).toHaveBeenCalledOnce();
  });

  it("rejects unsupported parsed system info", () => {
    const fake = fakeExports();
    fake.error = "unsupported programmer system info";
    fake.mp_programmer_from_system_info = vi.fn(() => 0);

    expect(() => new WasmBridge(fake).programmerFromSystemInfo(new Uint8Array(63))).toThrow("unsupported programmer system info");
  });

  it("identifies a programmer through the system-info transfer", async () => {
    const fake = fakeExports();
    fake.mp_programmer_from_system_info = vi.fn(() => 1);
    const bridge = new WasmBridge(fake);
    const transfers: UsbTransfer[] = [];

    const programmer = await bridge.identifyProgrammer(async (transfer) => {
      transfers.push(transfer);
      if (transfer.direction === "in") return new Uint8Array(63);
    });

    expect(programmer).toBe("t48");
    expect(transfers).toEqual([
      { direction: "out", endpoint: 1, data: new Uint8Array(5) },
      { direction: "in", endpoint: 1, length: 80 }
    ]);
  });

  it("rejects an empty programmer system-info response", async () => {
    const bridge = new WasmBridge(fakeExports());

    await expect(bridge.identifyProgrammer(async () => undefined)).rejects.toMatchObject({ code: "UnsupportedProgrammer" });
  });

  it("rejects excess system-info bytes before passing them to Wasm", async () => {
    const fake = fakeExports();
    const bridge = new WasmBridge(fake);
    await expect(bridge.identifyProgrammer(async (transfer) =>
      transfer.direction === "in" ? new Uint8Array(transfer.length + 1) : undefined
    )).rejects.toMatchObject({ code: "WebUSBTransferFailed" });
    expect(fake.mp_programmer_from_system_info).not.toHaveBeenCalled();
  });

  it("surfaces start-operation errors from Wasm", () => {
    const fake = fakeExports();
    fake.error = "device not found";
    fake.mp_start_read_rom = vi.fn(() => 0);
    const bridge = new WasmBridge(fake);

    expect(() =>
      bridge.startReadROM({
        programmer: "t48",
        device: "missing",
        memory: "code",
        skipIdCheck: false,
        continueOnIdMismatch: false
      })
    ).toThrow("device not found");
  });

  it("rejects malformed low-level write options before calling Wasm", () => {
    const fake = fakeExports();
    const bridge = new WasmBridge(fake);

    expect(() => bridge.startWriteROM({
      programmer: "t48",
      device: "AT28C64B",
      memory: "code",
      data: new Uint8Array([1]),
      erase: true,
      eraseNumFuses: 256,
      erasePld: 0,
      verify: true,
      skipIdCheck: false,
      continueOnIdMismatch: false,
      unprotectBefore: false,
      protectAfter: false
    })).toThrow("eraseNumFuses must be an integer from 0 to 255");
    expect(fake.mp_start_write_rom).not.toHaveBeenCalled();
  });

  it("runs OUT and IN transfers and always destroys the operation", async () => {
    const fake = fakeExports();
    const outbound = new Uint8Array([0xa5, 0x5a]);
    fake.writeMemory(256, outbound);
    fake.sequence = [1, 2, 0];
    fake.transferPtr = 256;
    fake.transferLen = outbound.byteLength;
    fake.inLength = 3;
    fake.result = new Uint8Array([0x42]);
    const bridge = new WasmBridge(fake);
    const seen: UsbTransfer[] = [];

    const handle = startTestRead(bridge);
    const result = await bridge.runOperation(handle, async (transfer) => {
      seen.push(transfer);
      if (transfer.direction === "in") return new Uint8Array([1, 2, 3]);
      return;
    });

    expect(seen).toEqual([
      { direction: "out", endpoint: 1, data: outbound },
      { direction: "in", endpoint: 2, length: 3 }
    ]);
    expect(fake.completedIn).toEqual(new Uint8Array([1, 2, 3]));
    expect(result).toEqual(new Uint8Array([0x42]));
    expect(fake.mp_operation_destroy).toHaveBeenCalledWith(1);
  });

  it("emits progress only when the public progress values change", async () => {
    const fake = fakeExports();
    fake.sequence = [1, 2, 0];
    fake.inLength = 1;
    fake.mp_operation_phase = vi.fn()
      .mockReturnValueOnce(5)
      .mockReturnValueOnce(5)
      .mockReturnValueOnce(8);
    fake.mp_operation_offset = vi.fn(() => 512);
    fake.mp_operation_total = vi.fn(() => 8192);
    const onProgress = vi.fn();

    const bridge = new WasmBridge(fake);
    await bridge.runOperation(
      startTestRead(bridge),
      async (transfer) => transfer.direction === "in" ? new Uint8Array([1]) : undefined,
      { onProgress }
    );

    expect(onProgress).toHaveBeenCalledTimes(2);
    expect(onProgress).toHaveBeenNthCalledWith(1, { phase: "reading", offset: 512, total: 8192 });
    expect(onProgress).toHaveBeenNthCalledWith(2, { phase: "done", offset: 512, total: 8192 });
  });

  it("destroys failed operations and reports Wasm errors", async () => {
    const fake = fakeExports();
    fake.error = "VerifyFailed";
    fake.sequence = [3];
    const bridge = new WasmBridge(fake);

    await expect(bridge.runOperation(startTestRead(bridge), async () => undefined)).rejects.toThrow(XgecuWebUSBError);
    expect(fake.mp_operation_destroy).toHaveBeenCalledWith(1);
  });

  it("aborts and drains cleanup when a progress callback throws", async () => {
    const fake = fakeExports();
    fake.sequence = [1, 1, 3];
    const bridge = new WasmBridge(fake);
    const transfers: UsbTransfer[] = [];

    await expect(bridge.runOperation(startTestRead(bridge), async (transfer) => {
      transfers.push(transfer);
    }, { onProgress: () => { throw new Error("progress failed"); } })).rejects.toThrow("progress failed");

    expect(fake.mp_operation_abort).toHaveBeenCalledWith(1);
    expect(transfers).toHaveLength(2);
    expect(fake.mp_operation_destroy).toHaveBeenCalledWith(1);
  });

  it("awaits asynchronous progress callbacks", async () => {
    const fake = fakeExports();
    fake.sequence = [1, 0];
    const bridge = new WasmBridge(fake);
    const completed: string[] = [];

    await bridge.runOperation(startTestRead(bridge), async () => undefined, {
      onProgress: async () => {
        await Promise.resolve();
        completed.push("progress");
      }
    });

    expect(completed).toEqual(["progress"]);
  });

  it("rejects duplicate runners and disposes unstarted operations once", async () => {
    const fake = fakeExports();
    fake.sequence = [1, 0];
    const bridge = new WasmBridge(fake);
    let release!: () => void;
    const handle = startTestRead(bridge);
    const first = bridge.runOperation(handle, () => new Promise<void>((resolve) => { release = resolve; }));

    await expect(bridge.runOperation(handle, async () => undefined)).rejects.toMatchObject({ code: "OperationInProgress" });
    expect(() => bridge.disposeOperation(handle)).toThrow("currently running");
    release();
    await first;
    await expect(bridge.runOperation(handle, async () => undefined)).rejects.toMatchObject({ code: "InvalidInput" });

    const unused = startTestRead(bridge);
    bridge.disposeOperation(unused);
    bridge.disposeOperation(unused);
    expect(fake.mp_operation_destroy).toHaveBeenCalledTimes(2);
  });

  it("rejects a token from another bridge without consuming either operation", async () => {
    const firstFake = fakeExports();
    const secondFake = fakeExports();
    const first = new WasmBridge(firstFake);
    const second = new WasmBridge(secondFake);
    const firstHandle = startTestRead(first);
    const secondHandle = startTestRead(second);
    const transfer = vi.fn(async () => undefined);
    await expect(second.runOperation(firstHandle, transfer)).rejects.toMatchObject({ code: "InvalidInput" });
    second.disposeOperation(firstHandle);
    expect(secondFake.mp_operation_destroy).not.toHaveBeenCalled();
    expect(transfer).not.toHaveBeenCalled();
    await first.runOperation(firstHandle, transfer);
    await second.runOperation(secondHandle, transfer);
    expect(firstFake.mp_operation_destroy).toHaveBeenCalledExactlyOnceWith(1);
    expect(secondFake.mp_operation_destroy).toHaveBeenCalledExactlyOnceWith(1);
  });

  it("quarantines when Wasm cannot safely send a cleanup command", async () => {
    const fake = fakeExports();
    fake.sequence = [1, 3];
    vi.mocked(fake.mp_operation_abort).mockReturnValue(1);
    const bridge = new WasmBridge(fake);
    const onCleanupFailure = vi.fn();
    const transfer = vi.fn(async () => { throw new Error("incomplete EP1 upload"); });

    await expect(bridge.runOperation(startTestRead(bridge), transfer, { onCleanupFailure }))
      .rejects.toMatchObject({ code: "WebUSBLifecycleFailed" });
    expect(onCleanupFailure).toHaveBeenCalledOnce();
    expect(transfer).toHaveBeenCalledTimes(1);
  });

  it("reports cleanup failure when the abort transaction cannot be drained", async () => {
    const fake = fakeExports();
    fake.sequence = [1, 1];
    const bridge = new WasmBridge(fake);
    const onCleanupFailure = vi.fn();

    await expect(bridge.runOperation(startTestRead(bridge), async () => {
      throw new Error("USB disconnected");
    }, { onCleanupFailure })).rejects.toMatchObject({ code: "WebUSBLifecycleFailed" });

    expect(onCleanupFailure).toHaveBeenCalledOnce();
    expect(fake.mp_operation_destroy).toHaveBeenCalledWith(1);
  });

  it.each([false, true])("rejects oversized IN data (during cleanup: %s)", async (duringCleanup) => {
    const fake = fakeExports();
    fake.sequence = duringCleanup ? [1, 2, 3] : [2, 3];
    fake.inLength = 8;
    const bridge = new WasmBridge(fake);
    const onCleanupFailure = vi.fn();
    const run = bridge.runOperation(startTestRead(bridge), async (transfer) => {
      if (transfer.direction === "out") throw new Error("initial OUT failed");
      return new Uint8Array(transfer.length + 1);
    }, { onCleanupFailure });

    await expect(run).rejects.toMatchObject({ code: duringCleanup ? "WebUSBLifecycleFailed" : "WebUSBTransferFailed" });
    expect(onCleanupFailure).toHaveBeenCalledTimes(duringCleanup ? 1 : 0);
    expect(fake.completedIn).toHaveLength(0);
    expect(fake.mp_operation_destroy).toHaveBeenCalledExactlyOnceWith(1);
  });

  it("quarantines a cleanup transfer when USB succeeds but Wasm rejects its acknowledgment", async () => {
    const fake = fakeExports();
    fake.sequence = [1, 1, 2, 3];
    fake.inLength = 8;
    vi.mocked(fake.mp_operation_complete).mockImplementation((_handle, status, _ptr, length) =>
      status !== 0 || length > 0 ? 1 : 0
    );
    const bridge = new WasmBridge(fake);
    const onCleanupFailure = vi.fn();
    const originalError = new Error("USB write failed");
    const transfer = vi.fn(async (request: UsbTransfer) => {
      if (request.direction === "in") return Uint8Array.of(0, 1, 0, 0, 0, 0, 0, 0);
    }).mockRejectedValueOnce(originalError);

    await expect(bridge.runOperation(startTestRead(bridge), transfer, { onCleanupFailure }))
      .rejects.toMatchObject({ code: "WebUSBLifecycleFailed", cause: originalError });
    expect(onCleanupFailure).toHaveBeenCalledOnce();
    expect(transfer).toHaveBeenCalledTimes(3);
    expect(fake.mp_operation_destroy).toHaveBeenCalledExactlyOnceWith(1);
  });
});

function startTestRead(bridge: WasmBridge) {
  return bridge.startReadROM({
    programmer: "t48",
    device: "AT28C64B",
    memory: "code",
    skipIdCheck: false,
    continueOnIdMismatch: false
  });
}

type MutableWasmExports = WasmExports & {
  completedIn: Uint8Array;
  currentKind: number;
  error: string;
  inLength: number;
  result: Uint8Array;
  sequence: number[];
  transferLen: number;
  transferPtr: number;
  writeMemory(ptr: number, bytes: Uint8Array): void;
};

function fakeExports(): MutableWasmExports {
  const memory = new WebAssembly.Memory({ initial: 1 });
  const encoder = new TextEncoder();
  let nextPtr = 1024;
  const fake = {
    memory,
    completedIn: new Uint8Array(),
    currentKind: 0,
    error: "",
    inLength: 0,
    result: new Uint8Array(),
    sequence: [] as number[],
    transferLen: 0,
    transferPtr: 0,
    writeMemory(ptr: number, bytes: Uint8Array): void {
      new Uint8Array(memory.buffer, ptr, bytes.byteLength).set(bytes);
    },
    mp_alloc: vi.fn((len: number) => {
      const ptr = nextPtr;
      nextPtr += Math.max(len, 1);
      return ptr;
    }),
    mp_free: vi.fn((_ptr: number, _len: number) => {}),
    mp_result_ptr: vi.fn(() => {
      fake.writeMemory(512, fake.result);
      return fake.result.byteLength === 0 ? 0 : 512;
    }),
    mp_result_len: vi.fn(() => fake.result.byteLength),
    mp_last_error_ptr: vi.fn(() => {
      const bytes = encoder.encode(fake.error);
      fake.writeMemory(384, bytes);
      return bytes.byteLength === 0 ? 0 : 384;
    }),
    mp_last_error_len: vi.fn(() => encoder.encode(fake.error).byteLength),
    mp_device_list: vi.fn(() => 0),
    mp_device_detail: vi.fn(() => 0),
    mp_programmer_from_system_info: vi.fn(() => 1),
    mp_start_pin_check: vi.fn(() => 3),
    mp_start_read_rom: vi.fn(() => 1),
    mp_start_write_rom: vi.fn(() => 2),
    mp_operation_next: vi.fn(() => {
      fake.currentKind = fake.sequence.shift() ?? 0;
      return fake.currentKind;
    }),
    mp_transfer_endpoint: vi.fn(() => (fake.currentKind === 1 ? 1 : 2)),
    mp_transfer_ptr: vi.fn(() => fake.transferPtr),
    mp_transfer_len: vi.fn(() => (fake.currentKind === 2 ? fake.inLength : fake.transferLen)),
    mp_operation_complete: vi.fn((_handle: number, _status: number, dataPtr: number, dataLen: number) => {
      if (dataLen !== 0) fake.completedIn = new Uint8Array(memory.buffer, dataPtr, dataLen).slice();
      return 0;
    }),
    mp_operation_result: vi.fn(() => 0),
    mp_operation_result_ptr: vi.fn(() => {
      fake.writeMemory(512, fake.result);
      return fake.result.byteLength === 0 ? 0 : 512;
    }),
    mp_operation_result_len: vi.fn(() => fake.result.byteLength),
    mp_operation_error_ptr: vi.fn(() => {
      const bytes = encoder.encode(fake.error);
      fake.writeMemory(384, bytes);
      return bytes.byteLength === 0 ? 0 : 384;
    }),
    mp_operation_error_len: vi.fn(() => encoder.encode(fake.error).byteLength),
    mp_operation_error_code: vi.fn(() => 1),
    mp_operation_abort: vi.fn(() => 0),
    mp_operation_offset: vi.fn(() => 0),
    mp_operation_total: vi.fn(() => 0),
    mp_operation_phase: vi.fn(() => 8),
    mp_operation_destroy: vi.fn((_handle: number) => {})
  };
  return fake as MutableWasmExports;
}
