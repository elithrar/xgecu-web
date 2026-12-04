//#region js/src/errors.ts
var e = class extends Error {
	code;
	cause;
	constructor(e, t = "Unknown", n) {
		super(e), this.code = t, this.cause = n, this.name = "XgecuWebUSBError";
	}
}, t = class extends e {
	constructor() {
		super("WebUSB is not available in this browser context. Use a Chromium-based browser over HTTPS or localhost.", "WebUSBUnavailable"), this.name = "WebUSBUnavailableError";
	}
}, n = class extends e {
	constructor(e, t) {
		super(e, "WebUSBTransferFailed", t), this.name = "WebUSBTransferError";
	}
};
function r(t, n = "XGecu operation failed.") {
	return t instanceof e ? t : t instanceof Error ? new e(t.message || n, "Unknown", t) : new e(String(t || n), "Unknown", t);
}
function i(e) {
	switch (e) {
		case 10: return "UnsupportedProgrammer";
		case 11: return "ProgrammerMismatch";
		case 12: return "DeviceNotFound";
		case 13: return "ChipIdMismatch";
		case 14: return "Overcurrent";
		case 15: return "ProgrammerStatusError";
		case 16: return "VerifyFailed";
		case 17: return "AlgorithmUnavailable";
		case 18: return "PayloadBufferTooSmall";
		case 19: return "EmptyMemoryRegion";
		case 20: return "InputTooLarge";
		case 21: return "ProgrammerInBootloader";
		case 22: return "OperationAborted";
		case 23: return "WebUSBTransferFailed";
		case 24: return "ShortRead";
		case 25: return "TargetNotBlank";
		case 26: return "PinCheckUnavailable";
		case 27: return "ProtectionUnsupported";
		case 28: return "InvalidAlgorithm";
		case 29: return "VerifyRequired";
		case 30: return "InvalidInput";
		default: return "Unknown";
	}
}
//#endregion
//#region js/src/algorithm-xml.ts
var a = 8, o = 512;
function s(t) {
	if (typeof t != "string" || t.length === 0) throw new e("algorithm.xml must be a non-empty string.", "InvalidAlgorithm");
	let n = /* @__PURE__ */ new Map();
	return async ({ programmer: e, name: r, size: i, sha256: a }) => {
		let o = JSON.stringify([
			e,
			r,
			i,
			a
		]), s = n.get(o);
		s || (s = c(t, {
			programmer: e,
			name: r,
			size: i,
			sha256: a
		}), n.set(o, s));
		try {
			return (await s).slice();
		} catch (e) {
			throw n.delete(o), e;
		}
	};
}
async function c(t, n) {
	let r = await ee(d(u(l(t, n.programmer === "t56" ? "algorithms_T56" : "algorithms_T76"), n.name)), n.programmer === "t76" ? n.size * 2 + a : n.size);
	te(r);
	let i = n.programmer === "t56" ? ne(r) : re(r);
	if (i.byteLength !== n.size) throw new e(`${n.programmer.toUpperCase()} ${n.name} decoded to ${i.byteLength} bytes; the catalog requires ${n.size}.`, "InvalidAlgorithm");
	if (await ie(i) !== n.sha256.toLowerCase()) throw new e(`${n.programmer.toUpperCase()} ${n.name} does not match the catalog digest.`, "InvalidAlgorithm");
	return i;
}
function l(t, n) {
	let r = `<${n}>`, i = `</${n}>`, a = t.indexOf(r), o = a < 0 ? -1 : t.indexOf(i, a + r.length);
	if (a < 0 || o < 0) throw new e(`algorithm.xml does not contain ${n}.`, "InvalidAlgorithm");
	return t.slice(a + r.length, o);
}
function u(t, n) {
	let r = n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), i = t.match(RegExp(`<algorithm\\b(?=[^>]*\\bname="${r}")(?=[^>]*\\bbitstream="([^"]+)")[^>]*>`, "s"));
	if (!i?.[1]) throw new e(`algorithm.xml does not contain ${n}.`, "AlgorithmUnavailable");
	return i[1].replace(/\s+/g, "");
}
function d(t) {
	try {
		let e = atob(t), n = new Uint8Array(e.length);
		for (let t = 0; t < e.length; t += 1) n[t] = e.charCodeAt(t);
		return n;
	} catch (t) {
		throw new e("The algorithm payload is not valid base64.", "InvalidAlgorithm", t);
	}
}
async function ee(t, n) {
	if (typeof DecompressionStream > "u") throw new e("This browser cannot decompress algorithm.xml payloads.", "InvalidAlgorithm");
	try {
		let r = new Blob([se(t)]).stream().pipeThrough(new DecompressionStream("gzip")).getReader(), i = [], a = 0;
		for (;;) {
			let { done: t, value: o } = await r.read();
			if (t) break;
			if (a += o.byteLength, a > n) throw await r.cancel(), new e("The decompressed algorithm payload exceeds the catalog size.", "InvalidAlgorithm");
			i.push(o);
		}
		let o = new Uint8Array(a), s = 0;
		for (let e of i) o.set(e, s), s += e.byteLength;
		return o;
	} catch (t) {
		throw t instanceof e ? t : new e("The algorithm payload is not valid gzip data.", "InvalidAlgorithm", t);
	}
}
function te(t) {
	if (t.byteLength < a) throw new e("The algorithm payload header is truncated.", "InvalidAlgorithm");
	let n = oe(t, 4), r = 4294967295;
	for (let e = a; e < t.byteLength; e += 1) {
		r = (r ^ t[e]) >>> 0;
		for (let e = 0; e < 8; e += 1) r = (r >>> 1 ^ (r & 1 ? 3988292384 : 0)) >>> 0;
	}
	if (r !== n) throw new e("The algorithm payload CRC is invalid.", "InvalidAlgorithm");
}
function ne(e) {
	let t = o - e.byteLength % o, n = new Uint8Array(e.byteLength + t);
	return n.set(e), n;
}
function re(t) {
	if (t.byteLength < a) throw new e("The T76 algorithm payload header is truncated.", "InvalidAlgorithm");
	let n = new Uint8Array(oe(t, 0));
	if (n.byteLength === 0) throw new e("The T76 algorithm payload declares an empty bitstream.", "InvalidAlgorithm");
	let r = a, i = 0;
	for (; r < t.byteLength;) {
		r + 2 > t.byteLength && f();
		let e = ae(t, r);
		if (r += 2, e !== 0) {
			i + 2 > n.byteLength && f(), n[i] = e & 255, n[i + 1] = e >>> 8, i += 2;
			continue;
		}
		r + 2 > t.byteLength && f();
		let a = ae(t, r) * 2;
		r += 2, i + a > n.byteLength && f(), i += a;
	}
	return i !== n.byteLength && i + 1 !== n.byteLength && f(), n;
}
function f() {
	throw new e("The T76 algorithm payload has an invalid run-length encoding.", "InvalidAlgorithm");
}
async function ie(t) {
	if (!globalThis.crypto?.subtle) throw new e("Web Crypto is required to validate algorithm payloads.", "InvalidAlgorithm");
	let n = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", se(t)));
	return Array.from(n, (e) => e.toString(16).padStart(2, "0")).join("");
}
function ae(e, t) {
	return e[t] | e[t + 1] << 8;
}
function oe(e, t) {
	return (e[t] | e[t + 1] << 8 | e[t + 2] << 16 | e[t + 3] << 24) >>> 0;
}
function se(e) {
	let t = new Uint8Array(e.byteLength);
	return t.set(e), t.buffer;
}
//#endregion
//#region js/src/cancellation.ts
async function ce(e, t) {
	if (!t) return e;
	let n, r = new Promise((e) => {
		n = e;
	});
	t.aborted ? n() : t.addEventListener("abort", n, { once: !0 });
	try {
		return await Promise.race([e, r]);
	} finally {
		t.removeEventListener("abort", n);
	}
}
//#endregion
//#region js/src/wasm.ts
var p = new TextEncoder(), m = new TextDecoder(), h = 1, le = 5, ue = 80, de = 100, fe = 4294967295, pe = 1, me = class t {
	exports;
	operations = /* @__PURE__ */ new Map();
	constructor(e) {
		this.exports = e;
	}
	static async load(n) {
		let r = n ?? new URL(
			/* @vite-ignore */
			"./xgecu_web.wasm",
			import.meta.url
		), i = await fetch(r);
		if (!i.ok) throw new e(`Failed to load xgecu_web.wasm: HTTP ${i.status}.`);
		let a = await WebAssembly.instantiate(await i.arrayBuffer(), {});
		return new t(a.instance.exports);
	}
	deviceList(e = {}) {
		let t = p.encode(e.search ?? ""), n = e.limit ?? (t.byteLength === 0 ? fe : de);
		return this.withBytes(t, (r) => {
			let i = this.exports.mp_device_list(r, t.byteLength, _(e.programmer ?? "auto"), n);
			return this.throwIfError(i), JSON.parse(m.decode(this.resultBytes()));
		});
	}
	resolveDevice(e, t = "auto") {
		let n = p.encode(e);
		return this.withBytes(n, (e) => {
			let r = this.exports.mp_device_detail(e, n.byteLength, _(t));
			return this.throwIfError(r), JSON.parse(m.decode(this.resultBytes()));
		});
	}
	programmerFromSystemInfo(t) {
		if (!(t instanceof Uint8Array)) throw new e("Programmer system info must be a Uint8Array.", "InvalidInput");
		let n = this.stableInput(t);
		return this.withBytes(n, (t) => {
			switch (this.exports.mp_programmer_from_system_info(t, n.byteLength)) {
				case 1: return "t48";
				case 2: return "t56";
				case 3: return "t76";
				default: throw new e(this.lastError() || "Unsupported programmer system info.", "UnsupportedProgrammer");
			}
		});
	}
	async identifyProgrammer(t) {
		await t({
			direction: "out",
			endpoint: h,
			data: new Uint8Array(le)
		});
		let n = await t({
			direction: "in",
			endpoint: h,
			length: ue
		});
		if (!(n instanceof Uint8Array)) throw new e("The programmer returned no system info.", "UnsupportedProgrammer");
		return this.programmerFromSystemInfo(n);
	}
	startReadROM(e) {
		let t = _(e.programmer), n = ge(e.memory);
		g(e.skipIdCheck, "skipIdCheck"), g(e.continueOnIdMismatch, "continueOnIdMismatch");
		let r = p.encode(e.device), i = this.stableInput(e.t56Algorithm), a = this.stableInput(e.t76Algorithm);
		return this.withBytes(r, (o) => this.withBytes(i, (s) => this.withBytes(a, (c) => {
			let l = this.exports.mp_start_read_rom(t, o, r.byteLength, n, +!!e.skipIdCheck, +!!e.continueOnIdMismatch, s, i.byteLength, c, a.byteLength);
			if (l === 0) throw this.startError("Failed to start readROM operation.");
			return this.registerOperation(l);
		})));
	}
	startPinCheck(e) {
		let t = _(e.programmer), n = p.encode(e.device);
		return this.withBytes(n, (e) => {
			let r = this.exports.mp_start_pin_check(t, e, n.byteLength);
			if (r === 0) throw this.startError("Failed to start pin-contact check.", "PinCheckUnavailable");
			return this.registerOperation(r);
		});
	}
	startWriteROM(t) {
		let n = _(t.programmer), r = ge(t.memory);
		if (!(t.data instanceof Uint8Array)) throw new e("data must be a Uint8Array.", "InvalidInput");
		for (let [e, n] of [
			["erase", t.erase],
			["verify", t.verify],
			["skipIdCheck", t.skipIdCheck],
			["continueOnIdMismatch", t.continueOnIdMismatch],
			["unprotectBefore", t.unprotectBefore],
			["protectAfter", t.protectAfter]
		]) g(n, e);
		he(t.eraseNumFuses, "eraseNumFuses"), he(t.erasePld, "erasePld");
		let i = this.stableInput(t.data), a = p.encode(t.device), o = this.stableInput(t.t56Algorithm), s = this.stableInput(t.t76Algorithm);
		return this.withBytes(a, (e) => this.withBytes(i, (c) => this.withBytes(o, (l) => this.withBytes(s, (u) => {
			let d = this.exports.mp_start_write_rom(n, e, a.byteLength, r, c, i.byteLength, +!!t.erase, t.eraseNumFuses, t.erasePld, +!!t.verify, +!!t.skipIdCheck, +!!t.continueOnIdMismatch, +!!t.unprotectBefore, +!!t.protectAfter, l, o.byteLength, u, s.byteLength);
			if (d === 0) throw this.startError("Failed to start writeROM operation.");
			return this.registerOperation(d);
		}))));
	}
	disposeOperation(t) {
		let n = this.operations.get(t);
		if (n) {
			if (n.state === "running") throw new e("The Wasm operation is currently running.", "OperationInProgress");
			this.operations.delete(t), this.exports.mp_operation_destroy(n.rawHandle);
		}
	}
	async runOperation(t, n, r = {}) {
		let i = this.operations.get(t);
		if (i?.state === "running") throw new e("The Wasm operation is already running.", "OperationInProgress");
		if (!i) throw new e("The Wasm operation handle is invalid or already consumed.", "InvalidInput");
		i.state = "running";
		let a = i.rawHandle, o, s = async () => {
			if (!r.onProgress) return;
			let e = this.operationProgress(a);
			if (o?.phase === e.phase && o.offset === e.offset && o.total === e.total) return;
			o = e;
			let t = r.onProgress(e);
			t && await ce(t, r.signal);
		};
		try {
			for (;;) {
				if (r.signal?.aborted && _e(this.exports.mp_operation_phase(a)) !== "done") throw new e("Operation aborted.", "OperationAborted");
				let t = this.exports.mp_operation_next(a);
				if (t === 0) return this.throwIfError(this.exports.mp_operation_result(a)), await s(), this.operationResultBytes(a).slice();
				if (t === 1) {
					let e = this.exports.mp_transfer_endpoint(a), t = this.memoryBytes(this.exports.mp_transfer_ptr(a), this.exports.mp_transfer_len(a)).slice();
					try {
						await n({
							direction: "out",
							endpoint: e,
							data: t
						});
					} catch (e) {
						throw this.exports.mp_operation_complete(a, 1, 0, 0), e;
					}
					if (this.exports.mp_operation_complete(a, 0, 0, 0) !== 0) throw this.operationError(a);
					await s();
					continue;
				}
				if (t === 2) {
					let e = this.exports.mp_transfer_endpoint(a), t = this.exports.mp_transfer_len(a), r;
					try {
						r = await n({
							direction: "in",
							endpoint: e,
							length: t
						});
					} catch (e) {
						throw this.exports.mp_operation_complete(a, 1, 0, 0), e;
					}
					let i = this.stableInput(r instanceof Uint8Array ? r : void 0), o = 0;
					if (this.withBytes(i, (e) => {
						o = this.exports.mp_operation_complete(a, 0, e, i.byteLength);
					}), o !== 0) throw this.operationError(a);
					await s();
					continue;
				}
				throw this.operationError(a);
			}
		} catch (t) {
			if (this.exports.mp_operation_abort(a) !== 0 || !await this.drainCleanupBestEffort(a, n)) {
				try {
					r.onCleanupFailure?.();
				} catch {}
				throw new e("The programmer operation failed and its hardware cleanup could not be completed. Disconnect USB power, then reload this page before reconnecting.", "WebUSBLifecycleFailed", t);
			}
			throw t;
		} finally {
			this.operations.delete(t), this.exports.mp_operation_destroy(a);
		}
	}
	memoryBytes(e, t) {
		return new Uint8Array(this.exports.memory.buffer, e, t);
	}
	stableInput(e = /* @__PURE__ */ new Uint8Array()) {
		return e.buffer === this.exports.memory.buffer ? new Uint8Array(e) : e;
	}
	withBytes(t, n) {
		if (t.byteLength === 0) return n(0);
		let r = this.exports.mp_alloc(t.byteLength);
		if (r === 0) throw new e("Wasm allocation failed.");
		try {
			return this.memoryBytes(r, t.byteLength).set(t), n(r);
		} finally {
			this.exports.mp_free(r, t.byteLength);
		}
	}
	resultBytes() {
		return this.memoryBytes(this.exports.mp_result_ptr(), this.exports.mp_result_len());
	}
	operationResultBytes(e) {
		return this.memoryBytes(this.exports.mp_operation_result_ptr(e), this.exports.mp_operation_result_len(e));
	}
	startError(t, n = "Unknown") {
		let r = this.exports.mp_last_error_code?.();
		return new e(this.lastError() || t, r === void 0 ? n : i(r));
	}
	lastError() {
		let e = this.exports.mp_last_error_ptr(), t = this.exports.mp_last_error_len();
		return e === 0 || t === 0 ? "" : m.decode(this.memoryBytes(e, t));
	}
	throwIfError(t) {
		if (t !== 0) throw new e(this.lastError() || "Wasm call failed.");
	}
	operationError(t) {
		let n = this.exports.mp_operation_error_code(t), r = this.exports.mp_operation_error_ptr(t), a = this.exports.mp_operation_error_len(t);
		return new e(r === 0 || a === 0 ? this.lastError() || "Wasm operation failed." : m.decode(this.memoryBytes(r, a)), i(n));
	}
	operationProgress(e) {
		return {
			phase: _e(this.exports.mp_operation_phase(e)),
			offset: this.exports.mp_operation_offset(e),
			total: this.exports.mp_operation_total(e)
		};
	}
	registerOperation(t) {
		if ([...this.operations.values()].some((e) => e.rawHandle === t)) throw new e("Wasm returned an operation handle that is already active.");
		if (!Number.isSafeInteger(pe)) throw this.exports.mp_operation_destroy(t), new e("Wasm operation token space exhausted.", "InvalidInput");
		let n = pe++;
		return this.operations.set(n, {
			rawHandle: t,
			state: "ready"
		}), n;
	}
	async drainCleanupBestEffort(e, t) {
		try {
			return await this.drainCleanup(e, t);
		} catch {
			return !1;
		}
	}
	async drainCleanup(e, t) {
		for (let n = 0; n < 4; n += 1) {
			let n = this.exports.mp_operation_next(e);
			if (n === 0 || n === 3) return !0;
			if (n === 1) {
				await t({
					direction: "out",
					endpoint: this.exports.mp_transfer_endpoint(e),
					data: this.memoryBytes(this.exports.mp_transfer_ptr(e), this.exports.mp_transfer_len(e)).slice()
				}), this.exports.mp_operation_complete(e, 0, 0, 0);
				continue;
			}
			if (n === 2) {
				let n = await t({
					direction: "in",
					endpoint: this.exports.mp_transfer_endpoint(e),
					length: this.exports.mp_transfer_len(e)
				}), r = this.stableInput(n instanceof Uint8Array ? n : void 0);
				this.withBytes(r, (t) => {
					this.exports.mp_operation_complete(e, 0, t, r.byteLength);
				});
			}
		}
		return !1;
	}
};
function g(t, n) {
	if (typeof t != "boolean") throw new e(`${n} must be a boolean.`, "InvalidInput");
}
function he(t, n) {
	if (typeof t != "number" || !Number.isInteger(t) || t < 0 || t > 255) throw new e(`${n} must be an integer from 0 to 255.`, "InvalidInput");
}
function _(t) {
	switch (t) {
		case "auto": return 0;
		case "t48": return 1;
		case "t56": return 2;
		case "t76": return 3;
		default: throw new e("Invalid programmer kind.", "InvalidInput");
	}
}
function ge(t) {
	switch (t) {
		case "code": return 0;
		case "data": return 1;
		case "user": return 2;
		default: throw new e("Invalid memory kind.", "InvalidInput");
	}
}
function _e(e) {
	switch (e) {
		case 1: return "connecting";
		case 2: return "identifying";
		case 3: return "erasing";
		case 4: return "writing";
		case 5: return "reading";
		case 6: return "verifying";
		case 7: return "cleanup";
		case 8: return "done";
		case 9: return "failed";
		default: return "connecting";
	}
}
//#endregion
//#region node_modules/.pnpm/better-result@3.0.1/node_modules/better-result/dist/index.mjs
function v(e, t) {
	return e === 2 ? ((...e) => e.length >= 2 ? t(e[0], e[1]) : (n) => t(n, e[0])) : e === 3 ? ((...e) => e.length >= 3 ? t(e[0], e[1], e[2]) : (n) => t(n, e[0], e[1])) : e === 4 ? ((...e) => e.length >= 4 ? t(e[0], e[1], e[2], e[3]) : (n) => t(n, e[0], e[1], e[2])) : ((...n) => n.length >= e ? t(...n) : (e) => t(e, ...n));
}
var ve = (e) => e instanceof Error ? {
	name: e.name,
	message: e.message,
	stack: e.stack
} : e, ye = class e extends Error {
	_tag = "Panic";
	static is(t) {
		return t instanceof e;
	}
	constructor(e) {
		if (super(e.message, e.cause === void 0 ? void 0 : { cause: e.cause }), Object.assign(this, e), Object.setPrototypeOf(this, new.target.prototype), this.name = "Panic", e.cause instanceof Error && e.cause.stack) {
			let t = e.cause.stack.replace(/\n/g, "\n  ");
			this.stack = `${this.stack}\nCaused by: ${t}`;
		}
	}
	toJSON() {
		return {
			...this,
			_tag: this._tag,
			name: this.name,
			message: this.message,
			cause: ve(this.cause),
			stack: this.stack
		};
	}
	*[Symbol.iterator]() {
		return yield* C(this), y("Unreachable: Err yielded in Panic but generator continued", this);
	}
}, y = (e, t) => {
	throw new ye({
		message: e,
		cause: t
	});
}, b = (e, t) => {
	try {
		return e();
	} catch (e) {
		throw y(t, e);
	}
}, x = async (e, t) => {
	try {
		return await e();
	} catch (e) {
		throw y(t, e);
	}
}, be = class e {
	status = "ok";
	constructor(e) {
		this.value = e;
	}
	isOk() {
		return !0;
	}
	isErr() {
		return !1;
	}
	map(t) {
		return b(() => new e(t(this.value)), "map callback threw");
	}
	mapError(e) {
		return this;
	}
	tryRecover(e) {
		return this;
	}
	tryRecoverAsync(e) {
		return Promise.resolve(this);
	}
	andThen(e) {
		return b(() => e(this.value), "andThen callback threw");
	}
	andThenAsync(e) {
		return x(() => e(this.value), "andThenAsync callback threw");
	}
	match(e) {
		return b(() => e.ok(this.value), "match ok handler threw");
	}
	unwrap(e) {
		return this.value;
	}
	unwrapOr(e) {
		return this.value;
	}
	tap(e) {
		return b(() => (e(this.value), this), "tap callback threw");
	}
	tapAsync(e) {
		return x(async () => (await e(this.value), this), "tapAsync callback threw");
	}
	tapError(e) {
		return this;
	}
	tapErrorAsync(e) {
		return Promise.resolve(this);
	}
	tapBoth(e) {
		return b(() => (e.ok(this.value), this), "tapBoth ok callback threw");
	}
	tapBothAsync(e) {
		return x(async () => (await e.ok(this.value), this), "tapBothAsync ok callback threw");
	}
	*[Symbol.iterator]() {
		return this.value;
	}
}, xe = class e {
	status = "error";
	constructor(e) {
		this.error = e;
	}
	isOk() {
		return !1;
	}
	isErr() {
		return !0;
	}
	map(e) {
		return this;
	}
	mapError(t) {
		return b(() => new e(t(this.error)), "mapError callback threw");
	}
	tryRecover(e) {
		return b(() => e(this.error), "tryRecover callback threw");
	}
	tryRecoverAsync(e) {
		return x(() => e(this.error), "tryRecoverAsync callback threw");
	}
	andThen(e) {
		return this;
	}
	andThenAsync(e) {
		return Promise.resolve(this);
	}
	match(e) {
		return b(() => e.err(this.error), "match err handler threw");
	}
	unwrap(e) {
		return y(e ?? `Unwrap called on Err: ${String(this.error)}`, this.error);
	}
	unwrapOr(e) {
		return e;
	}
	tap(e) {
		return this;
	}
	tapError(e) {
		return b(() => (e(this.error), this), "tapError callback threw");
	}
	tapAsync(e) {
		return Promise.resolve(this);
	}
	tapErrorAsync(e) {
		return x(async () => (await e(this.error), this), "tapErrorAsync callback threw");
	}
	tapBoth(e) {
		return b(() => (e.err(this.error), this), "tapBoth err callback threw");
	}
	tapBothAsync(e) {
		return x(async () => (await e.err(this.error), this), "tapBothAsync err callback threw");
	}
	*[Symbol.iterator]() {
		return yield this, y("Unreachable: Err yielded in Result.gen but generator continued", this.error);
	}
};
function S(e) {
	return new be(e);
}
var Se = (e) => e.status === "ok", C = (e) => new xe(e), Ce = (e) => e.status === "error", we = (e) => e instanceof Error ? {
	name: e.name,
	message: e.message,
	stack: e.stack
} : e, Te = (e) => e instanceof Error && "_tag" in e && typeof e._tag == "string" && "toJSON" in e && typeof e.toJSON == "function", w = (e) => {
	class t extends Error {
		_tag = e;
		constructor(t) {
			let n = t && "message" in t && typeof t.message == "string" ? t.message : void 0, r = t && "cause" in t ? t.cause : void 0;
			if (super(n, r === void 0 ? void 0 : { cause: r }), t && Object.assign(this, t), Object.setPrototypeOf(this, new.target.prototype), this.name = e, r instanceof Error && r.stack) {
				let e = r.stack.replace(/\n/g, "\n  ");
				this.stack = `${this.stack}\nCaused by: ${e}`;
			}
		}
		toJSON() {
			return {
				...this,
				_tag: this._tag,
				name: this.name,
				message: this.message,
				cause: we(this.cause),
				stack: this.stack
			};
		}
		match(e) {
			return Ee(this, e);
		}
		*[Symbol.iterator]() {
			return yield* C(this), y("Unreachable: Err yielded in TaggedError but generator continued", this);
		}
		static is(e) {
			return e instanceof this;
		}
	}
	return t;
};
w.is = Te;
var Ee = v(2, (e, t) => {
	let n = t[e._tag];
	try {
		return n(e);
	} catch (e) {
		return y("matchError handler threw", e);
	}
}), De = class extends w("UnhandledException") {
	constructor(e) {
		let t = e.cause instanceof Error ? `Unhandled exception: ${e.cause.message}` : `Unhandled exception: ${String(e.cause)}`;
		super({
			message: t,
			cause: e.cause
		});
	}
}, T = class extends w("ResultDeserializationError") {
	constructor(e) {
		super({
			message: e.issues ? "Failed to deserialize Result payload" : "Failed to deserialize value as Result: expected { status: \"ok\", value } or { status: \"error\", error }",
			value: e.value,
			issues: e.issues
		});
	}
}, Oe = class extends w("ResultSerializationError") {
	constructor(e) {
		super({
			message: "Failed to serialize Result payload",
			value: e.value,
			issues: e.issues
		});
	}
}, E = (e, t) => {
	try {
		return e();
	} catch (e) {
		throw y(t, e);
	}
}, ke = (e, t) => {
	let n = (t) => {
		if (typeof e == "function") try {
			return S(e(t));
		} catch (e) {
			return C(new De({ cause: e }));
		}
		try {
			return S(e.try(t));
		} catch (t) {
			try {
				return C(e.catch(t));
			} catch (e) {
				throw y("Result.try catch handler threw", e);
			}
		}
	}, r = t?.retry?.times ?? 0, i = 1, a = n({ attempt: i });
	for (let e = 0; e < r && a.status === "error"; e++) i++, a = n({ attempt: i });
	return a;
}, Ae = async (e, t) => {
	let n = async (t) => {
		if (typeof e == "function") try {
			return S(await e(t));
		} catch (e) {
			return C(new De({ cause: e }));
		}
		try {
			return S(await e.try(t));
		} catch (t) {
			try {
				return C(await e.catch(t));
			} catch (e) {
				throw y("Result.tryPromise catch handler threw", e);
			}
		}
	}, r = t?.retry;
	if (!r) return n({
		attempt: 1,
		signal: t?.signal
	});
	let i = (e, t, n) => {
		switch (t) {
			case "constant": return e;
			case "linear": return e * (n + 1);
			case "exponential": return e * 2 ** n;
		}
	}, a = r.jitter ?? !1;
	if (typeof a == "number" && (!Number.isFinite(a) || a < 0 || a > 1)) throw y("Result.tryPromise retry jitter must be a finite number between 0 and 1");
	let o = a === !0 ? 1 : a === !1 ? 0 : a, s = (e) => o === 0 ? e : e * (1 - o + Math.random() * o), c = (e, t) => new Promise((n) => {
		if (t?.aborted) {
			n(!1);
			return;
		}
		let r = () => {
			clearTimeout(i), n(!1);
		}, i = setTimeout(() => {
			t?.removeEventListener("abort", r), n(!0);
		}, e);
		t?.addEventListener("abort", r, { once: !0 });
	}), l = {
		attempt: 1,
		signal: t.signal
	}, u = await n(l), d = r.shouldRetry ?? (() => !0);
	for (let e = 0; e < r.times && !(u.status !== "error" || l.signal?.aborted); e++) {
		let a = u.error;
		if (!E(() => d(a, l), "shouldRetry predicate threw")) break;
		let o;
		if (typeof r.delayMs == "function") {
			let e = r.delayMs;
			o = E(() => e(a, l), "Result.tryPromise delayMs callback threw");
		} else {
			if (r.backoff === void 0) throw y("Result.tryPromise static retry delay requires backoff");
			o = s(i(r.delayMs, r.backoff, e));
		}
		if (!await c(o, l.signal) || l.signal?.aborted) break;
		l = {
			attempt: l.attempt + 1,
			signal: t.signal
		}, u = await n(l);
	}
	return u;
}, je = v(2, (e, t) => e.map(t)), Me = v(2, (e, t) => e.mapError(t)), Ne = v(2, (e, t) => e.tryRecover(t)), Pe = v(2, (e, t) => e.andThen(t)), Fe = v(2, (e, t) => e.tryRecoverAsync(t)), Ie = v(2, (e, t) => e.andThenAsync(t)), Le = v(2, (e, t) => e.match(t)), Re = v(2, (e, t) => e.tap(t)), ze = v(2, (e, t) => e.tapAsync(t)), Be = v(2, (e, t) => e.tapError(t)), Ve = v(2, (e, t) => e.tapErrorAsync(t)), He = v(2, (e, t) => e.tapBoth(t)), Ue = v(2, (e, t) => e.tapBothAsync(t)), We = (e, t) => e.unwrap(t);
function D(e) {
	if (!(typeof e == "object" && e && "status" in e && (e.status === "ok" || e.status === "error"))) return y("Result.gen body must return Result.ok() or Result.err(), got: " + (e === null ? "null" : typeof e == "object" ? JSON.stringify(e) : String(e)));
}
var Ge = v(2, (e, t) => e.unwrapOr(t)), Ke = ((e, t) => {
	let n = e.call(t);
	if (Symbol.asyncIterator in n) return (async () => {
		let e = n, t;
		try {
			t = await e.next();
		} catch (e) {
			throw y("generator body threw", e);
		}
		if (D(t.value), !t.done) try {
			await e.return?.(void 0);
		} catch (e) {
			throw y("generator cleanup threw", e);
		}
		return t.value;
	})();
	let r = n, i;
	try {
		i = r.next();
	} catch (e) {
		throw y("generator body threw", e);
	}
	if (D(i.value), !i.done) try {
		r.return?.(void 0);
	} catch (e) {
		throw y("generator cleanup threw", e);
	}
	return i.value;
});
async function* qe(e) {
	return yield* await e;
}
function Je(e) {
	return typeof e == "object" && !!e && "status" in e && (e.status === "ok" || e.status === "error");
}
var O = (e) => typeof e == "object" && !!e && "then" in e && typeof e.then == "function", k = (e, t) => E(e, t), Ye = (e, t, n) => O(e) ? Promise.resolve(e).catch((e) => {
	throw y(t, e);
}).then(n) : n(e), Xe = (e, t) => "issues" in e && e.issues ? C(t(e.issues)) : S(e.value), Ze = (e, t) => Ye(k(() => e["~standard"].validate(t), "Result.codec serialize schema threw"), "Result.codec serialize schema threw", (e) => Xe(e, (e) => new Oe({
	value: t,
	issues: e
}))), Qe = (e, t) => Ye(k(() => e["~standard"].validate(t), "Result.codec deserialize schema threw"), "Result.codec deserialize schema threw", (e) => Xe(e, (e) => new T({
	value: t,
	issues: e
}))), $e = (e, t) => O(e) ? Promise.resolve(e).then((e) => e.unwrap(t)) : e.unwrap(t), et = (e) => {
	let t = (e) => e.status === "ok" ? S(e.value) : T.is(e.error) ? e.unwrap("Result.codec deserializeUnsafe failed") : C(e.error);
	return O(e) ? Promise.resolve(e).then(t) : t(e);
}, tt = (e) => {
	let t = (e) => e.status === "error" ? C(e.error) : S({
		status: "ok",
		value: e.value
	}), n = (e) => e.status === "error" ? C(e.error) : S({
		status: "error",
		error: e.value
	});
	function r(r) {
		if (r.status === "ok") {
			let n = Ze(e.serialize.ok, r.value);
			return O(n) ? Promise.resolve(n).then(t) : t(n);
		}
		let i = Ze(e.serialize.err, r.error);
		return O(i) ? Promise.resolve(i).then(n) : n(i);
	}
	let i = (e) => e.status === "error" ? C(e.error) : S(e.value), a = (e) => e.status === "error" ? C(e.error) : C(e.value);
	function o(t) {
		if (!Je(t)) return C(new T({ value: t }));
		if (t.status === "ok") {
			let n = Qe(e.deserialize.ok, t.value);
			return O(n) ? Promise.resolve(n).then(i) : i(n);
		}
		let n = Qe(e.deserialize.err, t.error);
		return O(n) ? Promise.resolve(n).then(a) : a(n);
	}
	function s(e) {
		return $e(r(e), "Result.codec serializeUnsafe failed");
	}
	function c(e) {
		return et(o(e));
	}
	return {
		serialize: r,
		serializeUnsafe: s,
		deserialize: o,
		deserializeUnsafe: c
	};
}, nt = async (e, t) => {
	try {
		return await Promise.all(e);
	} catch (e) {
		return y(t, e);
	}
}, rt = (e) => {
	let t = [];
	for (let n of e) {
		if (n.status === "error") return n;
		t.push(n.value);
	}
	return S(t);
}, it = async (e) => rt(await nt(e, "Result.allAsync input promise rejected")), at = (e) => {
	let t = [], n = [];
	for (let r of e) r.status === "ok" ? t.push(r.value) : n.push(r.error);
	return [t, n];
}, ot = {
	ok: S,
	isOk: Se,
	err: C,
	isError: Ce,
	try: ke,
	tryPromise: Ae,
	map: je,
	mapError: Me,
	tryRecover: Ne,
	andThen: Pe,
	tryRecoverAsync: Fe,
	andThenAsync: Ie,
	match: Le,
	tap: Re,
	tapAsync: ze,
	tapError: Be,
	tapErrorAsync: Ve,
	tapBoth: He,
	tapBothAsync: Ue,
	unwrap: We,
	unwrapOr: Ge,
	gen: Ke,
	await: qe,
	codec: tt,
	all: rt,
	allAsync: it,
	partition: at,
	partitionAsync: async (e) => at(await nt(e, "Result.partitionAsync input promise rejected")),
	flatten: (e) => e.status === "ok" ? e.value : e
}, A = 42086, j = 2643, M = 6790, N = 0, P = 1, F = /* @__PURE__ */ new WeakMap(), I = class {
	device;
	closed = !1;
	state;
	constructor(e) {
		this.device = e, this.state = V(e), this.state.references += 1;
	}
	get opened() {
		return !this.isClosed && this.device.opened;
	}
	get vendorId() {
		return this.device.vendorId;
	}
	get productId() {
		return this.device.productId;
	}
	get productName() {
		return U(this.device.productName);
	}
	get manufacturerName() {
		return U(this.device.manufacturerName);
	}
	get serialNumber() {
		return U(this.device.serialNumber);
	}
	get isClosed() {
		return this.closed || this.state !== F.get(this.device) || gt(this.device, this.state);
	}
	async close() {
		if (!this.isClosed) {
			if (this.state.operations !== 0) throw new e("A programmer operation is still in progress for this programmer.", "OperationInProgress");
			if (this.state.lifecycleActive) throw new e("A USB lifecycle operation is already in progress for this programmer.", "OperationInProgress");
			if (this.state.references > 1) {
				--this.state.references, this.closed = !0;
				return;
			}
			this.state.lifecycleActive = !0;
			try {
				try {
					this.device.opened && this.state.claimed && await this.device.releaseInterface?.(N);
				} catch (t) {
					if (this.device.opened && !this.state.openedByLibrary && !this.state.poisoned) throw new e("Failed to release USB interface 0.", "WebUSBLifecycleFailed", t);
				}
				if (this.state.claimed = !1, this.device.opened && (this.state.openedByLibrary || this.state.poisoned) && await this.device.close(), this.state.poisoned && this.device.opened) throw new e("Failed to close the USB session after hardware cleanup failed. Disconnect USB power, then reload this page before reconnecting.", "WebUSBLifecycleFailed");
				this.state.openedByLibrary = !1, this.state.references = 0, this.state.session = "new", this.state.detectedProgrammer = void 0, this.closed = !0;
			} finally {
				this.state.lifecycleActive = !1;
			}
		}
	}
}, st = class {
	wasm;
	usb;
	algorithmProvider;
	constructor(e, t, n) {
		this.wasm = e, this.usb = t, this.algorithmProvider = n;
	}
	deviceList(e = {}) {
		return Q(kt(() => this.wasm.deviceList(e)));
	}
	resolveDevice(e, t = "auto") {
		return Q(kt(() => this.wasm.resolveDevice(e, t)));
	}
	async getProgrammers() {
		return Q(await Z(async () => (await (this.usb ?? _t()).getDevices()).filter(H).map(vt)));
	}
	async requestProgrammer() {
		return Q(await Z(async () => {
			let t = await (this.usb ?? _t()).requestDevice({ filters: [{
				vendorId: A,
				productId: j
			}, {
				vendorId: A,
				productId: M
			}] });
			if (!H(t)) throw new e("Selected USB device is not a supported T48/T56/T76 programmer.", "UnsupportedProgrammer");
			return await z(t), ht(t);
		}));
	}
	async connectProgrammer(t) {
		return Q(await Z(async () => {
			if (!H(t)) throw new e("USB device is not a supported T48/T56/T76 programmer.", "UnsupportedProgrammer");
			return await z(t), ht(t);
		}));
	}
	async identifyProgrammer(t) {
		if (q(t), !t.opened) throw new e("The programmer connection is not open.", "WebUSBLifecycleFailed");
		let n = t.device;
		return G(n, async () => {
			await R(n);
			let t = await this.wasm.identifyProgrammer((e) => L(n, e));
			if (n.productId === M != (t === "t76")) throw new e("USB identity and programmer system information disagree.", "ProgrammerMismatch");
			return V(n).detectedProgrammer = t, t;
		});
	}
	async readROM(t) {
		q(t.programmer), Tt(t), X(t.signal);
		let n = {
			programmer: t.programmer,
			programmerKind: t.programmerKind ?? "auto",
			device: t.device,
			memory: t.memory ?? "code",
			skipIdCheck: t.skipIdCheck ?? !1,
			continueOnIdMismatch: t.continueOnIdMismatch ?? !1,
			signal: t.signal,
			onProgress: t.onProgress
		}, r = n.programmer.device;
		return G(r, async () => {
			let t = this.wasm.resolveDevice(n.device, n.programmerKind);
			if (!t) throw new e("Device not found or unsupported by requested programmer.", "DeviceNotFound");
			let i = W(t, n.memory);
			if (i === 0) throw new e("Selected memory region is empty.", "EmptyMemoryRegion");
			await R(r), X(n.signal);
			let a = await St(this.wasm, r, n.programmerKind, this.algorithmProvider);
			X(n.signal);
			let o = await xt(this.algorithmProvider, t, a, n.signal), s = this.wasm.startReadROM({
				programmer: pt(r, n.programmerKind, "read"),
				device: n.device,
				memory: n.memory,
				skipIdCheck: n.skipIdCheck,
				continueOnIdMismatch: n.continueOnIdMismatch,
				...o
			}), c = await this.wasm.runOperation(s, (e) => L(r, e), {
				signal: n.signal,
				onProgress: n.onProgress,
				onCleanupFailure: () => K(r)
			});
			if (c.byteLength !== i) {
				let t = c.byteLength < i ? "ShortRead" : "InvalidInput";
				throw new e(`readROM returned ${c.byteLength} of ${i} expected bytes for the selected memory region.`, t);
			}
			return c;
		});
	}
	async checkPinContacts(t) {
		q(t.programmer);
		let { device: n, signal: r } = t;
		wt(n), J(t.programmerKind, ["auto", "t48"], "programmerKind"), X(r);
		let i = t.programmerKind ?? "auto", a = t.programmer.device;
		return G(a, async () => {
			let t = this.wasm.resolveDevice(n, i);
			if (!t) throw new e("Device not found or unsupported by requested programmer.", "DeviceNotFound");
			if (!t.supportsPinCheck) throw new e("Pin-contact checking is unavailable for this device and programmer.", "PinCheckUnavailable");
			await R(a);
			let o = ft(a, i);
			if (o !== "auto" && o !== "t48") throw new e("Pin-contact checking requires a T48.", "PinCheckUnavailable");
			let s = this.wasm.startPinCheck({
				programmer: o,
				device: n
			});
			return yt(await this.wasm.runOperation(s, (e) => L(a, e), {
				signal: r,
				onCleanupFailure: () => K(a)
			}));
		});
	}
	async writeROM(t) {
		q(t.programmer), Et(t), X(t.signal);
		let n = {
			programmer: t.programmer,
			programmerKind: t.programmerKind ?? "auto",
			device: t.device,
			data: new Uint8Array(t.data),
			memory: t.memory ?? "code",
			erase: t.erase ?? !0,
			eraseNumFuses: t.eraseNumFuses ?? 0,
			erasePld: t.erasePld ?? 0,
			verify: t.verify ?? !0,
			skipIdCheck: t.skipIdCheck ?? !1,
			continueOnIdMismatch: t.continueOnIdMismatch ?? !1,
			unprotectBefore: t.unprotectBefore ?? !1,
			protectAfter: t.protectAfter ?? !1,
			signal: t.signal,
			onProgress: t.onProgress
		};
		if (n.data.byteLength === 0) throw new e("writeROM data must not be empty.", "InputTooLarge");
		let r = n.programmer.device;
		return G(r, async () => {
			let t = this.wasm.resolveDevice(n.device, n.programmerKind);
			if (!t) throw new e("Device not found or unsupported by requested programmer.", "DeviceNotFound");
			let i = W(t, n.memory);
			if (i === 0) throw new e("Selected memory region is empty.", "EmptyMemoryRegion");
			if (n.data.byteLength > i) throw new e("writeROM data is larger than the selected memory region.", "InputTooLarge");
			if (n.erase && n.memory !== "code") throw new e("Erase writes are restricted to full code-memory images because erase scope is device-specific.", "InvalidInput");
			if (n.erase && n.data.byteLength !== i) throw new e("writeROM data must match the selected memory region when erase is enabled.", "InputTooLarge");
			if (n.erase && !t.canErase) throw new e("The selected device cannot be electrically erased. Externally erase and blank-check it, then write with erase: false.", "InvalidInput");
			if (n.unprotectBefore && !t.supportsUnprotect) throw new e("The selected device does not support disabling protection before programming.", "ProtectionUnsupported");
			if (n.protectAfter && !t.supportsProtect) throw new e("The selected device does not support enabling protection after programming.", "ProtectionUnsupported");
			await R(r), X(n.signal);
			let a = await St(this.wasm, r, n.programmerKind, this.algorithmProvider);
			X(n.signal);
			let o = await xt(this.algorithmProvider, t, a, n.signal), s = this.wasm.startWriteROM({
				programmer: pt(r, n.programmerKind, "write"),
				device: n.device,
				memory: n.memory,
				data: n.data,
				erase: n.erase,
				eraseNumFuses: n.eraseNumFuses,
				erasePld: n.erasePld,
				verify: n.verify,
				skipIdCheck: n.skipIdCheck,
				continueOnIdMismatch: n.continueOnIdMismatch,
				unprotectBefore: n.unprotectBefore,
				protectAfter: n.protectAfter,
				...o
			});
			await this.wasm.runOperation(s, (e) => L(r, e), {
				signal: n.signal,
				onProgress: n.onProgress,
				onCleanupFailure: () => K(r)
			});
		});
	}
};
async function ct(e = {}) {
	return Q(await Z(async () => new st(await me.load(e.wasmUrl), e.usb, e.algorithmProvider)));
}
async function L(e, t) {
	if (t.direction === "out") {
		let r;
		try {
			r = await e.transferOut(t.endpoint, lt(t.data));
		} catch (e) {
			throw new n(`USB transferOut(${t.endpoint}) failed.`, e);
		}
		if (r.status !== "ok") throw new n(`USB transferOut(${t.endpoint}) failed with ${r.status}.`);
		if (r.bytesWritten !== t.data.byteLength) throw new n(`USB transferOut(${t.endpoint}) wrote ${r.bytesWritten} of ${t.data.byteLength} bytes.`);
		return;
	}
	let r;
	try {
		r = await e.transferIn(t.endpoint, t.length);
	} catch (e) {
		throw new n(`USB transferIn(${t.endpoint}) failed.`, e);
	}
	if (r.status !== "ok") throw new n(`USB transferIn(${t.endpoint}) failed with ${r.status}.`);
	if (!r.data) throw new n(`USB transferIn(${t.endpoint}) returned no data.`);
	return new Uint8Array(r.data.buffer, r.data.byteOffset, r.data.byteLength).slice();
}
function lt(e) {
	let t = new Uint8Array(e.byteLength);
	return t.set(e), t.buffer;
}
async function R(e) {
	await z(e, !0);
}
async function z(t, n = !1) {
	let r = V(t);
	if (r.lifecycleActive || !n && r.operations !== 0) throw new e("A USB lifecycle operation is already in progress for this programmer.", "OperationInProgress");
	if (r.poisoned) throw new e("Hardware cleanup failed. Disconnect USB power, then reload this page before reconnecting.", "WebUSBLifecycleFailed");
	if (gt(t, r)) {
		if (n) throw new e("The programmer connection was lost. Reconnect before starting another operation.", "WebUSBLifecycleFailed");
		F.delete(t), r = V(t);
	}
	r.lifecycleActive = !0;
	let i = !1;
	try {
		r.references === 0 && r.openedByLibrary && r.session === "new" && (t.opened && await $("close USB device after failed connection", () => t.close()), r.openedByLibrary = !1, r.claimed = !1, r.detectedProgrammer = void 0), t.opened || (r.claimed = !1, r.detectedProgrammer = void 0, await $("open USB device", () => t.open()), r.openedByLibrary = !0, i = !0), t.configuration?.configurationValue !== P && (await $("select USB configuration 1", () => t.selectConfiguration(P)), r.claimed = !1);
		let e = t.configuration?.interfaces?.find((e) => e.interfaceNumber === N);
		!r.claimed && !e?.claimed && (await $("claim USB interface 0", () => t.claimInterface(N)), r.claimed = !0), await ut(t), r.session = "established";
	} catch (e) {
		if (r.claimed) try {
			await t.releaseInterface?.(N), r.claimed = !1;
		} catch {}
		throw i && t.opened && await t.close().catch(() => void 0), i && (r.openedByLibrary = t.opened, r.session = "new"), e;
	} finally {
		r.lifecycleActive = !1;
	}
}
async function ut(t) {
	let n = t.configuration?.interfaces;
	if (!n) return;
	let r = n.find((e) => e.interfaceNumber === N);
	if (!r) throw new e("USB configuration 1 does not expose interface 0.", "WebUSBLifecycleFailed");
	let i = (e) => mt(e, t.productId);
	if (i(r.alternate)) return;
	let a = r.alternates.find(i) ?? (t.productId === j ? r.alternates.find(dt) ?? r.alternates.find(B) : void 0);
	if (!a) throw new e("USB interface 0 does not expose the required bulk endpoints for this programmer.", "WebUSBLifecycleFailed");
	if (a.alternateSetting !== r.alternate.alternateSetting) {
		if (!t.selectAlternateInterface) {
			if (t.productId === j && B(r.alternate)) return;
			throw new e("USB interface 0 requires an unsupported alternate setting.", "WebUSBLifecycleFailed");
		}
		await $("select USB interface 0 alternate", () => t.selectAlternateInterface(N, a.alternateSetting));
	}
}
function B(e) {
	return ["in", "out"].every((t) => e.endpoints.some((e) => e.endpointNumber === 1 && e.direction === t && e.type === "bulk"));
}
function dt(e) {
	return B(e) && e.endpoints.some((e) => e.endpointNumber === 2 && e.direction === "in" && e.type === "bulk");
}
function ft(t, n) {
	let r = t.productId === M, i = r ? "t76" : V(t).detectedProgrammer;
	if (n === "auto") return i ?? "auto";
	if (n === "t76" !== r || i !== void 0 && i !== n) throw new e("The programmer identity and requested model disagree.", "ProgrammerMismatch");
	return n;
}
function pt(t, n, r) {
	let i = t.configuration;
	if (!t.opened || i?.configurationValue !== P) throw new e("The programmer USB configuration changed before the operation.", "WebUSBLifecycleFailed");
	let a = t.productId === M, o = ft(t, n);
	if (!i.interfaces) return o;
	let s = i.interfaces.find((e) => e.interfaceNumber === N)?.alternate;
	if (s && mt(s, t.productId)) return a ? "t76" : o;
	if (!a && r === "read" && s && dt(s)) return o;
	if (!a && o !== "t48" && s && B(s)) return "t56";
	throw new e(`The active USB alternate lacks the bulk endpoints required for a ROM ${r}.`, "WebUSBLifecycleFailed");
}
function mt(e, t) {
	return (t === M ? [
		[1, "in"],
		[1, "out"],
		[2, "in"],
		[5, "out"]
	] : [
		[1, "in"],
		[1, "out"],
		[2, "in"],
		[2, "out"]
	]).every(([t, n]) => e.endpoints.some((e) => e.endpointNumber === t && e.direction === n && e.type === "bulk"));
}
function ht(e) {
	return new I(e);
}
function gt(e, t) {
	return t.session === "established" && !e.opened && !t.lifecycleActive && !t.poisoned && (t.session = "lost"), t.session === "lost";
}
function V(e) {
	let t = F.get(e);
	return t || (t = {
		claimed: !1,
		lifecycleActive: !1,
		openedByLibrary: !1,
		operations: 0,
		poisoned: !1,
		references: 0,
		session: "new"
	}, F.set(e, t)), t;
}
function _t() {
	if (typeof navigator > "u" || !navigator.usb) throw new t();
	return navigator.usb;
}
function H(e) {
	return e.vendorId === A && (e.productId === j || e.productId === M);
}
function vt(e) {
	return {
		productName: U(e.productName),
		manufacturerName: U(e.manufacturerName),
		serialNumber: U(e.serialNumber),
		vendorId: e.vendorId,
		productId: e.productId,
		opened: e.opened
	};
}
function U(e) {
	if (e != null) return e.split("\0", 1)[0].trim() || void 0;
}
function yt(t) {
	let n;
	try {
		n = JSON.parse(new TextDecoder().decode(t));
	} catch (t) {
		throw new e("The pin-contact check returned an invalid result.", "Unknown", t);
	}
	if (typeof n != "object" || !n) throw new e("The pin-contact check returned an invalid result.");
	let r = n;
	if (typeof r.passed != "boolean" || !bt(r.checkedPins) || !bt(r.badPins)) throw new e("The pin-contact check returned an invalid result.");
	return {
		passed: r.passed,
		checkedPins: r.checkedPins,
		badPins: r.badPins
	};
}
function bt(e) {
	return Array.isArray(e) && e.every((e) => Number.isInteger(e) && e >= 1 && e <= 40);
}
function W(e, t) {
	switch (t) {
		case "code": return e.codeMemorySize;
		case "data": return e.dataMemorySize;
		case "user": return e.userMemorySize;
	}
}
async function xt(t, n, r, i) {
	if (!r) return {};
	if (!t) throw new e(`A local algorithm provider is required for ${r.toUpperCase()} operations.`, "AlgorithmUnavailable");
	let a = {}, o = n.algorithms.find((e) => e.programmer === r);
	if (!o) throw new e(`The catalog does not define a ${r.toUpperCase()} algorithm for this device.`, "AlgorithmUnavailable");
	let s = await ce(t(o), i);
	if (X(i), !(s instanceof Uint8Array)) throw new e("The algorithm provider must return a Uint8Array.", "InvalidAlgorithm");
	return r === "t56" ? a.t56Algorithm = s.slice() : a.t76Algorithm = s.slice(), a;
}
async function St(t, n, r, i) {
	if (r === "t56" || r === "t76") return r;
	if (r === "t48") return;
	if (n.productId === M) return "t76";
	if (!i) return;
	let a = V(n), o = a.detectedProgrammer ?? await t.identifyProgrammer((e) => L(n, e));
	if (o !== "t48" && o !== "t56") throw new e("The shared T48/T56 USB identity returned an unexpected programmer model.", "ProgrammerMismatch");
	return a.detectedProgrammer = o, o === "t56" ? "t56" : void 0;
}
async function G(t, n) {
	let i = V(t);
	if (i.operations !== 0) throw new e("A programmer operation is already in progress for this programmer.", "OperationInProgress");
	i.operations += 1;
	try {
		return await n();
	} catch (e) {
		throw i.poisoned && await Ct(t, i), r(e);
	} finally {
		--i.operations;
	}
}
function K(e) {
	let t = V(e);
	t.poisoned = !0, t.detectedProgrammer = void 0;
}
async function Ct(e, t) {
	e.opened && t.claimed && await e.releaseInterface?.(N).catch(() => void 0), e.opened && await e.close().catch(() => void 0), t.claimed = !1, e.opened || (t.openedByLibrary = !1), t.session = "new", t.detectedProgrammer = void 0;
}
function q(t) {
	if (!(t instanceof I)) throw new e("Use WebUSBProgrammerConnection or a connection returned by the programmer API.", "WebUSBLifecycleFailed");
	if (!H(t.device)) throw new e("USB device is not a supported T48/T56/T76 programmer.", "UnsupportedProgrammer");
	if (t.isClosed) throw new e("The programmer connection is closed.", "WebUSBLifecycleFailed");
}
function wt(e) {
	(typeof e != "string" || e.trim() === "") && Y("device must be a non-empty string");
}
function Tt(e) {
	J(e.programmerKind, [
		"auto",
		"t48",
		"t56",
		"t76"
	], "programmerKind"), J(e.memory, [
		"code",
		"data",
		"user"
	], "memory"), Dt(e, ["skipIdCheck", "continueOnIdMismatch"]);
}
function Et(e) {
	e.data instanceof Uint8Array || Y("data must be a Uint8Array"), J(e.programmerKind, [
		"auto",
		"t48",
		"t56",
		"t76"
	], "programmerKind"), J(e.memory, [
		"code",
		"data",
		"user"
	], "memory"), Dt(e, [
		"erase",
		"verify",
		"skipIdCheck",
		"continueOnIdMismatch",
		"unprotectBefore",
		"protectAfter"
	]), Ot(e.eraseNumFuses, "eraseNumFuses"), Ot(e.erasePld, "erasePld");
}
function J(e, t, n) {
	e !== void 0 && (typeof e != "string" || !t.includes(e)) && Y(`${n} is invalid`);
}
function Dt(e, t) {
	let n = e;
	for (let e of t) n[e] !== void 0 && typeof n[e] != "boolean" && Y(`${e} must be a boolean`);
}
function Ot(e, t) {
	e !== void 0 && (typeof e != "number" || !Number.isInteger(e) || e < 0 || e > 255) && Y(`${t} must be an integer from 0 to 255`);
}
function Y(t) {
	throw new e(t, "InvalidInput");
}
function X(t) {
	if (t?.aborted) throw new e("Operation aborted.", "OperationAborted");
}
async function Z(e) {
	return ot.tryPromise({
		try: e,
		catch: r
	});
}
function kt(e) {
	return ot.try({
		try: e,
		catch: r
	});
}
function Q(e) {
	if (e.isErr()) throw e.error;
	return e.value;
}
async function $(t, n) {
	try {
		await n();
	} catch (n) {
		throw new e(`Failed to ${t}.`, "WebUSBLifecycleFailed", n);
	}
}
//#endregion
export { st as BrowserXgecuWebUSB, me as WasmBridge, I as WebUSBProgrammerConnection, n as WebUSBTransferError, t as WebUSBUnavailableError, e as XgecuWebUSBError, s as createAlgorithmXmlProvider, ct as createProgrammer, L as performWebUSBTransfer };

//# sourceMappingURL=index.js.map