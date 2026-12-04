// SPDX-License-Identifier: Apache-2.0

const std = @import("std");
const endian = @import("../core/endian.zig");
const logic = @import("../core/logic.zig");
const logic_vector = @import("logic_vector.zig");
const model = @import("../core/model.zig");
const capabilities = @import("capabilities.zig");
const protocol_bytes = @import("protocol_bytes.zig");
const transport = @import("transport.zig");

const command = protocol_bytes.command;
const packet = protocol_bytes.packet;

pub const Error = transport.Error || logic.Error || std.mem.Allocator.Error || error{
    UnknownMemoryKind,
    Overcurrent,
    ProgrammerStatusError,
};

pub const Device = struct {
    protocol_id: u8,
    variant: u32,
    icsp: u8 = 0,
    voltages_raw: u32,
    chip_info: u32,
    pin_map: u32,
    data_memory_size: u32,
    data_memory2_size: u32,
    page_size: u32,
    pulse_delay: u32,
    code_memory_size: u32,
    package_details_raw: u32,
    read_buffer_size: u16,
    write_buffer_size: u16,
    flags_raw: u32,
    spi_clock: u8 = 0,
    can_adjust_clock: bool = false,
    i2c_address: u8 = 0,
    can_adjust_address: bool = false,
};

pub fn deviceFromProtocolInfo(info: anytype, icsp: u8, spi_clock: u8) Device {
    return .{
        .protocol_id = info.protocol_id,
        .variant = info.variant,
        .icsp = icsp,
        .voltages_raw = info.voltages_raw,
        .chip_info = info.chip_info,
        .pin_map = info.pin_map,
        .data_memory_size = info.data_memory_size,
        .data_memory2_size = info.data_memory2_size,
        .page_size = info.page_size,
        .pulse_delay = info.pulse_delay,
        .code_memory_size = info.code_memory_size,
        .package_details_raw = info.package_details_raw,
        .read_buffer_size = info.read_buffer_size,
        .write_buffer_size = info.write_buffer_size,
        .flags_raw = info.flags_raw,
        .spi_clock = spi_clock,
        .can_adjust_clock = info.can_adjust_clock,
    };
}

pub const Status = capabilities.Status;

pub const ChipId = struct {
    id_type: u8,
    value: u32,

    pub fn matches(self: ChipId, expected: u32) bool {
        return self.id_type >= 1 and self.id_type <= 5 and self.value == expected;
    }
};

pub const PinRead = struct {
    high: u64,
    overcurrent: u8,
};

pub const FuseKind = enum {
    user,
    config,
    lock,
};

pub const JedecRow = struct {
    data: []u8,
    size_bits: u8,
    row: u8,
    flags: u8,
    row_type: u8 = 0,
};

pub fn writeBeginPacket(out: *[packet.begin_len]u8, programmer: model.Programmer, device: Device) void {
    @memset(out, 0);
    out[0] = command.begin_transaction;
    out[1] = device.protocol_id;
    out[2] = @intCast(device.variant & 0xff);
    out[3] = device.icsp;
    endian.storeInt(out[4..6], device.voltages_raw, .little);
    out[6] = @intCast(device.chip_info & 0xff);
    out[7] = @intCast(device.pin_map & 0xff);
    endian.storeInt(out[8..10], device.data_memory_size, .little);
    endian.storeInt(out[10..12], device.page_size, .little);
    endian.storeInt(out[12..14], device.pulse_delay, .little);
    endian.storeInt(out[14..16], device.data_memory2_size, .little);
    endian.storeInt(out[16..20], device.code_memory_size, .little);
    out[20] = @intCast((device.voltages_raw >> 16) & 0xff);
    if (device.voltages_raw & 0xf0 == 0xf0) {
        out[22] = @intCast(device.voltages_raw & 0xff);
    } else {
        out[21] = @intCast(device.voltages_raw & 0x0f);
        out[22] = @intCast(device.voltages_raw & 0xf0);
    }
    if (device.voltages_raw & 0x80000000 != 0) out[22] = @intCast((device.voltages_raw >> 16) & 0x0f);
    if (device.can_adjust_clock) {
        if (programmer == .t48) out[24] = 1;
        out[28] = device.spi_clock;
    }
    endian.storeInt(out[40..44], device.package_details_raw, .little);
    endian.storeInt(out[44..46], device.read_buffer_size, .little);
    endian.storeInt(out[56..60], device.flags_raw, .little);
}

pub fn beginTransaction(trans: transport.Transport, device: Device) Error!void {
    var msg: [packet.begin_len]u8 = undefined;
    writeBeginPacket(&msg, .t48, device);

    errdefer trans.quarantineOnCleanupFailure(endTransaction(trans));
    try trans.send(&msg);
    const status = try requestStatus(trans);
    if (status.overcurrent != 0) return Error.Overcurrent;
    if (status.error_code != 0) return Error.ProgrammerStatusError;
}

pub fn endTransaction(trans: transport.Transport) Error!void {
    var msg = [_]u8{0} ** packet.short_command_len;
    msg[0] = command.end_transaction;
    try trans.send(&msg);
}

pub fn readBlock(trans: transport.Transport, kind: model.MemoryKind, address: u32, out: []u8) Error!void {
    if (out.len == 0 or out.len > std.math.maxInt(u16) or !validAddressRange(address, out.len)) return transport.Error.Io;

    var msg = [_]u8{0} ** packet.short_command_len;
    msg[0] = readCommand(kind);
    endian.storeInt(msg[2..4], out.len, .little);
    endian.storeInt(msg[4..8], address, .little);
    try trans.send(&msg);
    if (out.len < packet.t48_min_read_payload_len) {
        var frame: [packet.t48_min_read_payload_len]u8 = undefined;
        try trans.readPayloadAtLeast(&frame, 0, out.len);
        @memcpy(out, frame[0..out.len]);
    } else {
        try trans.readPayload(out, 0);
    }
}

