// js/src/errors.ts
var c = class extends Error {
	code;
	cause;
	constructor(e, t = "Unknown", n) {
		super(e), this.code = t, this.cause = n, this.name = "XgecuWebUSBError";
	}
}, nt = class extends c {
	constructor() {
		super("WebUSB is not available in this browser context. Use a Chromium-based browser over HTTPS or localhost.", "WebUSBUnavailable"), this.name = "WebUSBUnavailableError";
	}
}, x = class extends c {
	constructor(e, t) {
		super(e, "WebUSBTransferFailed", t), this.name = "WebUSBTransferError";
	}
};
function C(e, t, n) {
	if (n > t) throw new x(`USB transferIn(${e}) returned ${n} bytes for a ${t}-byte request.`);
}
function i(e, t = "XGecu operation failed.") {
	return e instanceof c ? e : e instanceof Error ? new c(e.message || t, "Unknown", e) : new c(String(e || t), "Unknown", e);
}
function a(e) {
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
// js/src/algorithm-xml.ts
var o = 8, s = 512;
function e(e) {
	if (typeof e != "string" || e.length === 0) throw new c("algorithm.xml must be a non-empty string.", "InvalidAlgorithm");
	let t = /* @__PURE__ */ new Map();
	return async ({ programmer: n, name: r, size: i, sha256: a }) => {
		let o = JSON.stringify([
			n,
			r,
			i,
			a
		]), s = t.get(o);
		s || (s = l(e, {
			programmer: n,
			name: r,
			size: i,
			sha256: a
		}), t.set(o, s));
		try {
			return (await s).slice();
		} catch (e) {
			throw t.delete(o), e;
		}
	};
}
async function l(e, t) {
	let n = await u(function(e) {
		try {
			let t = atob(e), n = new Uint8Array(t.length);
			for (let e = 0; e < t.length; e += 1) n[e] = t.charCodeAt(e);
			return n;
		} catch (e) {
			throw new c("The algorithm payload is not valid base64.", "InvalidAlgorithm", e);
		}
	}(function(e, t) {
		let n = t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), r = e.match(RegExp(`<algorithm\\b(?=[^>]*\\bname="${n}")(?=[^>]*\\bbitstream="([^"]+)")[^>]*>`, "s"));
		if (!r?.[1]) throw new c(`algorithm.xml does not contain ${t}.`, "AlgorithmUnavailable");
		return r[1].replace(/\s+/g, "");
	}(function(e, t) {
		let n = `<${t}>`, r = `</${t}>`, i = e.indexOf(n), a = i < 0 ? -1 : e.indexOf(r, i + n.length);
		if (i < 0 || a < 0) throw new c(`algorithm.xml does not contain ${t}.`, "InvalidAlgorithm");
		return e.slice(i + n.length, a);
	}(e, t.programmer === "t56" ? "algorithms_T56" : "algorithms_T76"), t.name)), t.programmer === "t76" ? t.size * 2 + o : t.size);
	{
		if (n.byteLength < o) throw new c("The algorithm payload header is truncated.", "InvalidAlgorithm");
		let e = ne(n, 4), t = 0xffffffff;
		for (let e = o; e < n.byteLength; e += 1) {
			t = (t ^ n[e]) >>> 0;
			for (let e = 0; e < 8; e += 1) t = (t >>> 1 ^ (t & 1 ? 0xedb88320 : 0)) >>> 0;
		}
		if (t !== e) throw new c("The algorithm payload CRC is invalid.", "InvalidAlgorithm");
	}
	let r = t.programmer === "t56" ? function(e) {
		let t = s - e.byteLength % s, n = new Uint8Array(e.byteLength + t);
		return n.set(e), n;
	}(n) : function(e, t) {
		if (e.byteLength < o) throw new c("The T76 algorithm payload header is truncated.", "InvalidAlgorithm");
		let n = ne(e, 0);
		if (n === 0) throw new c("The T76 algorithm payload declares an empty bitstream.", "InvalidAlgorithm");
		if (n !== t) throw new c(`The T76 algorithm declares ${n} bytes, but the catalog requires ${t}.`, "InvalidAlgorithm");
		let r = new Uint8Array(t), i = o, a = 0;
		for (; i < e.byteLength;) {
			i + 2 > e.byteLength && d();
			let t = te(e, i);
			if (i += 2, t !== 0) {
				a + 2 > r.byteLength && d(), r[a] = t & 255, r[a + 1] = t >>> 8, a += 2;
				continue;
			}
			i + 2 > e.byteLength && d();
			let n = te(e, i) * 2;
			i += 2, a + n > r.byteLength && d(), a += n;
		}
		return a !== r.byteLength && a + 1 !== r.byteLength && d(), r;
	}(n, t.size);
	if (r.byteLength !== t.size) throw new c(`${t.programmer.toUpperCase()} ${t.name} decoded to ${r.byteLength} bytes; the catalog requires ${t.size}.`, "InvalidAlgorithm");
	if (await ee(r) !== t.sha256.toLowerCase()) throw new c(`${t.programmer.toUpperCase()} ${t.name} does not match the catalog digest.`, "InvalidAlgorithm");
	return r;
}
async function u(e, t) {
	if (typeof DecompressionStream > "u") throw new c("This browser cannot decompress algorithm.xml payloads.", "InvalidAlgorithm");
	try {
		let n = new Blob([re(e)]).stream().pipeThrough(new DecompressionStream("gzip")).getReader(), r = [], i = 0;
		for (;;) {
			let { done: e, value: a } = await n.read();
			if (e) break;
			if ((i += a.byteLength) > t) throw await n.cancel(), new c("The decompressed algorithm payload exceeds the catalog size.", "InvalidAlgorithm");
			r.push(a);
		}
		let a = new Uint8Array(i), o = 0;
		for (let e of r) a.set(e, o), o += e.byteLength;
		return a;
	} catch (e) {
		throw e instanceof c ? e : new c("The algorithm payload is not valid gzip data.", "InvalidAlgorithm", e);
	}
}
function d() {
	throw new c("The T76 algorithm payload has an invalid run-length encoding.", "InvalidAlgorithm");
}
async function ee(e) {
	if (!globalThis.crypto?.subtle) throw new c("Web Crypto is required to validate algorithm payloads.", "InvalidAlgorithm");
	let t = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", re(e)));
	return Array.from(t, (e) => e.toString(16).padStart(2, "0")).join("");
}
function te(e, t) {
	return e[t] | e[t + 1] << 8;
}
function ne(e, t) {
	return (e[t] | e[t + 1] << 8 | e[t + 2] << 16 | e[t + 3] << 24) >>> 0;
}
function re(e) {
	let t = new Uint8Array(e.byteLength);
	return t.set(e), t.buffer;
}
// js/src/cancellation.ts
async function ie(e, t) {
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
// js/src/wasm.ts
var f = new TextEncoder(), p = new TextDecoder(), m = 1, ae = 5, oe = 80, se = 100, ce = 0xffffffff, le = 1, ue = class e {
	exports;
	operations = /* @__PURE__ */ new Map();
	constructor(e) {
		this.exports = e;
	}
	static async load(t) {
		let n = t ?? new URL(
			/* @vite-ignore */
			"./xgecu_web.wasm",
			import.meta.url
		), r = await fetch(n);
		if (!r.ok) throw new c(`Failed to load xgecu_web.wasm: HTTP ${r.status}.`);
		let i = await WebAssembly.instantiate(await r.arrayBuffer(), {});
		return new e(i.instance.exports);
	}
	deviceList(e = {}) {
		let t = f.encode(e.search ?? ""), n = e.limit ?? (t.byteLength === 0 ? ce : se);
		return this.withBytes(t, (r) => {
			let i = this.exports.mp_device_list(r, t.byteLength, g(e.programmer ?? "auto"), n);
			return this.throwIfError(i), JSON.parse(p.decode(this.resultBytes()));
		});
	}
	resolveDevice(e, t = "auto") {
		let n = f.encode(e);
		return this.withBytes(n, (e) => {
			let r = this.exports.mp_device_detail(e, n.byteLength, g(t));
			return this.throwIfError(r), JSON.parse(p.decode(this.resultBytes()));
		});
	}
	programmerFromSystemInfo(e) {
		if (!(e instanceof Uint8Array)) throw new c("Programmer system info must be a Uint8Array.", "InvalidInput");
		let t = this.stableInput(e);
		return this.withBytes(t, (e) => {
			switch (this.exports.mp_programmer_from_system_info(e, t.byteLength)) {
				case 1: return "t48";
				case 2: return "t56";
				case 3: return "t76";
				default: throw new c(this.lastError() || "Unsupported programmer system info.", "UnsupportedProgrammer");
			}
		});
	}
	async identifyProgrammer(e) {
		await e({
			direction: "out",
			endpoint: m,
			data: new Uint8Array(ae)
		});
		let t = await e({
			direction: "in",
			endpoint: m,
			length: oe
		});
		if (!(t instanceof Uint8Array)) throw new c("The programmer returned no system info.", "UnsupportedProgrammer");
		return C(m, oe, t.byteLength), this.programmerFromSystemInfo(t);
	}
	startReadROM(e) {
		let t = g(e.programmer), n = et(e.memory);
		h(e.skipIdCheck, "skipIdCheck"), h(e.continueOnIdMismatch, "continueOnIdMismatch");
		let r = f.encode(e.device), i = this.stableInput(e.t56Algorithm), a = this.stableInput(e.t76Algorithm);
		return this.withBytes(r, (o) => this.withBytes(i, (s) => this.withBytes(a, (c) => {
			let l = this.exports.mp_start_read_rom(t, o, r.byteLength, n, +!!e.skipIdCheck, +!!e.continueOnIdMismatch, s, i.byteLength, c, a.byteLength);
			if (l === 0) throw this.startError("Failed to start readROM operation.");
			return this.registerOperation(l);
		})));
	}
	startPinCheck(e) {
		let t = g(e.programmer), n = f.encode(e.device);
		return this.withBytes(n, (e) => {
			let r = this.exports.mp_start_pin_check(t, e, n.byteLength);
			if (r === 0) throw this.startError("Failed to start pin-contact check.", "PinCheckUnavailable");
			return this.registerOperation(r);
		});
	}
	startWriteROM(e) {
		let t = g(e.programmer), n = et(e.memory);
		if (!(e.data instanceof Uint8Array)) throw new c("data must be a Uint8Array.", "InvalidInput");
		for (let [t, n] of [
			["erase", e.erase],
			["verify", e.verify],
			["skipIdCheck", e.skipIdCheck],
			["continueOnIdMismatch", e.continueOnIdMismatch],
			["unprotectBefore", e.unprotectBefore],
			["protectAfter", e.protectAfter]
		]) h(n, t);
		de(e.eraseNumFuses, "eraseNumFuses"), de(e.erasePld, "erasePld");
		let r = this.stableInput(e.data), i = f.encode(e.device), a = this.stableInput(e.t56Algorithm), o = this.stableInput(e.t76Algorithm);
		return this.withBytes(i, (s) => this.withBytes(r, (c) => this.withBytes(a, (l) => this.withBytes(o, (u) => {
			let d = this.exports.mp_start_write_rom(t, s, i.byteLength, n, c, r.byteLength, +!!e.erase, e.eraseNumFuses, e.erasePld, +!!e.verify, +!!e.skipIdCheck, +!!e.continueOnIdMismatch, +!!e.unprotectBefore, +!!e.protectAfter, l, a.byteLength, u, o.byteLength);
			if (d === 0) throw this.startError("Failed to start writeROM operation.");
			return this.registerOperation(d);
		}))));
	}
	disposeOperation(e) {
		let t = this.operations.get(e);
		if (t) {
			if (t.state === "running") throw new c("The Wasm operation is currently running.", "OperationInProgress");
			this.operations.delete(e), this.exports.mp_operation_destroy(t.rawHandle);
		}
	}
	async runOperation(e, t, n = {}) {
		let r = this.operations.get(e);
		if (r?.state === "running") throw new c("The Wasm operation is already running.", "OperationInProgress");
		if (!r) throw new c("The Wasm operation handle is invalid or already consumed.", "InvalidInput");
		r.state = "running";
		let i = r.rawHandle, a, o = async () => {
			if (!n.onProgress) return;
			let e = this.operationProgress(i);
			if (a?.phase === e.phase && a.offset === e.offset && a.total === e.total) return;
			a = e;
			let t = n.onProgress(e);
			t && await ie(t, n.signal);
		};
		try {
			for (;;) {
				if (n.signal?.aborted && tt(this.exports.mp_operation_phase(i)) !== "done") throw new c("Operation aborted.", "OperationAborted");
				let e = this.exports.mp_operation_next(i);
				if (e === 0) return this.throwIfError(this.exports.mp_operation_result(i)), await o(), this.operationResultBytes(i).slice();
				if (e !== 1 && e !== 2) throw this.operationError(i);
				await this.completeUsbTransfer(i, e, t), await o();
			}
		} catch (e) {
			if (this.exports.mp_operation_abort(i) !== 0 || !await this.drainCleanupBestEffort(i, t)) {
				try {
					n.onCleanupFailure?.();
				} catch {}
				throw new c("The programmer operation failed and its hardware cleanup could not be completed. Disconnect USB power, then reload this page before reconnecting.", "WebUSBLifecycleFailed", e);
			}
			throw e;
		} finally {
			this.operations.delete(e), this.exports.mp_operation_destroy(i);
		}
	}
	memoryBytes(e, t) {
		return new Uint8Array(this.exports.memory.buffer, e, t);
	}
	stableInput(e = /* @__PURE__ */ new Uint8Array()) {
		return e.buffer === this.exports.memory.buffer ? new Uint8Array(e) : e;
	}
	withBytes(e, t) {
		if (e.byteLength === 0) return t(0);
		let n = this.exports.mp_alloc(e.byteLength);
		if (n === 0) throw new c("Wasm allocation failed.");
		try {
			return this.memoryBytes(n, e.byteLength).set(e), t(n);
		} finally {
			this.exports.mp_free(n, e.byteLength);
		}
	}
	resultBytes() {
		return this.memoryBytes(this.exports.mp_result_ptr(), this.exports.mp_result_len());
	}
	operationResultBytes(e) {
		return this.memoryBytes(this.exports.mp_operation_result_ptr(e), this.exports.mp_operation_result_len(e));
	}
	startError(e, t = "Unknown") {
		let n = this.exports.mp_last_error_code?.();
		return new c(this.lastError() || e, n === void 0 ? t : a(n));
	}
	lastError() {
		let e = this.exports.mp_last_error_ptr(), t = this.exports.mp_last_error_len();
		return e === 0 || t === 0 ? "" : p.decode(this.memoryBytes(e, t));
	}
	throwIfError(e) {
		if (e !== 0) throw new c(this.lastError() || "Wasm call failed.");
	}
	operationError(e) {
		let t = this.exports.mp_operation_error_code(e), n = this.exports.mp_operation_error_ptr(e), r = this.exports.mp_operation_error_len(e);
		return new c(n === 0 || r === 0 ? this.lastError() || "Wasm operation failed." : p.decode(this.memoryBytes(n, r)), a(t));
	}
	operationProgress(e) {
		return {
			phase: tt(this.exports.mp_operation_phase(e)),
			offset: this.exports.mp_operation_offset(e),
			total: this.exports.mp_operation_total(e)
		};
	}
	registerOperation(e) {
		if ([...this.operations.values()].some((t) => t.rawHandle === e)) throw new c("Wasm returned an operation handle that is already active.");
		if (!Number.isSafeInteger(le)) throw this.exports.mp_operation_destroy(e), new c("Wasm operation token space exhausted.", "InvalidInput");
		let t = le++;
		return this.operations.set(t, {
			rawHandle: e,
			state: "ready"
		}), t;
	}
	async completeUsbTransfer(e, t, n) {
		let r = this.exports.mp_transfer_endpoint(e), i = this.exports.mp_transfer_len(e), a = t === 1 ? {
			direction: "out",
			endpoint: r,
			data: this.memoryBytes(this.exports.mp_transfer_ptr(e), i).slice()
		} : {
			direction: "in",
			endpoint: r,
			length: i
		}, o;
		try {
			o = await n(a), t === 2 && o instanceof Uint8Array && C(r, i, o.byteLength);
		} catch (t) {
			throw this.exports.mp_operation_complete(e, 1, 0, 0), t;
		}
		let s = t === 2 && o instanceof Uint8Array ? this.stableInput(o) : void 0;
		if ((s ? this.withBytes(s, (t) => this.exports.mp_operation_complete(e, 0, t, s.byteLength)) : this.exports.mp_operation_complete(e, 0, 0, 0)) !== 0) throw this.operationError(e);
	}
	async drainCleanupBestEffort(e, t) {
		try {
			for (let n = 0; n < 4; n += 1) {
				let n = this.exports.mp_operation_next(e);
				if (n === 0 || n === 3) return !0;
				if (n !== 1 && n !== 2) return !1;
				await this.completeUsbTransfer(e, n, t);
			}
		} catch {}
		return !1;
	}
};
function h(e, t) {
	if (typeof e != "boolean") throw new c(`${t} must be a boolean.`, "InvalidInput");
}
function de(e, t) {
	if (typeof e != "number" || !Number.isInteger(e) || e < 0 || e > 255) throw new c(`${t} must be an integer from 0 to 255.`, "InvalidInput");
}
function g(e) {
	switch (e) {
		case "auto": return 0;
		case "t48": return 1;
		case "t56": return 2;
		case "t76": return 3;
		default: throw new c("Invalid programmer kind.", "InvalidInput");
	}
}
function et(e) {
	switch (e) {
		case "code": return 0;
		case "data": return 1;
		case "user": return 2;
		default: throw new c("Invalid memory kind.", "InvalidInput");
	}
}
function tt(e) {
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
// node_modules/.pnpm/better-result@3.0.1/node_modules/better-result/dist/index.mjs
function t(e, t) {
	return e === 2 ? ((...e) => e.length >= 2 ? t(e[0], e[1]) : (n) => t(n, e[0])) : e === 3 ? ((...e) => e.length >= 3 ? t(e[0], e[1], e[2]) : (n) => t(n, e[0], e[1])) : e === 4 ? ((...e) => e.length >= 4 ? t(e[0], e[1], e[2], e[3]) : (n) => t(n, e[0], e[1], e[2])) : ((...n) => n.length >= e ? t(...n) : (e) => t(e, ...n));
}
var rt = class e extends Error {
	_tag = "Panic";
	static is(t) {
		return t instanceof e;
	}
	constructor(e) {
		if (super(e.message, e.cause === void 0 ? void 0 : { cause: e.cause }), Object.assign(this, e), Object.setPrototypeOf(this, new.target.prototype), this.name = "Panic", e.cause instanceof Error && e.cause.stack) {
			let t = e.cause.stack.replace(/\n/g, "\n  ");
			this.stack = `${this.stack}
Caused by: ${t}`;
		}
	}
	toJSON() {
		return {
			...this,
			_tag: this._tag,
			name: this.name,
			message: this.message,
			cause: ((e) => e instanceof Error ? {
				name: e.name,
				message: e.message,
				stack: e.stack
			} : e)(this.cause),
			stack: this.stack
		};
	}
	*[Symbol.iterator]() {
		return yield* S(this), _("Unreachable: Err yielded in Panic but generator continued", this);
	}
}, _ = (e, t) => {
	throw new rt({
		message: e,
		cause: t
	});
}, v = (e, t) => {
	try {
		return e();
	} catch (e) {
		throw _(t, e);
	}
}, y = async (e, t) => {
	try {
		return await e();
	} catch (e) {
		throw _(t, e);
	}
}, it = class e {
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
		return v(() => new e(t(this.value)), "map callback threw");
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
		return v(() => e(this.value), "andThen callback threw");
	}
	andThenAsync(e) {
		return y(() => e(this.value), "andThenAsync callback threw");
	}
	match(e) {
		return v(() => e.ok(this.value), "match ok handler threw");
	}
	unwrap(e) {
		return this.value;
	}
	unwrapOr(e) {
		return this.value;
	}
	tap(e) {
		return v(() => (e(this.value), this), "tap callback threw");
	}
	tapAsync(e) {
		return y(async () => (await e(this.value), this), "tapAsync callback threw");
	}
	tapError(e) {
		return this;
	}
	tapErrorAsync(e) {
		return Promise.resolve(this);
	}
	tapBoth(e) {
		return v(() => (e.ok(this.value), this), "tapBoth ok callback threw");
	}
	tapBothAsync(e) {
		return y(async () => (await e.ok(this.value), this), "tapBothAsync ok callback threw");
	}
	*[Symbol.iterator]() {
		return this.value;
	}
}, at = class e {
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
		return v(() => new e(t(this.error)), "mapError callback threw");
	}
	tryRecover(e) {
		return v(() => e(this.error), "tryRecover callback threw");
	}
	tryRecoverAsync(e) {
		return y(() => e(this.error), "tryRecoverAsync callback threw");
	}
	andThen(e) {
		return this;
	}
	andThenAsync(e) {
		return Promise.resolve(this);
	}
	match(e) {
		return v(() => e.err(this.error), "match err handler threw");
	}
	unwrap(e) {
		return _(e ?? `Unwrap called on Err: ${String(this.error)}`, this.error);
	}
	unwrapOr(e) {
		return e;
	}
	tap(e) {
		return this;
	}
	tapError(e) {
		return v(() => (e(this.error), this), "tapError callback threw");
	}
	tapAsync(e) {
		return Promise.resolve(this);
	}
	tapErrorAsync(e) {
		return y(async () => (await e(this.error), this), "tapErrorAsync callback threw");
	}
	tapBoth(e) {
		return v(() => (e.err(this.error), this), "tapBoth err callback threw");
	}
	tapBothAsync(e) {
		return y(async () => (await e.err(this.error), this), "tapBothAsync err callback threw");
	}
	*[Symbol.iterator]() {
		return yield this, _("Unreachable: Err yielded in Result.gen but generator continued", this.error);
	}
};
function b(e) {
	return new it(e);
}
var n = (e) => e.status === "ok", S = (e) => new at(e), r = (e) => e.status === "error", ot = (e) => e instanceof Error ? {
	name: e.name,
	message: e.message,
	stack: e.stack
} : e, st = (e) => e instanceof Error && "_tag" in e && typeof e._tag == "string" && "toJSON" in e && typeof e.toJSON == "function", w = (e) => {
	class t extends Error {
		_tag = e;
		constructor(t) {
			let n = t && "message" in t && typeof t.message == "string" ? t.message : void 0, r = t && "cause" in t ? t.cause : void 0;
			if (super(n, r === void 0 ? void 0 : { cause: r }), t && Object.assign(this, t), Object.setPrototypeOf(this, new.target.prototype), this.name = e, r instanceof Error && r.stack) {
				let e = r.stack.replace(/\n/g, "\n  ");
				this.stack = `${this.stack}
Caused by: ${e}`;
			}
		}
		toJSON() {
			return {
				...this,
				_tag: this._tag,
				name: this.name,
				message: this.message,
				cause: ot(this.cause),
				stack: this.stack
			};
		}
		match(e) {
			return ct(this, e);
		}
		*[Symbol.iterator]() {
			return yield* S(this), _("Unreachable: Err yielded in TaggedError but generator continued", this);
		}
		static is(e) {
			return e instanceof this;
		}
	}
	return t;
};
w.is = st;
var ct = t(2, (e, t) => {
	let n = t[e._tag];
	try {
		return n(e);
	} catch (e) {
		return _("matchError handler threw", e);
	}
}), lt = class extends w("UnhandledException") {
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
}, ut = class extends w("ResultSerializationError") {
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
		throw _(t, e);
	}
}, dt = (e, t) => {
	let n = (t) => {
		if (typeof e == "function") try {
			return b(e(t));
		} catch (e) {
			return S(new lt({ cause: e }));
		}
		try {
			return b(e.try(t));
		} catch (t) {
			try {
				return S(e.catch(t));
			} catch (e) {
				throw _("Result.try catch handler threw", e);
			}
		}
	}, r = t?.retry?.times ?? 0, i = 1, a = n({ attempt: i });
	for (let e = 0; e < r && a.status === "error"; e++) i++, a = n({ attempt: i });
	return a;
}, en = async (e, t) => {
	let n = async (t) => {
		if (typeof e == "function") try {
			return b(await e(t));
		} catch (e) {
			return S(new lt({ cause: e }));
		}
		try {
			return b(await e.try(t));
		} catch (t) {
			try {
				return S(await e.catch(t));
			} catch (e) {
				throw _("Result.tryPromise catch handler threw", e);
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
	if (typeof a == "number" && (!Number.isFinite(a) || a < 0 || a > 1)) throw _("Result.tryPromise retry jitter must be a finite number between 0 and 1");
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
		let a = u.error, o;
		if (!E(() => d(a, l), "shouldRetry predicate threw")) break;
		if (typeof r.delayMs == "function") {
			let e = r.delayMs;
			o = E(() => e(a, l), "Result.tryPromise delayMs callback threw");
		} else {
			if (r.backoff === void 0) throw _("Result.tryPromise static retry delay requires backoff");
			o = s(i(r.delayMs, r.backoff, e));
		}
		if (!await c(o, l.signal) || l.signal?.aborted) break;
		l = {
			attempt: l.attempt + 1,
			signal: t.signal
		}, u = await n(l);
	}
	return u;
}, tn = t(2, (e, t) => e.map(t)), nn = t(2, (e, t) => e.mapError(t)), rn = t(2, (e, t) => e.tryRecover(t)), an = t(2, (e, t) => e.andThen(t)), on = t(2, (e, t) => e.tryRecoverAsync(t)), sn = t(2, (e, t) => e.andThenAsync(t)), cn = t(2, (e, t) => e.match(t)), ln = t(2, (e, t) => e.tap(t)), un = t(2, (e, t) => e.tapAsync(t)), dn = t(2, (e, t) => e.tapError(t)), er = t(2, (e, t) => e.tapErrorAsync(t)), tr = t(2, (e, t) => e.tapBoth(t)), nr = t(2, (e, t) => e.tapBothAsync(t)), rr = (e, t) => e.unwrap(t);
function D(e) {
	if (!(typeof e == "object" && e && "status" in e && (e.status === "ok" || e.status === "error"))) return _("Result.gen body must return Result.ok() or Result.err(), got: " + (e === null ? "null" : typeof e == "object" ? JSON.stringify(e) : String(e)));
}
var ir = t(2, (e, t) => e.unwrapOr(t)), ar = ((e, t) => {
	let n = e.call(t), r;
	if (Symbol.asyncIterator in n) return (async () => {
		let e = n, t;
		try {
			t = await e.next();
		} catch (e) {
			throw _("generator body threw", e);
		}
		if (D(t.value), !t.done) try {
			await e.return?.(void 0);
		} catch (e) {
			throw _("generator cleanup threw", e);
		}
		return t.value;
	})();
	try {
		r = n.next();
	} catch (e) {
		throw _("generator body threw", e);
	}
	if (D(r.value), !r.done) try {
		n.return?.(void 0);
	} catch (e) {
		throw _("generator cleanup threw", e);
	}
	return r.value;
}), O = (e) => typeof e == "object" && !!e && "then" in e && typeof e.then == "function", or = (e, t) => E(e, t), sr = (e, t, n) => O(e) ? Promise.resolve(e).catch((e) => {
	throw _(t, e);
}).then(n) : n(e), cr = (e, t) => "issues" in e && e.issues ? S(t(e.issues)) : b(e.value), lr = (e, t) => sr(or(() => e["~standard"].validate(t), "Result.codec serialize schema threw"), "Result.codec serialize schema threw", (e) => cr(e, (e) => new ut({
	value: t,
	issues: e
}))), ur = (e, t) => sr(or(() => e["~standard"].validate(t), "Result.codec deserialize schema threw"), "Result.codec deserialize schema threw", (e) => cr(e, (e) => new T({
	value: t,
	issues: e
}))), dr = (e, t) => O(e) ? Promise.resolve(e).then((e) => e.unwrap(t)) : e.unwrap(t), ei = (e) => {
	let t = (e) => e.status === "ok" ? b(e.value) : T.is(e.error) ? e.unwrap("Result.codec deserializeUnsafe failed") : S(e.error);
	return O(e) ? Promise.resolve(e).then(t) : t(e);
}, ti = (e) => {
	let t = (e) => e.status === "error" ? S(e.error) : b({
		status: "ok",
		value: e.value
	}), n = (e) => e.status === "error" ? S(e.error) : b({
		status: "error",
		error: e.value
	});
	function r(r) {
		if (r.status === "ok") {
			let n = lr(e.serialize.ok, r.value);
			return O(n) ? Promise.resolve(n).then(t) : t(n);
		}
		let i = lr(e.serialize.err, r.error);
		return O(i) ? Promise.resolve(i).then(n) : n(i);
	}
	let i = (e) => e.status === "error" ? S(e.error) : b(e.value), a = (e) => e.status === "error" ? S(e.error) : S(e.value);
	function o(t) {
		if (!(typeof t == "object" && t && "status" in t && (t.status === "ok" || t.status === "error"))) return S(new T({ value: t }));
		if (t.status === "ok") {
			let n = ur(e.deserialize.ok, t.value);
			return O(n) ? Promise.resolve(n).then(i) : i(n);
		}
		let n = ur(e.deserialize.err, t.error);
		return O(n) ? Promise.resolve(n).then(a) : a(n);
	}
	return {
		serialize: r,
		serializeUnsafe: function(e) {
			return dr(r(e), "Result.codec serializeUnsafe failed");
		},
		deserialize: o,
		deserializeUnsafe: function(e) {
			return ei(o(e));
		}
	};
}, ni = async (e, t) => {
	try {
		return await Promise.all(e);
	} catch (e) {
		return _(t, e);
	}
}, ri = (e) => {
	let t = [];
	for (let n of e) {
		if (n.status === "error") return n;
		t.push(n.value);
	}
	return b(t);
}, ii = async (e) => ri(await ni(e, "Result.allAsync input promise rejected")), ai = (e) => {
	let t = [], n = [];
	for (let r of e) r.status === "ok" ? t.push(r.value) : n.push(r.error);
	return [t, n];
}, oi = {
	ok: b,
	isOk: n,
	err: S,
	isError: r,
	try: dt,
	tryPromise: en,
	map: tn,
	mapError: nn,
	tryRecover: rn,
	andThen: an,
	tryRecoverAsync: on,
	andThenAsync: sn,
	match: cn,
	tap: ln,
	tapAsync: un,
	tapError: dn,
	tapErrorAsync: er,
	tapBoth: tr,
	tapBothAsync: nr,
	unwrap: rr,
	unwrapOr: ir,
	gen: ar,
	await: async function* (e) {
		return yield* await e;
	},
	codec: ti,
	all: ri,
	allAsync: ii,
	partition: ai,
	partitionAsync: async (e) => ai(await ni(e, "Result.partitionAsync input promise rejected")),
	flatten: (e) => e.status === "ok" ? e.value : e
}, 
// js/src/webusb.ts
k = 42086, A = 2643, j = 6790, M = 0, N = 1, P = /* @__PURE__ */ new WeakMap(), F = class {
	device;
	closed = !1;
	state;
	constructor(e) {
		if (this.device = e, this.state = V(e), this.state.activity === "connecting" || this.state.activity === "closing") throw new c("The USB connection is changing.", "OperationInProgress");
		this.state.references += 1;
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
		return this.closed || this.state !== P.get(this.device) || B(this.device, this.state);
	}
	async close() {
		if (!this.isClosed) {
			if (z(this.state), this.state.references > 1) --this.state.references, this.closed = !0;
			else {
				this.state.activity = "closing";
				try {
					try {
						this.device.opened && this.state.claimed && await this.device.releaseInterface?.(M);
					} catch (e) {
						if (this.device.opened && !this.state.openedByLibrary && !this.state.poisoned) throw new c("Failed to release USB interface 0.", "WebUSBLifecycleFailed", e);
					}
					if (this.state.claimed = !1, this.device.opened && (this.state.openedByLibrary || this.state.poisoned) && await this.device.close(), this.state.poisoned && this.device.opened) throw new c("Failed to close the USB session after hardware cleanup failed. Disconnect USB power, then reload this page before reconnecting.", "WebUSBLifecycleFailed");
					this.state.openedByLibrary = !1, this.state.references = 0, this.state.session = "new", this.state.detectedProgrammer = void 0, this.closed = !0;
				} finally {
					this.state.activity = "idle";
				}
			}
		}
	}
}, si = class {
	wasm;
	usb;
	algorithmProvider;
	constructor(e, t, n) {
		this.wasm = e, this.usb = t, this.algorithmProvider = n;
	}
	deviceList(e = {}) {
		return Q(eo(() => this.wasm.deviceList(e)));
	}
	resolveDevice(e, t = "auto") {
		return Q(eo(() => this.wasm.resolveDevice(e, t)));
	}
	async getProgrammers() {
		return Q(await Z(async () => (await (this.usb ?? ia()).getDevices()).filter(H).map(aa)));
	}
	async requestProgrammer() {
		return Q(await Z(async () => {
			let e = await (this.usb ?? ia()).requestDevice({ filters: [{
				vendorId: k,
				productId: A
			}, {
				vendorId: k,
				productId: j
			}] });
			if (!H(e)) throw new c("Selected USB device is not a supported T48/T56/T76 programmer.", "UnsupportedProgrammer");
			return ui(e);
		}));
	}
	async connectProgrammer(e) {
		return Q(await Z(async () => {
			if (!H(e)) throw new c("USB device is not a supported T48/T56/T76 programmer.", "UnsupportedProgrammer");
			return ui(e);
		}));
	}
	async identifyProgrammer(e) {
		if (q(e), !e.opened) throw new c("The programmer connection is not open.", "WebUSBLifecycleFailed");
		let t = e.device;
		return G(t, async () => {
			await L(t);
			let e = await this.wasm.identifyProgrammer((e) => I(t, e));
			if (t.productId === j != (e === "t76")) throw new c("USB identity and programmer system information disagree.", "ProgrammerMismatch");
			return V(t).detectedProgrammer = e, e;
		});
	}
	async readROM(e) {
		q(e.programmer), function(e) {
			J(e.programmerKind, [
				"auto",
				"t48",
				"t56",
				"t76"
			], "programmerKind"), J(e.memory, [
				"code",
				"data",
				"user"
			], "memory"), ua(e, ["skipIdCheck", "continueOnIdMismatch"]);
		}(e), X(e.signal);
		let t = {
			programmer: e.programmer,
			programmerKind: e.programmerKind ?? "auto",
			device: e.device,
			memory: e.memory ?? "code",
			skipIdCheck: e.skipIdCheck ?? !1,
			continueOnIdMismatch: e.continueOnIdMismatch ?? !1,
			signal: e.signal,
			onProgress: e.onProgress
		}, n = t.programmer.device;
		return G(n, async () => {
			let e = this.wasm.resolveDevice(t.device, t.programmerKind);
			if (!e) throw new c("Device not found or unsupported by requested programmer.", "DeviceNotFound");
			let r = oa(e, t.memory);
			if (r === 0) throw new c("Selected memory region is empty.", "EmptyMemoryRegion");
			await L(n), X(t.signal);
			let i = await ca(this.wasm, n, t.programmerKind, this.algorithmProvider);
			X(t.signal);
			let a = await sa(this.algorithmProvider, e, i, t.signal), o = this.wasm.startReadROM({
				programmer: na(n, t.programmerKind, "read"),
				device: t.device,
				memory: t.memory,
				skipIdCheck: t.skipIdCheck,
				continueOnIdMismatch: t.continueOnIdMismatch,
				...a
			}), s = await this.wasm.runOperation(o, (e) => I(n, e), {
				signal: t.signal,
				onProgress: t.onProgress,
				onCleanupFailure: () => K(n)
			});
			if (s.byteLength !== r) {
				let e = s.byteLength < r ? "ShortRead" : "InvalidInput";
				throw new c(`readROM returned ${s.byteLength} of ${r} expected bytes for the selected memory region.`, e);
			}
			return s;
		});
	}
	async checkPinContacts(e) {
		q(e.programmer);
		let { device: t, signal: n } = e;
		(function(e) {
			(typeof e != "string" || e.trim() === "") && Y("device must be a non-empty string");
		})(t), J(e.programmerKind, ["auto", "t48"], "programmerKind"), X(n);
		let r = e.programmerKind ?? "auto", i = e.programmer.device;
		return G(i, async () => {
			let e = this.wasm.resolveDevice(t, r);
			if (!e) throw new c("Device not found or unsupported by requested programmer.", "DeviceNotFound");
			if (!e.supportsPinCheck) throw new c("Pin-contact checking is unavailable for this device and programmer.", "PinCheckUnavailable");
			await L(i);
			let a = ta(i, r);
			if (a !== "auto" && a !== "t48") throw new c("Pin-contact checking requires a T48.", "PinCheckUnavailable");
			let o = this.wasm.startPinCheck({
				programmer: a,
				device: t
			});
			return function(e) {
				let t;
				try {
					t = JSON.parse(new TextDecoder().decode(e));
				} catch (e) {
					throw new c("The pin-contact check returned an invalid result.", "Unknown", e);
				}
				if (typeof t != "object" || !t) throw new c("The pin-contact check returned an invalid result.");
				let n = t;
				if (typeof n.passed != "boolean" || !W(n.checkedPins) || !W(n.badPins)) throw new c("The pin-contact check returned an invalid result.");
				return {
					passed: n.passed,
					checkedPins: n.checkedPins,
					badPins: n.badPins
				};
			}(await this.wasm.runOperation(o, (e) => I(i, e), {
				signal: n,
				onCleanupFailure: () => K(i)
			}));
		});
	}
	async writeROM(e) {
		q(e.programmer), function(e) {
			e.data instanceof Uint8Array || Y("data must be a Uint8Array"), J(e.programmerKind, [
				"auto",
				"t48",
				"t56",
				"t76"
			], "programmerKind"), J(e.memory, [
				"code",
				"data",
				"user"
			], "memory"), ua(e, [
				"erase",
				"verify",
				"skipIdCheck",
				"continueOnIdMismatch",
				"unprotectBefore",
				"protectAfter"
			]), da(e.eraseNumFuses, "eraseNumFuses"), da(e.erasePld, "erasePld");
		}(e), X(e.signal);
		let t = {
			programmer: e.programmer,
			programmerKind: e.programmerKind ?? "auto",
			device: e.device,
			data: new Uint8Array(e.data),
			memory: e.memory ?? "code",
			erase: e.erase ?? !0,
			eraseNumFuses: e.eraseNumFuses ?? 0,
			erasePld: e.erasePld ?? 0,
			verify: e.verify ?? !0,
			skipIdCheck: e.skipIdCheck ?? !1,
			continueOnIdMismatch: e.continueOnIdMismatch ?? !1,
			unprotectBefore: e.unprotectBefore ?? !1,
			protectAfter: e.protectAfter ?? !1,
			signal: e.signal,
			onProgress: e.onProgress
		};
		if (t.data.byteLength === 0) throw new c("writeROM data must not be empty.", "InputTooLarge");
		let n = t.programmer.device;
		return G(n, async () => {
			let e = this.wasm.resolveDevice(t.device, t.programmerKind);
			if (!e) throw new c("Device not found or unsupported by requested programmer.", "DeviceNotFound");
			let r = oa(e, t.memory);
			if (r === 0) throw new c("Selected memory region is empty.", "EmptyMemoryRegion");
			if (t.data.byteLength > r) throw new c("writeROM data is larger than the selected memory region.", "InputTooLarge");
			if (t.erase && t.memory !== "code") throw new c("Erase writes are restricted to full code-memory images because erase scope is device-specific.", "InvalidInput");
			if (t.erase && t.data.byteLength !== r) throw new c("writeROM data must match the selected memory region when erase is enabled.", "InputTooLarge");
			if (t.erase && !e.canErase) throw new c("The selected device cannot be electrically erased. Externally erase and blank-check it, then write with erase: false.", "InvalidInput");
			if (t.unprotectBefore && !e.supportsUnprotect) throw new c("The selected device does not support disabling protection before programming.", "ProtectionUnsupported");
			if (t.protectAfter && !e.supportsProtect) throw new c("The selected device does not support enabling protection after programming.", "ProtectionUnsupported");
			await L(n), X(t.signal);
			let i = await ca(this.wasm, n, t.programmerKind, this.algorithmProvider);
			X(t.signal);
			let a = await sa(this.algorithmProvider, e, i, t.signal), o = this.wasm.startWriteROM({
				programmer: na(n, t.programmerKind, "write"),
				device: t.device,
				memory: t.memory,
				data: t.data,
				erase: t.erase,
				eraseNumFuses: t.eraseNumFuses,
				erasePld: t.erasePld,
				verify: t.verify,
				skipIdCheck: t.skipIdCheck,
				continueOnIdMismatch: t.continueOnIdMismatch,
				unprotectBefore: t.unprotectBefore,
				protectAfter: t.protectAfter,
				...a
			});
			await this.wasm.runOperation(o, (e) => I(n, e), {
				signal: t.signal,
				onProgress: t.onProgress,
				onCleanupFailure: () => K(n)
			});
		});
	}
};
async function ci(e = {}) {
	return Q(await Z(async () => new si(await ue.load(e.wasmUrl), e.usb, e.algorithmProvider)));
}
async function I(e, t) {
	if (t.direction === "out") {
		let n;
		try {
			n = await e.transferOut(t.endpoint, li(t.data));
		} catch (e) {
			throw new x(`USB transferOut(${t.endpoint}) failed.`, e);
		}
		if (n.status !== "ok") throw new x(`USB transferOut(${t.endpoint}) failed with ${n.status}.`);
		if (n.bytesWritten !== t.data.byteLength) throw new x(`USB transferOut(${t.endpoint}) wrote ${n.bytesWritten} of ${t.data.byteLength} bytes.`);
		return;
	}
	let n;
	try {
		n = await e.transferIn(t.endpoint, t.length);
	} catch (e) {
		throw new x(`USB transferIn(${t.endpoint}) failed.`, e);
	}
	if (n.status !== "ok") throw new x(`USB transferIn(${t.endpoint}) failed with ${n.status}.`);
	if (!n.data) throw new x(`USB transferIn(${t.endpoint}) returned no data.`);
	return C(t.endpoint, t.length, n.data.byteLength), new Uint8Array(n.data.buffer, n.data.byteOffset, n.data.byteLength).slice();
}
function li(e) {
	let t = new Uint8Array(e.byteLength);
	return t.set(e), t.buffer;
}
async function ui(e) {
	let t = V(e);
	z(t), !t.poisoned && B(e, t) && (P.delete(e), t = V(e)), t.activity = "connecting";
	try {
		await L(e);
	} finally {
		t.activity = "idle";
	}
	return new F(e);
}
async function L(e) {
	let t = V(e);
	if (t.poisoned) throw new c("Hardware cleanup failed. Disconnect USB power, then reload this page before reconnecting.", "WebUSBLifecycleFailed");
	if (B(e, t)) throw new c("The programmer connection was lost. Reconnect before starting another operation.", "WebUSBLifecycleFailed");
	let n = !1;
	try {
		t.references === 0 && t.openedByLibrary && t.session === "new" && (e.opened && await $("close USB device after failed connection", () => e.close()), t.openedByLibrary = !1, t.claimed = !1, t.detectedProgrammer = void 0), e.opened || (t.claimed = !1, t.detectedProgrammer = void 0, await $("open USB device", () => e.open()), t.openedByLibrary = !0, n = !0), e.configuration?.configurationValue !== N && (await $("select USB configuration 1", () => e.selectConfiguration(N)), t.claimed = !1);
		let r = e.configuration?.interfaces?.find((e) => e.interfaceNumber === M);
		r?.claimed === !1 && (t.claimed = !1), !t.claimed && !r?.claimed && (await $("claim USB interface 0", () => e.claimInterface(M)), t.claimed = !0), await di(e), t.session = "established";
	} catch (r) {
		if (t.claimed) try {
			await e.releaseInterface?.(M), t.claimed = !1;
		} catch {}
		throw n && e.opened && await e.close().catch(() => void 0), n && (t.openedByLibrary = e.opened, t.session = "new"), r;
	}
}
async function di(e) {
	let t = e.configuration?.interfaces;
	if (!t) return;
	let n = t.find((e) => e.interfaceNumber === M);
	if (!n) throw new c("USB configuration 1 does not expose interface 0.", "WebUSBLifecycleFailed");
	let r = (t) => ra(t, e.productId);
	if (r(n.alternate)) return;
	let i = n.alternates.find(r) ?? (e.productId === A ? n.alternates.find(ea) ?? n.alternates.find(R) : void 0);
	if (!i) throw new c("USB interface 0 does not expose the required bulk endpoints for this programmer.", "WebUSBLifecycleFailed");
	if (i.alternateSetting !== n.alternate.alternateSetting) {
		if (!e.selectAlternateInterface) {
			if (e.productId === A && R(n.alternate)) return;
			throw new c("USB interface 0 requires an unsupported alternate setting.", "WebUSBLifecycleFailed");
		}
		await $("select USB interface 0 alternate", () => e.selectAlternateInterface(M, i.alternateSetting));
	}
}
function R(e) {
	return ["in", "out"].every((t) => e.endpoints.some((e) => e.endpointNumber === 1 && e.direction === t && e.type === "bulk"));
}
function ea(e) {
	return R(e) && e.endpoints.some((e) => e.endpointNumber === 2 && e.direction === "in" && e.type === "bulk");
}
function ta(e, t) {
	let n = e.productId === j, r = n ? "t76" : V(e).detectedProgrammer;
	if (t === "auto") return r ?? "auto";
	if (t === "t76" !== n || r !== void 0 && r !== t) throw new c("The programmer identity and requested model disagree.", "ProgrammerMismatch");
	return t;
}
function na(e, t, n) {
	let r = e.configuration;
	if (!e.opened || r?.configurationValue !== N) throw new c("The programmer USB configuration changed before the operation.", "WebUSBLifecycleFailed");
	let i = e.productId === j, a = ta(e, t);
	if (!r.interfaces) return a;
	let o = r.interfaces.find((e) => e.interfaceNumber === M)?.alternate;
	if (o && ra(o, e.productId)) return i ? "t76" : a;
	if (!i && n === "read" && o && ea(o)) return a;
	if (!i && a !== "t48" && o && R(o)) return "t56";
	throw new c(`The active USB alternate lacks the bulk endpoints required for a ROM ${n}.`, "WebUSBLifecycleFailed");
}
function ra(e, t) {
	return (t === j ? [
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
function z(e) {
	if (e.activity !== "idle") throw new c("Another operation is in progress for this programmer.", "OperationInProgress");
}
function B(e, t) {
	return t.session === "established" && !e.opened && t.activity !== "closing" && t.activity !== "connecting" && !t.poisoned && (t.session = "lost"), t.session === "lost";
}
function V(e) {
	let t = P.get(e);
	return t || (t = {
		activity: "idle",
		claimed: !1,
		openedByLibrary: !1,
		poisoned: !1,
		references: 0,
		session: "new"
	}, P.set(e, t)), t;
}
function ia() {
	if (typeof navigator > "u" || !navigator.usb) throw new nt();
	return navigator.usb;
}
function H(e) {
	return e.vendorId === k && (e.productId === A || e.productId === j);
}
function aa(e) {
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
function W(e) {
	return Array.isArray(e) && e.every((e) => Number.isInteger(e) && e >= 1 && e <= 40);
}
function oa(e, t) {
	switch (t) {
		case "code": return e.codeMemorySize;
		case "data": return e.dataMemorySize;
		case "user": return e.userMemorySize;
	}
}
async function sa(e, t, n, r) {
	if (!n) return {};
	if (!e) throw new c(`A local algorithm provider is required for ${n.toUpperCase()} operations.`, "AlgorithmUnavailable");
	let i = {}, a = t.algorithms.find((e) => e.programmer === n);
	if (!a) throw new c(`The catalog does not define a ${n.toUpperCase()} algorithm for this device.`, "AlgorithmUnavailable");
	let o = await ie(e(a), r);
	if (X(r), !(o instanceof Uint8Array)) throw new c("The algorithm provider must return a Uint8Array.", "InvalidAlgorithm");
	return n === "t56" ? i.t56Algorithm = o.slice() : i.t76Algorithm = o.slice(), i;
}
async function ca(e, t, n, r) {
	if (n === "t56" || n === "t76") return n;
	if (n === "t48") return;
	if (t.productId === j) return "t76";
	if (!r) return;
	let i = V(t), a = i.detectedProgrammer ?? await e.identifyProgrammer((e) => I(t, e));
	if (a !== "t48" && a !== "t56") throw new c("The shared T48/T56 USB identity returned an unexpected programmer model.", "ProgrammerMismatch");
	return i.detectedProgrammer = a, a === "t56" ? "t56" : void 0;
}
async function G(e, t) {
	let n = V(e);
	z(n), n.activity = "operating";
	try {
		return await t();
	} catch (t) {
		throw n.poisoned && await la(e, n), i(t);
	} finally {
		n.activity = "idle";
	}
}
function K(e) {
	let t = V(e);
	t.poisoned = !0, t.detectedProgrammer = void 0;
}
async function la(e, t) {
	e.opened && t.claimed && await e.releaseInterface?.(M).catch(() => void 0), e.opened && await e.close().catch(() => void 0), t.claimed = !1, e.opened || (t.openedByLibrary = !1), t.session = "new", t.detectedProgrammer = void 0;
}
function q(e) {
	if (!(e instanceof F)) throw new c("Use WebUSBProgrammerConnection or a connection returned by the programmer API.", "WebUSBLifecycleFailed");
	if (!H(e.device)) throw new c("USB device is not a supported T48/T56/T76 programmer.", "UnsupportedProgrammer");
	if (e.isClosed) throw new c("The programmer connection is closed.", "WebUSBLifecycleFailed");
}
function J(e, t, n) {
	e === void 0 || typeof e == "string" && t.includes(e) || Y(`${n} is invalid`);
}
function ua(e, t) {
	for (let n of t) e[n] !== void 0 && typeof e[n] != "boolean" && Y(`${n} must be a boolean`);
}
function da(e, t) {
	e !== void 0 && (typeof e != "number" || !Number.isInteger(e) || e < 0 || e > 255) && Y(`${t} must be an integer from 0 to 255`);
}
function Y(e) {
	throw new c(e, "InvalidInput");
}
function X(e) {
	if (e?.aborted) throw new c("Operation aborted.", "OperationAborted");
}
async function Z(e) {
	return oi.tryPromise({
		try: e,
		catch: i
	});
}
function eo(e) {
	return oi.try({
		try: e,
		catch: i
	});
}
function Q(e) {
	if (e.isErr()) throw e.error;
	return e.value;
}
async function $(e, t) {
	try {
		await t();
	} catch (t) {
		throw new c(`Failed to ${e}.`, "WebUSBLifecycleFailed", t);
	}
}
export { si as BrowserXgecuWebUSB, ue as WasmBridge, F as WebUSBProgrammerConnection, x as WebUSBTransferError, nt as WebUSBUnavailableError, c as XgecuWebUSBError, e as createAlgorithmXmlProvider, ci as createProgrammer, I as performWebUSBTransfer };

//# sourceMappingURL=index.js.map