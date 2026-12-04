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
		default: return "Unknown";
	}
}
//#endregion
//#region js/src/algorithm-xml.ts
var a = 8, o = 512;
function s(t) {
	if (typeof t != "string" || t.length === 0) throw new e("algorithm.xml must be a non-empty string.", "InvalidAlgorithm");
	let n = /* @__PURE__ */ new Map();
	return async (e) => {
		let r = `${e.programmer}:${e.name}:${e.sha256}`, i = n.get(r);
		i || (i = c(t, e), n.set(r, i));
		try {
			return (await i).slice();
		} catch (e) {
			throw n.delete(r), e;
		}
	};
}
async function c(t, n) {
	let r = await te(ee(u(l(t, n.programmer === "t56" ? "algorithms_T56" : "algorithms_T76"), n.name)), n.programmer === "t76" ? n.size * 2 + a : n.size);
	ne(r);
	let i = n.programmer === "t56" ? re(r) : ie(r);
	if (i.byteLength !== n.size) throw new e(`${n.programmer.toUpperCase()} ${n.name} decoded to ${i.byteLength} bytes; the catalog requires ${n.size}.`, "InvalidAlgorithm");
	if (await ae(i) !== n.sha256.toLowerCase()) throw new e(`${n.programmer.toUpperCase()} ${n.name} does not match the catalog digest.`, "InvalidAlgorithm");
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
function ee(t) {
	try {
		let e = atob(t), n = new Uint8Array(e.length);
		for (let t = 0; t < e.length; t += 1) n[t] = e.charCodeAt(t);
		return n;
	} catch (t) {
		throw new e("The algorithm payload is not valid base64.", "InvalidAlgorithm", t);
	}
}
async function te(t, n) {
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
function ne(t) {
	if (t.byteLength < a) throw new e("The algorithm payload header is truncated.", "InvalidAlgorithm");
	let n = oe(t, 4), r = 4294967295;
	for (let e = a; e < t.byteLength; e += 1) {
		r = (r ^ t[e]) >>> 0;
		for (let e = 0; e < 8; e += 1) r = (r >>> 1 ^ (r & 1 ? 3988292384 : 0)) >>> 0;
	}
	if (r !== n) throw new e("The algorithm payload CRC is invalid.", "InvalidAlgorithm");
}
function re(e) {
	let t = o - e.byteLength % o, n = new Uint8Array(e.byteLength + t);
	return n.set(e), n;
}
function ie(t) {
	if (t.byteLength < a) throw new e("The T76 algorithm payload header is truncated.", "InvalidAlgorithm");
	let n = new Uint8Array(oe(t, 0));
	if (n.byteLength === 0) throw new e("The T76 algorithm payload declares an empty bitstream.", "InvalidAlgorithm");
	let r = a, i = 0;
	for (; r < t.byteLength;) {
		r + 2 > t.byteLength && d();
		let e = f(t, r);
		if (r += 2, e !== 0) {
			i + 2 > n.byteLength && d(), n[i] = e & 255, n[i + 1] = e >>> 8, i += 2;
			continue;
		}
		r + 2 > t.byteLength && d();
		let a = f(t, r) * 2;
		r += 2, i + a > n.byteLength && d(), i += a;
	}
	return i !== n.byteLength && i + 1 !== n.byteLength && d(), n;
}
function d() {
	throw new e("The T76 algorithm payload has an invalid run-length encoding.", "InvalidAlgorithm");
}
async function ae(t) {
	if (!globalThis.crypto?.subtle) throw new e("Web Crypto is required to validate algorithm payloads.", "InvalidAlgorithm");
	let n = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", se(t)));
	return Array.from(n, (e) => e.toString(16).padStart(2, "0")).join("");
}
function f(e, t) {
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
async function p(e, t) {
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
var m = new TextEncoder(), h = new TextDecoder(), g = 1, ce = 5, le = 80, ue = 100, de = 4294967295, fe = 1, pe = class t {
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
		let t = m.encode(e.search ?? ""), n = e.limit ?? (t.byteLength === 0 ? de : ue);
		return this.withBytes(t, (r) => {
			let i = this.exports.mp_device_list(r, t.byteLength, v(e.programmer ?? "auto"), n);
			return this.throwIfError(i), JSON.parse(h.decode(this.resultBytes()));
		});
	}
	resolveDevice(e, t = "auto") {
		let n = m.encode(e);
		return this.withBytes(n, (e) => {
			let r = this.exports.mp_device_detail(e, n.byteLength, v(t));
			return this.throwIfError(r), JSON.parse(h.decode(this.resultBytes()));
		});
	}
	programmerFromSystemInfo(t) {
		if (!(t instanceof Uint8Array)) throw new e("Programmer system info must be a Uint8Array.", "InvalidInput");
		return this.withBytes(t, (n) => {
			switch (this.exports.mp_programmer_from_system_info(n, t.byteLength)) {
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
			endpoint: g,
			data: new Uint8Array(ce)
		});
		let n = await t({
			direction: "in",
			endpoint: g,
			length: le
		});
		if (!(n instanceof Uint8Array)) throw new e("The programmer returned no system info.", "UnsupportedProgrammer");
		return this.programmerFromSystemInfo(n);
	}
	startReadROM(t) {
		let n = v(t.programmer), r = he(t.memory);
		_(t.skipIdCheck, "skipIdCheck"), _(t.continueOnIdMismatch, "continueOnIdMismatch");
		let i = m.encode(t.device);
		return this.withBytes(i, (a) => this.withBytes(t.t56Algorithm ?? /* @__PURE__ */ new Uint8Array(), (o) => this.withBytes(t.t76Algorithm ?? /* @__PURE__ */ new Uint8Array(), (s) => {
			let c = this.exports.mp_start_read_rom(n, a, i.byteLength, r, +!!t.skipIdCheck, +!!t.continueOnIdMismatch, o, t.t56Algorithm?.byteLength ?? 0, s, t.t76Algorithm?.byteLength ?? 0);
			if (c === 0) throw new e(this.lastError() || "Failed to start readROM operation.");
			return this.registerOperation(c);
		})));
	}
	startPinCheck(t) {
		let n = v(t.programmer), r = m.encode(t.device);
		return this.withBytes(r, (t) => {
			let i = this.exports.mp_start_pin_check(n, t, r.byteLength);
			if (i === 0) throw new e(this.lastError() || "Failed to start pin-contact check.", "PinCheckUnavailable");
			return this.registerOperation(i);
		});
	}
	startWriteROM(t) {
		let n = v(t.programmer), r = he(t.memory);
		if (!(t.data instanceof Uint8Array)) throw new e("data must be a Uint8Array.", "InvalidInput");
		for (let [e, n] of [
			["erase", t.erase],
			["verify", t.verify],
			["skipIdCheck", t.skipIdCheck],
			["continueOnIdMismatch", t.continueOnIdMismatch],
			["unprotectBefore", t.unprotectBefore],
			["protectAfter", t.protectAfter]
		]) _(n, e);
		me(t.eraseNumFuses, "eraseNumFuses"), me(t.erasePld, "erasePld");
		let i = m.encode(t.device);
		return this.withBytes(i, (a) => this.withBytes(t.data, (o) => this.withBytes(t.t56Algorithm ?? /* @__PURE__ */ new Uint8Array(), (s) => this.withBytes(t.t76Algorithm ?? /* @__PURE__ */ new Uint8Array(), (c) => {
			let l = this.exports.mp_start_write_rom(n, a, i.byteLength, r, o, t.data.byteLength, +!!t.erase, t.eraseNumFuses, t.erasePld, +!!t.verify, +!!t.skipIdCheck, +!!t.continueOnIdMismatch, +!!t.unprotectBefore, +!!t.protectAfter, s, t.t56Algorithm?.byteLength ?? 0, c, t.t76Algorithm?.byteLength ?? 0);
			if (l === 0) throw new e(this.lastError() || "Failed to start writeROM operation.");
			return this.registerOperation(l);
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
			t && await p(t, r.signal);
		};
		try {
			for (;;) {
				if (r.signal?.aborted && ge(this.exports.mp_operation_phase(a)) !== "done") throw new e("Operation aborted.", "OperationAborted");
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
					let i = r instanceof Uint8Array ? r : /* @__PURE__ */ new Uint8Array(), o = 0;
					if (this.withBytes(i, (e) => {
						o = this.exports.mp_operation_complete(a, 0, e, i.byteLength);
					}), o !== 0) throw this.operationError(a);
					await s();
					continue;
				}
				throw this.operationError(a);
			}
		} catch (t) {
			if (this.exports.mp_operation_abort(a), !await this.drainCleanupBestEffort(a, n)) {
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
	withBytes(t, n) {
		if (t.byteLength === 0) return n(0);
		let r = this.exports.mp_alloc(t.byteLength);
		if (r === 0) throw new e("Wasm allocation failed.");
		this.memoryBytes(r, t.byteLength).set(t);
		try {
			return n(r);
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
	lastError() {
		let e = this.exports.mp_last_error_ptr(), t = this.exports.mp_last_error_len();
		return e === 0 || t === 0 ? "" : h.decode(this.memoryBytes(e, t));
	}
	throwIfError(t) {
		if (t !== 0) throw new e(this.lastError() || "Wasm call failed.");
	}
	operationError(t) {
		let n = this.exports.mp_operation_error_code(t), r = this.exports.mp_operation_error_ptr(t), a = this.exports.mp_operation_error_len(t);
		return new e(r === 0 || a === 0 ? this.lastError() || "Wasm operation failed." : h.decode(this.memoryBytes(r, a)), i(n));
	}
	operationProgress(e) {
		return {
			phase: ge(this.exports.mp_operation_phase(e)),
			offset: this.exports.mp_operation_offset(e),
			total: this.exports.mp_operation_total(e)
		};
	}
	registerOperation(t) {
		if ([...this.operations.values()].some((e) => e.rawHandle === t)) throw new e("Wasm returned an operation handle that is already active.");
		if (!Number.isSafeInteger(fe)) throw this.exports.mp_operation_destroy(t), new e("Wasm operation token space exhausted.", "InvalidInput");
		let n = fe++;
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
				}), r = n instanceof Uint8Array ? n : /* @__PURE__ */ new Uint8Array();
				this.withBytes(r, (t) => {
					this.exports.mp_operation_complete(e, 0, t, r.byteLength);
				});
			}
		}
		return !1;
	}
};
function _(t, n) {
	if (typeof t != "boolean") throw new e(`${n} must be a boolean.`, "InvalidInput");
}
function me(t, n) {
	if (typeof t != "number" || !Number.isInteger(t) || t < 0 || t > 255) throw new e(`${n} must be an integer from 0 to 255.`, "InvalidInput");
}
function v(t) {
	switch (t) {
		case "auto": return 0;
		case "t48": return 1;
		case "t56": return 2;
		case "t76": return 3;
		default: throw new e("Invalid programmer kind.", "InvalidInput");
	}
}
function he(t) {
	switch (t) {
		case "code": return 0;
		case "data": return 1;
		case "user": return 2;
		default: throw new e("Invalid memory kind.", "InvalidInput");
	}
}
function ge(e) {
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
function y(e, t) {
	return e === 2 ? ((...e) => e.length >= 2 ? t(e[0], e[1]) : (n) => t(n, e[0])) : e === 3 ? ((...e) => e.length >= 3 ? t(e[0], e[1], e[2]) : (n) => t(n, e[0], e[1])) : e === 4 ? ((...e) => e.length >= 4 ? t(e[0], e[1], e[2], e[3]) : (n) => t(n, e[0], e[1], e[2])) : ((...n) => n.length >= e ? t(...n) : (e) => t(e, ...n));
}
var _e = (e) => e instanceof Error ? {
	name: e.name,
	message: e.message,
	stack: e.stack
} : e, ve = class e extends Error {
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
			cause: _e(this.cause),
			stack: this.stack
		};
	}
	*[Symbol.iterator]() {
		return yield* w(this), b("Unreachable: Err yielded in Panic but generator continued", this);
	}
}, b = (e, t) => {
	throw new ve({
		message: e,
		cause: t
	});
}, x = (e, t) => {
	try {
		return e();
	} catch (e) {
		throw b(t, e);
	}
}, S = async (e, t) => {
	try {
		return await e();
	} catch (e) {
		throw b(t, e);
	}
}, ye = class e {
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
		return x(() => new e(t(this.value)), "map callback threw");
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
		return x(() => e(this.value), "andThen callback threw");
	}
	andThenAsync(e) {
		return S(() => e(this.value), "andThenAsync callback threw");
	}
	match(e) {
		return x(() => e.ok(this.value), "match ok handler threw");
	}
	unwrap(e) {
		return this.value;
	}
	unwrapOr(e) {
		return this.value;
	}
	tap(e) {
		return x(() => (e(this.value), this), "tap callback threw");
	}
	tapAsync(e) {
		return S(async () => (await e(this.value), this), "tapAsync callback threw");
	}
	tapError(e) {
		return this;
	}
	tapErrorAsync(e) {
		return Promise.resolve(this);
	}
	tapBoth(e) {
		return x(() => (e.ok(this.value), this), "tapBoth ok callback threw");
	}
	tapBothAsync(e) {
		return S(async () => (await e.ok(this.value), this), "tapBothAsync ok callback threw");
	}
	*[Symbol.iterator]() {
		return this.value;
	}
}, be = class e {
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
		return x(() => new e(t(this.error)), "mapError callback threw");
	}
	tryRecover(e) {
		return x(() => e(this.error), "tryRecover callback threw");
	}
	tryRecoverAsync(e) {
		return S(() => e(this.error), "tryRecoverAsync callback threw");
	}
	andThen(e) {
		return this;
	}
	andThenAsync(e) {
		return Promise.resolve(this);
	}
	match(e) {
		return x(() => e.err(this.error), "match err handler threw");
	}
	unwrap(e) {
		return b(e ?? `Unwrap called on Err: ${String(this.error)}`, this.error);
	}
	unwrapOr(e) {
		return e;
	}
	tap(e) {
		return this;
	}
	tapError(e) {
		return x(() => (e(this.error), this), "tapError callback threw");
	}
	tapAsync(e) {
		return Promise.resolve(this);
	}
	tapErrorAsync(e) {
		return S(async () => (await e(this.error), this), "tapErrorAsync callback threw");
	}
	tapBoth(e) {
		return x(() => (e.err(this.error), this), "tapBoth err callback threw");
	}
	tapBothAsync(e) {
		return S(async () => (await e.err(this.error), this), "tapBothAsync err callback threw");
	}
	*[Symbol.iterator]() {
		return yield this, b("Unreachable: Err yielded in Result.gen but generator continued", this.error);
	}
};
function C(e) {
	return new ye(e);
}
var xe = (e) => e.status === "ok", w = (e) => new be(e), Se = (e) => e.status === "error", Ce = (e) => e instanceof Error ? {
	name: e.name,
	message: e.message,
	stack: e.stack
} : e, we = (e) => e instanceof Error && "_tag" in e && typeof e._tag == "string" && "toJSON" in e && typeof e.toJSON == "function", T = (e) => {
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
				cause: Ce(this.cause),
				stack: this.stack
			};
		}
		match(e) {
			return Te(this, e);
		}
		*[Symbol.iterator]() {
			return yield* w(this), b("Unreachable: Err yielded in TaggedError but generator continued", this);
		}
		static is(e) {
			return e instanceof this;
		}
	}
	return t;
};
T.is = we;
var Te = y(2, (e, t) => {
	let n = t[e._tag];
	try {
		return n(e);
	} catch (e) {
		return b("matchError handler threw", e);
	}
}), E = class extends T("UnhandledException") {
	constructor(e) {
		let t = e.cause instanceof Error ? `Unhandled exception: ${e.cause.message}` : `Unhandled exception: ${String(e.cause)}`;
		super({
			message: t,
			cause: e.cause
		});
	}
}, D = class extends T("ResultDeserializationError") {
	constructor(e) {
		super({
			message: e.issues ? "Failed to deserialize Result payload" : "Failed to deserialize value as Result: expected { status: \"ok\", value } or { status: \"error\", error }",
			value: e.value,
			issues: e.issues
		});
	}
}, Ee = class extends T("ResultSerializationError") {
	constructor(e) {
		super({
			message: "Failed to serialize Result payload",
			value: e.value,
			issues: e.issues
		});
	}
}, O = (e, t) => {
	try {
		return e();
	} catch (e) {
		throw b(t, e);
	}
}, De = (e, t) => {
	let n = (t) => {
		if (typeof e == "function") try {
			return C(e(t));
		} catch (e) {
			return w(new E({ cause: e }));
		}
		try {
			return C(e.try(t));
		} catch (t) {
			try {
				return w(e.catch(t));
			} catch (e) {
				throw b("Result.try catch handler threw", e);
			}
		}
	}, r = t?.retry?.times ?? 0, i = 1, a = n({ attempt: i });
	for (let e = 0; e < r && a.status === "error"; e++) i++, a = n({ attempt: i });
	return a;
}, Oe = async (e, t) => {
	let n = async (t) => {
		if (typeof e == "function") try {
			return C(await e(t));
		} catch (e) {
			return w(new E({ cause: e }));
		}
		try {
			return C(await e.try(t));
		} catch (t) {
			try {
				return w(await e.catch(t));
			} catch (e) {
				throw b("Result.tryPromise catch handler threw", e);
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
	if (typeof a == "number" && (!Number.isFinite(a) || a < 0 || a > 1)) throw b("Result.tryPromise retry jitter must be a finite number between 0 and 1");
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
	}, u = await n(l), ee = r.shouldRetry ?? (() => !0);
	for (let e = 0; e < r.times && !(u.status !== "error" || l.signal?.aborted); e++) {
		let a = u.error;
		if (!O(() => ee(a, l), "shouldRetry predicate threw")) break;
		let o;
		if (typeof r.delayMs == "function") {
			let e = r.delayMs;
			o = O(() => e(a, l), "Result.tryPromise delayMs callback threw");
		} else {
			if (r.backoff === void 0) throw b("Result.tryPromise static retry delay requires backoff");
			o = s(i(r.delayMs, r.backoff, e));
		}
		if (!await c(o, l.signal) || l.signal?.aborted) break;
		l = {
			attempt: l.attempt + 1,
			signal: t.signal
		}, u = await n(l);
	}
	return u;
}, ke = y(2, (e, t) => e.map(t)), Ae = y(2, (e, t) => e.mapError(t)), je = y(2, (e, t) => e.tryRecover(t)), Me = y(2, (e, t) => e.andThen(t)), Ne = y(2, (e, t) => e.tryRecoverAsync(t)), Pe = y(2, (e, t) => e.andThenAsync(t)), Fe = y(2, (e, t) => e.match(t)), Ie = y(2, (e, t) => e.tap(t)), Le = y(2, (e, t) => e.tapAsync(t)), Re = y(2, (e, t) => e.tapError(t)), ze = y(2, (e, t) => e.tapErrorAsync(t)), Be = y(2, (e, t) => e.tapBoth(t)), Ve = y(2, (e, t) => e.tapBothAsync(t)), He = (e, t) => e.unwrap(t);
function k(e) {
	if (!(typeof e == "object" && e && "status" in e && (e.status === "ok" || e.status === "error"))) return b("Result.gen body must return Result.ok() or Result.err(), got: " + (e === null ? "null" : typeof e == "object" ? JSON.stringify(e) : String(e)));
}
var Ue = y(2, (e, t) => e.unwrapOr(t)), We = ((e, t) => {
	let n = e.call(t);
	if (Symbol.asyncIterator in n) return (async () => {
		let e = n, t;
		try {
			t = await e.next();
		} catch (e) {
			throw b("generator body threw", e);
		}
		if (k(t.value), !t.done) try {
			await e.return?.(void 0);
		} catch (e) {
			throw b("generator cleanup threw", e);
		}
		return t.value;
	})();
	let r = n, i;
	try {
		i = r.next();
	} catch (e) {
		throw b("generator body threw", e);
	}
	if (k(i.value), !i.done) try {
		r.return?.(void 0);
	} catch (e) {
		throw b("generator cleanup threw", e);
	}
	return i.value;
});
async function* Ge(e) {
	return yield* await e;
}
function Ke(e) {
	return typeof e == "object" && !!e && "status" in e && (e.status === "ok" || e.status === "error");
}
var A = (e) => typeof e == "object" && !!e && "then" in e && typeof e.then == "function", j = (e, t) => O(e, t), M = (e, t, n) => A(e) ? Promise.resolve(e).catch((e) => {
	throw b(t, e);
}).then(n) : n(e), qe = (e, t) => "issues" in e && e.issues ? w(t(e.issues)) : C(e.value), Je = (e, t) => M(j(() => e["~standard"].validate(t), "Result.codec serialize schema threw"), "Result.codec serialize schema threw", (e) => qe(e, (e) => new Ee({
	value: t,
	issues: e
}))), Ye = (e, t) => M(j(() => e["~standard"].validate(t), "Result.codec deserialize schema threw"), "Result.codec deserialize schema threw", (e) => qe(e, (e) => new D({
	value: t,
	issues: e
}))), Xe = (e, t) => A(e) ? Promise.resolve(e).then((e) => e.unwrap(t)) : e.unwrap(t), Ze = (e) => {
	let t = (e) => e.status === "ok" ? C(e.value) : D.is(e.error) ? e.unwrap("Result.codec deserializeUnsafe failed") : w(e.error);
	return A(e) ? Promise.resolve(e).then(t) : t(e);
}, Qe = (e) => {
	let t = (e) => e.status === "error" ? w(e.error) : C({
		status: "ok",
		value: e.value
	}), n = (e) => e.status === "error" ? w(e.error) : C({
		status: "error",
		error: e.value
	});
	function r(r) {
		if (r.status === "ok") {
			let n = Je(e.serialize.ok, r.value);
			return A(n) ? Promise.resolve(n).then(t) : t(n);
		}
		let i = Je(e.serialize.err, r.error);
		return A(i) ? Promise.resolve(i).then(n) : n(i);
	}
	let i = (e) => e.status === "error" ? w(e.error) : C(e.value), a = (e) => e.status === "error" ? w(e.error) : w(e.value);
	function o(t) {
		if (!Ke(t)) return w(new D({ value: t }));
		if (t.status === "ok") {
			let n = Ye(e.deserialize.ok, t.value);
			return A(n) ? Promise.resolve(n).then(i) : i(n);
		}
		let n = Ye(e.deserialize.err, t.error);
		return A(n) ? Promise.resolve(n).then(a) : a(n);
	}
	function s(e) {
		return Xe(r(e), "Result.codec serializeUnsafe failed");
	}
	function c(e) {
		return Ze(o(e));
	}
	return {
		serialize: r,
		serializeUnsafe: s,
		deserialize: o,
		deserializeUnsafe: c
	};
}, $e = async (e, t) => {
	try {
		return await Promise.all(e);
	} catch (e) {
		return b(t, e);
	}
}, et = (e) => {
	let t = [];
	for (let n of e) {
		if (n.status === "error") return n;
		t.push(n.value);
	}
	return C(t);
}, tt = async (e) => et(await $e(e, "Result.allAsync input promise rejected")), nt = (e) => {
	let t = [], n = [];
	for (let r of e) r.status === "ok" ? t.push(r.value) : n.push(r.error);
	return [t, n];
}, rt = {
	ok: C,
	isOk: xe,
	err: w,
	isError: Se,
	try: De,
	tryPromise: Oe,
	map: ke,
	mapError: Ae,
	tryRecover: je,
	andThen: Me,
	tryRecoverAsync: Ne,
	andThenAsync: Pe,
	match: Fe,
	tap: Ie,
	tapAsync: Le,
	tapError: Re,
	tapErrorAsync: ze,
	tapBoth: Be,
	tapBothAsync: Ve,
	unwrap: He,
	unwrapOr: Ue,
	gen: We,
	await: Ge,
	codec: Qe,
	all: et,
	allAsync: tt,
	partition: nt,
	partitionAsync: async (e) => nt(await $e(e, "Result.partitionAsync input promise rejected")),
	flatten: (e) => e.status === "ok" ? e.value : e
}, N = 42086, P = 2643, F = 6790, I = 0, L = 1, it = /* @__PURE__ */ new WeakMap(), R = class {
	device;
	closed = !1;
	state;
	constructor(e) {
		this.device = e, this.state = H(e), this.state.references += 1;
	}
	get opened() {
		return this.device.opened;
	}
	get vendorId() {
		return this.device.vendorId;
	}
	get productId() {
		return this.device.productId;
	}
	get productName() {
		return W(this.device.productName);
	}
	get manufacturerName() {
		return W(this.device.manufacturerName);
	}
	get serialNumber() {
		return W(this.device.serialNumber);
	}
	get isClosed() {
		return this.closed;
	}
	async close() {
		if (!this.closed) {
			if (this.state.operations !== 0) throw new e("A programmer operation is still in progress for this programmer.", "OperationInProgress");
			if (this.state.lifecycleActive) throw new e("A USB lifecycle operation is already in progress for this programmer.", "OperationInProgress");
			if (this.state.references > 1) {
				--this.state.references, this.closed = !0;
				return;
			}
			this.state.lifecycleActive = !0;
			try {
				try {
					this.device.opened && this.state.claimed && await this.device.releaseInterface?.(I);
				} catch {}
				if (this.state.claimed = !1, this.device.opened && (this.state.openedByLibrary || this.state.poisoned) && await this.device.close(), this.state.poisoned && this.device.opened) throw new e("Failed to close the USB session after hardware cleanup failed. Disconnect USB power, then reload this page before reconnecting.", "WebUSBLifecycleFailed");
				this.state.openedByLibrary = !1, this.state.references = 0, this.state.sessionEstablished = !1, this.state.detectedProgrammer = void 0, this.closed = !0;
			} finally {
				this.state.lifecycleActive = !1;
			}
		}
	}
}, at = class {
	wasm;
	usb;
	algorithmProvider;
	constructor(e, t, n) {
		this.wasm = e, this.usb = t, this.algorithmProvider = n;
	}
	deviceList(e = {}) {
		return Q(Et(() => this.wasm.deviceList(e)));
	}
	resolveDevice(e, t = "auto") {
		return Q(Et(() => this.wasm.resolveDevice(e, t)));
	}
	async getProgrammers() {
		return Q(await Z(async () => (await (this.usb ?? pt()).getDevices()).filter(U).map(mt)));
	}
	async requestProgrammer() {
		return Q(await Z(async () => {
			let t = await (this.usb ?? pt()).requestDevice({ filters: [{
				vendorId: N,
				productId: P
			}, {
				vendorId: N,
				productId: F
			}] });
			if (!U(t)) throw new e("Selected USB device is not a supported T48/T56/T76 programmer.", "UnsupportedProgrammer");
			return await V(t), ft(t);
		}));
	}
	async connectProgrammer(t) {
		return Q(await Z(async () => {
			if (!U(t)) throw new e("USB device is not a supported T48/T56/T76 programmer.", "UnsupportedProgrammer");
			return await V(t), ft(t);
		}));
	}
	async identifyProgrammer(t) {
		if (q(t), !t.opened) throw new e("The programmer connection is not open.", "WebUSBLifecycleFailed");
		let n = t.device;
		return G(n, async () => {
			await B(n);
			let t = await this.wasm.identifyProgrammer((e) => z(n, e));
			if (n.productId === F != (t === "t76")) throw new e("USB identity and programmer system information disagree.", "ProgrammerMismatch");
			return H(n).detectedProgrammer = t, t;
		});
	}
	async readROM(t) {
		q(t.programmer), St(t), X(t.signal);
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
			let i = _t(t, n.memory);
			if (i === 0) throw new e("Selected memory region is empty.", "EmptyMemoryRegion");
			await B(r), X(n.signal);
			let a = await yt(this.wasm, r, n.programmerKind, this.algorithmProvider), o = await vt(this.algorithmProvider, t, a, n.signal), s = this.wasm.startReadROM({
				programmer: n.programmerKind,
				device: n.device,
				memory: n.memory,
				skipIdCheck: n.skipIdCheck,
				continueOnIdMismatch: n.continueOnIdMismatch,
				...o
			}), c = await this.wasm.runOperation(s, (e) => z(r, e), {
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
		xt(n), J(t.programmerKind, ["auto", "t48"], "programmerKind"), X(r);
		let i = t.programmerKind ?? "auto", a = t.programmer.device;
		return G(a, async () => {
			let t = this.wasm.resolveDevice(n, i);
			if (!t) throw new e("Device not found or unsupported by requested programmer.", "DeviceNotFound");
			if (!t.supportsPinCheck) throw new e("Pin-contact checking is unavailable for this device and programmer.", "PinCheckUnavailable");
			await B(a);
			let o = this.wasm.startPinCheck({
				programmer: i,
				device: n
			});
			return ht(await this.wasm.runOperation(o, (e) => z(a, e), {
				signal: r,
				onCleanupFailure: () => K(a)
			}));
		});
	}
	async writeROM(t) {
		q(t.programmer), Ct(t), X(t.signal);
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
			let i = _t(t, n.memory);
			if (i === 0) throw new e("Selected memory region is empty.", "EmptyMemoryRegion");
			if (n.data.byteLength > i) throw new e("writeROM data is larger than the selected memory region.", "InputTooLarge");
			if (n.erase && n.memory !== "code") throw new e("Erase writes are restricted to full code-memory images because erase scope is device-specific.", "InvalidInput");
			if (n.erase && n.data.byteLength !== i) throw new e("writeROM data must match the selected memory region when erase is enabled.", "InputTooLarge");
			if (n.erase && !t.canErase) throw new e("The selected device cannot be electrically erased. Externally erase and blank-check it, then write with erase: false.", "InvalidInput");
			if (n.unprotectBefore && !t.supportsUnprotect) throw new e("The selected device does not support disabling protection before programming.", "ProtectionUnsupported");
			if (n.protectAfter && !t.supportsProtect) throw new e("The selected device does not support enabling protection after programming.", "ProtectionUnsupported");
			await B(r), X(n.signal);
			let a = await yt(this.wasm, r, n.programmerKind, this.algorithmProvider), o = await vt(this.algorithmProvider, t, a, n.signal), s = this.wasm.startWriteROM({
				programmer: ut(r, n.programmerKind),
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
			await this.wasm.runOperation(s, (e) => z(r, e), {
				signal: n.signal,
				onProgress: n.onProgress,
				onCleanupFailure: () => K(r)
			});
		});
	}
};
async function ot(e = {}) {
	return Q(await Z(async () => new at(await pe.load(e.wasmUrl), e.usb, e.algorithmProvider)));
}
async function z(e, t) {
	if (t.direction === "out") {
		let r;
		try {
			r = await e.transferOut(t.endpoint, st(t.data));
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
function st(e) {
	let t = new Uint8Array(e.byteLength);
	return t.set(e), t.buffer;
}
async function B(e) {
	await V(e, !0);
}
async function V(t, n = !1) {
	let r = H(t);
	if (r.lifecycleActive || !n && r.operations !== 0) throw new e("A USB lifecycle operation is already in progress for this programmer.", "OperationInProgress");
	if (n && !t.opened && r.sessionEstablished) throw new e("The programmer connection was lost. Reconnect before starting another operation.", "WebUSBLifecycleFailed");
	if (r.poisoned) throw new e("Hardware cleanup failed. Disconnect USB power, then reload this page before reconnecting.", "WebUSBLifecycleFailed");
	r.lifecycleActive = !0;
	let i = !1;
	try {
		r.references === 0 && r.openedByLibrary && !r.sessionEstablished && (t.opened && await $("close USB device after failed connection", () => t.close()), r.openedByLibrary = !1, r.claimed = !1, r.detectedProgrammer = void 0), t.opened || (r.claimed = !1, r.detectedProgrammer = void 0, await $("open USB device", () => t.open()), r.openedByLibrary = !0, i = !0), t.configuration?.configurationValue !== L && (await $("select USB configuration 1", () => t.selectConfiguration(L)), r.claimed = !1), r.claimed ||= (await $("claim USB interface 0", () => t.claimInterface(I)), !0), await ct(t), r.sessionEstablished = !0;
	} catch (e) {
		throw r.claimed && await t.releaseInterface?.(I).catch(() => void 0), r.claimed = !1, i && t.opened && await t.close().catch(() => void 0), i && (r.openedByLibrary = t.opened, r.sessionEstablished = !1), e;
	} finally {
		r.lifecycleActive = !1;
	}
}
async function ct(t) {
	let n = t.configuration?.interfaces;
	if (!n) return;
	let r = n.find((e) => e.interfaceNumber === I);
	if (!r) throw new e("USB configuration 1 does not expose interface 0.", "WebUSBLifecycleFailed");
	let i = (e) => dt(e, t.productId);
	if (i(r.alternate)) return;
	let a = r.alternates.find(i) ?? (t.productId === P ? r.alternates.find(lt) : void 0);
	if (!a) throw new e("USB interface 0 does not expose the required bulk endpoints for this programmer.", "WebUSBLifecycleFailed");
	if (a !== r.alternate) {
		if (!t.selectAlternateInterface) throw new e("USB interface 0 requires an unsupported alternate setting.", "WebUSBLifecycleFailed");
		await $("select USB interface 0 alternate", () => t.selectAlternateInterface(I, a.alternateSetting));
	}
}
function lt(e) {
	return ["in", "out"].every((t) => e.endpoints.some((e) => e.endpointNumber === 1 && e.direction === t && e.type === "bulk"));
}
function ut(t, n) {
	let r = t.configuration;
	if (!t.opened || r?.configurationValue !== L) throw new e("The programmer USB configuration changed before writing.", "WebUSBLifecycleFailed");
	let i = t.productId === F;
	if (n !== "auto" && n === "t76" !== i) throw new e("USB identity and requested programmer model disagree.", "ProgrammerMismatch");
	if (!r.interfaces) return n;
	let a = r.interfaces.find((e) => e.interfaceNumber === I)?.alternate;
	if (a && dt(a, t.productId)) return i ? "t76" : n;
	if (!i && n !== "t48" && a && lt(a)) return "t56";
	throw new e("The active USB alternate lacks the bulk endpoints required for writing.", "WebUSBLifecycleFailed");
}
function dt(e, t) {
	return (t === F ? [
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
function ft(e) {
	return new R(e);
}
function H(e) {
	let t = it.get(e);
	return t || (t = {
		claimed: !1,
		lifecycleActive: !1,
		openedByLibrary: !1,
		operations: 0,
		poisoned: !1,
		references: 0,
		sessionEstablished: !1
	}, it.set(e, t)), t;
}
function pt() {
	if (typeof navigator > "u" || !navigator.usb) throw new t();
	return navigator.usb;
}
function U(e) {
	return e.vendorId === N && (e.productId === P || e.productId === F);
}
function mt(e) {
	return {
		productName: W(e.productName),
		manufacturerName: W(e.manufacturerName),
		serialNumber: W(e.serialNumber),
		vendorId: e.vendorId,
		productId: e.productId,
		opened: e.opened
	};
}
function W(e) {
	if (e != null) return e.split("\0", 1)[0].trim() || void 0;
}
function ht(t) {
	let n;
	try {
		n = JSON.parse(new TextDecoder().decode(t));
	} catch (t) {
		throw new e("The pin-contact check returned an invalid result.", "Unknown", t);
	}
	if (typeof n != "object" || !n) throw new e("The pin-contact check returned an invalid result.");
	let r = n;
	if (typeof r.passed != "boolean" || !gt(r.checkedPins) || !gt(r.badPins)) throw new e("The pin-contact check returned an invalid result.");
	return {
		passed: r.passed,
		checkedPins: r.checkedPins,
		badPins: r.badPins
	};
}
function gt(e) {
	return Array.isArray(e) && e.every((e) => Number.isInteger(e) && e >= 1 && e <= 40);
}
function _t(e, t) {
	switch (t) {
		case "code": return e.codeMemorySize;
		case "data": return e.dataMemorySize;
		case "user": return e.userMemorySize;
	}
}
async function vt(t, n, r, i) {
	if (X(i), !r) return {};
	if (!t) throw new e(`A local algorithm provider is required for ${r.toUpperCase()} operations.`, "AlgorithmUnavailable");
	let a = {}, o = n.algorithms.find((e) => e.programmer === r);
	if (!o) throw new e(`The catalog does not define a ${r.toUpperCase()} algorithm for this device.`, "AlgorithmUnavailable");
	let s = await p(t(o), i);
	if (X(i), !(s instanceof Uint8Array)) throw new e("The algorithm provider must return a Uint8Array.", "InvalidAlgorithm");
	return r === "t56" ? a.t56Algorithm = s.slice() : a.t76Algorithm = s.slice(), a;
}
async function yt(t, n, r, i) {
	if (r === "t56" || r === "t76") return r;
	if (r === "t48") return;
	if (n.productId === F) return "t76";
	if (!i) return;
	let a = H(n), o = a.detectedProgrammer ?? await t.identifyProgrammer((e) => z(n, e));
	if (o !== "t48" && o !== "t56") throw new e("The shared T48/T56 USB identity returned an unexpected programmer model.", "ProgrammerMismatch");
	return a.detectedProgrammer = o, o === "t56" ? "t56" : void 0;
}
async function G(t, n) {
	let i = H(t);
	if (i.operations !== 0) throw new e("A programmer operation is already in progress for this programmer.", "OperationInProgress");
	i.operations += 1;
	try {
		return await n();
	} catch (e) {
		throw i.poisoned && await bt(t, i), r(e);
	} finally {
		--i.operations;
	}
}
function K(e) {
	let t = H(e);
	t.poisoned = !0, t.detectedProgrammer = void 0;
}
async function bt(e, t) {
	e.opened && t.claimed && await e.releaseInterface?.(I).catch(() => void 0), e.opened && await e.close().catch(() => void 0), t.claimed = !1, e.opened || (t.openedByLibrary = !1), t.sessionEstablished = !1, t.detectedProgrammer = void 0;
}
function q(t) {
	if (!(t instanceof R)) throw new e("Use WebUSBProgrammerConnection or a connection returned by the programmer API.", "WebUSBLifecycleFailed");
	if (!U(t.device)) throw new e("USB device is not a supported T48/T56/T76 programmer.", "UnsupportedProgrammer");
	if (t.isClosed) throw new e("The programmer connection is closed.", "WebUSBLifecycleFailed");
}
function xt(e) {
	(typeof e != "string" || e.trim() === "") && Y("device must be a non-empty string");
}
function St(e) {
	J(e.programmerKind, [
		"auto",
		"t48",
		"t56",
		"t76"
	], "programmerKind"), J(e.memory, [
		"code",
		"data",
		"user"
	], "memory"), wt(e, ["skipIdCheck", "continueOnIdMismatch"]);
}
function Ct(e) {
	e.data instanceof Uint8Array || Y("data must be a Uint8Array"), J(e.programmerKind, [
		"auto",
		"t48",
		"t56",
		"t76"
	], "programmerKind"), J(e.memory, [
		"code",
		"data",
		"user"
	], "memory"), wt(e, [
		"erase",
		"verify",
		"skipIdCheck",
		"continueOnIdMismatch",
		"unprotectBefore",
		"protectAfter"
	]), Tt(e.eraseNumFuses, "eraseNumFuses"), Tt(e.erasePld, "erasePld");
}
function J(e, t, n) {
	e !== void 0 && (typeof e != "string" || !t.includes(e)) && Y(`${n} is invalid`);
}
function wt(e, t) {
	let n = e;
	for (let e of t) n[e] !== void 0 && typeof n[e] != "boolean" && Y(`${e} must be a boolean`);
}
function Tt(e, t) {
	e !== void 0 && (typeof e != "number" || !Number.isInteger(e) || e < 0 || e > 255) && Y(`${t} must be an integer from 0 to 255`);
}
function Y(t) {
	throw new e(t, "InvalidInput");
}
function X(t) {
	if (t?.aborted) throw new e("Operation aborted.", "OperationAborted");
}
async function Z(e) {
	return rt.tryPromise({
		try: e,
		catch: r
	});
}
function Et(e) {
	return rt.try({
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
export { at as BrowserXgecuWebUSB, pe as WasmBridge, R as WebUSBProgrammerConnection, n as WebUSBTransferError, t as WebUSBUnavailableError, e as XgecuWebUSBError, s as createAlgorithmXmlProvider, ot as createProgrammer, z as performWebUSBTransfer };

//# sourceMappingURL=index.js.map