pub fn writeBlock(allocator: std.mem.Allocator, trans: transport.Transport, device: Device, kind: model.MemoryKind, address: u32, data: []const u8) Error!void {
    if (data.len == 0 or data.len > device.write_buffer_size or !validAddressRange(address, data.len)) return transport.Error.Io;

    var msg = [_]u8{0} ** packet.short_command_len;
    msg[0] = writeCommand(kind);
    endian.storeInt(msg[2..4], data.len, .little);
    endian.storeInt(msg[4..8], address, .little);
    const payload_len = @max(@as(usize, device.write_buffer_size), data.len);
    const payload = try allocator.alloc(u8, payload_len);
    defer allocator.free(payload);
    @memset(payload, 0);
    @memcpy(payload[0..data.len], data);
    try trans.send(&msg);
    try trans.writePayload(payload, 0);
}

pub fn checkPinContacts(trans: transport.Transport, gnd_pins: []const u8) Error!PinRead {
    if (gnd_pins.len == 0) return transport.Error.Io;
    for (gnd_pins) |pin| try validateZifPin(pin);

    try resetPinDrivers(trans);
    var reset_needed = true;
    defer if (reset_needed) trans.quarantineOnCleanupFailure(resetPinDrivers(trans));

    try setInputPulldowns(trans);
    for (gnd_pins) |pin| try setPinOutput(trans, pin, true);
    const result = try readPins(trans);
    if (result.overcurrent != 0) return Error.Overcurrent;

    try resetPinDrivers(trans);
    reset_needed = false;
    return result;
}

pub fn writeResetPinDriversPacket(out: *[packet.pin_driver_len]u8) void {
    @memset(out, 0);
    out[0] = command.reset_pin_drivers;
}

pub fn writeSetInputPulldownsPacket(out: *[packet.pin_driver_len]u8) void {
    @memset(out, 0);
    out[0] = command.set_pulldowns;
}

fn validateZifPin(pin: u8) Error!void {
    if (pin == 0 or pin > packet.main_zif_pin_count) return transport.Error.Io;
}

pub fn writeSetPinOutputPacket(out: *[packet.short_command_len]u8, pin: u8, high: bool) Error!void {
    try validateZifPin(pin);
    @memset(out, 0);
    out[0] = command.set_pin_output;
    out[1] = @intFromBool(high);
    out[4] = pin - 1;
}

pub fn writeReadPinsPacket(out: *[packet.short_command_len]u8) void {
    @memset(out, 0);
    out[0] = command.read_pins;
}

pub fn parsePinRead(data: []const u8) Error!PinRead {
    if (data.len < packet.pin_read_min_len) return transport.Error.Io;
    return .{
        .high = endian.loadInt(data[8..packet.pin_read_min_len], .little),
        .overcurrent = data[1],
    };
}

fn resetPinDrivers(trans: transport.Transport) Error!void {
    var msg: [packet.pin_driver_len]u8 = undefined;
    writeResetPinDriversPacket(&msg);
    try trans.send(&msg);
}

fn setInputPulldowns(trans: transport.Transport) Error!void {
    var msg: [packet.pin_driver_len]u8 = undefined;
    writeSetInputPulldownsPacket(&msg);
    try trans.send(&msg);
}

fn setPinOutput(trans: transport.Transport, pin: u8, high: bool) Error!void {
    var msg: [packet.short_command_len]u8 = undefined;
    try writeSetPinOutputPacket(&msg, pin, high);
    try trans.send(&msg);
}

fn readPins(trans: transport.Transport) Error!PinRead {
    var request: [packet.short_command_len]u8 = undefined;
    writeReadPinsPacket(&request);
    try trans.send(&request);
    var response = [_]u8{0} ** packet.pin_read_response_len;
    const received = try trans.recv(&response);
    return parsePinRead(response[0..received]);
}

pub fn readFuses(trans: transport.Transport, device: Device, kind: FuseKind, items_count: u8, out: []u8) Error!void {
    var msg = [_]u8{0} ** packet.fuse_len;
    if (out.len > msg.len - packet.short_command_len) return transport.Error.Io;
    msg[0] = readFuseCommand(kind);
    msg[1] = device.protocol_id;
    msg[2] = items_count;
    endian.storeInt(msg[4..8], device.code_memory_size, .little);
    try trans.send(msg[0..packet.short_command_len]);
    const received = try trans.recv(&msg);
    if (received < packet.short_command_len + out.len) return transport.Error.Io;
    @memcpy(out, msg[8 .. 8 + out.len]);
}

pub fn writeFuses(trans: transport.Transport, device: Device, kind: FuseKind, items_count: u8, data: []const u8) transport.Error!void {
    var msg = [_]u8{0} ** packet.fuse_len;
    if (items_count == 0 or data.len == 0 or data.len > msg.len - packet.short_command_len) return transport.Error.Io;
    // For config fuses byte 2 is the number of words. For user and lock
    // fuses it is the number of bytes per word. Both use 1- or 2-byte words.
    const flags = model.decodeFlags(device.flags_raw, device.voltages_raw, device.chip_info, device.protocol_id);
    if (kind == .config) {
        if (data.len != @as(usize, items_count) * flags.word_size) return transport.Error.Io;
    } else {
        const item_size: u8 = if (kind == .lock) flags.word_size else if (flags.data_org != 0) 2 else 1;
        if (items_count != item_size or data.len % item_size != 0) return transport.Error.Io;
    }
    msg[0] = writeFuseCommand(kind);
    msg[1] = device.protocol_id;
    msg[2] = items_count;
    endian.storeInt(msg[4..8], device.code_memory_size -| 0x38, .little);
    @memcpy(msg[8 .. 8 + data.len], data);
    try trans.send(&msg);
}

