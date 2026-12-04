/// <reference types="node" />
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { WasmBridge, type UsbTransfer } from "../../dist/index.js";
import type { WasmExports } from "../src/wasm";

// Exercise the shipped Wasm catalog and operation engine, with USB simulated.
// This is not a physical chip model or evidence of electrical qualification.
async function bridge() {
  const { instance } = await WebAssembly.instantiate(
    readFileSync(new URL("../../dist/xgecu_web.wasm", import.meta.url)), {},
  );
  return new WasmBridge(instance.exports as unknown as WasmExports);
}

function t48(options: { chipId?: number; initialByte?: number; badId?: boolean; failedErase?: boolean; corruptReadback?: boolean; size?: number; readBufferSize?: number; byteRewrite?: boolean } = {}) {
  const memory = new Uint8Array(options.size ?? 32768).fill(options.initialByte ?? 0x00);
  const commands: number[] = [];
  const reads: number[] = [];
  const writes: number[] = [];
  const blankCoverage = new Uint8Array(memory.length);
  let command = new Uint8Array();
  let wrote = false;
  return { memory, commands, reads, writes, blankCoverage, transfer: async (transfer: UsbTransfer) => {
    if (transfer.direction === "out") {
      if (transfer.endpoint === 1) {
        command = transfer.data.slice();
        commands.push(command[0]!);
        if (command[0] === 0x0e) {
          blankCoverage.fill(0);
          if (!options.failedErase) memory.fill(0xff);
        }
      } else {
        expect(transfer.endpoint).toBe(2);
        expect(command[0]).toBe(0x0c);
        // EPROM programming only clears bits; EEPROM has a byte-erase cycle.
        if (!wrote && !options.byteRewrite) expect(blankCoverage.every((byte) => byte === 1)).toBe(true);
        const view = new DataView(command.buffer);
        const address = view.getUint32(4, true);
        const length = view.getUint16(2, true);
        expect(length).toBe(128);
        expect(address + length).toBeLessThanOrEqual(memory.length);
        for (let i = 0; i < length; i += 1) {
          memory[address + i] = options.byteRewrite ? transfer.data[i]! : memory[address + i]! & transfer.data[i]!;
        }
        writes.push(address);
        wrote = true;
      }
      return;
    }
    if (transfer.endpoint === 2) {
      expect(command[0]).toBe(0x0d);
      const view = new DataView(command.buffer);
      const address = view.getUint32(4, true);
      const length = view.getUint16(2, true);
      expect(length).toBeLessThanOrEqual(options.readBufferSize ?? 1024);
      expect(address + length).toBeLessThanOrEqual(memory.length);
      reads.push(address);
      if (!wrote) blankCoverage.fill(1, address, address + length);
      const result = memory.slice(address, address + length);
      if (options.corruptReadback && wrote && address === 0x7c00) result[1023]! ^= 1;
      return result;
    }
    const response = new Uint8Array(transfer.length);
    if (command[0] === 0x00) { response[4] = 1; response[6] = 7; }
    else if (command[0] === 0x05) {
      response[0] = 1;
      const chipId = options.chipId ?? 0xda02;
      response[2] = chipId >>> 8;
      response[3] = options.badId ? 0xff : chipId & 0xff;
    }
    return response;
  } };
}

const writeOptions = {
  programmer: "t48" as const, memory: "code" as const,
  erase: true, verify: true, eraseNumFuses: 0, erasePld: 0,
  skipIdCheck: false, continueOnIdMismatch: false,
  unprotectBefore: false, protectAfter: false,
};


it("sweeps cancellation across observed transfer classes and transaction epochs", async () => {
  const api = await bridge();
  type Frame = { group: string; active: boolean; end: boolean };
  async function run(interrupt?: number, failCleanup = false) {
    const fake = t48();
    const controller = new AbortController();
    const frames: Frame[] = [];
    let cleanupFailures = 0;
    let epoch = 0;
    let active = false;
    const image = new Uint8Array(32768).fill(0x5a);
    const handle = api.startWriteROM({ ...writeOptions, device: "W27C257", data: image });
    const operation = api.runOperation(handle, async transfer => {
      const result = await fake.transfer(transfer);
      const command = fake.commands.at(-1);
      const outCommand = transfer.direction === "out" && transfer.endpoint === 1;
      if (outCommand && command === 3) { active = true; epoch++; }
      const end = outCommand && command === 4;
      if (end) active = false;
      frames.push({ group: [epoch, transfer.direction, transfer.endpoint, command].join("/"), active, end });
      if (failCleanup && controller.signal.aborted && end) {
        throw new Error("USB transfer rejected during abort cleanup");
      }
      if (frames.length === interrupt) controller.abort();
      return result;
    }, { signal: controller.signal, onCleanupFailure: () => { cleanupFailures++; } });
    const error = await operation.then(() => null, reason => reason.code);
    return { frames, error, cleanupFailures };
  }
  const { frames, error } = await run();
  expect(error).toBeNull();
  const indices = new Map<string, number[]>();
  for (const [i, frame] of frames.entries()) {
    const seen = indices.get(frame.group) ?? [];
    seen.push(i + 1);
    indices.set(frame.group, seen);
  }
  const selected = new Set(Array.from(indices.values()).flatMap(xs => [xs[0]!, xs.at(-1)!]));
  for (let count = 1; count <= frames.length; count += 1) {
    const attempt = await run(count);
    expect(attempt.error).toBe(count === frames.length ? null : "OperationAborted");
    expect(attempt.frames[count-1]).toEqual(frames[count-1]);
    const tail = attempt.frames.slice(count);
    expect(tail.length).toBe(frames[count-1]!.active ? 1 : 0);
    expect(tail.every(f => f.end && !f.active)).toBe(true);
    expect(attempt.cleanupFailures).toBe(0);
    if (selected.has(count) && frames[count-1]!.active) {
      const fault = await run(count, true);
      expect(fault.frames.slice(count)).toEqual(tail);
      expect(fault.error).toBe("WebUSBLifecycleFailed");
      expect(fault.cleanupFailures).toBe(1);
    }
  }
  process.stderr.write(JSON.stringify({ totalTransfers: frames.length, uniqueStates: indices.size, edgeSamples: selected.size, failedEndSamples: Array.from(selected).filter(n => frames[n-1]!.active).length }) + "\n");
});
