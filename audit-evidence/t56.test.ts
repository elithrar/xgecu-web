import { readFileSync } from "node:fs";
import { it, expect } from "vitest";
import { createProgrammer } from "../dist/index.js";
import type { UsbTransfer } from "../js/src/wasm";

const catalog = JSON.parse(
  readFileSync("data/catalog.json", "utf8"),
).devices.filter((d: any) => d.t56Algorithm);
const scenarios = [
  "normal",
  "badID",
  "blank",
  "overcurrent",
  "shortRead",
  "badVerify",
] as const;

it("T56 catalog write simulation over EP1 with the pinned algorithms", async () => {
  const wasmUrl =
    "data:application/wasm;base64," +
    readFileSync("dist/xgecu_web.wasm").toString("base64");
  let count = 0;
  for (const d of catalog) {
    for (const scenario of scenarios) {
      if (scenario === "badID" && !Number(d.chipId)) continue;
      const size = d.codeMemorySize;
      const algorithm = new Uint8Array(
        readFileSync("/tmp/" + d.t56Algorithm.name + ".bin"),
      );
      const input = Uint8Array.from(
        { length: size },
        (_, i) => (i ^ (i >>> 8) ^ 0x5a) & 255,
      );
      const memory = new Uint8Array(size).fill(d.canErase ? 0 : 255);
      if (!d.canErase && scenario === "blank") memory[size - 1] = 0;
      let cmd = -1,
        address = 0,
        length = 0,
        uploads = 0,
        writes = 0,
        verified = 0,
        blanked = 0,
        erases = 0,
        readNeedsStatus = false,
        writeNeedsStatus = false,
        begun = false;
      const check = (condition: boolean, desc: string) => {
        if (!condition)
          throw Error(d.canonicalName + " " + scenario + ": " + desc);
      };
      const transfer = async (t: UsbTransfer) => {
        check(t.endpoint === 1, "all transfers must use ep1");
        if (t.direction === "out") {
          const b = t.data;
          const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
          if (cmd === 0x26) {
            check(
              Buffer.from(b).equals(algorithm),
              "incorrect algorithm bytes",
            );
            uploads++;
            cmd = -1;
            return;
          }
          if (cmd === 0x0c) {
            check(b.length === d.writeBufferSize, "wrong page size");
            check(blanked === size, "programmed before blank check");
            memory.set(b.subarray(0, length), address);
            writes += length;
            writeNeedsStatus = true;
            cmd = -1;
            return;
          }
          cmd = b[0]!;
          if (readNeedsStatus || writeNeedsStatus) {
            check(cmd === 0x39, "expected block status");
            readNeedsStatus = false;
            writeNeedsStatus = false;
          }
          switch (cmd) {
            case 0:
              check(b.length === 5, "info length");
              break;
            case 0x26:
              check(v.getUint32(4, true) === algorithm.length, "upload size");
              break;
            case 3:
              check(b.length === 64 && uploads === 1 && !begun, "BEGIN order");
              begun = true;
              break;
            case 4:
              check(begun, "END without BEGIN");
              begun = false;
              break;
            case 5:
              check(begun, "READID outside session");
              break;
            case 0x39:
              check(begun, "STATUS outside session");
              break;
            case 0x0e:
              erases++;
              check(b.length === 15 && begun, "erase framing");
              memory.fill(255);
              if (scenario === "blank") memory[size - 1] = 0;
              break;
            case 0x0c:
            case 0x0d:
              address = v.getUint32(4, true);
              length = v.getUint16(2, true);
              check(
                begun && length > 0 && address + length <= size,
                "block range",
              );
              break;
            default:
              throw Error("unexpected command " + cmd);
          }
          return;
        }
        const r = new Uint8Array(t.length);
        if (cmd === 0) {
          r[4] = 1;
          r[6] = 6;
        }
        if (cmd === 5) {
          r[0] = scenario === "badID" ? 0xff : 1;
          r[2] = Number(d.chipId) >>> 8;
          r[3] = Number(d.chipId) & 255;
        }
        if (cmd === 0x39 && scenario === "overcurrent") r[12] = 1;
        if (cmd === 0x0d) {
          check(
            t.length === length + 16 && length <= 64,
            "T56 read request geometry",
          );
          const bytes = memory.slice(address, address + length);
          if (scenario === "shortRead") return bytes.slice(0, -1);
          if (writes) {
            verified += length;
            if (scenario === "badVerify" && address + length === size)
              bytes[length - 1] ^= 1;
          } else blanked += length;
          readNeedsStatus = true;
          return bytes; // legal short packet: payload present, slop omitted
        }
        return r;
      };
      const alt = {
        alternateSetting: 0,
        endpoints: [
          { endpointNumber: 1, direction: "in", type: "bulk" },
          { endpointNumber: 1, direction: "out", type: "bulk" },
        ],
      } as const;
      const mock = {
        vendorId: 0xa466,
        productId: 0x0a53,
        opened: false,
        configuration: {
          configurationValue: 1,
          interfaces: [
            { interfaceNumber: 0, alternate: alt, alternates: [alt] },
          ],
        },
        async open() {
          this.opened = true;
        },
        async close() {
          this.opened = false;
        },
        async selectConfiguration() {},
        async claimInterface() {},
        async releaseInterface() {},
        async transferIn(endpoint: number, length: number) {
          const result = (await transfer({
            direction: "in",
            endpoint,
            length,
          }))!;
          return {
            status: "ok" as const,
            data: new DataView(
              result.buffer,
              result.byteOffset,
              result.byteLength,
            ),
          };
        },
        async transferOut(endpoint: number, data: ArrayBuffer) {
          await transfer({
            direction: "out",
            endpoint,
            data: new Uint8Array(data),
          });
          return { status: "ok" as const, bytesWritten: data.byteLength };
        },
      };
      const api = await createProgrammer({
        wasmUrl,
        algorithmProvider: async (req) => {
          check(
            req.name === d.t56Algorithm.name && req.size === algorithm.length,
            "selected algorithm",
          );
          return algorithm;
        },
      });
      const programmer = await api.connectProgrammer(mock);
      const run = api.writeROM({
        programmer,
        device: d.canonicalName,
        erase: d.canErase,
        data: input,
      });
      if (scenario === "normal") {
        await run;
        expect(writes).toBe(size);
        expect(verified).toBe(size);
        expect(blanked).toBe(size);
        expect(erases).toBe(Number(d.canErase));
        expect(Buffer.compare(memory, input)).toBe(0);
      } else {
        const code = {
          badID: "ChipIdMismatch",
          blank: "TargetNotBlank",
          overcurrent: "Overcurrent",
          shortRead: "ShortRead",
          badVerify: "VerifyFailed",
        }[scenario];
        await expect(run).rejects.toMatchObject({ code });
        if (scenario !== "badVerify") expect(writes).toBe(0);
        if (scenario === "badID" || scenario === "overcurrent")
          expect(erases).toBe(0);
      }
      expect(begun).toBe(false);
      expect(uploads).toBe(1);
      await programmer.close();
      expect(mock.opened).toBe(false);
      count++;
    }
  }
  expect(count).toBe(58);
}, 60000);