pub fn readJedecRow(trans: transport.Transport, device: Device, row: JedecRow) Error!void {
    var msg = [_]u8{0} ** packet.jedec_read_len;
    const byte_count = rowByteCount(row.size_bits);
    if (row.data.len < byte_count) return transport.Error.Io;
    msg[0] = command.read_jedec;
    msg[1] = device.protocol_id;
    msg[2] = row.size_bits;
    msg[4] = row.row;
    msg[5] = row.flags;
    try trans.send(msg[0..packet.short_command_len]);
    const received = try trans.recv(&msg);
    if (received < byte_count) return transport.Error.Io;
    @memcpy(row.data[0..byte_count], msg[0..byte_count]);
}

pub fn writeJedecRow(trans: transport.Transport, device: Device, row: JedecRow) Error!void {
    var msg = [_]u8{0} ** packet.jedec_write_len;
    const byte_count = rowByteCount(row.size_bits);
    if (row.data.len < byte_count) return transport.Error.Io;
    msg[0] = command.write_jedec;
    msg[1] = device.protocol_id;
    msg[2] = row.size_bits;
    msg[4] = row.row;
    msg[5] = row.flags;
    @memcpy(msg[8 .. 8 + byte_count], row.data[0..byte_count]);
    try trans.send(&msg);
}

pub fn getChipId(trans: transport.Transport, chip_id_bytes_count: u8) Error!ChipId {
    var request = [_]u8{0} ** packet.short_command_len;
    request[0] = command.read_id;
    try trans.send(&request);

    var response = [_]u8{0} ** packet.chip_id_len;
    const received = try trans.recv(&response);
    const id_type = response[0];
    const id_len = @min(chip_id_bytes_count, 4);
    if (received < 2 + id_len) return transport.Error.Io;
    const byte_order: endian.Endian = if (id_type == 3 or id_type == 4) .little else .big;
    const value: u32 = if (id_len == 0) 0 else @intCast(endian.loadInt(response[2 .. 2 + id_len], byte_order));
    return .{ .id_type = id_type, .value = value };
}

pub fn spiAutodetect(trans: transport.Transport, package_pins: u8) Error!u32 {
    const spi = @import("spi_autodetect.zig");
    return spi.probe(trans, try spi.packageType(package_pins), packet.chip_id_len);
}

pub fn erase(trans: transport.Transport, num_fuses: u8, pld: u8) Error!void {
    var msg = [_]u8{0} ** packet.erase_len;
    msg[0] = command.erase;
    msg[2] = num_fuses;
    msg[4] = pld;
    try trans.send(&msg);
    var response = [_]u8{0} ** packet.erase_response_len;
    const received = try trans.recv(&response);
    try checkResponseValidation(capabilities.validateEraseResponse(.t48, response[0..received]));
}

pub fn protectOff(trans: transport.Transport) Error!void {
    var msg = [_]u8{0} ** packet.short_command_len;
    msg[0] = command.protect_off;
    try trans.send(&msg);
}

pub fn protectOn(trans: transport.Transport) Error!void {
    var msg = [_]u8{0} ** packet.short_command_len;
    msg[0] = command.protect_on;
    try trans.send(&msg);
}

pub fn requestStatus(trans: transport.Transport) Error!Status {
    var msg = [_]u8{0} ** packet.status_len;
    msg[0] = command.request_status;
    try trans.send(msg[0..packet.short_command_len]);
    @memset(&msg, 0);
    const received = try trans.recv(&msg);
    return capabilities.parseStatus(msg[0..received]) orelse transport.Error.Io;
}

fn checkResponseValidation(validation: capabilities.ResponseValidation) Error!void {
    return switch (validation) {
        .ok => {},
        .short => transport.Error.Io,
        .overcurrent => Error.Overcurrent,
        .programmer_status_error => Error.ProgrammerStatusError,
    };
}

pub fn testLogicVector(trans: transport.Transport, vcc_index: u8, pull_down: bool, pin_count: u16, vector_index: u32, states: []const logic.State, out: []u8) Error!void {
    if (pin_count < 2 or pin_count % 2 != 0 or pin_count > packet.main_zif_pin_count) return Error.ShortVector;
    return logic_vector.transfer(trans, vcc_index, pull_down, pin_count, vector_index, states, out);
}

fn readCommand(kind: model.MemoryKind) u8 {
    return switch (kind) {
        .code => command.read_code,
        .data => command.read_data,
        .user => command.read_user_data,
    };
}

fn writeCommand(kind: model.MemoryKind) u8 {
    return switch (kind) {
        .code => command.write_code,
        .data => command.write_data,
        .user => command.write_user_data,
    };
}

fn readFuseCommand(kind: FuseKind) u8 {
    return switch (kind) {
        .user => command.read_user,
        .config => command.read_config,
        .lock => command.read_lock,
    };
}

fn writeFuseCommand(kind: FuseKind) u8 {
    return switch (kind) {
        .user => command.write_user,
        .config => command.write_config,
        .lock => command.write_lock,
    };
}

fn rowByteCount(size_bits: u8) usize {
    return (@as(usize, size_bits) + 7) / 8;
}

fn validAddressRange(address: u32, len: usize) bool {
    return @as(u64, address) + len <= @as(u64, std.math.maxInt(u32)) + 1;
}

test "begin transaction sends expected T48 packet fields" {
    var status_response = [_]u8{0} ** 32;
    var fake = transport.FakeTransport.init(std.testing.allocator, &status_response);
    defer fake.deinit();

    try beginTransaction(fake.transport(), .{
        .protocol_id = 0x07,
        .variant = 0x4226,
        .voltages_raw = 0x00000200,
        .chip_info = 0,
        .pin_map = 0x14,
        .data_memory_size = 0,
        .data_memory2_size = 0,
        .page_size = 64,
        .pulse_delay = 0x2710,
        .code_memory_size = 8192,
        .package_details_raw = 0x1c000000,
        .read_buffer_size = 512,
        .write_buffer_size = 128,
        .flags_raw = 0x0000c010,
    });

    try std.testing.expectEqual(@as(usize, 72), fake.sent.items.len);
    const begin = fake.sent.items[0..64];
    try std.testing.expectEqual(@as(u8, command.begin_transaction), begin[0]);
    try std.testing.expectEqual(@as(u8, 0x07), begin[1]);
    try std.testing.expectEqual(@as(u8, 0x26), begin[2]);
    try std.testing.expectEqual(@as(u64, 8192), endian.loadInt(begin[16..20], .little));
    try std.testing.expectEqual(@as(u64, 0x1c000000), endian.loadInt(begin[40..44], .little));
    try std.testing.expectEqual(@as(u64, 512), endian.loadInt(begin[44..46], .little));
    try std.testing.expectEqual(@as(u8, command.request_status), fake.sent.items[64]);
}

