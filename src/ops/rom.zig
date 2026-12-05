// SPDX-License-Identifier: Apache-2.0

const std = @import("std");
const catalog = @import("../catalog/catalog.zig");
const model = @import("../core/model.zig");
const capabilities = @import("../programmer/capabilities.zig");
const session = @import("../programmer/session.zig");
const protocol_bytes = @import("../programmer/protocol_bytes.zig");
const protocol = @import("../programmer/protocol.zig");
const t48 = @import("../programmer/t48.zig");
const t76 = @import("../programmer/t76.zig");
const transport_mod = @import("../programmer/transport.zig");

pub const Error = catalog.Error || protocol.Error || error{
    ProgrammerMismatch,
    UnsupportedProgrammer,
    ChipIdMismatch,
    VerifyFailed,
    InputEmpty,
    EraseUnsupported,
    TargetNotBlank,
    PinCheckUnavailable,
    ProtectionUnsupported,
    InvalidAlgorithm,
    VerifyRequired,
};

pub const PinCheckResult = struct {
    checked_pins: []u8,
    bad_pins: []u8,

    pub fn deinit(self: PinCheckResult, allocator: std.mem.Allocator) void {
        allocator.free(self.checked_pins);
        allocator.free(self.bad_pins);
    }

    pub fn passed(self: PinCheckResult) bool {
        return self.bad_pins.len == 0;
    }
};

pub const ReadOptions = struct {
    programmer: model.Programmer = .auto,
    memory: model.MemoryKind = .code,
    skip_id_check: bool = false,
    continue_on_id_mismatch: bool = false,
    t56_algorithm: ?[]const u8 = null,
    t76_algorithm: ?[]const u8 = null,
};

pub const WriteOptions = struct {
    programmer: model.Programmer = .auto,
    memory: model.MemoryKind = .code,
    erase: bool = true,
    erase_num_fuses: u8 = 0,
    erase_pld: u8 = 0,
    verify: bool = true,
    skip_id_check: bool = false,
    continue_on_id_mismatch: bool = false,
    unprotect_before: bool = false,
    protect_after: bool = false,
    t56_algorithm: ?[]const u8 = null,
    t76_algorithm: ?[]const u8 = null,
};

pub fn deviceList(allocator: std.mem.Allocator, query: ?[]const u8, programmer: model.Programmer, limit: usize) ![]catalog.DeviceSummary {
    return catalog.list(allocator, query, programmer, limit);
}

pub fn checkPinContacts(
    allocator: std.mem.Allocator,
    trans: transport_mod.Transport,
    device_name: []const u8,
    requested_programmer: model.Programmer,
) Error!PinCheckResult {
    const info = try openSupportedSession(trans, requested_programmer);
    if (!capabilities.forProgrammer(info.programmer).?.supports_pin_check) return Error.PinCheckUnavailable;
    const device = try catalog.find(device_name, info.programmer);
    const map = device.pin_check orelse return Error.PinCheckUnavailable;
    const package = model.decodePackageDetails(device.package_details_raw);
    if (package.pin_count == 0 or package.pin_count > protocol_bytes.packet.main_zif_pin_count or package.pin_count % 2 != 0) return Error.PinCheckUnavailable;
    for (map.gnd_pins) |zif_pin| _ = try devicePinNumber(zif_pin, package.pin_count);
    for (map.mask) |zif_pin| _ = try devicePinNumber(zif_pin, package.pin_count);

    const read = try t48.checkPinContacts(trans, map.gnd_pins);
    const checked_pins = try allocator.alloc(u8, map.mask.len);
    errdefer allocator.free(checked_pins);
    var bad: std.ArrayListUnmanaged(u8) = .empty;
    errdefer bad.deinit(allocator);

    for (map.mask, 0..) |zif_pin, index| {
        const device_pin = try devicePinNumber(zif_pin, package.pin_count);
        checked_pins[index] = device_pin;
        if (read.high & (@as(u64, 1) << @intCast(zif_pin - 1)) == 0) try bad.append(allocator, device_pin);
    }
    return .{
        .checked_pins = checked_pins,
        .bad_pins = try bad.toOwnedSlice(allocator),
    };
}

pub fn readROM(
    allocator: std.mem.Allocator,
    trans: transport_mod.Transport,
    device_name: []const u8,
    options: ReadOptions,
) Error![]u8 {
    const info = try openSupportedSession(trans, options.programmer);
    var transaction = RomTransaction{ .programmer = info.programmer, .trans = trans };
    return readInSession(allocator, &transaction, device_name, options) catch |err| {
        transaction.abort(err);
        return err;
    };
}

