# T56 ROM protocol fixtures

The Node fixture exercises the public WebUSB API and built Wasm that a package consumer receives. Its transport simulates the shared bulk endpoint, FPGA upload, system information, chip ID, ROM contents and status. It uses local algorithm inputs and checks the command sequence, returned errors and readback. Running it requires no programmer.

## Local inputs

Supply these decoded and padded T56 algorithm files from a locally obtained algorithm release. The SDK verifies their catalog digests before BEGIN.

| File | Bytes |
| --- | ---: |
| ROM28P31.bin | 62,976 |
| ROM28P32.bin | 66,560 |
| ROM28P33.bin | 65,024 |
| ROM28P41.bin | 60,416 |

For the fixtures reported here, the files came from the Xgpro V13.04 archive identified in the [pinned MiniPro extraction script](https://gitlab.com/DavidGriffith/minipro/-/blob/a8efaedc236c1d9718bd28299dfbb99536b010ff/dump-alg-minipro.bash). The verified outer RAR SHA-256 was `821db3ef1cc2b335d8a1e50ad37161032f804c8626cd3c1e7d03695d9aa75b1d`. Extract its setup executable as an archive, open the four `algorithm/ROM28P*.alg` members, discard the first 544 bytes of each and append `512 - (length % 512)` zero bytes. Only ROM28P33 and ROM28P41 are needed for the six default cases.

## Run

Use Node 22 or newer. Supply absolute paths to each checked-out revision's tracked package entry and optional catalog. The modes assert the distinct behavior expected on each revision.

```sh
node audit-evidence/t56-operations.mjs /path/to/base/dist/index.js /path/to/algorithm/files base /path/to/base/data/catalog.json
node audit-evidence/t56-operations.mjs /path/to/pr/dist/index.js /path/to/algorithm/files fixed /path/to/pr/data/catalog.json
```

At base `567e29e`, a canceled upload allowed a new identify packet into the pending bitstream. Cancellation after a page-write header sent END into its pending raw data. An unrecognized ID type with matching ID bytes passed. A nonblank result masked simultaneous overcurrent.

At PR head `ce87a49`, interrupted raw transfers closed the session without further EP1 traffic. The malformed ID stopped programming, and overcurrent took priority over the blank-check result. All ten catalogued T56 ROM profiles passed full simulated writes and readback on both revisions. This evidence covers host protocol behavior. Physical T56 response timing, socket voltages and power-down remain unverified.