test "T48 transaction cleanup failure quarantines transport" {
    var response = [_]u8{0} ** packet.status_len;
    response[0] = 1;
    var fake = transport.FakeTransport.init(std.testing.allocator, &response);
    fake.short_send_call = 3;
    defer fake.deinit();

    try std.testing.expectError(Error.ProgrammerStatusError, beginTransaction(fake.transport(), testDevice()));
    try std.testing.expectEqual(@as(usize, 1), fake.close_count);
}

test "begin packet encoder preserves T48 and T56 clock layout differences" {
    var device = testDevice();
    device.can_adjust_clock = true;
    device.spi_clock = 4;

    var t48_packet: [packet.begin_len]u8 = undefined;
    writeBeginPacket(&t48_packet, .t48, device);
    try std.testing.expectEqual(@as(u8, 1), t48_packet[24]);
    try std.testing.expectEqual(@as(u8, 4), t48_packet[28]);

    var t56_packet: [packet.begin_len]u8 = undefined;
    writeBeginPacket(&t56_packet, .t56, device);
    try std.testing.expectEqual(@as(u8, 0), t56_packet[24]);
    try std.testing.expectEqual(@as(u8, 4), t56_packet[28]);
}

test "begin transaction rejects T48 programmer status errors" {
    var status_response = [_]u8{0} ** 32;
    status_response[0] = 1;
    var fake = transport.FakeTransport.init(std.testing.allocator, &status_response);
    defer fake.deinit();

    try std.testing.expectError(Error.ProgrammerStatusError, beginTransaction(fake.transport(), testDevice()));
    try std.testing.expectEqual(@as(u8, command.end_transaction), fake.sent.items[fake.sent.items.len - packet.short_command_len]);
}

test "T48 status and erase reject truncated responses" {
    var short_status = [_]u8{0} ** 12;
    var fake = transport.FakeTransport.init(std.testing.allocator, &short_status);
    defer fake.deinit();

    try std.testing.expectError(transport.Error.Io, requestStatus(fake.transport()));

    var short_erase = [_]u8{0} ** (packet.t48_erase_ack_len - 1);
    fake.response = &short_erase;
    try std.testing.expectError(transport.Error.Io, erase(fake.transport(), 0, 0));

    fake.response = &short_status;
    try std.testing.expectError(transport.Error.Io, erase(fake.transport(), 0, 0));
}

test "erase accepts T48 short-packet acknowledgement" {
    var response = [_]u8{0} ** packet.t48_erase_ack_len;
    response[0] = command.erase;
    var fake = transport.FakeTransport.init(std.testing.allocator, &response);
    defer fake.deinit();

    try erase(fake.transport(), 0, 0);
}

test "read and write block use T48 commands and payload API" {
    var response = [_]u8{0} ** 32;
    var payload = [_]u8{0} ** packet.t48_min_read_payload_len;
    const expected = [_]u8{ 0xde, 0xad, 0xbe, 0xef };
    @memcpy(payload[0..expected.len], &expected);
    var fake = transport.FakeTransport.init(std.testing.allocator, &response);
    fake.payload_response = &payload;
    defer fake.deinit();

    var out = [_]u8{0} ** 4;
    try readBlock(fake.transport(), .code, 0x1234, &out);
    try std.testing.expectEqualSlices(u8, &expected, &out);
    try std.testing.expectEqual(@as(u8, command.read_code), fake.sent.items[0]);
    try std.testing.expectEqual(@as(u64, 4), endian.loadInt(fake.sent.items[2..4], .little));
    try std.testing.expectEqual(@as(u64, 0x1234), endian.loadInt(fake.sent.items[4..8], .little));

    var device = testDevice();
    device.write_buffer_size = 8;
    try writeBlock(std.testing.allocator, fake.transport(), device, .data, 0x20, &expected);
    try std.testing.expectEqualSlices(u8, &expected, fake.payload_sent.items[0..expected.len]);
    try std.testing.expectEqualSlices(u8, &.{ 0, 0, 0, 0 }, fake.payload_sent.items[4..]);
    try std.testing.expectEqual(@as(u8, command.write_data), fake.sent.items[8]);
}

test "T48 padded read still requires all logical bytes" {
    var fake = transport.FakeTransport.init(std.testing.allocator, &.{});
    defer fake.deinit();
    fake.payload_response = &.{ 0x12, 0x34, 0x56 };
    var out = [_]u8{0xff} ** 4;
    try std.testing.expectError(transport.Error.Io, readBlock(fake.transport(), .code, 0, &out));
    try std.testing.expectEqualSlices(u8, &.{ 0xff, 0xff, 0xff, 0xff }, &out);
}

test "T48 blocks reject address ranges that cross 32-bit memory" {
    var fake = transport.FakeTransport.init(std.testing.allocator, &.{});
    defer fake.deinit();
    var bytes = [_]u8{ 1, 2 };

    try std.testing.expectError(transport.Error.Io, readBlock(fake.transport(), .code, std.math.maxInt(u32), &bytes));
    try std.testing.expectError(transport.Error.Io, writeBlock(std.testing.allocator, fake.transport(), testDevice(), .code, std.math.maxInt(u32), &bytes));
    try std.testing.expectEqual(@as(usize, 0), fake.sent.items.len);
}

