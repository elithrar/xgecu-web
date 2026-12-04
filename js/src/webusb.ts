import { waitForCallback } from "./cancellation";
import { Result } from "better-result";
import type { Result as BetterResult } from "better-result";
import { WebUSBTransferError, WebUSBUnavailableError, XgecuWebUSBError, xgecuErrorFromUnknown } from "./errors";
import type {
  AlgorithmProvider,
  AlgorithmRequirement,
  DeviceDetail,
  DeviceListQuery,
  DeviceSummary,
  PinCheckOptions,
  PinCheckResult,
  ProgrammerConnection,
  ProgrammerInfo,
  ProgrammerKind,
  ReadROMOptions,
  USBDeviceLike,
  USBNavigatorLike,
  WriteROMOptions,
  XgecuWebUSB
} from "./types";
import { WasmBridge } from "./wasm";
import type { UsbTransfer } from "./wasm";

const XGECU_VENDOR_ID = 0xa466;
const T48_T56_PRODUCT_ID = 0x0a53;
const T76_PRODUCT_ID = 0x1a86;
const INTERFACE_NUMBER = 0;
const DEFAULT_CONFIGURATION = 1;
const deviceStates = new WeakMap<USBDeviceLike, DeviceState>();

interface DeviceState {
  claimed: boolean;
  detectedProgrammer?: Exclude<ProgrammerKind, "auto">;
  lifecycleActive: boolean;
  openedByLibrary: boolean;
  operations: number;
  poisoned: boolean;
  references: number;
  session: "new" | "established" | "lost";
}

export class WebUSBProgrammerConnection implements ProgrammerConnection {
  private closed = false;
  private readonly state: DeviceState;

  constructor(readonly device: USBDeviceLike) {
    this.state = stateFor(device);
    this.state.references += 1;
  }

  get opened(): boolean {
    return !this.isClosed && this.device.opened;
  }

  get vendorId(): number {
    return this.device.vendorId;
  }

  get productId(): number {
    return this.device.productId;
  }

  get productName(): string | undefined {
    return cleanUsbString(this.device.productName);
  }

  get manufacturerName(): string | undefined {
    return cleanUsbString(this.device.manufacturerName);
  }

  get serialNumber(): string | undefined {
    return cleanUsbString(this.device.serialNumber);
  }

  get isClosed(): boolean {
    return this.closed || this.state !== deviceStates.get(this.device) || sessionLost(this.device, this.state);
  }

  async close(): Promise<void> {
    if (this.isClosed) return;
    if (this.state.operations !== 0) {
      throw new XgecuWebUSBError("A programmer operation is still in progress for this programmer.", "OperationInProgress");
    }
    if (this.state.lifecycleActive) {
      throw new XgecuWebUSBError("A USB lifecycle operation is already in progress for this programmer.", "OperationInProgress");
    }
    if (this.state.references > 1) {
      this.state.references -= 1;
      this.closed = true;
      return;
    }
    this.state.lifecycleActive = true;
    try {
      try {
        if (this.device.opened && this.state.claimed) await this.device.releaseInterface?.(INTERFACE_NUMBER);
      } catch (error) {
        // Closing an owned session also releases its interface. On a caller-owned
        // session the wrapper must retain the claim so release can be retried.
        if (this.device.opened && !this.state.openedByLibrary && !this.state.poisoned) {
          throw new XgecuWebUSBError("Failed to release USB interface 0.", "WebUSBLifecycleFailed", error);
        }
      }
      this.state.claimed = false;
      if (this.device.opened && (this.state.openedByLibrary || this.state.poisoned)) await this.device.close();
      if (this.state.poisoned && this.device.opened) {
        throw new XgecuWebUSBError("Failed to close the USB session after hardware cleanup failed. Disconnect USB power, then reload this page before reconnecting.", "WebUSBLifecycleFailed");
      }
      this.state.openedByLibrary = false;
      this.state.references = 0;
      // USB close only releases the host session; it cannot establish that the
      // chip was powered down. Preserve quarantine for this device in this page.
      this.state.session = "new";
      this.state.detectedProgrammer = undefined;
      this.closed = true;
    } finally {
      this.state.lifecycleActive = false;
    }
  }
}

export class BrowserXgecuWebUSB implements XgecuWebUSB {
  constructor(
    private readonly wasm: WasmBridge,
    private readonly usb?: USBNavigatorLike,
    private readonly algorithmProvider?: AlgorithmProvider
  ) {}

