import { XgecuWebUSBError, xgecuErrorCodeFromAbi } from "./errors";
import type { DeviceDetail, DeviceListQuery, DeviceSummary, MemoryKind, ProgrammerKind, RomProgressEvent, RomProgressHandler, RomOperationPhase } from "./types";

export interface WasmExports {
  memory: WebAssembly.Memory;
  mp_alloc(len: number): number;
  mp_free(ptr: number, len: number): void;
  mp_result_ptr(): number;
  mp_result_len(): number;
  mp_last_error_ptr(): number;
  mp_last_error_len(): number;
  mp_device_list(queryPtr: number, queryLen: number, programmer: number, limit: number): number;
  mp_device_detail(devicePtr: number, deviceLen: number, programmer: number): number;
  mp_programmer_from_system_info(dataPtr: number, dataLen: number): number;
  mp_start_pin_check(programmer: number, devicePtr: number, deviceLen: number): number;
  mp_start_read_rom(
    programmer: number,
    devicePtr: number,
    deviceLen: number,
    memory: number,
    skipIdCheck: number,
    continueOnIdMismatch: number,
    t56AlgorithmPtr: number,
    t56AlgorithmLen: number,
    t76AlgorithmPtr: number,
    t76AlgorithmLen: number
  ): number;
  mp_start_write_rom(
    programmer: number,
    devicePtr: number,
    deviceLen: number,
    memory: number,
    dataPtr: number,
    dataLen: number,
    erase: number,
    eraseNumFuses: number,
    erasePld: number,
    verify: number,
    skipIdCheck: number,
    continueOnIdMismatch: number,
    unprotectBefore: number,
    protectAfter: number,
    t56AlgorithmPtr: number,
    t56AlgorithmLen: number,
    t76AlgorithmPtr: number,
    t76AlgorithmLen: number
  ): number;
  mp_operation_next(handle: number): number;
  mp_transfer_endpoint(handle: number): number;
  mp_transfer_ptr(handle: number): number;
  mp_transfer_len(handle: number): number;
  mp_operation_complete(handle: number, status: number, dataPtr: number, dataLen: number): number;
  mp_operation_result(handle: number): number;
  mp_operation_result_ptr(handle: number): number;
  mp_operation_result_len(handle: number): number;
  mp_operation_error_ptr(handle: number): number;
  mp_operation_error_len(handle: number): number;
  mp_operation_error_code(handle: number): number;
  mp_operation_abort(handle: number): number;
  mp_operation_offset(handle: number): number;
  mp_operation_total(handle: number): number;
  mp_operation_phase(handle: number): number;
  mp_operation_destroy(handle: number): void;
}

export type UsbTransfer =
  | { direction: "out"; endpoint: number; data: Uint8Array }
  | { direction: "in"; endpoint: number; length: number };

export type UsbTransferHandler = (transfer: UsbTransfer) => Promise<Uint8Array | void>;

export interface RunOperationOptions {
  signal?: AbortSignal;
  onProgress?: RomProgressHandler;
  onCleanupFailure?: () => void;
}

declare const wasmOperationHandleBrand: unique symbol;
export type WasmOperationHandle = number & { readonly [wasmOperationHandleBrand]: true };

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();
const COMMAND_ENDPOINT = 1;
const SYSTEM_INFO_REQUEST_LEN = 5;
const SYSTEM_INFO_RESPONSE_LEN = 80;
const DEFAULT_DEVICE_LIST_LIMIT = 100;
const FULL_DEVICE_LIST_LIMIT = 0xffff_ffff;
// ABI pointers can be reused after destruction. Public tokens must not be,
// including between bridges backed by different Wasm instances.
let nextOperationToken = 1;

export class WasmBridge {
  private readonly operations = new Map<WasmOperationHandle, { rawHandle: number; state: "ready" | "running" }>();

  constructor(private readonly exports: WasmExports) {}

  static async load(wasmUrl?: string | URL): Promise<WasmBridge> {
    const url = wasmUrl ?? new URL(/* @vite-ignore */ "./xgecu_web.wasm", import.meta.url);
    const response = await fetch(url);
    if (!response.ok) throw new XgecuWebUSBError(`Failed to load xgecu_web.wasm: HTTP ${response.status}.`);
    const module = await WebAssembly.instantiate(await response.arrayBuffer(), {});
    return new WasmBridge(module.instance.exports as unknown as WasmExports);
  }