test "T48 write allocates its padded payload before sending the command" {
    var storage: [0]u8 = .{};
    var fixed = std.heap.FixedBufferAllocator.init(&storage);
    var fake = transport.FakeTransport.init(std.testing.allocator, &.{});
    defer fake.deinit();
    var device = testDevice();
    device.write_buffer_size = 128;

    try std.testing.expectError(error.OutOfMemory, writeBlock(fixed.allocator(), fake.transport(), device, .code, 0, &.{0xaa}));
    try std.testing.expectEqual(@as(usize, 0), fake.sent.items.len);
}

test "T48 write rejects blocks larger than the catalog write buffer" {
    var fake = transport.FakeTransport.init(std.testing.allocator, &.{});
    defer fake.deinit();
    var device = testDevice();
    device.write_buffer_size = 2;

    try std.testing.expectError(transport.Error.Io, writeBlock(std.testing.allocator, fake.transport(), device, .code, 0, &.{ 1, 2, 3 }));
    try std.testing.expectEqual(@as(usize, 0), fake.sent.items.len);
}

test "T48 rejects an invalid ground pin list before changing pin drivers" {
    for ([_]u8{ 0, packet.main_zif_pin_count + 1 }) |invalid_pin| {
        var fake = transport.FakeTransport.init(std.testing.allocator, &.{});
        defer fake.deinit();

        try std.testing.expectError(transport.Error.Io, checkPinContacts(fake.transport(), &.{ 14, invalid_pin }));
        try std.testing.expectEqual(@as(usize, 0), fake.sent.items.len);
    }
}

test "T48 pin contact check uses pulldowns and always resets drivers" {
    var response = [_]u8{0} ** packet.pin_read_response_len;
    response[8] = 0x02;
    response[12] = 0x80;
    var fake = transport.FakeTransport.init(std.testing.allocator, &response);
    defer fake.deinit();

    const result = try checkPinContacts(fake.transport(), &.{14});
    try std.testing.expect(result.high & (@as(u64, 1) << 1) != 0);
    try std.testing.expect(result.high & (@as(u64, 1) << 39) != 0);
    try std.testing.expectEqual(@as(u8, command.reset_pin_drivers), fake.sent.items[0]);
    try std.testing.expectEqual(@as(u8, command.set_pulldowns), fake.sent.items[packet.pin_driver_len]);
    try std.testing.expectEqual(@as(u8, command.set_pin_output), fake.sent.items[packet.pin_driver_len * 2]);
    try std.testing.expectEqual(@as(u8, 13), fake.sent.items[packet.pin_driver_len * 2 + 4]);
    try std.testing.expectEqual(@as(u8, command.read_pins), fake.sent.items[packet.pin_driver_len * 2 + packet.short_command_len]);
    try std.testing.expectEqual(@as(u8, command.reset_pin_drivers), fake.sent.items[fake.sent.items.len - packet.pin_driver_len]);

    response[1] = 1;
    fake.response = &response;
    try std.testing.expectError(Error.Overcurrent, checkPinContacts(fake.transport(), &.{14}));
    try std.testing.expectEqual(@as(u8, command.reset_pin_drivers), fake.sent.items[fake.sent.items.len - packet.pin_driver_len]);
}

test "get chip ID decodes big and little endian ID formats" {
    var response = [_]u8{0} ** 32;
    response[0] = 1;
    response[2] = 0x1f;
    response[3] = 0xaa;
    response[4] = 0x55;
    var fake = transport.FakeTransport.init(std.testing.allocator, &response);
    defer fake.deinit();

    const big = try getChipId(fake.transport(), 3);
    try std.testing.expectEqual(@as(u8, command.read_id), fake.sent.items[0]);
    try std.testing.expectEqual(@as(u8, 1), big.id_type);
    try std.testing.expectEqual(@as(u32, 0x1faa55), big.value);

    response[0] = 3;
    response[2] = 0x34;
    response[3] = 0x12;
    fake.response = &response;
    const little = try getChipId(fake.transport(), 2);
    try std.testing.expectEqual(@as(u8, 3), little.id_type);
    try std.testing.expectEqual(@as(u32, 0x1234), little.value);
}

test "SPI autodetect sends package type and decodes 24-bit ID" {
    var response = [_]u8{0} ** 32;
    response[2] = 0xef;
    response[3] = 0x40;
    response[4] = 0x17;
    var fake = transport.FakeTransport.init(std.testing.allocator, &response);
    defer fake.deinit();

    const id = try spiAutodetect(fake.transport(), 16);
    try std.testing.expectEqual(@as(u8, command.autodetect), fake.sent.items[0]);
    try std.testing.expectEqual(@as(u8, 1), fake.sent.items[8]);
    try std.testing.expectEqual(@as(u32, 0xef4017), id);
}

test "erase sends T48 erase packet and consumes response" {
    var response = [_]u8{0} ** 64;
    var fake = transport.FakeTransport.init(std.testing.allocator, &response);
    defer fake.deinit();

    try erase(fake.transport(), 2, 1);
    try std.testing.expectEqual(@as(usize, 15), fake.sent.items.len);
    try std.testing.expectEqual(@as(u8, command.erase), fake.sent.items[0]);
    try std.testing.expectEqual(@as(u8, 2), fake.sent.items[2]);
    try std.testing.expectEqual(@as(u8, 1), fake.sent.items[4]);
}

test "erase rejects T48 status and overcurrent responses" {
    var response = [_]u8{0} ** 64;
    response[0] = 1;
    var fake = transport.FakeTransport.init(std.testing.allocator, &response);
    defer fake.deinit();
    try std.testing.expectError(Error.ProgrammerStatusError, erase(fake.transport(), 0, 0));

    response[0] = 0;
    response[12] = 1;
    fake.response = &response;
    try std.testing.expectError(Error.Overcurrent, erase(fake.transport(), 0, 0));
}