fn readInSession(allocator: std.mem.Allocator, transaction: *RomTransaction, device_name: []const u8, options: ReadOptions) Error![]u8 {
    const programmer = transaction.programmer;
    const trans = transaction.trans;
    const device = try catalog.find(device_name, programmer);
    const size = memorySize(device, options.memory);
    if (size == 0 or (programmer == .t76 and options.memory != .code)) return Error.EmptyMemoryRegion;
    const descriptor = device.descriptor(programmer);
    if (programmer == .t76 and !t76.readFits(descriptor.code_memory_size, descriptor.read_buffer_size, size)) return error.Io;
    const algorithm = algorithmBytes(programmer, options.t56_algorithm, options.t76_algorithm);
    try validateAlgorithm(device, programmer, algorithm);

    var out = try allocator.alloc(u8, size);
    errdefer allocator.free(out);

    const ctx = try transaction.begin(allocator, descriptor, algorithm);
    defer ctx.deinit(allocator);

    const check_id = shouldCheckChipId(device, .{
        .skip = options.skip_id_check,
        .continue_on_mismatch = options.continue_on_id_mismatch,
    });
    try checkChipId(programmer, trans, device, .{
        .skip = options.skip_id_check,
        .continue_on_mismatch = options.continue_on_id_mismatch,
    });
    if (check_id) {
        try transaction.restart(descriptor);
    }

    var offset: usize = 0;
    const chunk_size = readChunkSize(programmer, descriptor);
    while (offset < out.len) {
        const len = @min(chunk_size, out.len - offset);
        try protocol.readBlock(programmer, trans, descriptor, options.memory, @intCast(offset), out.len, out[offset .. offset + len]);
        try checkReadStatus(programmer, trans);
        offset += len;
    }
    try transaction.finish();
    return out;
}

pub fn writeROM(
    allocator: std.mem.Allocator,
    trans: transport_mod.Transport,
    device_name: []const u8,
    data: []const u8,
    options: WriteOptions,
) Error!void {
    if (data.len == 0) return Error.InputEmpty;
    const info = try openSupportedSession(trans, options.programmer);
    var transaction = RomTransaction{ .programmer = info.programmer, .trans = trans };
    return writeInSession(allocator, &transaction, device_name, data, options) catch |err| {
        transaction.abort(err);
        return err;
    };
}

fn writeInSession(allocator: std.mem.Allocator, transaction: *RomTransaction, device_name: []const u8, data: []const u8, options: WriteOptions) Error!void {
    const programmer = transaction.programmer;
    const trans = transaction.trans;
    try validateWritePolicy(programmer, options);
    const device = try catalog.find(device_name, programmer);
    const size = memorySize(device, options.memory);
    if (size == 0 or (programmer == .t76 and options.memory != .code)) return Error.EmptyMemoryRegion;
    if (data.len > size) return Error.InputTooLarge;
    if (options.erase and options.memory != .code) return Error.InputTooLarge;
    if (options.erase and data.len != size) return Error.InputTooLarge;
    if (options.erase and !device.can_erase) return Error.EraseUnsupported;
    const flags = model.decodeFlags(device.flags_raw, device.voltages_raw, device.chip_info, device.protocol_id);
    if (options.unprotect_before and !flags.off_protect_before) return Error.ProtectionUnsupported;
    if (options.protect_after and !flags.protect_after) return Error.ProtectionUnsupported;
    const algorithm = algorithmBytes(programmer, options.t56_algorithm, options.t76_algorithm);
    try validateAlgorithm(device, programmer, algorithm);

    const descriptor = device.descriptor(programmer);
    // The blank check and the write frames use scratch space at different
    // stages. Reserve both before BEGIN so programming cannot run out after erase.
    const blank_len = if (options.erase or device.requiresBlankBeforeWrite()) readChunkSize(programmer, descriptor) else 0;
    if (programmer == .t76) {
        if (blank_len != 0 and !t76.readFits(descriptor.code_memory_size, descriptor.read_buffer_size, size)) return error.Io;
        if (options.verify and !t76.readFits(descriptor.code_memory_size, descriptor.read_buffer_size, data.len)) return error.Io;
    }
    const write_frame_len = writeFrameSize(programmer, descriptor, data.len);
    const scratch = try allocator.alloc(u8, @max(blank_len, write_frame_len));
    defer allocator.free(scratch);
    var frame_storage = std.heap.FixedBufferAllocator.init(scratch);
    // Reserve readback storage before BEGIN so an allocation failure cannot
    // leave a programmed target without the requested verification pass.
    const verify_buffer = if (options.verify) try allocator.alloc(u8, data.len) else null;
    defer if (verify_buffer) |buffer| allocator.free(buffer);
    const ctx = try transaction.begin(allocator, descriptor, algorithm);
    defer ctx.deinit(allocator);

    const chip_id_policy = ChipIdPolicy{
        .skip = options.skip_id_check,
        .continue_on_mismatch = options.continue_on_id_mismatch,
    };
    const check_id = shouldCheckChipId(device, chip_id_policy);
    try checkChipId(programmer, trans, device, chip_id_policy);

    if (check_id) {
        try transaction.restart(descriptor);
    }
    // T76 firmware requires protected parallel targets to be unprotected before
    // erase, then started in a fresh transaction. The vendor software does this
    // regardless of the generic unprotect option.
    const t76_unprotected_early = programmer == .t76 and flags.off_protect_before;
    if (t76_unprotected_early) {
        try protectOff(programmer, trans);
        try transaction.restart(descriptor);
    }
    if (options.erase) {
        try protocol.erase(programmer, trans, options.erase_num_fuses, options.erase_pld);
        try transaction.restart(descriptor);
    }

    if (blank_len != 0) {
        try ensureBlank(programmer, trans, device, descriptor, options.memory, size, scratch[0..blank_len]);
        try transaction.restart(descriptor);
    }

    if (options.unprotect_before and !t76_unprotected_early) {
        try protectOff(programmer, trans);
        if (capabilities.forProgrammer(programmer).?.status_after_protection) try checkProgrammerStatus(programmer, trans);
    }

    var offset: usize = 0;
    const chunk_size = @max(@as(usize, descriptor.write_buffer_size), 1);
    while (offset < data.len) {
        const len = @min(chunk_size, data.len - offset);
        try protocol.writeBlock(frame_storage.allocator(), programmer, trans, descriptor, options.memory, @intCast(offset), data.len, data[offset .. offset + len]);
        if (capabilities.forProgrammer(programmer).?.status_after_write_block) {
            const status = try protocol.requestStatus(programmer, trans);
            if (status.overcurrent != 0) return Error.Overcurrent;
            if (status.error_code != 0) return Error.ProgrammerStatusError;
        }
        offset += len;
    }

    if (options.verify) {
        try transaction.restart(descriptor);
        const actual = verify_buffer.?;
        offset = 0;
        const read_chunk = readChunkSize(programmer, descriptor);
        while (offset < actual.len) {
            const len = @min(read_chunk, actual.len - offset);
            try protocol.readBlock(programmer, trans, descriptor, options.memory, @intCast(offset), actual.len, actual[offset .. offset + len]);
            try checkReadStatus(programmer, trans);
            offset += len;
        }
        if (!std.mem.eql(u8, data, actual)) return Error.VerifyFailed;
    }
    if (options.protect_after) {
        try protectOn(programmer, trans);
        if (capabilities.forProgrammer(programmer).?.status_after_protection) try checkProgrammerStatus(programmer, trans);
    }
    try transaction.finish();
}