  deviceList(query: DeviceListQuery = {}): DeviceSummary[] {
    const queryBytes = textEncoder.encode(query.search ?? "");
    const limit = query.limit ?? (queryBytes.byteLength === 0 ? FULL_DEVICE_LIST_LIMIT : DEFAULT_DEVICE_LIST_LIMIT);
    return this.withBytes(queryBytes, (queryPtr) => {
      const rc = this.exports.mp_device_list(queryPtr, queryBytes.byteLength, programmerToAbi(query.programmer ?? "auto"), limit);
      this.throwIfError(rc);
      return JSON.parse(textDecoder.decode(this.resultBytes())) as DeviceSummary[];
    });
  }

  resolveDevice(name: string, programmer: ProgrammerKind = "auto"): DeviceDetail | null {
    const deviceBytes = textEncoder.encode(name);
    return this.withBytes(deviceBytes, (devicePtr) => {
      const rc = this.exports.mp_device_detail(devicePtr, deviceBytes.byteLength, programmerToAbi(programmer));
      this.throwIfError(rc);
      return JSON.parse(textDecoder.decode(this.resultBytes())) as DeviceDetail | null;
    });
  }

  programmerFromSystemInfo(data: Uint8Array): Exclude<ProgrammerKind, "auto"> {
    if (!(data instanceof Uint8Array)) {
      throw new XgecuWebUSBError("Programmer system info must be a Uint8Array.", "InvalidInput");
    }
    const response = this.stableInput(data);
    return this.withBytes(response, (dataPtr) => {
      const programmer = this.exports.mp_programmer_from_system_info(dataPtr, response.byteLength);
      switch (programmer) {
        case 1:
          return "t48";
        case 2:
          return "t56";
        case 3:
          return "t76";
        default:
          throw new XgecuWebUSBError(this.lastError() || "Unsupported programmer system info.", "UnsupportedProgrammer");
      }
    });
  }

  async identifyProgrammer(performTransfer: UsbTransferHandler): Promise<Exclude<ProgrammerKind, "auto">> {
    await performTransfer({
      direction: "out",
      endpoint: COMMAND_ENDPOINT,
      data: new Uint8Array(SYSTEM_INFO_REQUEST_LEN)
    });
    const response = await performTransfer({
      direction: "in",
      endpoint: COMMAND_ENDPOINT,
      length: SYSTEM_INFO_RESPONSE_LEN
    });
    if (!(response instanceof Uint8Array)) {
      throw new XgecuWebUSBError("The programmer returned no system info.", "UnsupportedProgrammer");
    }
    return this.programmerFromSystemInfo(response);
  }

  startReadROM(options: {
    programmer: ProgrammerKind;
    device: string;
    memory: MemoryKind;
    skipIdCheck: boolean;
    continueOnIdMismatch: boolean;
    t56Algorithm?: Uint8Array;
    t76Algorithm?: Uint8Array;
  }): WasmOperationHandle {
    const programmer = programmerToAbi(options.programmer);
    const memory = memoryToAbi(options.memory);
    requireBoolean(options.skipIdCheck, "skipIdCheck");
    requireBoolean(options.continueOnIdMismatch, "continueOnIdMismatch");
    const deviceBytes = textEncoder.encode(options.device);
    const t56Algorithm = this.stableInput(options.t56Algorithm);
    const t76Algorithm = this.stableInput(options.t76Algorithm);
    return this.withBytes(deviceBytes, (devicePtr) =>
      this.withBytes(t56Algorithm, (t56AlgorithmPtr) =>
        this.withBytes(t76Algorithm, (t76AlgorithmPtr) => {
          const handle = this.exports.mp_start_read_rom(
            programmer,
            devicePtr,
            deviceBytes.byteLength,
            memory,
            options.skipIdCheck ? 1 : 0,
            options.continueOnIdMismatch ? 1 : 0,
            t56AlgorithmPtr,
            t56Algorithm.byteLength,
            t76AlgorithmPtr,
            t76Algorithm.byteLength
          );
          if (handle === 0) throw new XgecuWebUSBError(this.lastError() || "Failed to start readROM operation.");
          return this.registerOperation(handle);
        })
      )
    );
  }