  deviceList(query: DeviceListQuery = {}): DeviceSummary[] {
    return unwrapInternal(resultFromThrowable(() => this.wasm.deviceList(query)));
  }

  resolveDevice(name: string, programmer: DeviceListQuery["programmer"] = "auto"): DeviceDetail | null {
    return unwrapInternal(resultFromThrowable(() => this.wasm.resolveDevice(name, programmer)));
  }

  async getProgrammers(): Promise<ProgrammerInfo[]> {
    return unwrapInternal(await resultFromPromise(async () => {
      const devices = await (this.usb ?? requireWebUSB()).getDevices();
      return devices.filter(isSupportedUsbId).map(deviceInfo);
    }));
  }

  async requestProgrammer(): Promise<ProgrammerConnection> {
    return unwrapInternal(await resultFromPromise(async () => {
      const device = await (this.usb ?? requireWebUSB()).requestDevice({
        filters: [
          { vendorId: XGECU_VENDOR_ID, productId: T48_T56_PRODUCT_ID },
          { vendorId: XGECU_VENDOR_ID, productId: T76_PRODUCT_ID }
        ]
      });
      if (!isSupportedUsbId(device)) {
        throw new XgecuWebUSBError("Selected USB device is not a supported T48/T56/T76 programmer.", "UnsupportedProgrammer");
      }
      await openAndClaim(device);
      return connectionFor(device);
    }));
  }

  async connectProgrammer(device: USBDeviceLike): Promise<ProgrammerConnection> {
    return unwrapInternal(await resultFromPromise(async () => {
      if (!isSupportedUsbId(device)) {
        throw new XgecuWebUSBError("USB device is not a supported T48/T56/T76 programmer.", "UnsupportedProgrammer");
      }
      await openAndClaim(device);
      return connectionFor(device);
    }));
  }

  async identifyProgrammer(programmer: ProgrammerConnection): Promise<Exclude<ProgrammerKind, "auto">> {
    validateConnection(programmer);
    if (!programmer.opened) {
      throw new XgecuWebUSBError("The programmer connection is not open.", "WebUSBLifecycleFailed");
    }
    const device = programmer.device;
    return withProgrammerOperation(device, async () => {
      await ensureReady(device);
      const kind = await this.wasm.identifyProgrammer((transfer) => performWebUSBTransfer(device, transfer));
      if ((device.productId === T76_PRODUCT_ID) !== (kind === "t76")) {
        throw new XgecuWebUSBError("USB identity and programmer system information disagree.", "ProgrammerMismatch");
      }
      stateFor(device).detectedProgrammer = kind;
      return kind;
    });
  }

  async readROM(options: ReadROMOptions): Promise<Uint8Array> {
    validateConnection(options.programmer);
    validateReadOptions(options);
    throwIfAborted(options.signal);
    const operation = {
      programmer: options.programmer,
      programmerKind: options.programmerKind ?? "auto",
      device: options.device,
      memory: options.memory ?? "code",
      skipIdCheck: options.skipIdCheck ?? false,
      continueOnIdMismatch: options.continueOnIdMismatch ?? false,
      signal: options.signal,
      onProgress: options.onProgress
    } as const;
    const usbDevice = operation.programmer.device;
    return withProgrammerOperation(usbDevice, async () => {
      const device = this.wasm.resolveDevice(operation.device, operation.programmerKind);
      if (!device) throw new XgecuWebUSBError("Device not found or unsupported by requested programmer.", "DeviceNotFound");
      const size = memorySize(device, operation.memory);
      if (size === 0) throw new XgecuWebUSBError("Selected memory region is empty.", "EmptyMemoryRegion");
      await ensureReady(usbDevice);
      throwIfAborted(operation.signal);
      const algorithmProgrammer = await programmerForAlgorithms(
        this.wasm,
        usbDevice,
        operation.programmerKind,
        this.algorithmProvider
      );
      throwIfAborted(operation.signal);
      const algorithms = await loadAlgorithms(this.algorithmProvider, device, algorithmProgrammer, operation.signal);
      const handle = this.wasm.startReadROM({
        programmer: programmerForEndpoints(usbDevice, operation.programmerKind, "read"),
        device: operation.device,
        memory: operation.memory,
        skipIdCheck: operation.skipIdCheck,
        continueOnIdMismatch: operation.continueOnIdMismatch,
        ...algorithms
      });
      const bytes = await this.wasm.runOperation(handle, (transfer) => performWebUSBTransfer(usbDevice, transfer), {
        signal: operation.signal,
        onProgress: operation.onProgress,
        onCleanupFailure: () => markProgrammerPoisoned(usbDevice)
      });
      if (bytes.byteLength !== size) {
        const code = bytes.byteLength < size ? "ShortRead" : "InvalidInput";
        throw new XgecuWebUSBError(
          `readROM returned ${bytes.byteLength} of ${size} expected bytes for the selected memory region.`,
          code
        );
      }
      return bytes;
    });
  }

