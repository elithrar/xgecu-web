// Run with Node 24: node contact-transcripts.mjs /path/to/xgecu-web-checkout
// Uses the checkout's shipped JS and Wasm. Transfers are simulated.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const packageRoot = resolve(process.argv[2] ?? ".");
const { WasmBridge } = await import(pathToFileURL(resolve(packageRoot, "dist/index.js")));
const wasm = await readFile(resolve(packageRoot, "dist/xgecu_web.wasm"));
const { instance } = await WebAssembly.instantiate(wasm);
const bridge = new WasmBridge(instance.exports);

const request = { systemInfo: 0x00, reset: 0x2d, pulldowns: 0x32, read: 0x35, output: 0x36 };
const requestLengths = new Map([
  [request.systemInfo, 5], [request.reset, 48], [request.pulldowns, 48],
  [request.output, 8], [request.read, 8],
]);
const expectedError = {
  short: "ShortRead", overcurrent: "Overcurrent",
  "bad-reset": "WebUSBLifecycleFailed", t56: "PinCheckUnavailable",
};

for (const device of ["AT28C64B", "M27C64A"]) {
  for (const scenario of ["healthy", "missing-40", "overcurrent", "short", "bad-reset", "t56"]) {
    const handle = bridge.startPinCheck({ device, programmer: "auto" });
    const commands = [];
    let failedCleanup = 0;

    const operation = bridge.runOperation(handle, async (transfer) => {
      assert.equal(transfer.endpoint, 1);
      if (transfer.direction === "out") {
        const opcode = transfer.data[0];
        commands.push(opcode);
        assert.equal(transfer.data.length, requestLengths.get(opcode));
        if (opcode === request.output) {
          assert.equal(transfer.data[1], 1);
          assert.equal(transfer.data[4], 13); // Drive ZIF pin 14.
        }
        if (opcode === request.reset && commands.length > 3 && scenario === "bad-reset") {
          throw new Error("reset not delivered");
        }
        return;
      }

      if (commands.at(-1) === request.systemInfo) {
        assert.equal(transfer.length, 80);
        const reply = new Uint8Array(63);
        reply[4] = 1;
        reply[6] = scenario === "t56" ? 6 : 7;
        return reply;
      }

      assert.equal(commands.at(-1), request.read);
      assert.equal(transfer.length, 48);
      const reply = new Uint8Array(scenario === "short" ? 12 : 13);
      reply.fill(0xff, 8);
      if (scenario === "missing-40") reply[12] &= 0x7f;
      if (scenario === "overcurrent") reply[1] = 1;
      return reply;
    }, { onCleanupFailure() { failedCleanup += 1; } });

    if (Object.hasOwn(expectedError, scenario)) {
      await assert.rejects(operation, { code: expectedError[scenario] });
    } else {
      const result = JSON.parse(new TextDecoder().decode(await operation));
      assert.equal(result.passed, scenario === "healthy");
      assert.deepEqual(result.badPins, scenario === "healthy" ? [] : [28]);
      assert.equal(result.checkedPins.includes(1), device === "M27C64A");
      assert.equal(result.checkedPins.includes(14), false);
      assert.equal(result.checkedPins.includes(28), true);
    }

    const expectedCommands = [request.systemInfo];
    if (scenario !== "t56") {
      expectedCommands.push(request.reset, request.pulldowns, request.output, request.read, request.reset);
    }
    if (scenario === "bad-reset") expectedCommands.push(request.reset);
    assert.deepEqual(commands, expectedCommands);
    assert.equal(failedCleanup, scenario === "bad-reset" ? 1 : 0);
    console.log(device, scenario, "pass");
  }
}