test "protect commands send expected T48 opcodes" {
    var response = [_]u8{0} ** 1;
    var fake = transport.FakeTransport.init(std.testing.allocator, &response);
    defer fake.deinit();

    try protectOff(fake.transport());
    try protectOn(fake.transport());
    try std.testing.expectEqual(@as(usize, 16), fake.sent.items.len);
    try std.testing.expectEqual(@as(u8, command.protect_off), fake.sent.items[0]);
    try std.testing.expectEqual(@as(u8, command.protect_on), fake.sent.items[8]);
}

test "read fuses sends T48 fuse request and extracts response payload" {
    var response = [_]u8{0} ** 64;
    response[8] = 0xaa;
    response[9] = 0x55;
    var fake = transport.FakeTransport.init(std.testing.allocator, &response);
    defer fake.deinit();

    var out = [_]u8{0} ** 2;
    try readFuses(fake.transport(), .{
        .protocol_id = 0x22,
        .variant = 0,
        .voltages_raw = 0,
        .chip_info = 0,
        .pin_map = 0,
        .data_memory_size = 0,
        .data_memory2_size = 0,
        .page_size = 0,
        .pulse_delay = 0,
        .code_memory_size = 0x1234,
        .package_details_raw = 0,
        .read_buffer_size = 0,
        .write_buffer_size = 0,
        .flags_raw = 0,
    }, .config, 3, &out);

    try std.testing.expectEqual(@as(u8, command.read_config), fake.sent.items[0]);
    try std.testing.expectEqual(@as(u8, 0x22), fake.sent.items[1]);
    try std.testing.expectEqual(@as(u8, 3), fake.sent.items[2]);
    try std.testing.expectEqual(@as(u64, 0x1234), endian.loadInt(fake.sent.items[4..8], .little));
    try std.testing.expectEqualSlices(u8, &.{ 0xaa, 0x55 }, &out);
}

test "read fuses rejects oversized output before sending" {
    var response = [_]u8{0} ** 1;
    var fake = transport.FakeTransport.init(std.testing.allocator, &response);
    defer fake.deinit();

    var out = [_]u8{0} ** packet.fuse_len;
    try std.testing.expectError(transport.Error.Io, readFuses(fake.transport(), testDevice(), .config, 3, &out));
    try std.testing.expectEqual(@as(usize, 0), fake.sent.items.len);
}

test "T48 and T56 reject incomplete fuse writes before sending" {
    const t56 = @import("t56.zig");
    var fake = transport.FakeTransport.init(std.testing.allocator, &.{});
    defer fake.deinit();

    inline for (.{ writeFuses, t56.writeFuses }) |write| {
        const device = testDevice();
        try std.testing.expectError(transport.Error.Io, write(fake.transport(), device, .config, 2, &.{0xa5}));
        try std.testing.expectError(transport.Error.Io, write(fake.transport(), device, .config, 2, &.{ 1, 2, 3 }));
        try std.testing.expectError(transport.Error.Io, write(fake.transport(), device, .config, 1, &.{ 1, 2, 3 }));
        try std.testing.expectError(transport.Error.Io, write(fake.transport(), device, .lock, 2, &.{0x11}));
        try std.testing.expectError(transport.Error.Io, write(fake.transport(), device, .user, 3, &.{ 1, 2, 3 }));
        try std.testing.expectError(transport.Error.Io, write(fake.transport(), device, .user, 1, &.{}));
        try std.testing.expectError(transport.Error.Io, write(fake.transport(), device, .config, 0, &.{0x11}));
        try std.testing.expectError(transport.Error.Io, write(fake.transport(), device, .lock, 0, &.{}));
    }
    try std.testing.expectEqual(@as(usize, 0), fake.send_calls);

    const data = [_]u8{ 0x12, 0x34, 0xab, 0xcd };
    inline for (.{ writeFuses, t56.writeFuses }) |write| {
        inline for (.{ FuseKind.config, FuseKind.lock, FuseKind.user }) |kind| {
            var wide_device = testDevice();
            wide_device.flags_raw = 0x2000;
            try write(fake.transport(), wide_device, kind, 2, &data);
            const frame = fake.sent.items[fake.sent.items.len - packet.fuse_len ..];
            try std.testing.expectEqual(@as(u8, 2), frame[2]);
            try std.testing.expectEqualSlices(u8, &data, frame[8..12]);
        }
    }
}

test "fuse writes use the target word size when validating the payload" {
    const t56 = @import("t56.zig");
    var fake = transport.FakeTransport.init(std.testing.allocator, &.{});
    defer fake.deinit();

    inline for (.{ writeFuses, t56.writeFuses }) |write| {
        var device = testDevice();
        device.flags_raw = 0x2000; // 16-bit data bus
        try std.testing.expectError(transport.Error.Io, write(fake.transport(), device, .config, 2, &.{ 0x12, 0x34 }));
        try std.testing.expectError(transport.Error.Io, write(fake.transport(), device, .lock, 1, &.{0x5a}));
        try std.testing.expectError(transport.Error.Io, write(fake.transport(), device, .user, 1, &.{0x7a}));
    }
    try std.testing.expectEqual(@as(usize, 0), fake.send_calls);

    var pic18 = testDevice();
    pic18.chip_info = 0x82;
    try writeFuses(fake.transport(), pic18, .config, 1, &.{ 0x55, 0x66 });
    try t56.writeFuses(fake.transport(), pic18, .lock, 2, &.{ 0x77, 0x88 });
    try t56.writeFuses(fake.transport(), pic18, .user, 1, &.{0x99});
    try std.testing.expectEqual(@as(usize, 3), fake.send_calls);
}