const RomTransaction = struct {
    programmer: model.Programmer,
    trans: transport_mod.Transport,
    state: enum { idle, active } = .idle,

    fn begin(self: *RomTransaction, allocator: std.mem.Allocator, descriptor: t48.Device, algorithm: ?[]const u8) Error!protocol.BeginContext {
        const ctx = try protocol.begin(allocator, self.programmer, self.trans, descriptor, algorithm);
        self.state = .active;
        return ctx;
    }

    fn restart(self: *RomTransaction, descriptor: t48.Device) Error!void {
        try protocol.end(self.programmer, self.trans);
        // beginLoaded owns cleanup of its attempted BEGIN, including the
        // loaded T76 FPGA. Resume ownership only after it succeeds.
        self.state = .idle;
        try protocol.beginLoaded(self.programmer, self.trans, descriptor);
        self.state = .active;
    }

    fn finish(self: *RomTransaction) Error!void {
        try protocol.end(self.programmer, self.trans);
        self.state = .idle;
        if (capabilities.forProgrammer(self.programmer).?.reset_fpga_after_operation) try finishFpgaReset(self.trans);
    }

    fn abort(self: *RomTransaction, reason: Error) void {
        // Both errors already closed the link at the point of uncertain framing.
        if (self.state == .idle or reason == error.T56WriteInterrupted or reason == error.T76ReplyUncertain) return;
        var clean = true;
        protocol.end(self.programmer, self.trans) catch {
            clean = false;
        };
        if (capabilities.forProgrammer(self.programmer).?.reset_fpga_after_operation) t76.resetFpga(self.trans) catch {
            clean = false;
        };
        self.state = .idle;
        if (!clean) self.trans.close();
    }
};

fn finishFpgaReset(trans: transport_mod.Transport) Error!void {
    // Retrying could mistake the first reset's queued reply for the retry's.
    t76.resetFpga(trans) catch |err| {
        trans.close();
        return err;
    };
}

fn openSupportedSession(trans: transport_mod.Transport, requested: model.Programmer) Error!session.SystemInfo {
    const info = try session.getSystemInfo(trans);
    switch (info.programmer) {
        .t48, .t56, .t76 => {},
        else => return Error.UnsupportedProgrammer,
    }
    if (info.status == .bootloader) return Error.ProgrammerInBootloader;
    if (requested != .auto and requested != info.programmer) return Error.ProgrammerMismatch;
    return info;
}

const ChipIdPolicy = struct {
    skip: bool,
    continue_on_mismatch: bool,
};

fn checkChipId(programmer: model.Programmer, trans: transport_mod.Transport, device: catalog.DeviceRecord, policy: ChipIdPolicy) Error!void {
    if (!shouldCheckChipId(device, policy)) return;
    const actual = try protocol.getChipId(programmer, trans, device.chip_id_bytes_count);
    if (!actual.matches(device.chip_id) and !policy.continue_on_mismatch) return Error.ChipIdMismatch;
}

fn shouldCheckChipId(device: catalog.DeviceRecord, policy: ChipIdPolicy) bool {
    return !policy.skip and device.chip_id != 0 and device.chip_id_bytes_count != 0;
}