  async checkPinContacts(options: PinCheckOptions): Promise<PinCheckResult> {
    validateConnection(options.programmer);
    const { device: deviceName, signal } = options;
    validateDeviceName(deviceName);
    validateEnum(options.programmerKind, ["auto", "t48"], "programmerKind");
    throwIfAborted(signal);
    const programmerKind = options.programmerKind ?? "auto";
    const usbDevice = options.programmer.device;
    return withProgrammerOperation(usbDevice, async () => {
      const device = this.wasm.resolveDevice(deviceName, programmerKind);
      if (!device) throw new XgecuWebUSBError("Device not found or unsupported by requested programmer.", "DeviceNotFound");
      if (!device.supportsPinCheck) {
        throw new XgecuWebUSBError("Pin-contact checking is unavailable for this device and programmer.", "PinCheckUnavailable");
      }
      await ensureReady(usbDevice);
      const expected = expectedProgrammer(usbDevice, programmerKind);
      if (expected !== "auto" && expected !== "t48") {
        throw new XgecuWebUSBError("Pin-contact checking requires a T48.", "PinCheckUnavailable");
      }
      const handle = this.wasm.startPinCheck({ programmer: expected, device: deviceName });
      const bytes = await this.wasm.runOperation(handle, (transfer) => performWebUSBTransfer(usbDevice, transfer), {
        signal,
        onCleanupFailure: () => markProgrammerPoisoned(usbDevice)
      });
      return parsePinCheckResult(bytes);
    });
  }

  async writeROM(options: WriteROMOptions): Promise<void> {
    validateConnection(options.programmer);
    validateWriteOptions(options);
    throwIfAborted(options.signal);
    const operation = {
      programmer: options.programmer,
      programmerKind: options.programmerKind ?? "auto",
      device: options.device,
      data: new Uint8Array(options.data),
      memory: options.memory ?? "code",
      erase: options.erase ?? true,
      eraseNumFuses: options.eraseNumFuses ?? 0,
      erasePld: options.erasePld ?? 0,
      verify: options.verify ?? true,
      skipIdCheck: options.skipIdCheck ?? false,
      continueOnIdMismatch: options.continueOnIdMismatch ?? false,
      unprotectBefore: options.unprotectBefore ?? false,
      protectAfter: options.protectAfter ?? false,
      signal: options.signal,
      onProgress: options.onProgress
    } as const;
    if (operation.data.byteLength === 0) throw new XgecuWebUSBError("writeROM data must not be empty.", "InputTooLarge");
    const usbDevice = operation.programmer.device;
    return withProgrammerOperation(usbDevice, async () => {
      const device = this.wasm.resolveDevice(operation.device, operation.programmerKind);
      if (!device) throw new XgecuWebUSBError("Device not found or unsupported by requested programmer.", "DeviceNotFound");
      const size = memorySize(device, operation.memory);
      if (size === 0) throw new XgecuWebUSBError("Selected memory region is empty.", "EmptyMemoryRegion");
      if (operation.data.byteLength > size) throw new XgecuWebUSBError("writeROM data is larger than the selected memory region.", "InputTooLarge");
      if (operation.erase && operation.memory !== "code") {
        throw new XgecuWebUSBError("Erase writes are restricted to full code-memory images because erase scope is device-specific.", "InvalidInput");
      }
      if (operation.erase && operation.data.byteLength !== size) {
        throw new XgecuWebUSBError("writeROM data must match the selected memory region when erase is enabled.", "InputTooLarge");
      }
      if (operation.erase && !device.canErase) {
        throw new XgecuWebUSBError(
          "The selected device cannot be electrically erased. Externally erase and blank-check it, then write with erase: false.",
          "InvalidInput"
        );
      }
      if (operation.unprotectBefore && !device.supportsUnprotect) {
        throw new XgecuWebUSBError("The selected device does not support disabling protection before programming.", "ProtectionUnsupported");
      }
      if (operation.protectAfter && !device.supportsProtect) {
        throw new XgecuWebUSBError("The selected device does not support enabling protection after programming.", "ProtectionUnsupported");
      }
      await ensureReady(usbDevice);
      throwIfAborted(operation.signal);
      const algorithmProgrammer = await programmerForAlgorithms(
        this.wasm,
        usbDevice,
        operation.programmerKind,
        this.algorithmProvider
      );
      throwIfAborted(operation.signal);
      const algorithms = await loadAlgorithms(this.algorithmProvider, device, algorithmProgrammer, operation.signal);
      const handle = this.wasm.startWriteROM({
        programmer: programmerForEndpoints(usbDevice, operation.programmerKind, "write"),
        device: operation.device,
        memory: operation.memory,
        data: operation.data,
        erase: operation.erase,
        eraseNumFuses: operation.eraseNumFuses,
        erasePld: operation.erasePld,
        verify: operation.verify,
        skipIdCheck: operation.skipIdCheck,
        continueOnIdMismatch: operation.continueOnIdMismatch,
        unprotectBefore: operation.unprotectBefore,
        protectAfter: operation.protectAfter,
        ...algorithms
      });
      await this.wasm.runOperation(handle, (transfer) => performWebUSBTransfer(usbDevice, transfer), {
        signal: operation.signal,
        onProgress: operation.onProgress,
        onCleanupFailure: () => markProgrammerPoisoned(usbDevice)
      });
    });
  }
}

