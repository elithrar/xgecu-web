import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { WebUSBTransferError, XgecuWebUSBError } from "../src/errors";
import { BrowserXgecuWebUSB, WebUSBProgrammerConnection, createProgrammer, performWebUSBTransfer } from "../src/webusb";
import type { USBConfigurationLike, USBDeviceLike, USBNavigatorLike } from "../src/types";
import type { UsbTransferHandler, WasmBridge } from "../src/wasm";

class FakeDevice implements USBDeviceLike {
  opened = false;
  vendorId = 0xa466;
  productId = 0x0a53;
  productName = "T48";
  manufacturerName = "XGecu";
  serialNumber = "TEST";
  configuration: USBConfigurationLike | null = null;
  out: Array<{ endpoint: number; data: Uint8Array }> = [];
  in: Uint8Array[] = [new Uint8Array([1, 2, 3, 4])];
  outStatus: "ok" | "stall" | "babble" = "ok";
  inStatus: "ok" | "stall" | "babble" = "ok";
  bytesWritten: number | undefined;
  omitInData = false;
  failRelease = false;
  failClose = false;
  failClaim = false;
  failTransferIn: unknown;

  async open(): Promise<void> {
    this.opened = true;
  }

  async close(): Promise<void> {
    if (this.failClose) throw new Error("close failed");
    this.opened = false;
  }

  async selectConfiguration(configurationValue: number): Promise<void> {
    this.configuration = { configurationValue };
  }

  claimInterface = vi.fn(async (_interfaceNumber: number) => {
    if (this.failClaim) throw new Error("claim failed");
  });
  selectAlternateInterface = vi.fn(async (_interfaceNumber: number, alternateSetting: number) => {
    const usbInterface = this.configuration?.interfaces?.[0];
    const alternate = usbInterface?.alternates.find((entry) => entry.alternateSetting === alternateSetting);
    if (usbInterface && alternate) (usbInterface as { alternate: typeof alternate }).alternate = alternate;
  });
  releaseInterface = vi.fn(async (_interfaceNumber: number) => {
    if (this.failRelease) throw new Error("release failed");
  });

  async transferOut(endpointNumber: number, data: BufferSource) {
    this.out.push({ endpoint: endpointNumber, data: bufferSourceBytes(data) });
    return { status: this.outStatus, bytesWritten: this.bytesWritten ?? this.out[this.out.length - 1].data.byteLength };
  }

  async transferIn(endpointNumber: number, length: number) {
    if (this.failTransferIn) throw this.failTransferIn;
    if (this.omitInData) return { status: this.inStatus };
    const next = this.in.shift() ?? new Uint8Array(length);
    return { status: this.inStatus, data: new DataView(next.buffer, next.byteOffset, next.byteLength) };
  }
}

describe("performWebUSBTransfer", () => {
  it("maps ABI OUT transfers to WebUSB transferOut", async () => {
    const device = new FakeDevice();
    await performWebUSBTransfer(device, { direction: "out", endpoint: 1, data: new Uint8Array([0xaa, 0xbb]) });
    expect(device.out).toEqual([{ endpoint: 1, data: new Uint8Array([0xaa, 0xbb]) }]);
  });

  it("maps ABI IN transfers to WebUSB transferIn", async () => {
    const device = new FakeDevice();
    const data = await performWebUSBTransfer(device, { direction: "in", endpoint: 2, length: 4 });
    expect(data).toEqual(new Uint8Array([1, 2, 3, 4]));
  });

  it("accepts a successful short IN packet for protocol-level validation", async () => {
    const device = new FakeDevice();
    const data = await performWebUSBTransfer(device, { direction: "in", endpoint: 1, length: 20 });
    expect(data).toEqual(new Uint8Array([1, 2, 3, 4]));
  });

  it("wraps rejected WebUSB transfers with a stable error code", async () => {
    const device = new FakeDevice();
    const cause = new DOMException("disconnected", "NetworkError");
    device.failTransferIn = cause;
    await expect(performWebUSBTransfer(device, { direction: "in", endpoint: 1, length: 4 })).rejects.toMatchObject({
      code: "WebUSBTransferFailed",
      cause
    });
  });

  it("rejects a USB adapter response longer than the requested transfer", async () => {
    const device = new FakeDevice();
    device.in = [new Uint8Array(5)];
    await expect(performWebUSBTransfer(device, { direction: "in", endpoint: 1, length: 4 }))
      .rejects.toMatchObject({ code: "WebUSBTransferFailed" });
  });

  it("rejects failed OUT transfers", async () => {
    const device = new FakeDevice();
    device.outStatus = "stall";
    await expect(performWebUSBTransfer(device, { direction: "out", endpoint: 1, data: new Uint8Array([0xaa]) })).rejects.toThrow(WebUSBTransferError);
  });

  it("rejects short OUT transfers", async () => {
    const device = new FakeDevice();
    device.bytesWritten = 0;
    await expect(performWebUSBTransfer(device, { direction: "out", endpoint: 1, data: new Uint8Array([0xaa]) })).rejects.toThrow("wrote 0 of 1 bytes");
  });

  it("rejects failed or empty IN transfers", async () => {
    const stalled = new FakeDevice();
    stalled.inStatus = "stall";
    await expect(performWebUSBTransfer(stalled, { direction: "in", endpoint: 1, length: 4 })).rejects.toThrow(WebUSBTransferError);

    const empty = new FakeDevice();
    empty.omitInData = true;
    await expect(performWebUSBTransfer(empty, { direction: "in", endpoint: 1, length: 4 })).rejects.toThrow("returned no data");
  });
});