fn ensureBlank(
    programmer: model.Programmer,
    trans: transport_mod.Transport,
    device: catalog.DeviceRecord,
    descriptor: t48.Device,
    memory: model.MemoryKind,
    size: usize,
    buffer: []u8,
) Error!void {
    std.debug.assert(buffer.len != 0);
    var offset: usize = 0;
    while (offset < size) {
        const len = @min(buffer.len, size - offset);
        try protocol.readBlock(programmer, trans, descriptor, memory, @intCast(offset), size, buffer[0..len]);
        try checkReadStatus(programmer, trans);
        for (buffer[0..len]) |byte| {
            if (byte != device.blank_value) return Error.TargetNotBlank;
        }
        offset += len;
    }
}

fn memorySize(device: catalog.DeviceRecord, memory: model.MemoryKind) usize {
    return switch (memory) {
        .code => device.code_memory_size,
        .data => device.data_memory_size,
        .user => device.data_memory2_size,
    };
}

fn algorithmBytes(programmer: model.Programmer, t56_algorithm: ?[]const u8, t76_algorithm: ?[]const u8) ?[]const u8 {
    return switch (programmer) {
        .t56 => t56_algorithm,
        .t76 => t76_algorithm,
        else => null,
    };
}

fn validateAlgorithm(device: catalog.DeviceRecord, programmer: model.Programmer, algorithm: ?[]const u8) Error!void {
    const requirement = device.algorithmFor(programmer) orelse {
        if (capabilities.forProgrammer(programmer)) |value| {
            if (value.requires_algorithm) return Error.AlgorithmUnavailable;
        }
        return;
    };
    const bytes = algorithm orelse return Error.AlgorithmUnavailable;
    if (bytes.len != requirement.size) return Error.InvalidAlgorithm;
    var digest: [32]u8 = undefined;
    std.crypto.hash.sha2.Sha256.hash(bytes, &digest, .{});
    if (!std.mem.eql(u8, &digest, &requirement.sha256)) return Error.InvalidAlgorithm;
}

fn devicePinNumber(zif_pin: u8, package_pins: u8) Error!u8 {
    if (zif_pin == 0 or zif_pin > protocol_bytes.packet.main_zif_pin_count) return Error.PinCheckUnavailable;
    const half = package_pins / 2;
    const gap = protocol_bytes.packet.main_zif_pin_count - package_pins;
    const device_pin = if (zif_pin <= half)
        zif_pin
    else if (zif_pin > protocol_bytes.packet.main_zif_pin_count - half)
        zif_pin - gap
    else
        return Error.PinCheckUnavailable;
    if (device_pin == 0 or device_pin > package_pins) return Error.PinCheckUnavailable;
    return device_pin;
}

fn readChunkSize(programmer: model.Programmer, descriptor: t48.Device) usize {
    const descriptor_chunk = @max(@as(usize, descriptor.read_buffer_size), 1);
    return if (programmer == .t56)
        @min(descriptor_chunk, protocol_bytes.packet.t56_read_payload_max)
    else
        descriptor_chunk;
}

fn writeFrameSize(programmer: model.Programmer, descriptor: t48.Device, image_len: usize) usize {
    return switch (programmer) {
        .t48 => descriptor.write_buffer_size,
        .t76 => protocol_bytes.packet.t76_code_frame_header_len + @min(image_len, @as(usize, descriptor.write_buffer_size)),
        else => 0,
    };
}

fn checkReadStatus(programmer: model.Programmer, trans: transport_mod.Transport) Error!void {
    if (!capabilities.forProgrammer(programmer).?.status_after_read_block) return;
    try checkProgrammerStatus(programmer, trans);
}

fn validateWritePolicy(programmer: model.Programmer, options: WriteOptions) Error!void {
    const value = capabilities.forProgrammer(programmer) orelse return Error.UnsupportedProgrammer;
    if (value.requires_verified_write and !options.verify) return Error.VerifyRequired;
}

fn checkProgrammerStatus(programmer: model.Programmer, trans: transport_mod.Transport) Error!void {
    const status = try protocol.requestStatus(programmer, trans);
    if (status.overcurrent != 0) return Error.Overcurrent;
    if (status.error_code != 0) return Error.ProgrammerStatusError;
}

fn protectOff(programmer: model.Programmer, trans: transport_mod.Transport) Error!void {
    return switch (programmer) {
        .t48 => @import("../programmer/t48.zig").protectOff(trans),
        .t56 => @import("../programmer/t56.zig").protectOff(trans),
        .t76 => @import("../programmer/t76.zig").protectOff(trans),
        else => Error.UnsupportedProgrammer,
    };
}

fn protectOn(programmer: model.Programmer, trans: transport_mod.Transport) Error!void {
    return switch (programmer) {
        .t48 => @import("../programmer/t48.zig").protectOn(trans),
        .t56 => @import("../programmer/t56.zig").protectOn(trans),
        .t76 => @import("../programmer/t76.zig").protectOn(trans),
        else => Error.UnsupportedProgrammer,
    };
}

test "deviceList exposes catalog summaries" {
    const found = try deviceList(std.testing.allocator, "AT28", .t48, 5);
    defer std.testing.allocator.free(found);
    try std.testing.expectEqual(@as(usize, 2), found.len);
    try std.testing.expectEqual(@as(u32, 8192), found[0].code_memory_size);
    try std.testing.expectEqual(@as(u32, 32768), found[1].code_memory_size);
    try std.testing.expect(found[0].supports_unprotect);
    try std.testing.expect(found[0].supports_protect);
    try std.testing.expect(found[0].supports_pin_check);
    try std.testing.expect(!found[1].supports_pin_check);
}