export async function createProgrammer(options: { wasmUrl?: string | URL; usb?: USBNavigatorLike; algorithmProvider?: AlgorithmProvider } = {}): Promise<XgecuWebUSB> {
  return unwrapInternal(await resultFromPromise(async () => {
    const wasm = await WasmBridge.load(options.wasmUrl);
    return new BrowserXgecuWebUSB(wasm, options.usb, options.algorithmProvider);
  }));
}

export async function performWebUSBTransfer(device: USBDeviceLike, transfer: UsbTransfer): Promise<Uint8Array | void> {
  if (transfer.direction === "out") {
    let result;
    try {
      result = await device.transferOut(transfer.endpoint, toArrayBuffer(transfer.data));
    } catch (error) {
      throw new WebUSBTransferError(`USB transferOut(${transfer.endpoint}) failed.`, error);
    }
    if (result.status !== "ok") throw new WebUSBTransferError(`USB transferOut(${transfer.endpoint}) failed with ${result.status}.`);
    if (result.bytesWritten !== transfer.data.byteLength) {
      throw new WebUSBTransferError(`USB transferOut(${transfer.endpoint}) wrote ${result.bytesWritten} of ${transfer.data.byteLength} bytes.`);
    }
    return;
  }

  let result;
  try {
    result = await device.transferIn(transfer.endpoint, transfer.length);
  } catch (error) {
    throw new WebUSBTransferError(`USB transferIn(${transfer.endpoint}) failed.`, error);
  }
  if (result.status !== "ok") throw new WebUSBTransferError(`USB transferIn(${transfer.endpoint}) failed with ${result.status}.`);
  if (!result.data) throw new WebUSBTransferError(`USB transferIn(${transfer.endpoint}) returned no data.`);
  return new Uint8Array(result.data.buffer, result.data.byteOffset, result.data.byteLength).slice();
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

async function ensureReady(device: USBDeviceLike): Promise<void> {
  await openAndClaim(device, true);
}

async function openAndClaim(device: USBDeviceLike, forOperation = false): Promise<void> {
  let state = stateFor(device);
  if (state.lifecycleActive || (!forOperation && state.operations !== 0)) {
    throw new XgecuWebUSBError("A USB lifecycle operation is already in progress for this programmer.", "OperationInProgress");
  }
  if (state.poisoned) {
    throw new XgecuWebUSBError("Hardware cleanup failed. Disconnect USB power, then reload this page before reconnecting.", "WebUSBLifecycleFailed");
  }
  if (sessionLost(device, state)) {
    // All wrappers and their reference counts belong to the lost USB session.
    if (forOperation) {
      throw new XgecuWebUSBError("The programmer connection was lost. Reconnect before starting another operation.", "WebUSBLifecycleFailed");
    }
    deviceStates.delete(device);
    state = stateFor(device);
  }
  state.lifecycleActive = true;
  let openedHere = false;
  try {
    if (state.references === 0 && state.openedByLibrary && state.session === "new") {
      // Setup returned no wrapper, but a failed rollback may still own USB.
      // Finish that close before allowing a new connection to acquire it.
      if (device.opened) await lifecycle("close USB device after failed connection", () => device.close());
      state.openedByLibrary = false;
      state.claimed = false;
      state.detectedProgrammer = undefined;
    }
    if (!device.opened) {
      state.claimed = false;
      state.detectedProgrammer = undefined;
      await lifecycle("open USB device", () => device.open());
      state.openedByLibrary = true;
      openedHere = true;
    }
    if (device.configuration?.configurationValue !== DEFAULT_CONFIGURATION) {
      await lifecycle("select USB configuration 1", () => device.selectConfiguration(DEFAULT_CONFIGURATION));
      state.claimed = false;
    }
    // WebUSB claimInterface() also succeeds on an interface the caller already
    // claimed. Record ownership only when we acquire the claim ourselves.
    const usbInterface = device.configuration?.interfaces?.find((entry) => entry.interfaceNumber === INTERFACE_NUMBER);
    if (!state.claimed && !usbInterface?.claimed) {
      await lifecycle("claim USB interface 0", () => device.claimInterface(INTERFACE_NUMBER));
      state.claimed = true;
    }
    await ensureEndpointAlternate(device);
    state.session = "established";
  } catch (error) {
    if (state.claimed) {
      try {
        await device.releaseInterface?.(INTERFACE_NUMBER);
        state.claimed = false;
      } catch {
        // Keep the outstanding claim for close or reconnect to release.
      }
    }
    if (openedHere && device.opened) await device.close().catch(() => undefined);
    if (openedHere) {
      // A rejected close does not transfer ownership back to the caller.
      state.openedByLibrary = device.opened;
      state.session = "new";
    }
    throw error;
  } finally {
    state.lifecycleActive = false;
  }
}

async function ensureEndpointAlternate(device: USBDeviceLike): Promise<void> {
  const interfaces = device.configuration?.interfaces;
  if (!interfaces) return;
  const usbInterface = interfaces.find((entry) => entry.interfaceNumber === INTERFACE_NUMBER);
  if (!usbInterface) throw new XgecuWebUSBError("USB configuration 1 does not expose interface 0.", "WebUSBLifecycleFailed");
  const hasRequiredEndpoints = (alternate: Parameters<typeof hasProgrammerEndpoints>[0]) =>
    hasProgrammerEndpoints(alternate, device.productId);
  if (hasRequiredEndpoints(usbInterface.alternate)) return;
  const alternate = usbInterface.alternates.find(hasRequiredEndpoints) ??
    (device.productId === T48_T56_PRODUCT_ID
      ? usbInterface.alternates.find(hasT48ReadEndpoints) ?? usbInterface.alternates.find(hasCommandEndpoints)
      : undefined);
  if (!alternate) {
    throw new XgecuWebUSBError("USB interface 0 does not expose the required bulk endpoints for this programmer.", "WebUSBLifecycleFailed");
  }
  if (alternate.alternateSetting === usbInterface.alternate.alternateSetting) return;
  if (!device.selectAlternateInterface) {
    // A fixed-alternate adapter can still operate a T56 over the active command endpoints.
    if (device.productId === T48_T56_PRODUCT_ID && hasCommandEndpoints(usbInterface.alternate)) return;
    throw new XgecuWebUSBError("USB interface 0 requires an unsupported alternate setting.", "WebUSBLifecycleFailed");
  }
  await lifecycle("select USB interface 0 alternate", () => device.selectAlternateInterface!(INTERFACE_NUMBER, alternate.alternateSetting));
}

function hasCommandEndpoints(alternate: Parameters<typeof hasProgrammerEndpoints>[0]): boolean {
  return ["in", "out"].every((direction) => alternate.endpoints.some((endpoint) =>
    endpoint.endpointNumber === 1 && endpoint.direction === direction && endpoint.type === "bulk"
  ));
}

function hasT48ReadEndpoints(alternate: Parameters<typeof hasProgrammerEndpoints>[0]): boolean {
  return hasCommandEndpoints(alternate) && alternate.endpoints.some((endpoint) =>
    endpoint.endpointNumber === 2 && endpoint.direction === "in" && endpoint.type === "bulk"
  );
}

// Bind each operation's system-info check to the model already established for
// this open session. T48 and T56 share a product ID and require a protocol probe.
function expectedProgrammer(device: USBDeviceLike, requested: ProgrammerKind): ProgrammerKind {
  const isT76 = device.productId === T76_PRODUCT_ID;
  const known = isT76 ? "t76" : stateFor(device).detectedProgrammer;
  if (requested === "auto") return known ?? "auto";
  if ((requested === "t76") !== isT76 || (known !== undefined && known !== requested)) {
    throw new XgecuWebUSBError("The programmer identity and requested model disagree.", "ProgrammerMismatch");
  }
  return requested;
}

function programmerForEndpoints(device: USBDeviceLike, requestedKind: ProgrammerKind, operation: "read" | "write"): ProgrammerKind {
  // Minimal transport adapters may omit descriptors. Browser WebUSB supplies
  // them, so recheck the active alternate after all asynchronous setup.
  const configuration = device.configuration;
  if (!device.opened || configuration?.configurationValue !== DEFAULT_CONFIGURATION) {
    throw new XgecuWebUSBError("The programmer USB configuration changed before the operation.", "WebUSBLifecycleFailed");
  }
  const isT76 = device.productId === T76_PRODUCT_ID;
  const requested = expectedProgrammer(device, requestedKind);
  if (!configuration.interfaces) return requested;
  const alternate = configuration.interfaces.find((entry) => entry.interfaceNumber === INTERFACE_NUMBER)?.alternate;
  if (alternate && hasProgrammerEndpoints(alternate, device.productId)) return isT76 ? "t76" : requested;
  if (!isT76 && operation === "read" && alternate && hasT48ReadEndpoints(alternate)) return requested;
  // On the shared ID only T56 can operate over a command-only alternate.
  // Pin auto to T56 here: Wasm checks system info before its first BEGIN.
  if (!isT76 && requested !== "t48" && alternate && hasCommandEndpoints(alternate)) return "t56";
  throw new XgecuWebUSBError(`The active USB alternate lacks the bulk endpoints required for a ROM ${operation}.`, "WebUSBLifecycleFailed");
}

function hasProgrammerEndpoints(
  alternate: { readonly endpoints: readonly { readonly endpointNumber: number; readonly direction: "in" | "out"; readonly type: string }[] },
  productId: number
): boolean {
  const required = productId === T76_PRODUCT_ID
    ? [[1, "in"], [1, "out"], [2, "in"], [5, "out"]] as const
    : [[1, "in"], [1, "out"], [2, "in"], [2, "out"]] as const;
  return required.every(([endpointNumber, direction]) => alternate.endpoints.some((endpoint) =>
    endpoint.endpointNumber === endpointNumber && endpoint.direction === direction && endpoint.type === "bulk"
  ));
}

function connectionFor(device: USBDeviceLike): ProgrammerConnection {
  return new WebUSBProgrammerConnection(device);
}

function sessionLost(device: USBDeviceLike, state: DeviceState): boolean {
  // Record a loss even if an external owner opens this USBDevice again later.
  if (state.session === "established" && !device.opened && !state.lifecycleActive && !state.poisoned) {
    state.session = "lost";
  }
  return state.session === "lost";
}

function stateFor(device: USBDeviceLike): DeviceState {
  let state = deviceStates.get(device);
  if (!state) {
    state = { claimed: false, lifecycleActive: false, openedByLibrary: false, operations: 0, poisoned: false, references: 0, session: "new" };
    deviceStates.set(device, state);
  }
  return state;
}

function requireWebUSB(): USBNavigatorLike {
  if (typeof navigator === "undefined" || !navigator.usb) throw new WebUSBUnavailableError();
  return navigator.usb;
}

function isSupportedUsbId(device: Pick<USBDeviceLike, "vendorId" | "productId">): boolean {
  return device.vendorId === XGECU_VENDOR_ID &&
    (device.productId === T48_T56_PRODUCT_ID || device.productId === T76_PRODUCT_ID);
}

function deviceInfo(device: USBDeviceLike): ProgrammerInfo {
  return {
    productName: cleanUsbString(device.productName),
    manufacturerName: cleanUsbString(device.manufacturerName),
    serialNumber: cleanUsbString(device.serialNumber),
    vendorId: device.vendorId,
    productId: device.productId,
    opened: device.opened
  };
}

function cleanUsbString(value: string | undefined): string | undefined {
  if (value == null) return undefined;
  return value.split("\0", 1)[0].trim() || undefined;
}

function parsePinCheckResult(bytes: Uint8Array): PinCheckResult {
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder().decode(bytes));
  } catch (error) {
    throw new XgecuWebUSBError("The pin-contact check returned an invalid result.", "Unknown", error);
  }
  if (typeof value !== "object" || value === null) {
    throw new XgecuWebUSBError("The pin-contact check returned an invalid result.");
  }
  const result = value as Partial<PinCheckResult>;
  if (typeof result.passed !== "boolean" || !validDevicePins(result.checkedPins) || !validDevicePins(result.badPins)) {
    throw new XgecuWebUSBError("The pin-contact check returned an invalid result.");
  }
  return { passed: result.passed, checkedPins: result.checkedPins, badPins: result.badPins };
}

