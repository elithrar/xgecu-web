# Independent programmer simulation

These fixtures are worker evidence. They run entirely in software, using the tracked package and native WebAssembly runtime. The T56 fixture reads algorithm bytes that the verifier obtains locally. This branch contains no vendor binaries.

To run on another checkout, copy the two TypeScript files to `js/test/` in that checkout. Update the relative imports to `../src/wasm` and `../../dist/index.js` when placing the files there. Run `pnpm exec vitest run js/test/t48.test.ts js/test/t56.test.ts` with the repository toolchain and a freshly built package matching the revision being tested.

The T48 matrix uses 256 ID-format values for every ID-bearing ROM. The T56 matrix simulates the 10 supported ROMs with bulk IN and OUT 1, implements READID, erase, status, reads and writes, and checks full blank and verify coverage. It exercises read replies of the exact payload length in response to the firmware-slop request. It injects a bad ID on ID-bearing profiles, nonblank final byte, overcurrent, short read and corrupt final verify byte.

For T56, use the installer referenced by MiniPro commit a8efaedc in `dump-alg-minipro.bash`. Verify the outer archive SHA-256 is `821db3ef1cc2b335d8a1e50ad37161032f804c8626cd3c1e7d03695d9aa75b1d`. Open its nested installer as an archive without executing it. For each algorithm ROM28P31, ROM28P32, ROM28P33, ROM28P41, take the bytes of the corresponding .alg file starting at zero-based offset 544, then append 512 minus (byte length modulo 512) zeros. Save each result to /tmp/ROM28Pxx.bin. The algorithm provider and the Wasm operation enforce the catalog SHA-256 before the simulated programmer receives the payload.