test "checkPinContacts reports T48 device pin numbers" {
    try std.testing.expectError(Error.PinCheckUnavailable, devicePinNumber(15, 28));

    var response: [protocol_bytes.packet.system_info_response_len]u8 = @splat(0xff);
    response[4] = 1;
    response[5] = 2;
    response[6] = 7;
    response[1] = 0;
    response[8] &= ~@as(u8, 0x02);
    var fake = transport_mod.FakeTransport.init(std.testing.allocator, &response);
    defer fake.deinit();

    const result = try checkPinContacts(std.testing.allocator, fake.transport(), "AT28C64B", .t48);
    defer result.deinit(std.testing.allocator);
    try std.testing.expect(!result.passed());
    try std.testing.expectEqualSlices(u8, &.{2}, result.bad_pins);
    try std.testing.expectEqual(@as(u8, 2), result.checked_pins[0]);
    try std.testing.expectEqual(@as(u8, 28), result.checked_pins[result.checked_pins.len - 1]);
}

test "writeROM rejects unsupported protection commands before a transaction" {
    var response: [80]u8 = @splat(0);
    response[4] = 1;
    response[6] = 7;
    var fake = transport_mod.FakeTransport.init(std.testing.allocator, &response);
    defer fake.deinit();
    const data: [8192]u8 = @splat(0xff);

    try std.testing.expectError(Error.ProtectionUnsupported, writeROM(std.testing.allocator, fake.transport(), "M27C64A", &data, .{
        .programmer = .t48,
        .erase = false,
        .unprotect_before = true,
    }));
    try std.testing.expectEqual(@as(usize, protocol_bytes.packet.system_info_request_len), fake.sent.items.len);
}

test "readROM uses session, begin transaction, and chunked reads" {
    var response: [80]u8 = @splat(0);
    response[4] = 1;
    response[5] = 2;
    response[6] = 7;
    @memcpy(response[8..24], "2026-07-04......");
    response[12] = 0;
    @memcpy(response[24..32], "T48CODE!");
    @memcpy(response[32..54], "SERIAL-T48-00000000000");
    var payload: [8192]u8 = @splat(0xaa);
    var fake = transport_mod.FakeTransport.init(std.testing.allocator, &response);
    fake.payload_response = &payload;
    defer fake.deinit();

    const bytes = try readROM(std.testing.allocator, fake.transport(), "AT28C64B", .{ .programmer = .t48, .skip_id_check = true });
    defer std.testing.allocator.free(bytes);
    try std.testing.expectEqual(@as(usize, 8192), bytes.len);
    try std.testing.expectEqual(@as(u8, 0xaa), bytes[0]);
}

test "writeROM rejects empty data before touching transport" {
    var fake = transport_mod.FakeTransport.init(std.testing.allocator, &.{});
    defer fake.deinit();

    try std.testing.expectError(Error.InputEmpty, writeROM(std.testing.allocator, fake.transport(), "AT28C64B", &.{}, .{ .programmer = .t48 }));
    try std.testing.expectEqual(@as(usize, 0), fake.sent.items.len);
}

test "T56 read chunk size is capped to protocol payload window" {
    var descriptor = catalog.devices[0].descriptor(.t56);
    descriptor.read_buffer_size = 512;
    try std.testing.expectEqual(@as(usize, protocol_bytes.packet.t56_read_payload_max), readChunkSize(.t56, descriptor));
    try std.testing.expectEqual(@as(usize, 512), readChunkSize(.t48, descriptor));
}

test "T56 native reads poll status and T76 verified writes are mandatory" {
    var response: [protocol_bytes.packet.status_len]u8 = @splat(0);
    response[0] = 1;
    var fake = transport_mod.FakeTransport.init(std.testing.allocator, &response);
    defer fake.deinit();

    try std.testing.expectError(Error.ProgrammerStatusError, checkReadStatus(.t56, fake.transport()));
    try std.testing.expectEqual(protocol_bytes.command.request_status, fake.sent.items[0]);
    try validateWritePolicy(.t48, .{ .verify = false });
    try validateWritePolicy(.t56, .{ .verify = false });
    try std.testing.expectError(Error.VerifyRequired, validateWritePolicy(.t76, .{ .verify = false }));
    try validateWritePolicy(.t76, .{ .verify = true });
}

test "readROM reports chip ID mismatch before reading payload" {
    var response: [80]u8 = @splat(0);
    response[4] = 1;
    response[5] = 2;
    response[6] = 7;
    @memcpy(response[8..24], "2026-07-04......");
    response[12] = 0;
    @memcpy(response[24..32], "T48CODE!");
    @memcpy(response[32..54], "SERIAL-T48-00000000000");
    var fake = transport_mod.FakeTransport.init(std.testing.allocator, &response);
    defer fake.deinit();

    try std.testing.expectError(Error.ChipIdMismatch, readROM(std.testing.allocator, fake.transport(), "M27C64A@DIP28", .{ .programmer = .t48 }));
    try std.testing.expectEqual(@as(usize, 0), fake.payload_sent.items.len);
}