function validDevicePins(value: unknown): value is number[] {
  return Array.isArray(value) && value.every((pin) => Number.isInteger(pin) && pin >= 1 && pin <= 40);
}

function memorySize(device: DeviceDetail, memory: NonNullable<WriteROMOptions["memory"]>): number {
  switch (memory) {
    case "code":
      return device.codeMemorySize;
    case "data":
      return device.dataMemorySize;
    case "user":
      return device.userMemorySize;
  }
}

async function loadAlgorithms(
  provider: AlgorithmProvider | undefined,
  device: DeviceDetail,
  requiredProgrammer: AlgorithmRequirement["programmer"] | undefined,
  signal?: AbortSignal
): Promise<{ t56Algorithm?: Uint8Array; t76Algorithm?: Uint8Array }> {
  if (!requiredProgrammer) return {};
  if (!provider) {
    throw new XgecuWebUSBError(
      `A local algorithm provider is required for ${requiredProgrammer.toUpperCase()} operations.`,
      "AlgorithmUnavailable"
    );
  }

  const payloads: { t56Algorithm?: Uint8Array; t76Algorithm?: Uint8Array } = {};
  const requirement = device.algorithms.find((entry) => entry.programmer === requiredProgrammer);
  if (!requirement) {
    throw new XgecuWebUSBError(`The catalog does not define a ${requiredProgrammer.toUpperCase()} algorithm for this device.`, "AlgorithmUnavailable");
  }
  const bytes = await waitForCallback(provider(requirement), signal);
  throwIfAborted(signal);
  if (!(bytes instanceof Uint8Array)) {
    throw new XgecuWebUSBError("The algorithm provider must return a Uint8Array.", "InvalidAlgorithm");
  }
  if (requiredProgrammer === "t56") payloads.t56Algorithm = bytes.slice();
  else payloads.t76Algorithm = bytes.slice();
  return payloads;
}

