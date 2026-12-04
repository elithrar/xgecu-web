import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

// Standalone evidence fixture. Run with Node >=22.15 and the target repo's
// tracked dist. Supply locally obtained, padded T56 algorithms in a separate
// directory (ROM28P31.padded, ROM28P32.padded, ROM28P33.padded, ROM28P41.padded).
// The program supplies its own USB transport and never opens a physical device.
const [repository, algorithmDirectory] = process.argv.slice(2);
assert.ok(
  repository && algorithmDirectory,
  "usage: node t56-matrix.mjs REPOSITORY ALGORITHM_DIRECTORY",
);
const repo = resolve(repository);
const { createProgrammer } = await import(
  pathToFileURL(repo + "/dist/index.js")
);
const wasmUrl =
  "data:application/wasm;base64," +
  readFileSync(repo + "/dist/xgecu_web.wasm").toString("base64");
const descriptors = JSON.parse(
  readFileSync(repo + "/data/catalog.json"),
).devices.filter((d) => d.programmers.includes("t56"));
let total = 0;
for (const d of descriptors) {
  const algorithm = readFileSync(
    resolve(algorithmDirectory, d.t56Algorithm.name + ".padded"),
  );
  const size = +d.codeMemorySize;
  const image = Uint8Array.from(
    { length: size },
    (_, i) => (i ^ (i >> 8) ^ 0xa5) & 255,
  );
  const memory = new Uint8Array(size).fill(d.canErase ? 0 : 255);
  const alternate = {
    alternateSetting: 0,
    endpoints: ["in", "out"].map((direction) => ({
      type: "bulk",
      endpointNumber: 1,
      direction,
    })),
  };
  let active = false,
    needStatus = false,
    loaded = false,
    pending = null;
  let last,
    length,
    addr,
    uploads = 0,
    writes = 0,
    blank = 0,
    verify = 0,
    read = 0,
    erase = 0,
    idCount = 0;
  const usb = {
    vendorId: 0xa466,
    productId: 0x0a53,
    opened: false,
    configuration: {
      configurationValue: 1,
      interfaces: [
        {
          interfaceNumber: 0,
          claimed: true,
          alternate,
          alternates: [alternate],
        },
      ],
    },
    async open() {
      this.opened = true;
    },
    async close() {
      this.opened = false;
    },
    async selectConfiguration(n) {
      assert.equal(n, 1);
    },
    async claimInterface(n) {
      assert.equal(n, 0);
    },
    async releaseInterface(n) {
      assert.equal(n, 0);
    },
    async transferOut(ep, raw) {
      assert.equal(ep, 1);
      const bytes = new Uint8Array(raw);
      const view = new DataView(
        bytes.buffer,
        bytes.byteOffset,
        bytes.byteLength,
      );
      if (pending === "upload") {
        assert.deepEqual(Buffer.from(bytes), algorithm);
        pending = null;
        loaded = true;
        uploads++;
      } else if (pending === "write") {
        assert.equal(bytes.length, +d.writeBufferSize);
        assert.equal(addr, writes);
        if (writes === 0) assert.equal(blank, size);
        memory.set(bytes.subarray(0, length), addr);
        writes += length;
        pending = null;
        needStatus = true;
      } else {
        last = bytes[0];
        if (needStatus) assert.equal(last, 0x39);
        if (last === 0) {
          assert.equal(active, false);
          assert.equal(bytes.length, 5);
        } else if (last === 0x26) {
          assert.equal(active, false);
          assert.equal(bytes.length, 8);
          assert.equal(view.getUint32(4, true), algorithm.length);
          pending = "upload";
        } else if (last === 3) {
          assert.equal(active, false);
          assert.equal(loaded, true);
          assert.equal(bytes.length, 64);
          active = true;
          needStatus = true;
        } else {
          assert.equal(active, true);
          if (last === 4) {
            active = false;
          } else if (last === 5) {
            idCount++;
          } else if (last === 0xe) {
            assert.equal(d.canErase, true);
            assert.equal(bytes.length, 15);
            memory.fill(255);
            erase++;
          } else if (last === 0xd || last === 0xc) {
            assert.equal(bytes.length, 8);
            length = view.getUint16(2, true);
            addr = view.getUint32(4, true);
            assert.ok(length > 0 && addr + length <= size);
            if (last === 0xd) assert.ok(length <= 64);
            else pending = "write";
          } else assert.equal(last, 0x39);
        }
      }
      return { status: "ok", bytesWritten: bytes.byteLength };
    },
    async transferIn(ep, n) {
      assert.equal(ep, 1);
      let bytes = new Uint8Array(n);
      if (last === 0) {
        bytes[4] = 73;
        bytes[5] = 1;
        bytes[6] = 6;
      } else if (last === 0x39) {
        assert.equal(n, 32);
        needStatus = false;
      } else if (last === 5) {
        bytes[0] = 1;
        bytes[2] = +d.chipId >> 8;
        bytes[3] = +d.chipId & 255;
      } else if (last === 0xd) {
        assert.equal(n, length + 16);
        bytes = memory.slice(addr, addr + length);
        if (uploads === 1 && writes === 0) {
          assert.equal(addr, blank);
          blank += length;
        } else if (uploads === 1) {
          assert.equal(addr, verify);
          verify += length;
        } else {
          assert.equal(addr, read);
          read += length;
        }
        needStatus = true;
      } else assert.equal(last, 0xe);
      return { status: "ok", data: new DataView(bytes.buffer) };
    },
  };
  const api = await createProgrammer({
    wasmUrl,
    usb: { getDevices: async () => [usb], requestDevice: async () => usb },
    algorithmProvider: async (requirement) => {
      assert.equal(requirement.name, d.t56Algorithm.name);
      return Uint8Array.from(algorithm);
    },
  });
  const conn = await api.connectProgrammer(usb);
  const options = {
    programmer: conn,
    device: d.canonicalName,
    programmerKind: "auto",
  };
  await api.writeROM({
    ...options,
    data: image,
    erase: d.canErase,
    verify: true,
  });
  assert.deepEqual(memory, image);
  assert.equal(active, false);
  assert.equal(writes, size);
  assert.equal(verify, size);
  assert.equal(erase, Number(d.canErase));
  loaded = false;
  const backup = await api.readROM(options);
  assert.deepEqual(backup, image);
  assert.equal(read, size);
  assert.equal(uploads, 2);
  assert.equal(active, false);
  assert.equal(needStatus, false);
  assert.equal(idCount, d.chipId && +d.chipId ? 2 : 0);
  await conn.close();
  console.log(d.canonicalName, size, "ok");
  total += size;
}
console.log(
  "profiles",
  descriptors.length,
  "bytes blanked, written, verified and read",
  total,
);