test "unknown chip ID formats cannot satisfy the ROM ID check" {
    const response = [_]u8{ 0xff, 0, 0x9b, 0x08 };
    for ([_]model.Programmer{ .t48, .t56 }) |programmer| {
        const device = try catalog.find("M27C64A", programmer);
        var fake = transport_mod.FakeTransport.init(std.testing.allocator, &response);
        defer fake.deinit();
        try std.testing.expectError(Error.ChipIdMismatch, checkChipId(programmer, fake.transport(), device, .{ .skip = false, .continue_on_mismatch = false }));
    }
}

test "writeROM uses T48 write status and accepts all logical verify bytes in a short packet" {
    var response: [80]u8 = @splat(0);
    response[4] = 1;
    response[5] = 2;
    response[6] = 7;
    @memcpy(response[8..24], "2026-07-04......");
    response[12] = 0;
    @memcpy(response[24..32], "T48CODE!");
    @memcpy(response[32..54], "SERIAL-T48-00000000000");
    const write_data = [_]u8{ 0x12, 0x34, 0x56, 0x78 };
    var fake = transport_mod.FakeTransport.init(std.testing.allocator, &response);
    fake.payload_response = &write_data;
    defer fake.deinit();

    try writeROM(std.testing.allocator, fake.transport(), "AT28C64B", &write_data, .{ .programmer = .t48, .erase = false, .skip_id_check = true });

    try std.testing.expect(std.mem.indexOfScalar(u8, fake.sent_frame_heads.items, protocol_bytes.command.write_code) != null);
    try std.testing.expect(std.mem.indexOfScalar(u8, fake.sent_frame_heads.items, protocol_bytes.command.read_code) != null);
    try std.testing.expectEqualSlices(u8, &write_data, fake.payload_sent.items[0..write_data.len]);
    try std.testing.expect(std.mem.allEqual(u8, fake.payload_sent.items[write_data.len..], 0));
    try std.testing.expectEqual(protocol_bytes.command.end_transaction, fake.sent.items[93]);
    try std.testing.expectEqual(protocol_bytes.command.begin_transaction, fake.sent.items[101]);
    try std.testing.expectEqual(protocol_bytes.command.read_code, fake.sent.items[173]);
    try std.testing.expectEqual(protocol_bytes.packet.t48_min_read_payload_len, fake.last_read_payload_len);
}

test "writeROM reports verify mismatch for T48" {
    var response: [80]u8 = @splat(0);
    response[4] = 1;
    response[5] = 2;
    response[6] = 7;
    @memcpy(response[8..24], "2026-07-04......");
    response[12] = 0;
    @memcpy(response[24..32], "T48CODE!");
    @memcpy(response[32..54], "SERIAL-T48-00000000000");
    var verify_payload: [protocol_bytes.packet.t48_min_read_payload_len]u8 = @splat(0xff);
    var data = [_]u8{ 0x12, 0x34, 0x56, 0x78 };
    var fake = transport_mod.FakeTransport.init(std.testing.allocator, &response);
    fake.payload_response = &verify_payload;
    defer fake.deinit();

    try std.testing.expectError(Error.VerifyFailed, writeROM(std.testing.allocator, fake.transport(), "AT28C64B", &data, .{ .programmer = .t48, .erase = false, .skip_id_check = true }));
}

test "writeROM rejects partial data before an erase transaction" {
    var response: [80]u8 = @splat(0);
    response[4] = 1;
    response[6] = 7;
    var fake = transport_mod.FakeTransport.init(std.testing.allocator, &response);
    defer fake.deinit();

    try std.testing.expectError(Error.InputTooLarge, writeROM(std.testing.allocator, fake.transport(), "AT28C64B", &.{0xaa}, .{ .programmer = .t48 }));
    try std.testing.expectEqual(@as(usize, protocol_bytes.packet.system_info_request_len), fake.sent.items.len);
}

test "writeROM rejects electrical erase for UV EPROM before begin transaction" {
    var response: [80]u8 = @splat(0);
    response[4] = 1;
    response[6] = 7;
    var data: [8192]u8 = @splat(0xff);
    var fake = transport_mod.FakeTransport.init(std.testing.allocator, &response);
    defer fake.deinit();

    try std.testing.expectError(
        Error.EraseUnsupported,
        writeROM(std.testing.allocator, fake.transport(), "M27C64A@DIP28", &data, .{ .programmer = .t48 }),
    );
    try std.testing.expectEqual(@as(usize, protocol_bytes.packet.system_info_request_len), fake.sent.items.len);
}

test "writeROM rejects a nonblank UV EPROM before programming" {
    var response: [80]u8 = @splat(0);
    response[4] = 1;
    response[6] = 7;
    var target: [8192]u8 = @splat(0xff);
    target[0] = 0;
    var data: [8192]u8 = @splat(0xaa);
    var fake = transport_mod.FakeTransport.init(std.testing.allocator, &response);
    fake.payload_response = &target;
    defer fake.deinit();

    try std.testing.expectError(
        Error.TargetNotBlank,
        writeROM(std.testing.allocator, fake.transport(), "M27C64A@DIP28", &data, .{
            .programmer = .t48,
            .erase = false,
            .skip_id_check = true,
        }),
    );
    try std.testing.expect(std.mem.indexOfScalar(u8, fake.sent_frame_heads.items, protocol_bytes.command.read_code) != null);
    try std.testing.expect(std.mem.indexOfScalar(u8, fake.sent_frame_heads.items, protocol_bytes.command.write_code) == null);
}