async function programmerForAlgorithms(
  wasm: WasmBridge,
  device: USBDeviceLike,
  requestedProgrammer: NonNullable<ReadROMOptions["programmerKind"]>,
  provider: AlgorithmProvider | undefined
): Promise<AlgorithmRequirement["programmer"] | undefined> {
  if (requestedProgrammer === "t56" || requestedProgrammer === "t76") return requestedProgrammer;
  if (requestedProgrammer === "t48") return undefined;
  if (device.productId === T76_PRODUCT_ID) return "t76";
  if (!provider) return undefined;

  const state = stateFor(device);
  const detected = state.detectedProgrammer ??
    await wasm.identifyProgrammer((transfer) => performWebUSBTransfer(device, transfer));
  if (detected !== "t48" && detected !== "t56") {
    throw new XgecuWebUSBError("The shared T48/T56 USB identity returned an unexpected programmer model.", "ProgrammerMismatch");
  }
  state.detectedProgrammer = detected;
  return detected === "t56" ? "t56" : undefined;
}

async function withProgrammerOperation<T>(device: USBDeviceLike, task: () => Promise<T>): Promise<T> {
  const state = stateFor(device);
  if (state.operations !== 0) {
    throw new XgecuWebUSBError("A programmer operation is already in progress for this programmer.", "OperationInProgress");
  }
  state.operations += 1;
  try {
    return await task();
  } catch (error) {
    if (state.poisoned) await quarantineProgrammer(device, state);
    throw xgecuErrorFromUnknown(error);
  } finally {
    state.operations -= 1;
  }
}