  startPinCheck(options: { programmer: "auto" | "t48"; device: string }): WasmOperationHandle {
    const programmer = programmerToAbi(options.programmer);
    const deviceBytes = textEncoder.encode(options.device);
    return this.withBytes(deviceBytes, (devicePtr) => {
      const handle = this.exports.mp_start_pin_check(programmer, devicePtr, deviceBytes.byteLength);
      if (handle === 0) {
        throw new XgecuWebUSBError(this.lastError() || "Failed to start pin-contact check.", "PinCheckUnavailable");
      }
      return this.registerOperation(handle);
    });
  }

  startWriteROM(options: {
    programmer: ProgrammerKind;
    device: string;
    memory: MemoryKind;
    data: Uint8Array;
    erase: boolean;
    eraseNumFuses: number;
    erasePld: number;
    verify: boolean;
    skipIdCheck: boolean;
    continueOnIdMismatch: boolean;
    unprotectBefore: boolean;
    protectAfter: boolean;
    t56Algorithm?: Uint8Array;
    t76Algorithm?: Uint8Array;
  }): WasmOperationHandle {
    const programmer = programmerToAbi(options.programmer);
    const memory = memoryToAbi(options.memory);
    if (!(options.data instanceof Uint8Array)) throw new XgecuWebUSBError("data must be a Uint8Array.", "InvalidInput");
    for (const [name, value] of [
      ["erase", options.erase],
      ["verify", options.verify],
      ["skipIdCheck", options.skipIdCheck],
      ["continueOnIdMismatch", options.continueOnIdMismatch],
      ["unprotectBefore", options.unprotectBefore],
      ["protectAfter", options.protectAfter]
    ] as const) requireBoolean(value, name);
    requireByte(options.eraseNumFuses, "eraseNumFuses");
    requireByte(options.erasePld, "erasePld");
    const data = this.stableInput(options.data);
    const deviceBytes = textEncoder.encode(options.device);
    const t56Algorithm = this.stableInput(options.t56Algorithm);
    const t76Algorithm = this.stableInput(options.t76Algorithm);
    return this.withBytes(deviceBytes, (devicePtr) =>
      this.withBytes(data, (dataPtr) =>
        this.withBytes(t56Algorithm, (t56AlgorithmPtr) =>
          this.withBytes(t76Algorithm, (t76AlgorithmPtr) => {
            const handle = this.exports.mp_start_write_rom(
              programmer,
              devicePtr,
              deviceBytes.byteLength,
              memory,
              dataPtr,
              data.byteLength,
              options.erase ? 1 : 0,
              options.eraseNumFuses,
              options.erasePld,
              options.verify ? 1 : 0,
              options.skipIdCheck ? 1 : 0,
              options.continueOnIdMismatch ? 1 : 0,
              options.unprotectBefore ? 1 : 0,
              options.protectAfter ? 1 : 0,
              t56AlgorithmPtr,
              t56Algorithm.byteLength,
              t76AlgorithmPtr,
              t76Algorithm.byteLength
            );
            if (handle === 0) throw new XgecuWebUSBError(this.lastError() || "Failed to start writeROM operation.");
            return this.registerOperation(handle);
          })
        )
      )
    );
  }

  disposeOperation(handle: WasmOperationHandle): void {
    const operation = this.operations.get(handle);
    if (!operation) return;
    if (operation.state === "running") {
      throw new XgecuWebUSBError("The Wasm operation is currently running.", "OperationInProgress");
    }
    this.operations.delete(handle);
    this.exports.mp_operation_destroy(operation.rawHandle);
  }