describe("BrowserXgecuWebUSB", () => {
  it.each(["deviceList", "resolveDevice"] as const)("preserves domain error identity from %s", (method) => {
    const wasm = fakeWasm();
    const failure = new XgecuWebUSBError("catalog failed", "InvalidInput", new Error("decode failed"));
    const call = vi.spyOn(wasm, method).mockImplementation(() => { throw failure; });
    const api = new BrowserXgecuWebUSB(wasm);
    let received: unknown;
    try {
      if (method === "deviceList") api.deviceList();
      else api.resolveDevice("AT28C64B");
    } catch (error) {
      received = error;
    }
    expect(received).toBe(failure);
    expect(call).toHaveBeenCalledOnce();
  });

  it.each(["throw", "reject"] as const)("maps a device-list %s once and permits an explicit read-only retry", async (mode) => {
    const device = new FakeDevice();
    const usb = fakeUsb(device);
    const cause = new DOMException("USB service unavailable", "NetworkError");
    const getDevices = vi.spyOn(usb, "getDevices");
    if (mode === "throw") getDevices.mockImplementationOnce(() => { throw cause; });
    else getDevices.mockRejectedValueOnce(cause);
    const api = new BrowserXgecuWebUSB(fakeWasm(), usb);

    await expect(api.getProgrammers()).rejects.toMatchObject({
      name: "XgecuWebUSBError", code: "Unknown", cause
    });
    expect(getDevices).toHaveBeenCalledOnce();
    expect(await api.getProgrammers()).toHaveLength(1);
    expect(getDevices).toHaveBeenCalledTimes(2);
    expect(device.opened).toBe(false);
    expect(device.out).toHaveLength(0);
  });

  it("preserves permission cancellation without reopening the chooser", async () => {
    const device = new FakeDevice();
    const usb = fakeUsb(device);
    const cause = new DOMException("No device selected", "NotFoundError");
    const requestDevice = vi.spyOn(usb, "requestDevice").mockRejectedValue(cause);
    const open = vi.spyOn(device, "open");
    const api = new BrowserXgecuWebUSB(fakeWasm(), usb);
    await expect(api.requestProgrammer()).rejects.toMatchObject({ code: "Unknown", cause });
    expect(requestDevice).toHaveBeenCalledOnce();
    expect(open).not.toHaveBeenCalled();
  });

  it("preserves domain error identity through asynchronous capture", async () => {
    const usb = fakeUsb(new FakeDevice());
    const failure = new XgecuWebUSBError("USB unavailable", "WebUSBUnavailable");
    const getDevices = vi.spyOn(usb, "getDevices").mockRejectedValue(failure);
    const api = new BrowserXgecuWebUSB(fakeWasm(), usb);
    await expect(api.getProgrammers()).rejects.toBe(failure);
    expect(getDevices).toHaveBeenCalledOnce();
  });

  it("initializes the shipped catalog without WebUSB", async () => {
    vi.stubGlobal("navigator", {});
    vi.stubGlobal("fetch", async () => new Response(readFileSync(new URL("../../dist/xgecu_web.wasm", import.meta.url))));
    try {
      const api = await createProgrammer();
      expect(api.deviceList()).toHaveLength(11);
      expect(api.resolveDevice("W27C257", "t48")?.codeMemorySize).toBe(32768);
      await expect(api.requestProgrammer()).rejects.toMatchObject({ code: "WebUSBUnavailable" });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each([
    { model: 7, firmware: 1, length: 80, expected: "t48" },
    { model: 6, firmware: 1, length: 80, expected: "t56" },
    { model: 7, firmware: 0, length: 80, error: "UnsupportedProgrammer" },
    { model: 7, firmware: 1, length: 62, error: "UnsupportedProgrammer" },
    { model: 255, firmware: 1, length: 80, error: "UnsupportedProgrammer" },
  ])("identifies via shipped Wasm without accessing chip pins: %j", async ({ model, firmware, length, expected, error }) => {
    vi.stubGlobal("fetch", async () => new Response(readFileSync(new URL("../../dist/xgecu_web.wasm", import.meta.url))));
    try {
      const device = new FakeDevice();
      const response = new Uint8Array(length);
      response[4] = firmware;
      response[6] = model;
      device.in = [response];
      const api = await createProgrammer({ usb: fakeUsb(device) });
      const connection = await api.requestProgrammer();
      try {
        if (error) await expect(api.identifyProgrammer(connection)).rejects.toMatchObject({ code: error });
        else expect(await api.identifyProgrammer(connection)).toBe(expected);
        expect(device.out).toEqual([{ endpoint: 1, data: new Uint8Array(5) }]);
      } finally {
        await connection.close();
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each(["read", "write", "contacts"] as const)(
    "blocks %s when the operation-time model contradicts a T56 probe",
    async (operation) => {
      const device = new FakeDevice();
      const t56 = new Uint8Array(80);
      t56[4] = 1;
      t56[6] = 6;
      const t48 = t56.slice();
      t48[6] = 7;
      device.in = [t56, t48];
      vi.stubGlobal("fetch", async () => new Response(readFileSync(new URL("../../dist/xgecu_web.wasm", import.meta.url))));
      try {
        const api = await createProgrammer({ usb: fakeUsb(device) });
        const programmer = await api.connectProgrammer(device);
        try {
          expect(await api.identifyProgrammer(programmer)).toBe("t56");
          const options = { programmer, device: "AT28C64B" };
          const run = operation === "read" ? api.readROM(options)
            : operation === "write" ? api.writeROM({ ...options, data: new Uint8Array(8192) })
            : api.checkPinContacts(options);
          await expect(run).rejects.toMatchObject({
            code: operation === "contacts" ? "PinCheckUnavailable" : "ProgrammerMismatch",
          });
          expect(device.out.every(({ endpoint, data }) => endpoint === 1 && data[0] === 0)).toBe(true);
        } finally {
          await programmer.close();
        }
      } finally {
        vi.unstubAllGlobals();
      }
    }
  );

  it.each(["read", "contacts"] as const)(
    "blocks a T48 %s on the T76 USB product ID",
    async (operation) => {
      const device = new FakeDevice();
      device.productId = 0x1a86;
      const response = new Uint8Array(80);
      response[4] = 1;
      response[6] = 7;
      device.in = [response];
      vi.stubGlobal("fetch", async () => new Response(readFileSync(new URL("../../dist/xgecu_web.wasm", import.meta.url))));
      try {
        const api = await createProgrammer({ usb: fakeUsb(device) });
        const programmer = await api.connectProgrammer(device);
        try {
          const options = { programmer, programmerKind: "t48" as const, device: "AT28C64B" };
          await expect(operation === "read" ? api.readROM(options) : api.checkPinContacts(options))
            .rejects.toMatchObject({ code: "ProgrammerMismatch" });
          expect(device.out).toHaveLength(0);
        } finally {
          await programmer.close();
        }
      } finally {
        vi.unstubAllGlobals();
      }
    }
  );

  it("browses the catalog without WebUSB and rejects hardware access when unavailable", async () => {
    vi.stubGlobal("navigator", {});
    try {
      const api = new BrowserXgecuWebUSB(fakeWasm());
      expect(api.deviceList()).toHaveLength(1);
      expect(api.resolveDevice("AT28C64B")).toMatchObject({ name: "AT28C64B@DIP28" });
      await expect(api.getProgrammers()).rejects.toMatchObject({ code: "WebUSBUnavailable" });
      await expect(api.requestProgrammer()).rejects.toMatchObject({ code: "WebUSBUnavailable" });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("identifies the reported model instead of the shared USB product name", async () => {
    const device = new FakeDevice();
    const wasm = fakeWasm();
    wasm.identifyProgrammer = vi.fn(async () => "t56" as const);
    const api = new BrowserXgecuWebUSB(wasm, fakeUsb(device));
    const connection = await api.requestProgrammer();
    expect(await api.identifyProgrammer(connection)).toBe("t56");
    expect(wasm.identifyProgrammer).toHaveBeenCalledOnce();
    await connection.close();
    await expect(api.identifyProgrammer(connection)).rejects.toMatchObject({ code: "WebUSBLifecycleFailed" });
    expect(wasm.identifyProgrammer).toHaveBeenCalledOnce();
  });

  it("rejects a programmer model that disagrees with its USB identity", async () => {
    const device = new FakeDevice();
    const wasm = fakeWasm();
    wasm.identifyProgrammer = async () => "t76";
    const api = new BrowserXgecuWebUSB(wasm, fakeUsb(device));
    const connection = await api.requestProgrammer();
    await expect(api.identifyProgrammer(connection)).rejects.toMatchObject({ code: "ProgrammerMismatch" });
    await connection.close();
  });

  it("serializes programmer identification and prevents close or chip operations during it", async () => {
    const device = new FakeDevice();
    const wasm = fakeWasm();
    let release!: (kind: "t48") => void;
    wasm.identifyProgrammer = () => new Promise((resolve) => { release = resolve; });
    const api = new BrowserXgecuWebUSB(wasm, fakeUsb(device));
    const connection = await api.requestProgrammer();
    const pending = api.identifyProgrammer(connection);
    await vi.waitFor(() => expect(release).toBeDefined());
    await expect(api.readROM({ programmer: connection, device: "AT28C64B" })).rejects.toMatchObject({ code: "OperationInProgress" });
    await expect(connection.close()).rejects.toMatchObject({ code: "OperationInProgress" });
    release("t48");
    expect(await pending).toBe("t48");
    await connection.close();
  });

  it("opens, configures, and claims requested programmers", async () => {
    const device = new FakeDevice();
    device.productName = "XGecu T48 \0";
    device.manufacturerName = "XGecu.com\0\0";
    device.serialNumber = "";
    const usb: USBNavigatorLike = {
      requestDevice: vi.fn(async () => device),
      getDevices: vi.fn(async () => [device])
    };
    const api = new BrowserXgecuWebUSB(fakeWasm(), usb);

    const programmer = await api.requestProgrammer();

    expect(programmer.opened).toBe(true);
    expect(programmer.productName).toBe("XGecu T48");
    expect(programmer.manufacturerName).toBe("XGecu.com");
    expect(programmer.serialNumber).toBeUndefined();
    expect(device.configuration).toEqual({ configurationValue: 1 });
    expect(device.claimInterface).toHaveBeenCalledWith(0);
  });

  it.each(["close", "setup failure"] as const)("preserves a caller's preclaimed interface on %s", async (outcome) => {
    const device = new FakeDevice();
    device.opened = true;
    const alternate = {
      alternateSetting: 0,
      endpoints: outcome === "close" ? [
        { endpointNumber: 1, direction: "in", type: "bulk" },
        { endpointNumber: 1, direction: "out", type: "bulk" }
      ] as const : []
    };
    const usbInterface = { interfaceNumber: 0, alternate, alternates: [alternate], claimed: true };
    device.configuration = { configurationValue: 1, interfaces: [usbInterface] };
    device.claimInterface.mockImplementation(async () => { usbInterface.claimed = true; });
    device.releaseInterface.mockImplementation(async () => { usbInterface.claimed = false; });
    const api = new BrowserXgecuWebUSB(fakeWasm(), fakeUsb(device));
    if (outcome === "close") {
      const connection = await api.connectProgrammer(device);
      await api.identifyProgrammer(connection);
      await connection.close();
    } else {
      await expect(api.connectProgrammer(device)).rejects.toMatchObject({ code: "WebUSBLifecycleFailed" });
    }
    expect(device.opened).toBe(true);
    expect(usbInterface.claimed).toBe(true);
    expect(device.releaseInterface).not.toHaveBeenCalled();
  });

  it("releases the claimed interface before closing", async () => {
    const device = new FakeDevice();
    const programmer = await new BrowserXgecuWebUSB(fakeWasm(), {
      requestDevice: vi.fn(async () => device),
      getDevices: vi.fn(async () => [device])
    }).requestProgrammer();

    await programmer.close();

    expect(device.releaseInterface).toHaveBeenCalledWith(0);
    expect(device.opened).toBe(false);
  });

  it("reclaims interface 0 when another user of the USB device released it", async () => {
    const device = new FakeDevice();
    device.opened = true;
    const alternate = { alternateSetting: 0, endpoints: [
      { endpointNumber: 1, direction: "in", type: "bulk" },
      { endpointNumber: 1, direction: "out", type: "bulk" }
    ] as const };
    const usbInterface = { interfaceNumber: 0, alternate, alternates: [alternate], claimed: false };
    device.configuration = { configurationValue: 1, interfaces: [usbInterface] };
    device.claimInterface.mockImplementation(async () => { usbInterface.claimed = true; });
    device.releaseInterface.mockImplementation(async () => { usbInterface.claimed = false; });
    const api = new BrowserXgecuWebUSB(fakeWasm(), fakeUsb(device));
    const connection = await api.connectProgrammer(device);
    await device.releaseInterface(0);
    await api.identifyProgrammer(connection);
    expect(usbInterface.claimed).toBe(true);
    expect(device.claimInterface).toHaveBeenCalledTimes(2);
    await connection.close();
    expect(usbInterface.claimed).toBe(false);
    expect(device.opened).toBe(true);
  });

  it("prevents new wrappers from attaching while the last connection closes", async () => {
    const device = new FakeDevice();
    const api = new BrowserXgecuWebUSB(fakeWasm(), fakeUsb(device));
    const connection = await api.connectProgrammer(device);
    let finishRelease!: () => void;
    device.releaseInterface.mockImplementationOnce(() => new Promise<void>((resolve) => { finishRelease = resolve; }));
    const closing = connection.close();
    try {
      expect(() => new WebUSBProgrammerConnection(device)).toThrowError(
        expect.objectContaining({ code: "OperationInProgress" })
      );
      await expect(api.connectProgrammer(device)).rejects.toMatchObject({ code: "OperationInProgress" });
    } finally {
      finishRelease();
      await closing;
    }
    const reopened = await api.connectProgrammer(device);
    expect(reopened.opened).toBe(true);
    await reopened.close();
  });

  it("retains a caller-opened interface claim for retry when release fails", async () => {
    const device = new FakeDevice();
    device.opened = true;
    const close = vi.spyOn(device, "close");
    const programmer = await new BrowserXgecuWebUSB(fakeWasm(), fakeUsb(device)).connectProgrammer(device);
    device.failRelease = true;

    await expect(programmer.close()).rejects.toMatchObject({ code: "WebUSBLifecycleFailed" });
    expect(device.releaseInterface).toHaveBeenCalledTimes(1);
    device.failRelease = false;
    await programmer.close();
    expect(device.releaseInterface).toHaveBeenCalledTimes(2);
    expect(close).not.toHaveBeenCalled();
    expect(device.opened).toBe(true);
  });

  it("still closes when interface release fails", async () => {
    const device = new FakeDevice();
    device.failRelease = true;
    const programmer = await new BrowserXgecuWebUSB(fakeWasm(), {
      requestDevice: vi.fn(async () => device),
      getDevices: vi.fn(async () => [device])
    }).requestProgrammer();

    await expect(programmer.close()).resolves.toBeUndefined();

    expect(device.releaseInterface).toHaveBeenCalledWith(0);
    expect(device.opened).toBe(false);
  });

  it("routes readROM through the Wasm operation runner", async () => {
    const device = new FakeDevice();
    const wasm = fakeWasm();
    const runOperation = vi.spyOn(wasm, "runOperation");
    const api = new BrowserXgecuWebUSB(wasm, {
      requestDevice: vi.fn(async () => device),
      getDevices: vi.fn(async () => [device])
    });
    const programmer = await api.requestProgrammer();
    const data = await api.readROM({ programmer, device: "AT28C64B", skipIdCheck: true });

    expect(data).toHaveLength(8192);
    expect(data[0]).toBe(0x42);
    expect(runOperation).toHaveBeenCalledOnce();
  });

  it("rejects incomplete readROM results returned by the Wasm boundary", async () => {
    const device = new FakeDevice();
    const wasm = fakeWasm();
    vi.spyOn(wasm, "runOperation").mockResolvedValue(new Uint8Array(8191));
    const api = new BrowserXgecuWebUSB(wasm, fakeUsb(device));
    const programmer = await api.requestProgrammer();

    await expect(api.readROM({ programmer, device: "AT28C64B" })).rejects.toMatchObject({
      code: "ShortRead",
      message: "readROM returned 8191 of 8192 expected bytes for the selected memory region."
    });
  });

  it("rejects oversized readROM results returned by the Wasm boundary", async () => {
    const device = new FakeDevice();
    const wasm = fakeWasm();
    vi.spyOn(wasm, "runOperation").mockResolvedValue(new Uint8Array(8193));
    const api = new BrowserXgecuWebUSB(wasm, fakeUsb(device));
    const programmer = await api.requestProgrammer();

    await expect(api.readROM({ programmer, device: "AT28C64B" })).rejects.toMatchObject({
      code: "InvalidInput",
      message: "readROM returned 8193 of 8192 expected bytes for the selected memory region."
    });
  });

  it("runs an explicit T48 pin-contact check and returns device pin numbers", async () => {
    const device = new FakeDevice();
    const wasm = fakeWasm();
    const startPinCheck = vi.spyOn(wasm, "startPinCheck");
    vi.spyOn(wasm, "runOperation").mockResolvedValue(
      new TextEncoder().encode('{"passed":false,"checkedPins":[2,3,28],"badPins":[2]}')
    );
    const api = new BrowserXgecuWebUSB(wasm, fakeUsb(device));
    const programmer = await api.requestProgrammer();

    const options = { programmer, device: "AT28C64B", signal: new AbortController().signal };
    const signal = options.signal;
    const pending = api.checkPinContacts(options);
    options.device = "M27C64A";
    options.signal = AbortSignal.abort();
    await expect(pending).resolves.toEqual({
      passed: false,
      checkedPins: [2, 3, 28],
      badPins: [2]
    });
    expect(startPinCheck).toHaveBeenCalledWith({ programmer: "auto", device: "AT28C64B" });
    expect(wasm.runOperation).toHaveBeenCalledWith(3, expect.any(Function), expect.objectContaining({ signal }));
  });

  it("configures and claims already-open devices before reads", async () => {
    const device = new FakeDevice();
    device.opened = true;
    const api = new BrowserXgecuWebUSB(fakeWasm(), fakeUsb(device));
    const programmer = await api.connectProgrammer(device);

    await api.readROM({ programmer, device: "AT28C64B" });

    expect(device.configuration).toEqual({ configurationValue: 1 });
    expect(device.claimInterface).toHaveBeenCalledWith(0);
  });

  it("selects configuration 1 when another configuration is active", async () => {
    const device = new FakeDevice();
    device.opened = true;
    device.configuration = { configurationValue: 2 };
    const api = new BrowserXgecuWebUSB(fakeWasm(), fakeUsb(device));
    const programmer = await api.connectProgrammer(device);

    expect(device.configuration).toEqual({ configurationValue: 1 });
    expect(device.claimInterface).toHaveBeenCalledWith(0);
    await programmer.close();
  });

  it("selects an alternate exposing the required bulk endpoints", async () => {
    const device = new FakeDevice();
    const empty = { alternateSetting: 0, endpoints: [] } as const;
    const bulk = {
      alternateSetting: 1,
      endpoints: [
        { endpointNumber: 1, direction: "in", type: "bulk" },
        { endpointNumber: 1, direction: "out", type: "bulk" },
        { endpointNumber: 2, direction: "in", type: "bulk" },
        { endpointNumber: 2, direction: "out", type: "bulk" }
      ]
    } as const;
    device.opened = true;
    device.configuration = {
      configurationValue: 1,
      interfaces: [{ interfaceNumber: 0, alternate: empty, alternates: [empty, bulk] }]
    };

    await new BrowserXgecuWebUSB(fakeWasm(), fakeUsb(device)).connectProgrammer(device);

    expect(device.selectAlternateInterface).toHaveBeenCalledWith(0, 1);
  });

  it.each(["none", "command", "full"] as const)("uses the active command-only alternate despite fresh descriptors (earlier alternate: %s)", async (earlier) => {
    const device = new FakeDevice();
    const active = {
      alternateSetting: 3,
      endpoints: [
        { endpointNumber: 1, direction: "in", type: "bulk" },
        { endpointNumber: 1, direction: "out", type: "bulk" }
      ]
    } as const;
    const other = {
      alternateSetting: 0,
      endpoints: earlier === "full" ? [...active.endpoints,
        { endpointNumber: 2, direction: "in", type: "bulk" } as const,
        { endpointNumber: 2, direction: "out", type: "bulk" } as const
      ] : active.endpoints
    };
    device.configuration = {
      configurationValue: 1,
      interfaces: [{
        interfaceNumber: 0,
        alternate: active,
        alternates: earlier === "none" ? [{ ...active }] : [other, { ...active }]
      }]
    };
    Object.defineProperty(device, "selectAlternateInterface", { value: undefined });
    const api = new BrowserXgecuWebUSB(fakeWasm(), fakeUsb(device));
    const connection = await api.connectProgrammer(device);
    expect(connection.opened).toBe(true);
    await connection.close();
  });

  it("preserves the T56 command-only endpoint fallback", async () => {
    const device = new FakeDevice();
    const empty = { alternateSetting: 0, endpoints: [] } as const;
    const t56 = {
      alternateSetting: 3,
      endpoints: [
        { endpointNumber: 1, direction: "in", type: "bulk" },
        { endpointNumber: 1, direction: "out", type: "bulk" }
      ]
    } as const;
    device.opened = true;
    device.configuration = {
      configurationValue: 1,
      interfaces: [{ interfaceNumber: 0, alternate: empty, alternates: [empty, t56] }]
    };

    const wasm = fakeWasm();
    vi.spyOn(wasm, "identifyProgrammer").mockResolvedValue("t56");
    const requirement = { programmer: "t56", name: "ROM28P41", size: 3, sha256: "11".repeat(32) } as const;
    vi.spyOn(wasm, "resolveDevice").mockReturnValue({ ...fakeDeviceSummary(), supportsT56: true, algorithms: [requirement] });
    const startRead = vi.spyOn(wasm, "startReadROM");
    const startWrite = vi.spyOn(wasm, "startWriteROM");
    const provider = vi.fn(async () => new Uint8Array([1, 2, 3]));
    const api = new BrowserXgecuWebUSB(wasm, fakeUsb(device), provider);
    const programmer = await api.connectProgrammer(device);
    expect(device.selectAlternateInterface).toHaveBeenCalledWith(0, 3);
    await api.readROM({ programmer, device: "AT28C64B" });
    expect(startRead).toHaveBeenCalledWith(expect.objectContaining({ programmer: "t56", t56Algorithm: new Uint8Array([1, 2, 3]) }));
    await api.writeROM({ programmer, device: "AT28C64B", data: new Uint8Array(8192) });
    expect(provider).toHaveBeenCalledWith(requirement);
    expect(startWrite).toHaveBeenCalledWith(expect.objectContaining({ programmer: "t56", t56Algorithm: new Uint8Array([1, 2, 3]) }));
  });

  it("prefers a T48 read-capable alternate over command-only fallback", async () => {
    const device = new FakeDevice();
    const command = {
      alternateSetting: 0,
      endpoints: [
        { endpointNumber: 1, direction: "in", type: "bulk" },
        { endpointNumber: 1, direction: "out", type: "bulk" }
      ]
    } as const;
    const read = {
      alternateSetting: 1,
      endpoints: [...command.endpoints, { endpointNumber: 2, direction: "in", type: "bulk" }]
    } as const;
    device.configuration = { configurationValue: 1, interfaces: [{ interfaceNumber: 0, alternate: command, alternates: [command, read] }] };
    const api = new BrowserXgecuWebUSB(fakeWasm(), fakeUsb(device));
    const programmer = await api.connectProgrammer(device);
    try {
      await api.readROM({ programmer, programmerKind: "t48", device: "AT28C64B" });
      expect(device.selectAlternateInterface).toHaveBeenCalledWith(0, 1);
    } finally {
      await programmer.close();
    }
  });

  it.each(["t48", "auto"] as const)("blocks a %s read before powering a T48 missing payload IN", async (programmerKind) => {
    const device = new FakeDevice();
    const alternate = {
      alternateSetting: 0,
      endpoints: [
        { endpointNumber: 1, direction: "in", type: "bulk" },
        { endpointNumber: 1, direction: "out", type: "bulk" },
        { endpointNumber: 2, direction: "out", type: "bulk" }
      ]
    } as const;
    device.configuration = { configurationValue: 1, interfaces: [{ interfaceNumber: 0, alternate, alternates: [alternate] }] };
    const info = new Uint8Array(80);
    info[4] = 1;
    info[6] = 7;
    device.in = [info];
    const transferIn = device.transferIn.bind(device);
    vi.spyOn(device, "transferIn").mockImplementation((endpoint, length) => {
      if (endpoint === 2) throw new DOMException("Endpoint 2 IN is unavailable", "NotFoundError");
      return transferIn(endpoint, length);
    });
    vi.stubGlobal("fetch", async () => new Response(readFileSync(new URL("../../dist/xgecu_web.wasm", import.meta.url))));
    try {
      const api = await createProgrammer({ usb: fakeUsb(device) });
      const programmer = await api.connectProgrammer(device);
      try {
        await expect(api.readROM({ programmer, programmerKind, device: "AT28C64B@DIP28" })).rejects.toMatchObject({
          code: programmerKind === "auto" ? "ProgrammerMismatch" : "WebUSBLifecycleFailed"
        });
        expect(device.out.map(({ data }) => data[0])).toEqual(programmerKind === "auto" ? [0] : []);
      } finally {
        await programmer.close();
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each(["t48", "auto"] as const)("blocks a %s write before powering a T48 missing payload OUT", async (programmerKind) => {
    const device = new FakeDevice();
    const alternate = {
      alternateSetting: 0,
      endpoints: [
        { endpointNumber: 1, direction: "in", type: "bulk" },
        { endpointNumber: 1, direction: "out", type: "bulk" },
        { endpointNumber: 2, direction: "in", type: "bulk" }
      ]
    } as const;
    device.configuration = { configurationValue: 1, interfaces: [{ interfaceNumber: 0, alternate, alternates: [alternate] }] };
    const info = new Uint8Array(80);
    info[4] = 1;
    info[6] = 7;
    device.in = [info];
    vi.stubGlobal("fetch", async () => new Response(readFileSync(new URL("../../dist/xgecu_web.wasm", import.meta.url))));
    try {
      const api = await createProgrammer({ usb: fakeUsb(device) });
      const programmer = await api.connectProgrammer(device);
      try {
        const t48Targets = api.deviceList({ programmer: "t48" });
        // Auto can probe this shared T48/T56 profile to disambiguate the model.
        const targets = programmerKind === "auto"
          ? t48Targets.filter((target) => target.name === "AT28C64B@DIP28") : t48Targets;
        expect(targets.length).toBeGreaterThan(0);
        for (const target of targets) {
          await expect(api.writeROM({
            programmer, programmerKind, device: target.name,
            data: new Uint8Array(target.codeMemorySize), erase: target.canErase, verify: true,
          }), target.name).rejects.toMatchObject({
            code: programmerKind === "auto" ? "ProgrammerMismatch" : "WebUSBLifecycleFailed",
          });
          expect(device.out.every(({ endpoint, data }) => endpoint === 1 && data[0] === 0), target.name).toBe(true);
        }
      } finally {
        await programmer.close();
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("selects the T76 alternate with endpoint 5 OUT and endpoint 2 IN", async () => {
    const device = new FakeDevice();
    device.productId = 0x1a86;
    device.productName = "T76";
    const empty = { alternateSetting: 0, endpoints: [] } as const;
    const t76 = {
      alternateSetting: 2,
      endpoints: [
        { endpointNumber: 1, direction: "in", type: "bulk" },
        { endpointNumber: 1, direction: "out", type: "bulk" },
        { endpointNumber: 2, direction: "in", type: "bulk" },
        { endpointNumber: 5, direction: "out", type: "bulk" }
      ]
    } as const;
    device.opened = true;
    device.configuration = {
      configurationValue: 1,
      interfaces: [{ interfaceNumber: 0, alternate: empty, alternates: [empty, t76] }]
    };

    await new BrowserXgecuWebUSB(fakeWasm(), fakeUsb(device)).connectProgrammer(device);

    expect(device.selectAlternateInterface).toHaveBeenCalledWith(0, 2);
  });

  it("passes a pinned local T76 algorithm to the Wasm operation", async () => {
    const device = new FakeDevice();
    device.productId = 0x1a86;
    const wasm = fakeWasm();
    const requirement = {
      programmer: "t76",
      name: "ROM28P41",
      size: 3,
      sha256: "11".repeat(32)
    } as const;
    vi.spyOn(wasm, "resolveDevice").mockReturnValue({
      ...fakeDeviceSummary(),
      supportsT76: true,
      algorithms: [requirement]
    });
    const startReadROM = vi.spyOn(wasm, "startReadROM");
    const provider = vi.fn(async () => new Uint8Array([1, 2, 3]));
    const api = new BrowserXgecuWebUSB(wasm, fakeUsb(device), provider);
    const programmer = await api.requestProgrammer();

    await api.readROM({ programmer, device: "AT28C64B", programmerKind: "t76" });

    expect(provider).toHaveBeenCalledWith(requirement);
    expect(startReadROM).toHaveBeenCalledWith(expect.objectContaining({
      programmer: "t76",
      t76Algorithm: new Uint8Array([1, 2, 3])
    }));
  });

  it("does not request a T56 algorithm when auto detects a T48", async () => {
    const device = new FakeDevice();
    const wasm = fakeWasm();
    const identifyProgrammer = vi.spyOn(wasm, "identifyProgrammer").mockResolvedValue("t48");
    const startReadROM = vi.spyOn(wasm, "startReadROM");
    const provider = vi.fn(async () => new Uint8Array([1, 2, 3]));
    const api = new BrowserXgecuWebUSB(wasm, fakeUsb(device), provider);
    const programmer = await api.requestProgrammer();

    await api.readROM({ programmer, device: "AT28C64B" });

    expect(identifyProgrammer).toHaveBeenCalledOnce();
    expect(provider).not.toHaveBeenCalled();
    expect(startReadROM).toHaveBeenCalledWith(expect.not.objectContaining({
      t56Algorithm: expect.any(Uint8Array)
    }));
  });

  it("loads a T56 algorithm only after auto detects a T56", async () => {
    const device = new FakeDevice();
    const wasm = fakeWasm();
    const requirement = {
      programmer: "t56",
      name: "ROM28P41",
      size: 3,
      sha256: "11".repeat(32)
    } as const;
    vi.spyOn(wasm, "resolveDevice").mockReturnValue({
      ...fakeDeviceSummary(),
      supportsT56: true,
      algorithms: [requirement]
    });
    const identifyProgrammer = vi.spyOn(wasm, "identifyProgrammer").mockResolvedValue("t56");
    const startReadROM = vi.spyOn(wasm, "startReadROM");
    const provider = vi.fn(async () => new Uint8Array([1, 2, 3]));
    const api = new BrowserXgecuWebUSB(wasm, fakeUsb(device), provider);
    const programmer = await api.requestProgrammer();

    await api.readROM({ programmer, device: "AT28C64B" });

    expect(identifyProgrammer).toHaveBeenCalledOnce();
    expect(provider).toHaveBeenCalledWith(requirement);
    expect(startReadROM).toHaveBeenCalledWith(expect.objectContaining({
      programmer: "t56",
      t56Algorithm: new Uint8Array([1, 2, 3])
    }));
  });

  it("requires an explicit reconnect after a disconnect", async () => {
    const device = new FakeDevice();
    const api = new BrowserXgecuWebUSB(fakeWasm(), fakeUsb(device));
    const programmer = await api.connectProgrammer(device);
    device.opened = false;

    await expect(api.readROM({ programmer, device: "AT28C64B" })).rejects.toMatchObject({ code: "WebUSBLifecycleFailed" });

    expect(device.claimInterface).toHaveBeenCalledOnce();
  });

  it("requires an explicit reconnect even after repeated operations on a lost session", async () => {
    const device = new FakeDevice();
    const api = new BrowserXgecuWebUSB(fakeWasm(), fakeUsb(device));
    const stale = await api.connectProgrammer(device);
    await device.close();
    const read = (programmer: typeof stale) => api.readROM({ programmer, device: "AT28C64B" });
    await expect(read(stale)).rejects.toMatchObject({ code: "WebUSBLifecycleFailed" });
    await expect(read(stale)).rejects.toMatchObject({ code: "WebUSBLifecycleFailed" });
    const raw = new WebUSBProgrammerConnection(device);
    await expect(read(raw)).rejects.toMatchObject({ code: "WebUSBLifecycleFailed" });
    expect(device.opened).toBe(false);
    expect(device.out).toHaveLength(0);
    // An external owner reopening the raw device cannot restore the old wrappers.
    await device.open();
    await expect(read(stale)).rejects.toMatchObject({ code: "WebUSBLifecycleFailed" });
    await raw.close();
    await stale.close();
    const fresh = await api.connectProgrammer(device);
    await expect(read(fresh)).resolves.toEqual(fakeReadResult());
    await fresh.close();
    expect(device.opened).toBe(true);
    await device.close();
  });

  it("keeps stale wrappers out of a reconnected USB session", async () => {
    const device = new FakeDevice();
    const api = new BrowserXgecuWebUSB(fakeWasm(), fakeUsb(device));
    const stale = await api.requestProgrammer();
    const otherStale = await api.connectProgrammer(device);
    await device.close();

    const reconnected = await api.connectProgrammer(device);
    await expect(api.writeROM({ programmer: stale, device: "AT28C64B", data: new Uint8Array(8192) }))
      .rejects.toMatchObject({ code: "WebUSBLifecycleFailed" });
    expect(device.out).toHaveLength(0);
    expect(stale.opened).toBe(false);
    await stale.close();
    expect(reconnected.opened).toBe(true);
    await api.readROM({ programmer: reconnected, device: "AT28C64B" });
    await reconnected.close();
    expect(device.opened).toBe(false);
    await otherStale.close();
    expect(device.releaseInterface).toHaveBeenCalledOnce();
  });

  it("keeps a shared device open until all connection wrappers close", async () => {
    const device = new FakeDevice();
    const api = new BrowserXgecuWebUSB(fakeWasm(), fakeUsb(device));
    const first = await api.connectProgrammer(device);
    const second = await api.connectProgrammer(device);

    await first.close();
    expect(device.opened).toBe(true);
    expect(device.releaseInterface).not.toHaveBeenCalled();

    await second.close();
    expect(device.opened).toBe(false);
    expect(device.releaseInterface).toHaveBeenCalledOnce();
  });

  it("rolls back a device opened before claim failure", async () => {
    const device = new FakeDevice();
    device.failClaim = true;
    const api = new BrowserXgecuWebUSB(fakeWasm(), fakeUsb(device));

    await expect(api.connectProgrammer(device)).rejects.toMatchObject({ code: "WebUSBLifecycleFailed" });
    expect(device.opened).toBe(false);
  });

  it.each(["configuration", "claim", "alternate"] as const)(
    "retains failed %s rollback ownership and retries cleanup before reconnecting",
    async (phase) => {
      const device = new FakeDevice();
      const close = vi.spyOn(device, "close");
      const open = vi.spyOn(device, "open");
      const setupError = new DOMException("setup failed", "NetworkError");
      if (phase === "configuration") vi.spyOn(device, "selectConfiguration").mockRejectedValueOnce(setupError);
      if (phase === "claim") device.claimInterface.mockRejectedValueOnce(setupError);
      if (phase === "alternate") {
        const endpoints = [1, 2].flatMap((endpointNumber) => ["in", "out"].map((direction) => ({
          endpointNumber, direction: direction as "in" | "out", type: "bulk" as const
        })));
        device.configuration = { configurationValue: 1, interfaces: [{
          interfaceNumber: 0,
          alternate: { alternateSetting: 0, endpoints: [] },
          alternates: [{ alternateSetting: 1, endpoints }]
        }] };
        device.selectAlternateInterface.mockRejectedValueOnce(setupError);
      }
      device.failClose = true;
      const api = new BrowserXgecuWebUSB(fakeWasm(), fakeUsb(device));
      await expect(api.requestProgrammer()).rejects.toMatchObject({ code: "WebUSBLifecycleFailed", cause: setupError });
      expect(device.opened).toBe(true);
      expect(close).toHaveBeenCalledTimes(1);
      const claimsAfterFailure = device.claimInterface.mock.calls.length;

      // The state belongs to the physical device, including across API instances.
      const retryApi = new BrowserXgecuWebUSB(fakeWasm(), fakeUsb(device));
      await expect(retryApi.connectProgrammer(device)).rejects.toMatchObject({
        code: "WebUSBLifecycleFailed", message: "Failed to close USB device after failed connection."
      });
      expect(close).toHaveBeenCalledTimes(2);
      expect(open).toHaveBeenCalledTimes(1);
      expect(device.claimInterface).toHaveBeenCalledTimes(claimsAfterFailure);

      device.failClose = false;
      const connection = await retryApi.connectProgrammer(device);
      expect(close).toHaveBeenCalledTimes(3);
      expect(open).toHaveBeenCalledTimes(2);
      await connection.close();
      expect(close).toHaveBeenCalledTimes(4);
      expect(device.opened).toBe(false);
    }
  );

  it("retries a failed setup rollback release when the existing wrapper closes", async () => {
    const device = new FakeDevice();
    device.opened = true;
    const endpoints = [1, 2].flatMap((endpointNumber) => (["in", "out"] as const).map((direction) => ({
      endpointNumber, direction, type: "bulk" as const
    })));
    const usable = { alternateSetting: 1, endpoints };
    const idle = { alternateSetting: 0, endpoints: [] };
    const usbInterface = { interfaceNumber: 0, alternate: usable, alternates: [idle, usable] };
    device.configuration = { configurationValue: 1, interfaces: [usbInterface] };
    const api = new BrowserXgecuWebUSB(fakeWasm(), fakeUsb(device));
    const connection = await api.connectProgrammer(device);

    await device.selectAlternateInterface(0, 0);
    device.selectAlternateInterface.mockRejectedValueOnce(new Error("alternate unavailable"));
    device.releaseInterface.mockRejectedValueOnce(new Error("release failed"));
    await expect(api.readROM({ programmer: connection, device: "AT28C64B" })).rejects.toMatchObject({
      code: "WebUSBLifecycleFailed"
    });
    expect(device.releaseInterface).toHaveBeenCalledTimes(1);
    expect(device.out).toHaveLength(0);

    await connection.close();
    expect(device.releaseInterface).toHaveBeenCalledTimes(2);
    expect(device.opened).toBe(true);
  });

  it("does not take ownership of an externally opened device when setup fails", async () => {
    const device = new FakeDevice();
    device.opened = true;
    device.failClaim = true;
    const close = vi.spyOn(device, "close");
    const api = new BrowserXgecuWebUSB(fakeWasm(), fakeUsb(device));
    await expect(api.connectProgrammer(device)).rejects.toMatchObject({ code: "WebUSBLifecycleFailed" });
    device.failClaim = false;
    const connection = await api.connectProgrammer(device);
    await connection.close();
    expect(close).not.toHaveBeenCalled();
    expect(device.opened).toBe(true);
  });

  it("routes writeROM with safe defaults", async () => {
    const device = new FakeDevice();
    const wasm = fakeWasm();
    const startWriteROM = vi.spyOn(wasm, "startWriteROM");
    const runOperation = vi.spyOn(wasm, "runOperation");
    const api = new BrowserXgecuWebUSB(wasm, fakeUsb(device));
    const programmer = await api.requestProgrammer();
    const data = new Uint8Array(8192);
    data.set([0x01, 0x02]);

    await api.writeROM({ programmer, device: "AT28C64B@DIP28", data });

    expect(startWriteROM).toHaveBeenCalledWith({
      programmer: "auto",
      device: "AT28C64B@DIP28",
      memory: "code",
      data,
      erase: true,
      eraseNumFuses: 0,
      erasePld: 0,
      verify: true,
      skipIdCheck: false,
      continueOnIdMismatch: false,
      unprotectBefore: false,
      protectAfter: false
    });
    expect(runOperation).toHaveBeenCalledOnce();
  });

  it.each([
    ["Uint8Array", new Uint8Array(8192)],
    ["Buffer subarray", Buffer.alloc(8200).subarray(8)]
  ] as const)("snapshots %s write bytes and options before asynchronous device setup", async (_kind, data) => {
    const device = new FakeDevice();
    const wasm = fakeWasm();
    const startWriteROM = vi.spyOn(wasm, "startWriteROM");
    const api = new BrowserXgecuWebUSB(wasm, fakeUsb(device));
    const programmer = await api.requestProgrammer();
    data[0] = 0x12;
    const options = { programmer, device: "AT28C64B@DIP28", data, verify: true };

    const write = api.writeROM(options);
    data[0] = 0x34;
    options.device = "mutated";
    options.verify = false;
    await write;

    expect(startWriteROM).toHaveBeenCalledWith(expect.objectContaining({
      device: "AT28C64B@DIP28",
      verify: true,
      data: expect.any(Uint8Array)
    }));
    expect(vi.mocked(startWriteROM).mock.calls[0][0].data[0]).toBe(0x12);
  });

  it("rejects oversized writeROM data before starting Wasm operation", async () => {
    const device = new FakeDevice();
    const wasm = fakeWasm();
    const startWriteROM = vi.spyOn(wasm, "startWriteROM");
    const api = new BrowserXgecuWebUSB(wasm, fakeUsb(device));
    const programmer = await api.requestProgrammer();

    await expect(api.writeROM({ programmer, device: "AT28C64B@DIP28", data: new Uint8Array(8193) })).rejects.toMatchObject({ code: "InputTooLarge" });
    expect(startWriteROM).not.toHaveBeenCalled();
  });

  it("rejects partial writeROM data when erase is enabled", async () => {
    const device = new FakeDevice();
    const wasm = fakeWasm();
    const startWriteROM = vi.spyOn(wasm, "startWriteROM");
    const api = new BrowserXgecuWebUSB(wasm, fakeUsb(device));
    const programmer = await api.requestProgrammer();

    await expect(api.writeROM({ programmer, device: "AT28C64B@DIP28", data: new Uint8Array([0x01]) })).rejects.toMatchObject({ code: "InputTooLarge" });
    expect(startWriteROM).not.toHaveBeenCalled();
  });

  it("rejects electrical erase for externally erased targets", async () => {
    const device = new FakeDevice();
    const wasm = fakeWasm();
    vi.spyOn(wasm, "resolveDevice").mockReturnValue({
      ...fakeDeviceSummary(),
      name: "M27C64A@DIP28",
      aliases: ["M27C64A"],
      canErase: false
    });
    const startWriteROM = vi.spyOn(wasm, "startWriteROM");
    const api = new BrowserXgecuWebUSB(wasm, fakeUsb(device));
    const programmer = await api.requestProgrammer();
    const data = new Uint8Array(8192).fill(0xff);

    await expect(api.writeROM({ programmer, device: "M27C64A@DIP28", data })).rejects.toMatchObject({ code: "InvalidInput" });
    expect(startWriteROM).not.toHaveBeenCalled();

    await api.writeROM({ programmer, device: "M27C64A@DIP28", data, erase: false });
    expect(startWriteROM).toHaveBeenCalledWith(expect.objectContaining({ erase: false }));
  });

  it("rejects unsupported protection requests before starting Wasm", async () => {
    const device = new FakeDevice();
    const wasm = fakeWasm();
    vi.spyOn(wasm, "resolveDevice").mockReturnValue({
      ...fakeDeviceSummary(),
      aliases: ["AT28C64B"],
      supportsUnprotect: false,
      supportsProtect: false
    });
    const startWriteROM = vi.spyOn(wasm, "startWriteROM");
    const api = new BrowserXgecuWebUSB(wasm, fakeUsb(device));
    const programmer = await api.requestProgrammer();

    await expect(api.writeROM({
      programmer,
      device: "AT28C64B",
      data: new Uint8Array(8192),
      unprotectBefore: true
    })).rejects.toMatchObject({ code: "ProtectionUnsupported" });
    expect(startWriteROM).not.toHaveBeenCalled();
  });

  it("rejects erase writes outside code memory", async () => {
    const device = new FakeDevice();
    const wasm = fakeWasm();
    vi.spyOn(wasm, "resolveDevice").mockReturnValue({ ...fakeDeviceSummary(), aliases: ["AT28C64B"], dataMemorySize: 8 });
    const api = new BrowserXgecuWebUSB(wasm, fakeUsb(device));
    const programmer = await api.connectProgrammer(device);

    await expect(api.writeROM({ programmer, device: "AT28C64B", memory: "data", data: new Uint8Array(8) })).rejects.toMatchObject({ code: "InvalidInput" });
  });

  it("rejects empty writeROM data before starting Wasm operation", async () => {
    const device = new FakeDevice();
    const wasm = fakeWasm();
    const startWriteROM = vi.spyOn(wasm, "startWriteROM");
    const api = new BrowserXgecuWebUSB(wasm, fakeUsb(device));
    const programmer = await api.requestProgrammer();

    await expect(api.writeROM({ programmer, device: "AT28C64B@DIP28", data: new Uint8Array() })).rejects.toThrow("must not be empty");
    expect(startWriteROM).not.toHaveBeenCalled();
  });

  it("rejects concurrent ROM operations on one device", async () => {
    const device = new FakeDevice();
    let release!: () => void;
    const wasm = fakeWasm();
    vi.spyOn(wasm, "runOperation").mockImplementation(
      () =>
        new Promise<Uint8Array>((resolve) => {
          release = () => resolve(fakeReadResult());
        })
    );
    const api = new BrowserXgecuWebUSB(wasm, fakeUsb(device));
    const programmer = await api.requestProgrammer();

    const first = api.readROM({ programmer, device: "AT28C64B" });
    await expect(api.readROM({ programmer, device: "AT28C64B" })).rejects.toMatchObject({ code: "OperationInProgress" });
    release();
    await first;
  });

  it("rejects close while a ROM operation is active", async () => {
    const device = new FakeDevice();
    let release!: () => void;
    const wasm = fakeWasm();
    vi.spyOn(wasm, "runOperation").mockImplementation(() => new Promise<Uint8Array>((resolve) => {
      release = () => resolve(fakeReadResult());
    }));
    const api = new BrowserXgecuWebUSB(wasm, fakeUsb(device));
    const programmer = await api.connectProgrammer(device);

    const read = api.readROM({ programmer, device: "AT28C64B" });
    await expect(programmer.close()).rejects.toMatchObject({ code: "OperationInProgress" });
    expect(device.opened).toBe(true);
    release();
    await read;
    await programmer.close();
  });

  it("rejects connect while a ROM operation is active", async () => {
    const device = new FakeDevice();
    let release!: () => void;
    const wasm = fakeWasm();
    vi.spyOn(wasm, "runOperation").mockImplementation(() => new Promise<Uint8Array>((resolve) => {
      release = () => resolve(fakeReadResult());
    }));
    const api = new BrowserXgecuWebUSB(wasm, fakeUsb(device));
    const programmer = await api.connectProgrammer(device);

    const read = api.readROM({ programmer, device: "AT28C64B" });
    await expect(api.connectProgrammer(device)).rejects.toMatchObject({ code: "OperationInProgress" });
    release();
    await read;
  });

  it("rejects operations through a closed connection", async () => {
    const device = new FakeDevice();
    const api = new BrowserXgecuWebUSB(fakeWasm(), fakeUsb(device));
    const programmer = await api.connectProgrammer(device);
    await programmer.close();

    await expect(api.readROM({ programmer, device: "AT28C64B" })).rejects.toMatchObject({ code: "WebUSBLifecycleFailed" });
    expect(device.opened).toBe(false);
  });

  it("rejects structurally forged connection wrappers", async () => {
    const device = new FakeDevice();
    const api = new BrowserXgecuWebUSB(fakeWasm(), fakeUsb(device));
    const forged = {
      device,
      vendorId: device.vendorId,
      productId: device.productId,
      opened: false,
      close: async () => undefined
    };

    await expect(api.readROM({ programmer: forged, device: "AT28C64B" })).rejects.toMatchObject({ code: "WebUSBLifecycleFailed" });
    expect(device.opened).toBe(false);
  });

  it("rejects malformed runtime safety options", async () => {
    const device = new FakeDevice();
    const wasm = fakeWasm();
    const api = new BrowserXgecuWebUSB(wasm, fakeUsb(device));
    const programmer = await api.connectProgrammer(device);

    await expect(api.writeROM({ programmer, device: "AT28C64B", data: new Uint8Array(8192), skipIdCheck: "false" } as never)).rejects.toMatchObject({ code: "InvalidInput" });
    await expect(api.writeROM({ programmer, device: "AT28C64B", data: new Uint8Array(8192), eraseNumFuses: 1.5 })).rejects.toMatchObject({ code: "InvalidInput" });
  });

  it.each([
    ["read", "before"], ["read", "during"], ["write", "before"], ["write", "during"],
  ] as const)("honors %s cancellation %s the algorithm probe", async (operation, timing) => {
    vi.stubGlobal("fetch", async () => new Response(readFileSync(new URL("../../dist/xgecu_web.wasm", import.meta.url))));
    try {
      const device = new FakeDevice();
      const info = new Uint8Array(80);
      info[4] = 1;
      info[6] = 6;
      device.in = [info];
      const provider = vi.fn(async () => new Uint8Array(0));
      const api = await createProgrammer({ usb: fakeUsb(device), algorithmProvider: provider });
      const programmer = await api.connectProgrammer(device);
      try {
        const controller = new AbortController();
        if (timing === "during") {
          const send = device.transferOut.bind(device);
          vi.spyOn(device, "transferOut").mockImplementationOnce(async (endpoint, data) => {
            const result = await send(endpoint, data);
            controller.abort();
            return result;
          });
        }
        const options = { programmer, device: "AT28C64B", signal: controller.signal };
        const pending = operation === "read"
          ? api.readROM(options)
          : api.writeROM({ ...options, data: new Uint8Array(8192) });
        if (timing === "before") controller.abort();
        await expect(pending).rejects.toMatchObject({ code: "OperationAborted" });
        expect(device.out).toEqual(timing === "before" ? [] : [{ endpoint: 1, data: new Uint8Array(5) }]);
        expect(device.in).toHaveLength(timing === "before" ? 1 : 0);
        expect(provider).not.toHaveBeenCalled();
      } finally {
        await programmer.close();
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each(["read", "write"] as const)("releases a cancelled %s while a T56 algorithm provider is pending", async (operation) => {
    const device = new FakeDevice();
    const controller = new AbortController();
    const provider = vi.fn(async () => {
      queueMicrotask(() => controller.abort());
      return new Promise<Uint8Array>(() => {});
    });
    vi.stubGlobal("fetch", async () => new Response(readFileSync(new URL("../../dist/xgecu_web.wasm", import.meta.url))));
    try {
      const api = await createProgrammer({ usb: fakeUsb(device), algorithmProvider: provider });
      const programmer = await api.requestProgrammer();
      const options = { programmer, programmerKind: "t56" as const, device: "AT28C64B", signal: controller.signal };
      const pending = operation === "read"
        ? api.readROM(options)
        : api.writeROM({ ...options, data: new Uint8Array(8192) });
      await expect(pending).rejects.toMatchObject({ code: "OperationAborted" });
      expect(provider).toHaveBeenCalledOnce();
      expect(device.out).toEqual([]);
      await programmer.close();
      expect(device.opened).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("does not open a device for a pre-aborted operation", async () => {
    const device = new FakeDevice();
    const api = new BrowserXgecuWebUSB(fakeWasm(), fakeUsb(device));
    const programmer = await api.connectProgrammer(device);
    const controller = new AbortController();
    controller.abort();

    await expect(api.readROM({ programmer, device: "AT28C64B", signal: controller.signal })).rejects.toMatchObject({ code: "OperationAborted" });
    expect(device.opened).toBe(true);
    expect(device.claimInterface).toHaveBeenCalledOnce();
  });

  it("closes and quarantines a programmer when transaction cleanup fails", async () => {
    const device = new FakeDevice();
    const wasm = fakeWasm();
    const failure = new WebUSBTransferError("cleanup failed");
    vi.spyOn(wasm, "runOperation").mockImplementation(async (_handle, _performTransfer, options) => {
      options?.onCleanupFailure?.();
      throw failure;
    });
    const api = new BrowserXgecuWebUSB(wasm, fakeUsb(device));
    const programmer = await api.requestProgrammer();

    await expect(api.readROM({ programmer, device: "AT28C64B" })).rejects.toBe(failure);
    expect(device.opened).toBe(false);
    await expect(api.readROM({ programmer, device: "AT28C64B" })).rejects.toMatchObject({ code: "WebUSBLifecycleFailed" });

    // Closing a WebUSB session does not remove power from the chip. Neither a
    // chooser reconnect nor a new wrapper may forget failed hardware cleanup.
    await programmer.close();
    await expect(api.connectProgrammer(device)).rejects.toMatchObject({ code: "WebUSBLifecycleFailed" });
    await expect(api.requestProgrammer()).rejects.toMatchObject({ code: "WebUSBLifecycleFailed" });
    const anotherApi = new BrowserXgecuWebUSB(fakeWasm(), fakeUsb(device));
    await expect(anotherApi.connectProgrammer(device)).rejects.toThrow("Disconnect USB power");
    expect(device.opened).toBe(false);
    expect(device.claimInterface).toHaveBeenCalledOnce();
  });

  it("preserves quarantine when a poisoned programmer cannot be reset", async () => {
    const device = new FakeDevice();
    const wasm = fakeWasm();
    vi.spyOn(wasm, "runOperation").mockImplementation(async (_handle, _performTransfer, options) => {
      options?.onCleanupFailure?.();
      device.failClose = true;
      throw new WebUSBTransferError("cleanup failed");
    });
    const api = new BrowserXgecuWebUSB(wasm, fakeUsb(device));
    const programmer = await api.requestProgrammer();

    await expect(api.readROM({ programmer, device: "AT28C64B" })).rejects.toThrow("cleanup failed");
    expect(device.opened).toBe(true);
    await expect(api.connectProgrammer(device)).rejects.toMatchObject({ code: "WebUSBLifecycleFailed" });
    await expect(api.readROM({ programmer, device: "AT28C64B" })).rejects.toMatchObject({ code: "WebUSBLifecycleFailed" });
  });
});

function fakeWasm(): WasmBridge {
  return {
    deviceList: () => [fakeDeviceSummary()],
    resolveDevice: () => fakeDeviceSummary(),
    identifyProgrammer: async () => "t48",
    startPinCheck: () => 3,
    startReadROM: () => 1,
    startWriteROM: () => 2,
    runOperation: async (_handle: number, performTransfer: UsbTransferHandler) => {
      await performTransfer({ direction: "out", endpoint: 1, data: new Uint8Array([0]) });
      return fakeReadResult();
    }
  } as unknown as WasmBridge;
}

function fakeReadResult() {
  return new Uint8Array(8192).fill(0x42);
}

function fakeDeviceSummary() {
  return {
    name: "AT28C64B@DIP28",
    aliases: ["AT28C64B"],
    chipType: "memory",
    codeMemorySize: 8192,
    dataMemorySize: 0,
    userMemorySize: 0,
    packagePins: 28,
    pageSize: 64,
    chipId: 0,
    chipIdBytesCount: 0,
    blankValue: 0xff,
    canErase: true,
    supportsUnprotect: true,
    supportsProtect: true,
    supportsPinCheck: true,
    supportsT48: true,
    supportsT56: false,
    supportsT76: false,
    algorithms: []
  } as const;
}

function fakeUsb(device: FakeDevice): USBNavigatorLike {
  return {
    requestDevice: vi.fn(async () => device),
    getDevices: vi.fn(async () => [device])
  };
}

function bufferSourceBytes(data: BufferSource): Uint8Array {
  if (data instanceof ArrayBuffer) return new Uint8Array(data).slice();
  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice();
}
