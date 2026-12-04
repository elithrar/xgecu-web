// Offline T56 transfer simulation. Supply the algorithm/ directory from a local
// Xgpro V12.90 distribution. The script reads only the required ROM algorithms.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

const [repo, algorithmDirectory, mode = "success"] = process.argv.slice(2);
if (!repo || !algorithmDirectory || !["success", "abort", "overcurrent", "wrong-id", "verify", "short-read", "blank", "page-status"].includes(mode)) {
  throw Error("Usage: node t56-fixture.mjs CHECKOUT ALGORITHM_DIR [success|abort|overcurrent|wrong-id|verify|short-read|blank|page-status]");
}
const catalog = JSON.parse(await readFile(join(repo, "data/catalog.json"), "utf8"));
const binary = await readFile(join(repo, "dist/xgecu_web.wasm"));
for (const device of catalog.devices.filter((d) => d.programmers.includes("t56"))) {
  if (mode === "wrong-id" && !device.chipId) continue;
  await simulate(device);
}

async function simulate(device) {
  const { name, size, sha256 } = device.t56Algorithm;
  const file = await readFile(join(algorithmDirectory, name + ".alg"));
  const raw = file.subarray(544);
  const algorithm = Buffer.alloc(raw.length + 512 - (raw.length % 512));
  raw.copy(algorithm);
  assert.equal(algorithm.length, size);
  assert.equal(createHash("sha256").update(algorithm).digest("hex"), sha256);
  const { instance: { exports: wasm } } = await WebAssembly.instantiate(binary);
  function copy(bytes) {
    const ptr = wasm.mp_alloc(bytes.length);
    assert.ok(ptr);
    new Uint8Array(wasm.memory.buffer, ptr, bytes.length).set(bytes);
    return ptr;
  }
  const target = new TextEncoder().encode(device.canonicalName);
  const memory = new Uint8Array(device.codeMemorySize).fill(device.canErase ? 0 : 255);
  const image = Uint8Array.from(memory, (_, i) => (i + (i >> 7)) & 255);
  const pageSize = device.writeBufferSize;
  const handle = wasm.mp_start_write_rom(
    2, copy(target), target.length, 0, copy(image), image.length, Number(device.canErase),
    0, 0, 1, 0, 0, 0, 0, copy(algorithm), algorithm.length, 0, 0
  );
  assert.ok(handle);

  let opcode, address, length, payload;
  let uploaded = false, finished = false, statusDue = false;
  let begin = 0, end = 0, erases = 0, blank = 0, verify = 0, pages = 0, status = 0, ids = 0;
  for (let step = 0; step < 100000; step++) {
    const kind = wasm.mp_operation_next(handle);
    if (kind === 0) {
      assert.equal(wasm.mp_operation_result(handle), 0);
      assert.equal(mode, "success");
      finished = true;
      break;
    }
    assert.ok(kind === 1 || kind === 2);
    assert.equal(wasm.mp_transfer_endpoint(handle), 1);
    const count = wasm.mp_transfer_len(handle);
    let response;
    if (kind === 1) {
      const bytes = new Uint8Array(wasm.memory.buffer, wasm.mp_transfer_ptr(handle), count);
      if (payload === "algorithm") {
        assert.deepEqual(Buffer.from(bytes), algorithm);
        uploaded = true;
        payload = undefined;
      } else if (payload === "page") {
        assert.equal(count, pageSize);
        assert.equal(blank, memory.length);
        assert.equal(address, pages * pageSize);
        memory.set(bytes, address);
        pages++;
        statusDue = true;
        payload = undefined;
      } else {
        const view = new DataView(bytes.buffer, bytes.byteOffset, count);
        opcode = bytes[0];
        if (statusDue) {
          assert.equal(opcode, 0x39, "expected a status request after BEGIN, read, or page write");
          statusDue = false;
        }
        if (count >= 8) {
          length = view.getUint16(2, true);
          address = view.getUint32(4, true);
        }
        switch (opcode) {
          case 0x00: break;
          case 0x03: assert.ok(uploaded); assert.equal(count, 64); begin++; statusDue = true; break;
          case 0x04: assert.equal(count, 8); end++; break;
          case 0x05: ids++; break;
          case 0x0c: assert.equal(length, pageSize); payload = "page"; break;
          case 0x0d: assert.equal(length, 64); break;
          case 0x0e: assert.equal(count, 15); memory.fill(255); erases++; break;
          case 0x26:
            assert.equal(count, 8);
            assert.equal(address, size);
            assert.equal(uploaded, false);
            payload = "algorithm";
            break;
          case 0x39: assert.equal(count, 8); status++; break;
          default: throw Error("Unexpected T56 opcode " + opcode);
        }
      }
    } else {
      response = new Uint8Array(count);
      if (opcode === 0) {
        response[4] = 1;
        response[6] = 6;
      } else if (opcode === 5) {
        response[0] = 1;
        response[1] = 2;
        response[2] = Number(device.chipId) >>> 8;
        response[3] = (Number(device.chipId) & 255) ^ Number(mode === "wrong-id");
      } else if (opcode === 0x0d) {
        assert.equal(count, length + 16);
        assert.equal(address, pages ? verify : blank);
        // Alternate normal and firmware-slop lengths while comparing only requested data.
        const slop = address % 128 === 0 ? 1 : 0;
        response = new Uint8Array(length + slop);
        response.set(memory.subarray(address, address + length));
        if (mode === "short-read") response = response.subarray(0, length - 1);
        if (mode === "blank" && !pages) response[0] = 0;
        statusDue = response.length >= length;
        if (pages) {
          verify += length;
          if (mode === "verify" && verify === memory.length) response[length - 1] ^= 1;
        } else blank += length;
      } else {
        assert.ok(opcode === 0x39 || opcode === 0x0e);
        if (mode === "overcurrent") response[12] = 1;
        if (mode === "page-status" && pages === 1) response[0] = 1;
      }
    }
    const ptr = response ? copy(response) : 0;
    const rc = wasm.mp_operation_complete(handle, 0, ptr, response?.length ?? 0);
    if (response) wasm.mp_free(ptr, response.length);
    if (rc !== 0) {
      const err = new TextDecoder().decode(new Uint8Array(wasm.memory.buffer,
        wasm.mp_operation_error_ptr(handle), wasm.mp_operation_error_len(handle)));
      const expected = { overcurrent: "Overcurrent", "wrong-id": "ChipIdMismatch", verify: "VerifyFailed", "short-read": "ShortRead", blank: "TargetNotBlank", "page-status": "ProgrammerStatusError" }[mode];
      assert.ok(expected && err.includes(expected), err);
      if (mode === "overcurrent" || mode === "wrong-id") assert.equal(erases + pages, 0);
      if (mode === "blank" || mode === "short-read") assert.equal(pages, 0);
      if (mode === "page-status") assert.equal(pages, 1);
      assert.equal(wasm.mp_operation_abort(handle), 0);
      assert.equal(wasm.mp_operation_next(handle), 1);
      assert.equal(new Uint8Array(wasm.memory.buffer)[wasm.mp_transfer_ptr(handle)], 4);
      assert.equal(wasm.mp_operation_complete(handle, 0, 0, 0), 0);
      assert.equal(wasm.mp_operation_next(handle), 3);
      finished = true;
      break;
    }
    if (mode === "abort" && payload === "page") {
      assert.equal(wasm.mp_operation_abort(handle), 1);
      assert.equal(wasm.mp_operation_next(handle), 3);
      assert.equal(pages, 0);
      finished = true;
      break;
    }
  }
  assert.ok(finished);
  if (mode === "success") {
    assert.deepEqual(memory, image);
    assert.equal(erases, Number(device.canErase));
    assert.equal(ids, Number(Boolean(device.chipId)));
    assert.equal(blank, memory.length);
    assert.equal(verify, memory.length);
    assert.equal(pages, memory.length / pageSize);
    assert.equal(status, begin + memory.length / 64 * 2 + pages);
    assert.equal(begin, end);
    assert.equal(opcode, 4);
  }
  wasm.mp_operation_destroy(handle);
  console.log(device.canonicalName, mode, { begin, end, erases, blank, verify, pages, status, ids });
}