test "writeROM blank-checks an electrically erased target before programming" {
    var response: [80]u8 = @splat(0);
    response[4] = 1;
    response[6] = 7;
    var target: [8192]u8 = @splat(0xff);
    target[0] = 0;
    var data: [8192]u8 = @splat(0xaa);
    var fake = transport_mod.FakeTransport.init(std.testing.allocator, &response);
    fake.payload_response = &target;
    defer fake.deinit();

    try std.testing.expectError(
        Error.TargetNotBlank,
        writeROM(std.testing.allocator, fake.transport(), "AT28C64B", &data, .{
            .programmer = .t48,
            .skip_id_check = true,
        }),
    );
    try std.testing.expect(std.mem.indexOfScalar(u8, fake.sent_frame_heads.items, protocol_bytes.command.erase) != null);
    try std.testing.expect(std.mem.indexOfScalar(u8, fake.sent_frame_heads.items, protocol_bytes.command.read_code) != null);
    try std.testing.expect(std.mem.indexOfScalar(u8, fake.sent_frame_heads.items, protocol_bytes.command.write_code) == null);
}

test "writeROM blank-checks Winbond EPROMs even for a no-erase prefix write" {
    for ([_]bool{ false, true }) |blank| {
        var response: [80]u8 = @splat(0);
        response[4] = 1;
        response[6] = 7;
        const target: [1024]u8 = @splat(if (blank) 0xff else 0x00);
        const data: [128]u8 = @splat(0xff);
        var fake = transport_mod.FakeTransport.init(std.testing.allocator, &response);
        fake.payload_response = &target;
        defer fake.deinit();
        const result = writeROM(std.testing.allocator, fake.transport(), "W27C257", &data, .{
            .programmer = .t48,
            .erase = false,
            .skip_id_check = true,
        });
        if (blank) {
            try result;
            try std.testing.expectEqual(@as(usize, 33), fake.read_payload_calls);
            try std.testing.expectEqual(@as(usize, 1), fake.write_payload_calls);
        } else {
            try std.testing.expectError(Error.TargetNotBlank, result);
            try std.testing.expectEqual(@as(usize, 0), fake.write_payload_calls);
        }
    }
}

test "writeROM allocates blank-check storage before electrical erase" {
    var response: [80]u8 = @splat(0);
    response[4] = 1;
    response[6] = 7;
    var data: [8192]u8 = @splat(0xaa);
    var fake = transport_mod.FakeTransport.init(std.testing.allocator, &response);
    defer fake.deinit();
    var storage: [0]u8 = .{};
    var fixed = std.heap.FixedBufferAllocator.init(&storage);

    try std.testing.expectError(
        error.OutOfMemory,
        writeROM(fixed.allocator(), fake.transport(), "AT28C64B", &data, .{
            .programmer = .t48,
            .skip_id_check = true,
        }),
    );
    try std.testing.expect(std.mem.indexOfScalar(u8, fake.sent_frame_heads.items, protocol_bytes.command.erase) == null);
    try std.testing.expect(std.mem.indexOfScalar(u8, fake.sent_frame_heads.items, protocol_bytes.command.write_code) == null);
}

test "writeROM allocates verification storage before begin transaction" {
    var response: [80]u8 = @splat(0);
    response[4] = 1;
    response[6] = 7;
    var fake = transport_mod.FakeTransport.init(std.testing.allocator, &response);
    defer fake.deinit();
    var data: [4]u8 = @splat(0xaa);
    var storage: [0]u8 = .{};
    var fixed = std.heap.FixedBufferAllocator.init(&storage);

    try std.testing.expectError(
        error.OutOfMemory,
        writeROM(fixed.allocator(), fake.transport(), "AT28C64B", &data, .{
            .programmer = .t48,
            .erase = false,
            .skip_id_check = true,
        }),
    );
    try std.testing.expectEqual(@as(usize, protocol_bytes.packet.system_info_request_len), fake.sent.items.len);
    try std.testing.expect(std.mem.indexOfScalar(u8, fake.sent_frame_heads.items, protocol_bytes.command.begin_transaction) == null);
    try std.testing.expect(std.mem.indexOfScalar(u8, fake.sent_frame_heads.items, protocol_bytes.command.write_code) == null);
}

test "T48 writes reuse frame storage after erase" {
    var response: [80]u8 = @splat(0);
    response[4] = 1;
    response[6] = 7;
    const data: [8192]u8 = @splat(0xff);
    var fake = transport_mod.FakeTransport.init(std.testing.allocator, &response);
    fake.payload_response = &data;
    defer fake.deinit();

    // Space for the 512-byte read frame and the 8 KiB verification image.
    // The 128-byte write frame fits in the read frame once blank checking ends.
    var storage: [512 + data.len]u8 = undefined;
    var fixed = std.heap.FixedBufferAllocator.init(&storage);
    try writeROM(fixed.allocator(), fake.transport(), "AT28C64B", &data, .{ .programmer = .t48 });
    try std.testing.expectEqual(@as(usize, 64), fake.write_payload_calls);
    try std.testing.expectEqual(@as(usize, 32), fake.read_payload_calls);
    try std.testing.expectEqualSlices(u8, &data, fake.payload_sent.items);
}