  async runOperation(token: WasmOperationHandle, performTransfer: UsbTransferHandler, options: RunOperationOptions = {}): Promise<Uint8Array> {
    const operation = this.operations.get(token);
    if (operation?.state === "running") throw new XgecuWebUSBError("The Wasm operation is already running.", "OperationInProgress");
    if (!operation) throw new XgecuWebUSBError("The Wasm operation handle is invalid or already consumed.", "InvalidInput");
    operation.state = "running";
    const handle = operation.rawHandle;
    let lastProgress: RomProgressEvent | undefined;
    const emitProgress = async () => {
      if (!options.onProgress) return;
      const progress = this.operationProgress(handle);
      if (
        lastProgress?.phase === progress.phase &&
        lastProgress.offset === progress.offset &&
        lastProgress.total === progress.total
      ) return;
      lastProgress = progress;
      const callback = options.onProgress(progress);
      const signal = options.signal;
      if (!callback || !signal) {
        await callback;
        return;
      }

      // A stalled observer must not keep the target powered after cancellation.
      let stopWaiting!: () => void;
      const aborted = new Promise<void>((resolve) => { stopWaiting = resolve; });
      if (signal.aborted) stopWaiting();
      else signal.addEventListener("abort", stopWaiting, { once: true });
      try {
        await Promise.race([callback, aborted]);
      } finally {
        signal.removeEventListener("abort", stopWaiting);
      }
    };

    try {
      for (;;) {
        if (options.signal?.aborted && phaseFromAbi(this.exports.mp_operation_phase(handle)) !== "done") {
          throw new XgecuWebUSBError("Operation aborted.", "OperationAborted");
        }
        const kind = this.exports.mp_operation_next(handle);
        if (kind === 0) {
          this.throwIfError(this.exports.mp_operation_result(handle));
          await emitProgress();
          return this.operationResultBytes(handle).slice();
        }
        if (kind === 1) {
          const endpoint = this.exports.mp_transfer_endpoint(handle);
          const data = this.memoryBytes(this.exports.mp_transfer_ptr(handle), this.exports.mp_transfer_len(handle)).slice();
          try {
            await performTransfer({ direction: "out", endpoint, data });
          } catch (error) {
            this.exports.mp_operation_complete(handle, 1, 0, 0);
            throw error;
          }
          const rc = this.exports.mp_operation_complete(handle, 0, 0, 0);
          if (rc !== 0) {
            throw this.operationError(handle);
          }
          await emitProgress();
          continue;
        }
        if (kind === 2) {
          const endpoint = this.exports.mp_transfer_endpoint(handle);
          const length = this.exports.mp_transfer_len(handle);
          let result: Uint8Array | void;
          try {
            result = await performTransfer({ direction: "in", endpoint, length });
          } catch (error) {
            this.exports.mp_operation_complete(handle, 1, 0, 0);
            throw error;
          }
          const bytes = this.stableInput(result instanceof Uint8Array ? result : undefined);
          let rc = 0;
          this.withBytes(bytes, (ptr) => {
            rc = this.exports.mp_operation_complete(handle, 0, ptr, bytes.byteLength);
          });
          if (rc !== 0) {
            throw this.operationError(handle);
          }
          await emitProgress();
          continue;
        }
        throw this.operationError(handle);
      }
    } catch (error) {
      const abortStatus = this.exports.mp_operation_abort(handle);
      if (abortStatus !== 0 || !(await this.drainCleanupBestEffort(handle, performTransfer))) {
        try {
          options.onCleanupFailure?.();
        } catch {
          // Preserve the lifecycle failure even if a caller's notification hook fails.
        }
        throw new XgecuWebUSBError(
          "The programmer operation failed and its hardware cleanup could not be completed. Disconnect USB power, then reload this page before reconnecting.",
          "WebUSBLifecycleFailed",
          error
        );
      }
      throw error;
    } finally {
      this.operations.delete(token);
      this.exports.mp_operation_destroy(handle);
    }
  }

  memoryBytes(ptr: number, len: number): Uint8Array {
    return new Uint8Array(this.exports.memory.buffer, ptr, len);
  }

  // A Wasm allocation may grow linear memory and detach every view into the old buffer.
  private stableInput(bytes: Uint8Array = new Uint8Array()): Uint8Array {
    return bytes.buffer === this.exports.memory.buffer ? new Uint8Array(bytes) : bytes;
  }

  private withBytes<T>(bytes: Uint8Array, callback: (ptr: number) => T): T {
    if (bytes.byteLength === 0) return callback(0);
    const ptr = this.exports.mp_alloc(bytes.byteLength);
    if (ptr === 0) throw new XgecuWebUSBError("Wasm allocation failed.");
    try {
      this.memoryBytes(ptr, bytes.byteLength).set(bytes);
      return callback(ptr);
    } finally {
      this.exports.mp_free(ptr, bytes.byteLength);
    }
  }

  private resultBytes(): Uint8Array {
    return this.memoryBytes(this.exports.mp_result_ptr(), this.exports.mp_result_len());
  }

  private operationResultBytes(handle: number): Uint8Array {
    return this.memoryBytes(this.exports.mp_operation_result_ptr(handle), this.exports.mp_operation_result_len(handle));
  }

  private lastError(): string {
    const ptr = this.exports.mp_last_error_ptr();
    const len = this.exports.mp_last_error_len();
    if (ptr === 0 || len === 0) return "";
    return textDecoder.decode(this.memoryBytes(ptr, len));
  }