function markProgrammerPoisoned(device: USBDeviceLike): void {
  const state = stateFor(device);
  state.poisoned = true;
  state.detectedProgrammer = undefined;
}

async function quarantineProgrammer(device: USBDeviceLike, state: DeviceState): Promise<void> {
  if (device.opened && state.claimed) await device.releaseInterface?.(INTERFACE_NUMBER).catch(() => undefined);
  if (device.opened) await device.close().catch(() => undefined);
  state.claimed = false;
  if (!device.opened) state.openedByLibrary = false;
  state.session = "new";
  state.detectedProgrammer = undefined;
}

function validateConnection(programmer: ProgrammerConnection): void {
  if (!(programmer instanceof WebUSBProgrammerConnection)) {
    throw new XgecuWebUSBError("Use WebUSBProgrammerConnection or a connection returned by the programmer API.", "WebUSBLifecycleFailed");
  }
  if (!isSupportedUsbId(programmer.device)) {
    throw new XgecuWebUSBError("USB device is not a supported T48/T56/T76 programmer.", "UnsupportedProgrammer");
  }
  if (programmer.isClosed) {
    throw new XgecuWebUSBError("The programmer connection is closed.", "WebUSBLifecycleFailed");
  }
}

function validateDeviceName(device: unknown): asserts device is string {
  if (typeof device !== "string" || device.trim() === "") invalidInput("device must be a non-empty string");
}

