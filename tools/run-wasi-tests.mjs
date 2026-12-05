// SPDX-License-Identifier: Apache-2.0

import { readFile } from "node:fs/promises";
import { WASI } from "node:wasi";

const [testPath] = process.argv.slice(2);
const wasi = new WASI({ version: "preview1", args: [testPath], returnOnExit: true });
const { instance } = await WebAssembly.instantiate(await readFile(testPath), wasi.getImportObject());
process.exitCode = wasi.start(instance);