  private throwIfError(rc: number): void {
    if (rc === 0) return;
    throw new XgecuWebUSBError(this.lastError() || "Wasm call failed.");
  }

  private operationError(handle: number): XgecuWebUSBError {
    const code = this.exports.mp_operation_error_code(handle);
    const ptr = this.exports.mp_operation_error_ptr(handle);
    const len = this.exports.mp_operation_error_len(handle);
    const message = ptr === 0 || len === 0 ? this.lastError() || "Wasm operation failed." : textDecoder.decode(this.memoryBytes(ptr, len));
    return new XgecuWebUSBError(message, xgecuErrorCodeFromAbi(code));
  }

  private operationProgress(handle: number): RomProgressEvent {
    return {
      phase: phaseFromAbi(this.exports.mp_operation_phase(handle)),
      offset: this.exports.mp_operation_offset(handle),
      total: this.exports.mp_operation_total(handle)
    };
  }

  private registerOperation(rawHandle: number): WasmOperationHandle {
    if ([...this.operations.values()].some((operation) => operation.rawHandle === rawHandle)) {
      throw new XgecuWebUSBError("Wasm returned an operation handle that is already active.");
    }
    if (!Number.isSafeInteger(nextOperationToken)) {
      this.exports.mp_operation_destroy(rawHandle);
      throw new XgecuWebUSBError("Wasm operation token space exhausted.", "InvalidInput");
    }
    const handle = nextOperationToken++ as WasmOperationHandle;
    this.operations.set(handle, { rawHandle, state: "ready" });
    return handle;
  }

  private async drainCleanupBestEffort(handle: number, performTransfer: UsbTransferHandler): Promise<boolean> {
    try {
      return await this.drainCleanup(handle, performTransfer);
    } catch {
      return false;
    }
  }

  private async drainCleanup(handle: number, performTransfer: UsbTransferHandler): Promise<boolean> {
    for (let step = 0; step < 4; step += 1) {
      const kind = this.exports.mp_operation_next(handle);
      if (kind === 0 || kind === 3) return true;
      if (kind === 1) {
        const endpoint = this.exports.mp_transfer_endpoint(handle);
        const data = this.memoryBytes(this.exports.mp_transfer_ptr(handle), this.exports.mp_transfer_len(handle)).slice();
        await performTransfer({ direction: "out", endpoint, data });
        this.exports.mp_operation_complete(handle, 0, 0, 0);
        continue;
      }
      if (kind === 2) {
        const endpoint = this.exports.mp_transfer_endpoint(handle);
        const length = this.exports.mp_transfer_len(handle);
        const result = await performTransfer({ direction: "in", endpoint, length });
        const bytes = this.stableInput(result instanceof Uint8Array ? result : undefined);
        this.withBytes(bytes, (ptr) => {
          this.exports.mp_operation_complete(handle, 0, ptr, bytes.byteLength);
        });
      }
    }
    return false;
  }
}

function requireBoolean(value: unknown, name: string): asserts value is boolean {
  if (typeof value !== "boolean") throw new XgecuWebUSBError(`${name} must be a boolean.`, "InvalidInput");
}

function requireByte(value: unknown, name: string): asserts value is number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 0xff) {
    throw new XgecuWebUSBError(`${name} must be an integer from 0 to 255.`, "InvalidInput");
  }
}

export function programmerToAbi(programmer: ProgrammerKind): number {
  switch (programmer) {
    case "auto":
      return 0;
    case "t48":
      return 1;
    case "t56":
      return 2;
    case "t76":
      return 3;
    default:
      throw new XgecuWebUSBError("Invalid programmer kind.", "InvalidInput");
  }
}

export function memoryToAbi(memory: MemoryKind): number {
  switch (memory) {
    case "code":
      return 0;
    case "data":
      return 1;
    case "user":
      return 2;
    default:
      throw new XgecuWebUSBError("Invalid memory kind.", "InvalidInput");
  }
}

function phaseFromAbi(phase: number): RomOperationPhase {
  switch (phase) {
    case 1:
      return "connecting";
    case 2:
      return "identifying";
    case 3:
      return "erasing";
    case 4:
      return "writing";
    case 5:
      return "reading";
    case 6:
      return "verifying";
    case 7:
      return "cleanup";
    case 8:
      return "done";
    case 9:
      return "failed";
    default:
      return "connecting";
  }
}