function validateReadOptions(options: ReadROMOptions): void {
  validateEnum(options.programmerKind, ["auto", "t48", "t56", "t76"], "programmerKind");
  validateEnum(options.memory, ["code", "data", "user"], "memory");
  validateBooleans(options, ["skipIdCheck", "continueOnIdMismatch"]);
}

function validateWriteOptions(options: WriteROMOptions): void {
  if (!(options.data instanceof Uint8Array)) invalidInput("data must be a Uint8Array");
  validateEnum(options.programmerKind, ["auto", "t48", "t56", "t76"], "programmerKind");
  validateEnum(options.memory, ["code", "data", "user"], "memory");
  validateBooleans(options, ["erase", "verify", "skipIdCheck", "continueOnIdMismatch", "unprotectBefore", "protectAfter"]);
  validateByte(options.eraseNumFuses, "eraseNumFuses");
  validateByte(options.erasePld, "erasePld");
}

function validateEnum(value: unknown, allowed: readonly string[], name: string): void {
  if (value !== undefined && (typeof value !== "string" || !allowed.includes(value))) invalidInput(`${name} is invalid`);
}

function validateBooleans(options: object, names: readonly string[]): void {
  const values = options as Record<string, unknown>;
  for (const name of names) {
    if (values[name] !== undefined && typeof values[name] !== "boolean") invalidInput(`${name} must be a boolean`);
  }
}

function validateByte(value: unknown, name: string): void {
  if (value !== undefined && (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 0xff)) {
    invalidInput(`${name} must be an integer from 0 to 255`);
  }
}

function invalidInput(message: string): never {
  throw new XgecuWebUSBError(message, "InvalidInput");
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new XgecuWebUSBError("Operation aborted.", "OperationAborted");
}

async function resultFromPromise<T>(task: () => Promise<T>): Promise<BetterResult<T, XgecuWebUSBError>> {
  // Permission, lifecycle, and hardware work must execute only once per call.
  return Result.tryPromise({ try: task, catch: xgecuErrorFromUnknown });
}

function resultFromThrowable<T>(task: () => Awaited<T>): BetterResult<T, XgecuWebUSBError> {
  return Result.try({ try: task, catch: xgecuErrorFromUnknown });
}

function unwrapInternal<T>(result: BetterResult<T, XgecuWebUSBError>): T {
  // unwrap() and throwing match callbacks wrap domain errors in Panic.
  if (result.isErr()) throw result.error;
  return result.value;
}

async function lifecycle(action: string, task: () => Promise<void>): Promise<void> {
  try {
    await task();
  } catch (error) {
    throw new XgecuWebUSBError(`Failed to ${action}.`, "WebUSBLifecycleFailed", error);
  }
}