test "write fuses sends T48 fuse packet with firmware offset" {
    var response = [_]u8{0} ** 1;
    var fake = transport.FakeTransport.init(std.testing.allocator, &response);
    defer fake.deinit();

    try writeFuses(fake.transport(), .{
        .protocol_id = 0x22,
        .variant = 0,
        .voltages_raw = 0,
        .chip_info = 0,
        .pin_map = 0,
        .data_memory_size = 0,
        .data_memory2_size = 0,
        .page_size = 0,
        .pulse_delay = 0,
        .code_memory_size = 0x1234,
        .package_details_raw = 0,
        .read_buffer_size = 0,
        .write_buffer_size = 0,
        .flags_raw = 0x2000,
    }, .lock, 2, &.{ 0x12, 0x34 });

    try std.testing.expectEqual(@as(usize, 64), fake.sent.items.len);
    try std.testing.expectEqual(@as(u8, command.write_lock), fake.sent.items[0]);
    try std.testing.expectEqual(@as(u8, 0x22), fake.sent.items[1]);
    try std.testing.expectEqual(@as(u8, 2), fake.sent.items[2]);
    try std.testing.expectEqual(@as(u64, 0x1234 - 0x38), endian.loadInt(fake.sent.items[4..8], .little));
    try std.testing.expectEqualSlices(u8, &.{ 0x12, 0x34 }, fake.sent.items[8..10]);
}

test "read and write JEDEC rows use expected T48 packet layout" {
    var response = [_]u8{0} ** 32;
    response[0] = 0xa0;
    response[1] = 0x50;
    var fake = transport.FakeTransport.init(std.testing.allocator, &response);
    defer fake.deinit();
    const device = Device{
        .protocol_id = 0x33,
        .variant = 0,
        .voltages_raw = 0,
        .chip_info = 0,
        .pin_map = 0,
        .data_memory_size = 0,
        .data_memory2_size = 0,
        .page_size = 0,
        .pulse_delay = 0,
        .code_memory_size = 0,
        .package_details_raw = 0,
        .read_buffer_size = 0,
        .write_buffer_size = 0,
        .flags_raw = 0,
    };

    var row_data = [_]u8{0} ** 4;
    try readJedecRow(fake.transport(), device, .{ .data = &row_data, .size_bits = 10, .row = 7, .flags = 2 });
    try std.testing.expectEqual(@as(u8, command.read_jedec), fake.sent.items[0]);
    try std.testing.expectEqual(@as(u8, 0x33), fake.sent.items[1]);
    try std.testing.expectEqual(@as(u8, 10), fake.sent.items[2]);
    try std.testing.expectEqual(@as(u8, 7), fake.sent.items[4]);
    try std.testing.expectEqual(@as(u8, 2), fake.sent.items[5]);
    try std.testing.expectEqualSlices(u8, &.{ 0xa0, 0x50 }, row_data[0..2]);

    try writeJedecRow(fake.transport(), device, .{ .data = row_data[0..2], .size_bits = 10, .row = 8, .flags = 3 });
    const write = fake.sent.items[8..72];
    try std.testing.expectEqual(@as(u8, command.write_jedec), write[0]);
    try std.testing.expectEqual(@as(u8, 0x33), write[1]);
    try std.testing.expectEqual(@as(u8, 10), write[2]);
    try std.testing.expectEqual(@as(u8, 8), write[4]);
    try std.testing.expectEqual(@as(u8, 3), write[5]);
    try std.testing.expectEqualSlices(u8, &.{ 0xa0, 0x50 }, write[8..10]);
}

test "request status decodes error address counters and overcurrent" {
    var response = [_]u8{0} ** 32;
    response[0] = 7;
    response[2] = 0x34;
    response[3] = 0x12;
    response[4] = 0x78;
    response[5] = 0x56;
    response[8] = 0xef;
    response[9] = 0xcd;
    response[10] = 0xab;
    response[11] = 0x89;
    response[12] = 1;
    var fake = transport.FakeTransport.init(std.testing.allocator, &response);
    defer fake.deinit();

    const status = try requestStatus(fake.transport());
    try std.testing.expectEqual(@as(u8, command.request_status), fake.sent.items[0]);
    try std.testing.expectEqual(@as(u8, 7), status.error_code);
    try std.testing.expectEqual(@as(u16, 0x1234), status.c1);
    try std.testing.expectEqual(@as(u16, 0x5678), status.c2);
    try std.testing.expectEqual(@as(u32, 0x89abcdef), status.address);
    try std.testing.expectEqual(@as(u8, 1), status.overcurrent);
}

test "logic vector test packs states and unpacks pin results" {
    var response = [_]u8{0xff} ** 32;
    response[1] = 0;
    response[8] = 0x10;
    response[9] = 0x32;
    var fake = transport.FakeTransport.init(std.testing.allocator, &response);
    defer fake.deinit();
    const states = [_]logic.State{ .zero, .high, .ground, .vcc };
    var out = [_]u8{0} ** 4;

    try testLogicVector(fake.transport(), 0, true, 4, 7, &states, &out);

    try std.testing.expectEqual(@as(usize, 32), fake.sent.items.len);
    try std.testing.expectEqual(@as(u8, command.logic_ic_test_vector), fake.sent.items[0]);
    try std.testing.expectEqual(@as(u8, 0x80), fake.sent.items[1]);
    try std.testing.expectEqual(@as(u64, 4), endian.loadInt(fake.sent.items[2..4], .little));
    try std.testing.expectEqual(@as(u64, 7), endian.loadInt(fake.sent.items[4..8], .little));
    try std.testing.expectEqualSlices(u8, &.{ 0x30, 0x87 }, fake.sent.items[8..10]);
    try std.testing.expectEqualSlices(u8, &.{ 0, 1, 2, 3 }, &out);
}

test "deviceFromProtocolInfo maps DB fields into T48 descriptor" {
    const info = struct {
        protocol_id: u8 = 0x07,
        variant: u32 = 0x4226,
        voltages_raw: u32 = 0x0200,
        chip_info: u32 = 1,
        pin_map: u32 = 0x14,
        data_memory_size: u32 = 2,
        data_memory2_size: u32 = 3,
        page_size: u32 = 64,
        pulse_delay: u32 = 0x2710,
        code_memory_size: u32 = 8192,
        package_details_raw: u32 = 0x1c000000,
        read_buffer_size: u16 = 512,
        write_buffer_size: u16 = 128,
        flags_raw: u32 = 0xc010,
        can_adjust_clock: bool = true,
    }{};

    const device = deviceFromProtocolInfo(info, 1, 4);
    try std.testing.expectEqual(@as(u8, 0x07), device.protocol_id);
    try std.testing.expectEqual(@as(u8, 1), device.icsp);
    try std.testing.expectEqual(@as(u8, 4), device.spi_clock);
    try std.testing.expect(device.can_adjust_clock);
    try std.testing.expectEqual(@as(u32, 8192), device.code_memory_size);
}

