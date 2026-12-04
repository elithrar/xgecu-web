// Run with Node 22+ and local decoded, padded ROM28P33.bin / ROM28P41.bin.
// node t56-operations.mjs /path/to/package/dist/index.js /path/to/algorithms fixed
// Use "base" for xgecu-web 567e29e.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [entry, algorithmDirectory, revision] = process.argv.slice(2);
assert(["base", "fixed"].includes(revision));
const { BrowserXgecuWebUSB, WasmBridge } = await import(pathToFileURL(resolve(entry)).href);
const wasm = readFileSync(join(dirname(entry), "xgecu_web.wasm"));

async function scenario(fault, profile) {
  const { instance } = await WebAssembly.instantiate(wasm);
  const checksId = profile ? Boolean(profile.chipId) : ["unknown-id", "blank-overcurrent", "eprom-control"].includes(fault);
  const chipId = Number(profile?.chipId ?? 0x9b08);
  const algorithmName = profile?.t56Algorithm.name ?? (checksId ? "ROM28P33" : "ROM28P41");
  const algorithm = readFileSync(join(algorithmDirectory, algorithmName + ".bin"));
  const controller = new AbortController();
  const image = Uint8Array.from({ length: profile?.codeMemorySize ?? 8192 }, (_, i) => (i * 73 + 11) % 256);
  const memory = new Uint8Array(image.length).fill(0xff);
  const commands = [];
  const misframed = [];
  let dataReads = 0;
  let pending = 0;
  let command;
  let address;
  let count;
  let uploaded = false;
  const device = {
    opened: false, vendorId: 0xa466, productId: 0x0a53,
    async open() { this.opened = true; },
    async close() { this.opened = false; },
    async claimInterface() {}, async releaseInterface() {},
    async selectConfiguration(configurationValue) { this.configuration = { configurationValue }; },
    async transferOut(endpoint, input) {
      assert.equal(endpoint, 1);
      const bytes = input instanceof ArrayBuffer ? new Uint8Array(input)
        : new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
      if (pending) {
        if (bytes.length !== pending) {
          misframed.push(bytes[0]);
          throw new Error("EP1 received a command-sized transfer while awaiting raw bytes");
        }
        if (command === 0x26) {
          assert.deepEqual(Buffer.from(bytes), algorithm);
          uploaded = true;
        } else {
          assert.equal(command, 0x0c);
          memory.set(bytes.subarray(0, count), address);
        }
        pending = 0;
      } else {
        command = bytes[0];
        commands.push(command);
        switch (command) {
          case 0x00: case 0x04: case 0x05: case 0x39: break;
          case 0x03: assert(uploaded); break;
          case 0x0e: memory.fill(0xff); break;
          case 0x26:
            pending = view.getUint32(4, true);
            assert.equal(pending, algorithm.length);
            if (fault === "abort-upload") controller.abort();
            break;
          case 0x0d: case 0x0c:
            count = view.getUint16(2, true);
            address = view.getUint32(4, true);
            if (command === 0x0c) {
              pending = profile?.writeBufferSize ?? 128;
              if (fault === "abort-write") controller.abort();
            }
            break;
          default: throw new Error("Unexpected T56 command " + command);
        }
      }
      return { status: "ok", bytesWritten: bytes.length };
    },
    async transferIn(endpoint, length) {
      assert.equal(endpoint, 1);
      const out = new Uint8Array(length);
      switch (command) {
        case 0x00: out[4] = 1; out[6] = 6; break;
        case 0x05: out.set([fault === "unknown-id" ? 0xff : 1, 0, chipId >>> 8, chipId & 0xff]); break;
        case 0x0d:
          assert.equal(length, count + 16);
          out.set(memory.subarray(address, address + count));
          dataReads++;
          if (fault === "blank-overcurrent") out[0] = 0;
          break;
        case 0x39:
          if (fault === "blank-overcurrent" && dataReads === 1) out[12] = 1;
          break;
        case 0x0e: break;
        default: throw new Error("Unexpected T56 IN read");
      }
      return { status: "ok", data: new DataView(out.buffer) };
    },
  };
  const api = new BrowserXgecuWebUSB(new WasmBridge(instance.exports), undefined, async (requirement) => {
    assert.equal(requirement.name, algorithmName);
    return algorithm;
  });
  const programmer = await api.connectProgrammer(device);
  let code;
  try {
    await api.writeROM({
      programmer, programmerKind: "t56", device: profile?.canonicalName ?? (checksId ? "M27C64A" : "AT28C64B"),
      data: image, erase: profile?.canErase ?? !checksId, verify: true, signal: controller.signal,
    });
  } catch (error) {
    code = error.code;
    if (!code) throw error;
  }
  const fixed = revision === "fixed";
  if (fault === "abort-upload" || fault === "abort-write") {
    if (fault === "abort-upload" && !fixed) {
      assert.equal(code, "OperationAborted");
      assert.equal(device.opened, true);
      await assert.rejects(api.identifyProgrammer(programmer), { code: "WebUSBTransferFailed" });
      assert.deepEqual(misframed, [0]);
    } else {
      assert.equal(code, "WebUSBLifecycleFailed");
      assert.equal(device.opened, false);
      await assert.rejects(api.identifyProgrammer(programmer), { code: "WebUSBLifecycleFailed" });
      assert.deepEqual(misframed, fixed ? [] : [4]);
    }
  } else if ((fault === "unknown-id" && fixed) || fault === "blank-overcurrent") {
    const expected = fault === "unknown-id" ? "ChipIdMismatch" : fixed ? "Overcurrent" : "TargetNotBlank";
    assert.equal(code, expected);
    assert(!commands.includes(0x0c));
    assert.equal(commands.at(-1), 0x04);
  } else {
    assert.equal(code, undefined);
    assert.equal(dataReads, 2 * Math.ceil(image.length / 64));
    assert.equal(commands.filter(x => x === 0x39).length, dataReads + Math.ceil(image.length / (profile?.writeBufferSize ?? 128)) + 4);
    assert.deepEqual(memory, image);
  }
  console.log(revision, profile?.canonicalName ?? fault, code ?? "verified", "reads", dataReads, "misframed", JSON.stringify(misframed));
}
for (const mode of ["abort-upload", "abort-write", "unknown-id", "blank-overcurrent", "eprom-control", "eeprom-control"]) {
  await scenario(mode);
}

// Optional fourth argument: path to the source data/catalog.json served by this build.
if (process.argv[5]) {
  const catalog = JSON.parse(readFileSync(process.argv[5], "utf8"));
  for (const profile of catalog.devices.filter(device => device.programmers.includes("t56"))) {
    await scenario("control", profile);
  }
}