test "T76 write frames reuse reserved storage through the final partial page" {
    const descriptor = (try catalog.find("AT28C64B", .t76)).descriptor(.t76);
    const data = try std.testing.allocator.alloc(u8, @as(usize, descriptor.write_buffer_size) + 1);
    defer std.testing.allocator.free(data);
    @memset(data, 0x5a);
    const storage = try std.testing.allocator.alloc(u8, writeFrameSize(.t76, descriptor, data.len));
    defer std.testing.allocator.free(storage);
    var fixed = std.heap.FixedBufferAllocator.init(storage);
    var fake = transport_mod.FakeTransport.init(std.testing.allocator, &.{});
    defer fake.deinit();
    try protocol.writeBlock(fixed.allocator(), .t76, fake.transport(), descriptor, .code, 0, data.len, data[0..descriptor.write_buffer_size]);
    try protocol.writeBlock(fixed.allocator(), .t76, fake.transport(), descriptor, .code, descriptor.write_buffer_size, data.len, data[descriptor.write_buffer_size..]);
    try std.testing.expectEqual(@as(usize, 2), fake.write_payload_calls);
    try std.testing.expectEqual(data.len + 2 * protocol_bytes.packet.t76_code_frame_header_len, fake.payload_sent.items.len);
}

test "failed final T76 reset closes the link without retrying" {
    const ack: [protocol_bytes.packet.status_len]u8 = @splat(0);
    var fake = transport_mod.FakeTransport.init(std.testing.allocator, &ack);
    defer fake.deinit();
    var transaction = RomTransaction{ .programmer = .t76, .trans = fake.transport() };
    const descriptor = (try catalog.find("AT28C64B", .t76)).descriptor(.t76);
    const ctx = try transaction.begin(std.testing.allocator, descriptor, &.{0xaa});
    defer ctx.deinit(std.testing.allocator);
    const before = fake.sent_frame_heads.items.len;
    fake.fail_recv_call = fake.recv_calls + 1;
    try std.testing.expectError(error.Io, transaction.finish());
    transaction.abort(error.Io);
    try std.testing.expectEqualSlices(u8, &.{ protocol_bytes.command.end_transaction, protocol_bytes.command.write_bitstream }, fake.sent_frame_heads.items[before..]);
    try std.testing.expectEqual(@as(usize, 1), fake.close_count);
}

test "lost T76 reply during restart closes once and emits no commands after quarantine" {
    const ack: [protocol_bytes.packet.status_len]u8 = @splat(0);
    var fake = transport_mod.FakeTransport.init(std.testing.allocator, &ack);
    defer fake.deinit();
    var transaction = RomTransaction{ .programmer = .t76, .trans = fake.transport() };
    const descriptor = (try catalog.find("AT28C64B", .t76)).descriptor(.t76);
    const ctx = try transaction.begin(std.testing.allocator, descriptor, &.{0xaa});
    defer ctx.deinit(std.testing.allocator);
    const before = fake.sent_frame_heads.items.len;
    fake.fail_recv_call = fake.recv_calls + 1;
    try std.testing.expectError(error.T76ReplyUncertain, transaction.restart(descriptor));
    transaction.abort(error.T76ReplyUncertain);
    const op = protocol_bytes.command;
    try std.testing.expectEqualSlices(u8, &.{ op.end_transaction, op.begin_transaction, op.request_status, op.end_transaction, op.write_bitstream }, fake.sent_frame_heads.items[before..]);
    try std.testing.expectEqual(@as(usize, 1), fake.close_count);
}

test "a failed T76 BEGIN cleanup resets before quarantining the transport" {
    const op = protocol_bytes.command;
    var response: [protocol_bytes.packet.status_len]u8 = @splat(0);
    var fake = transport_mod.FakeTransport.init(std.testing.allocator, &response);
    defer fake.deinit();
    var transaction = RomTransaction{ .programmer = .t76, .trans = fake.transport() };
    const descriptor = (try catalog.find("AT28C64B", .t76)).descriptor(.t76);
    const ctx = try transaction.begin(std.testing.allocator, descriptor, &.{0xaa});
    defer ctx.deinit(std.testing.allocator);
    const before = fake.sent_frame_heads.items.len;
    response[0] = 1; // The restarted transaction returns a programmer error.
    fake.short_send_call = fake.send_calls + 4; // Its cleanup END is short.
    try std.testing.expectError(error.ProgrammerStatusError, transaction.restart(descriptor));
    transaction.abort(error.ProgrammerStatusError);
    try std.testing.expectEqualSlices(u8, &.{ op.end_transaction, op.begin_transaction, op.request_status, op.end_transaction, op.write_bitstream }, fake.sent_frame_heads.items[before..]);
    try std.testing.expectEqual(@as(usize, 1), fake.close_count);
    try std.testing.expectEqual(fake.send_calls_at_close, fake.send_calls);
}