fn testDevice() Device {
    return .{
        .protocol_id = 0x07,
        .variant = 0,
        .voltages_raw = 0,
        .chip_info = 0,
        .pin_map = 0,
        .data_memory_size = 0,
        .data_memory2_size = 0,
        .page_size = 0,
        .pulse_delay = 0,
        .code_memory_size = 0,
        .package_details_raw = 0,
        .read_buffer_size = 0,
        .write_buffer_size = 0,
        .flags_raw = 0,
    };
}

test "T48 empty read is rejected before sending a command" {
    var fake = transport.FakeTransport.init(std.testing.allocator, &.{});
    defer fake.deinit();
    const frame = [_]u8{0} ** packet.t48_min_read_payload_len;
    fake.payload_response = &frame;

    try std.testing.expectError(transport.Error.Io, readBlock(fake.transport(), .code, 0, &.{}));
    try std.testing.expectEqual(@as(usize, 0), fake.send_calls);
}

test "logic vector rejects unsupported voltage indices before sending a command" {
    const states = [_]logic.State{ .zero, .high, .ground, .vcc };
    var out: [states.len]u8 = undefined;
    var fake = transport.FakeTransport.init(std.testing.allocator, &([_]u8{0} ** packet.logic_vector_len));
    defer fake.deinit();

    for ([_]u8{ 4, 0x80 }) |index| {
        try std.testing.expectError(error.Io, testLogicVector(fake.transport(), index, false, states.len, 0, &states, &out));
    }
    try std.testing.expectEqual(@as(usize, 0), fake.send_calls);
    try testLogicVector(fake.transport(), 3, true, states.len, 0, &states, &out);
    try std.testing.expectEqual(@as(u8, 0x83), fake.sent.items[1]);
}

test "logic vector preflight rejects incompatible T48 package sizes" {
    const states = [_]logic.State{.x} ** 48;
    var out: [states.len]u8 = undefined;
    var fake = transport.FakeTransport.init(std.testing.allocator, &([_]u8{0} ** packet.logic_vector_len));
    defer fake.deinit();

    for ([_]u16{ 42, 48, 39, 1, 0 }) |pins| {
        try std.testing.expectError(Error.ShortVector, testLogicVector(fake.transport(), 1, false, pins, 0, &states, &out));
        try std.testing.expectEqual(@as(usize, 0), fake.send_calls);
    }
    try testLogicVector(fake.transport(), 3, true, 40, 0, &states, &out);
    try std.testing.expectEqual(@as(u8, 40), fake.sent.items[2]);
}

test "PIC18F config and user writes use the target's fuse word widths" {
    // PIC18F1220 (INFOIC2PLUS, config pic_32) has seven 16-bit config
    // words and eight 8-bit user IDs even with the data-bus-width bit clear.
    var device = testDevice();
    device.protocol_id = 0x19;
    device.flags_raw = 0x00100378;
    device.chip_info = 0x82;
    device.code_memory_size = 0x1000;
    const config = [_]u8{0xa5} ** 14;
    const uid = [_]u8{0x98} ** 8;
    inline for (.{ writeFuses, @import("t56.zig").writeFuses }) |write| {
        var fake = transport.FakeTransport.init(std.testing.allocator, &.{});
        defer fake.deinit();
        try std.testing.expectError(transport.Error.Io, write(fake.transport(), device, .config, 7, config[0..7]));
        try std.testing.expectError(transport.Error.Io, write(fake.transport(), device, .user, 2, &uid));
        try std.testing.expectEqual(@as(usize, 0), fake.send_calls);

        try write(fake.transport(), device, .config, 7, &config);
        try std.testing.expectEqualSlices(u8, &config, fake.sent.items[8..22]);
        try write(fake.transport(), device, .user, 1, &uid);
        try std.testing.expectEqualSlices(u8, &uid, fake.sent.items[72..80]);
    }
}
test "review all fuse widths boundary lengths and counts" {
    var buf = [_]u8{0xdd} ** 57;
    var checked: usize = 0;
    inline for (.{ writeFuses, @import("t56.zig").writeFuses }) |write| {
        for ([_]u32{ 0, 0x82, 0x85 }) |chip| {
            for ([_]u32{ 0, 0x2000 }) |bus| {
                var dev = testDevice();
                dev.flags_raw = bus;
                dev.chip_info = chip;
                for ([_]FuseKind{ .config, .user, .lock }) |kind| {
                    const word: usize = if (chip != 0) (if (kind == .user) @as(usize, 1) else 2) else (if (bus == 0) @as(usize, 1) else 2);
                    for (0..58) |len| {
                        for (0..256) |count| {
                            var fake = transport.FakeTransport.init(std.testing.allocator, &.{});
                            defer fake.deinit();
                            const legal = len > 0 and len <= 56 and len % word == 0 and
                                (if (kind == .config) count == len / word else count == word);
                            const res = write(fake.transport(), dev, kind, @intCast(count), buf[0..len]);
                            if (legal) {
                                try res;
                                try std.testing.expectEqual(@as(usize, 64), fake.sent.items.len);
                                try std.testing.expectEqual(@as(u8, @intCast(count)), fake.sent.items[2]);
                                try std.testing.expectEqualSlices(u8, buf[0..len], fake.sent.items[8..][0..len]);
                            } else {
                                try std.testing.expectError(error.Io, res);
                                try std.testing.expectEqual(@as(usize, 0), fake.send_calls);
                            }
                            checked += 1;
                        }
                    }
                }
            }
        }
    }
    std.debug.print("matrix {d} cases\n", .{checked});
}
