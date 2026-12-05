// SPDX-License-Identifier: Apache-2.0

const std = @import("std");
const endian = @import("../core/endian.zig");
const logic = @import("../core/logic.zig");
const logic_vector = @import("logic_vector.zig");
const model = @import("../core/model.zig");
const capabilities = @import("capabilities.zig");
const protocol_bytes = @import("protocol_bytes.zig");
const transport = @import("transport.zig");
const t48 = @import("t48.zig");

const command = protocol_bytes.command;
const packet = protocol_bytes.packet;

pub const Error = transport.Error || error{
    Overcurrent,
    T56WriteInterrupted,
    ProgrammerStatusError,
};

pub const Device = t48.Device;
pub const Status = t48.Status;
pub const FuseKind = t48.FuseKind;
pub const ChipId = t48.ChipId;
pub const JedecRow = t48.JedecRow;

pub fn uploadBitstream(trans: transport.Transport, bitstream: []const u8) Error!void {
    if (bitstream.len == 0 or bitstream.len > std.math.maxInt(u32)) return transport.Error.Io;
    var msg: [packet.bitstream_header_len]u8 = @splat(0);
    msg[0] = command.write_bitstream;
    endian.storeInt(msg[4..8], bitstream.len, .little);
    // Header and raw data share EP1. After an ambiguous send, another
    // command could be interpreted as part of the FPGA payload.
    errdefer trans.close();
    try trans.send(&msg);
    try trans.send(bitstream);
}

pub fn beginTransaction(trans: transport.Transport, device: Device, bitstream: []const u8) Error!void {
    try uploadBitstream(trans, bitstream);
    try beginLoadedTransaction(trans, device);
}

pub fn beginLoadedTransaction(trans: transport.Transport, device: Device) Error!void {
    var msg: [packet.begin_len]u8 = undefined;
    t48.writeBeginPacket(&msg, .t56, device);

    errdefer trans.quarantineOnCleanupFailure(endTransaction(trans));
    try trans.send(&msg);
    const status = try requestStatus(trans);
    if (status.overcurrent != 0) return Error.Overcurrent;
    if (status.error_code != 0) return Error.ProgrammerStatusError;
}

pub fn endTransaction(trans: transport.Transport) Error!void {
    var msg: [packet.short_command_len]u8 = @splat(0);
    msg[0] = command.end_transaction;
    try trans.send(&msg);
}

pub fn readBlock(trans: transport.Transport, kind: model.MemoryKind, address: u32, out: []u8) Error!void {
    if (out.len == 0 or out.len > packet.t56_read_payload_max or !validAddressRange(address, out.len)) return transport.Error.Io;

    var msg: [packet.begin_len]u8 = @splat(0);
    msg[0] = readCommand(kind);
    endian.storeInt(msg[2..4], out.len, .little);
    endian.storeInt(msg[4..8], address, .little);
    try trans.send(msg[0..packet.short_command_len]);

    // Upstream asks for a slightly larger USB buffer to tolerate a T56 firmware off-by-one bug.
    var response: [packet.t56_read_payload_max + packet.t56_read_status_slop]u8 = @splat(0);
    const received = try trans.recv(response[0 .. out.len + packet.t56_read_status_slop]);
    if (received < out.len) return transport.Error.Io;
    @memcpy(out, response[0..out.len]);
}

pub fn writeBlock(trans: transport.Transport, device: Device, kind: model.MemoryKind, address: u32, data: []const u8) Error!void {
    if (data.len == 0 or device.write_buffer_size > packet.t56_padded_write_payload_max or data.len > device.write_buffer_size or !validAddressRange(address, data.len)) return transport.Error.Io;

    var msg: [packet.short_command_len]u8 = @splat(0);
    msg[0] = writeCommand(kind);
    endian.storeInt(msg[2..4], data.len, .little);
    endian.storeInt(msg[4..8], address, .little);
    // Both transfers use EP1. On failure it is unsafe to issue END because
    // the programmer may still expect raw page data.
    errdefer trans.close();
    trans.send(&msg) catch return Error.T56WriteInterrupted;

    var buffer: [packet.t56_padded_write_payload_max]u8 = @splat(0);
    @memcpy(buffer[0..data.len], data);
    trans.send(buffer[0..device.write_buffer_size]) catch return Error.T56WriteInterrupted;
}

pub fn readFuses(trans: transport.Transport, device: Device, kind: FuseKind, items_count: u8, out: []u8) Error!void {
    var msg: [packet.fuse_len]u8 = @splat(0);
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

pub fn writeFuses(trans: transport.Transport, device: Device, kind: FuseKind, items_count: u8, data: []const u8) Error!void {
    return t48.writeFuses(trans, device, kind, items_count, data);
}

pub fn getChipId(trans: transport.Transport, chip_id_bytes_count: u8) Error!ChipId {
    var request: [packet.short_command_len]u8 = @splat(0);
    request[0] = command.read_id;
    try trans.send(&request);

    var response: [packet.chip_id_len]u8 = @splat(0);
    const received = try trans.recv(&response);
    const id_type = response[0];
    const id_length = @min(chip_id_bytes_count, 4);
    if (received < 2 + id_length) return transport.Error.Io;
    const value: u32 = if (id_length == 0) 0 else switch (id_type) {
        3, 4 => @intCast(endian.loadInt(response[2 .. 2 + id_length], .little)),
        else => @intCast(endian.loadInt(response[2 .. 2 + id_length], .big)),
    };
    return .{ .id_type = id_type, .value = value };
}

/// Legacy callers cannot supply the package-specific FPGA algorithm.
pub fn spiAutodetect(trans: transport.Transport, package_pins: u8) SpiAutodetectError!u32 {
    return spiAutodetectWithAlgorithm(trans, package_pins, null);
}

pub const SpiAutodetectError = Error || error{ AlgorithmUnavailable, InvalidAlgorithm };

/// Probe an 8- or 16-pin SPI device using the corresponding decoded, padded
/// Xgpro V12.90 bitstream. Validate it before sending the first USB packet.
pub fn spiAutodetectWithAlgorithm(trans: transport.Transport, package_pins: u8, bitstream: ?[]const u8) SpiAutodetectError!u32 {
    const spi = @import("spi_autodetect.zig");
    const package_type = try spi.packageType(package_pins);
    const bytes = bitstream orelse return error.AlgorithmUnavailable;
    const required_size: usize = if (package_type == .dip8) 50176 else 49152;
    if (bytes.len != required_size) return error.InvalidAlgorithm;
    const expected: []const u8 = if (package_type == .dip8) // SPI25F11 / SPI25F21
        "840e62f567775d87d4174bff548e79c4d2caaf0191aeecb0325aff22f0f967b4"
    else
        "2b6c1c5c1d00b632b24a9b1a9f27270b466a0a8e3ce410cf09ee74169ca29069";
    var digest: [32]u8 = undefined;
    std.crypto.hash.sha2.Sha256.hash(bytes, &digest, .{});
    if (!std.mem.eql(u8, &std.fmt.bytesToHex(digest, .lower), expected)) return error.InvalidAlgorithm;
    try uploadBitstream(trans, bytes);
    return spi.probe(trans, package_type, packet.t56_autodetect_response_len);
}

pub fn erase(trans: transport.Transport, num_fuses: u8, pld: u8) Error!void {
    var msg: [packet.erase_len]u8 = @splat(0);
    msg[0] = command.erase;
    msg[2] = num_fuses;
    msg[4] = pld;
    try trans.send(&msg);
    var response: [packet.erase_response_len]u8 = @splat(0);
    const received = try trans.recv(&response);
    try checkResponseValidation(capabilities.validateEraseResponse(.t56, response[0..received]));
}

pub fn protectOff(trans: transport.Transport) Error!void {
    var msg: [packet.short_command_len]u8 = @splat(0);
    msg[0] = command.protect_off;
    try trans.send(&msg);
}

pub fn protectOn(trans: transport.Transport) Error!void {
    var msg: [packet.short_command_len]u8 = @splat(0);
    msg[0] = command.protect_on;
    try trans.send(&msg);
}

pub fn readJedecRow(trans: transport.Transport, device: Device, row: JedecRow) Error!void {
    var msg: [packet.jedec_read_len]u8 = @splat(0);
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
    var msg: [packet.jedec_write_len]u8 = @splat(0);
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

pub fn requestStatus(trans: transport.Transport) Error!Status {
    var request: [packet.short_command_len]u8 = @splat(0);
    request[0] = command.request_status;
    try trans.send(&request);

    var response: [packet.status_len]u8 = @splat(0);
    const received = try trans.recv(&response);
    return capabilities.parseStatus(response[0..received]) orelse transport.Error.Io;
}

fn checkResponseValidation(validation: capabilities.ResponseValidation) Error!void {
    return switch (validation) {
        .ok => {},
        .short => transport.Error.Io,
        .overcurrent => Error.Overcurrent,
        .programmer_status_error => Error.ProgrammerStatusError,
    };
}

pub fn testLogicVector(trans: transport.Transport, vcc_index: u8, pull_down: bool, pin_count: u16, vector_index: u32, states: []const logic.State, out: []u8) t48.Error!void {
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

fn rowByteCount(size_bits: u8) usize {
    return (@as(usize, size_bits) + 7) / 8;
}

fn validAddressRange(address: u32, len: usize) bool {
    return @as(u64, address) + len <= @as(u64, std.math.maxInt(u32)) + 1;
}

test "T56 rejects an empty bitstream before sending the upload command" {
    var fake = transport.FakeTransport.init(std.testing.allocator, &.{});
    defer fake.deinit();

    try std.testing.expectError(transport.Error.Io, uploadBitstream(fake.transport(), &.{}));
    try std.testing.expectEqual(@as(usize, 0), fake.send_calls);
}

test "incomplete T56 bitstream transfer quarantines the transport" {
    for ([_]usize{ 1, 2 }) |failed_send| {
        var fake = transport.FakeTransport.init(std.testing.allocator, &.{});
        defer fake.deinit();
        fake.short_send_call = failed_send;
        try std.testing.expectError(transport.Error.Io, uploadBitstream(fake.transport(), &.{ 1, 2, 3, 4 }));
        try std.testing.expectEqual(@as(usize, 1), fake.close_count);
        try std.testing.expectEqual(failed_send, fake.send_calls);
    }
}

test "upload T56 bitstream packet" {
    var fake = transport.FakeTransport.init(std.testing.allocator, &.{});
    defer fake.deinit();

    try uploadBitstream(fake.transport(), &.{ 1, 2, 3 });
    try std.testing.expectEqualSlices(u8, &.{ 0x26, 0, 0, 0, 3, 0, 0, 0, 1, 2, 3 }, fake.sent.items);
}

test "begin T56 transaction uploads bitstream before begin packet" {
    var response: [32]u8 = @splat(0);
    response[12] = 0;
    var fake = transport.FakeTransport.init(std.testing.allocator, &response);
    defer fake.deinit();

    const device = Device{
        .protocol_id = 0x07,
        .variant = 0x4101,
        .voltages_raw = 0x1234,
        .chip_info = 0x06,
        .pin_map = 0x22,
        .data_memory_size = 0x20,
        .data_memory2_size = 0x30,
        .page_size = 0x40,
        .pulse_delay = 0x50,
        .code_memory_size = 0x123456,
        .package_details_raw = 0xaabbccdd,
        .read_buffer_size = 0x200,
        .write_buffer_size = 0x100,
        .flags_raw = 0x01020304,
    };

    try beginTransaction(fake.transport(), device, &.{ 0xaa, 0xbb });
    try std.testing.expectEqual(@as(usize, 8 + 2 + 64 + 8), fake.sent.items.len);
    try std.testing.expectEqual(@as(u8, command.write_bitstream), fake.sent.items[0]);
    try std.testing.expectEqualSlices(u8, &.{ 2, 0, 0, 0 }, fake.sent.items[4..8]);
    try std.testing.expectEqualSlices(u8, &.{ 0xaa, 0xbb }, fake.sent.items[8..10]);

    const begin = fake.sent.items[10..74];
    try std.testing.expectEqual(@as(u8, command.begin_transaction), begin[0]);
    try std.testing.expectEqual(@as(u8, 0x07), begin[1]);
    try std.testing.expectEqual(@as(u8, 0x01), begin[2]);
    try std.testing.expectEqualSlices(u8, &.{ 0x56, 0x34, 0x12, 0x00 }, begin[16..20]);
    try std.testing.expectEqualSlices(u8, &.{ 0xdd, 0xcc, 0xbb, 0xaa }, begin[40..44]);
    try std.testing.expectEqual(@as(u8, command.request_status), fake.sent.items[74]);

    fake.sent.clearRetainingCapacity();
    try beginLoadedTransaction(fake.transport(), device);
    try std.testing.expectEqual(@as(usize, packet.begin_len + packet.short_command_len), fake.sent.items.len);
    try std.testing.expectEqual(command.begin_transaction, fake.sent.items[0]);
    try std.testing.expectEqual(command.request_status, fake.sent.items[packet.begin_len]);
}

test "failed T56 begin status ends the opened transaction" {
    var response: [packet.status_len]u8 = @splat(0);
    response[0] = 1;
    var fake = transport.FakeTransport.init(std.testing.allocator, &response);
    defer fake.deinit();

    const device = Device{
        .protocol_id = 7,
        .variant = 0,
        .voltages_raw = 0,
        .chip_info = 0,
        .pin_map = 0,
        .data_memory_size = 0,
        .data_memory2_size = 0,
        .page_size = 0,
        .pulse_delay = 0,
        .code_memory_size = 1,
        .package_details_raw = 0,
        .read_buffer_size = 1,
        .write_buffer_size = 1,
        .flags_raw = 0,
    };
    try std.testing.expectError(Error.ProgrammerStatusError, beginTransaction(fake.transport(), device, &.{0xaa}));
    try std.testing.expectEqual(@as(u8, command.end_transaction), fake.sent.items[fake.sent.items.len - packet.short_command_len]);
}

test "read and write T56 memory blocks" {
    var fake = transport.FakeTransport.init(std.testing.allocator, &.{ 1, 2, 3, 4 });
    defer fake.deinit();

    var out: [4]u8 = @splat(0);
    try readBlock(fake.transport(), .code, 0x1234, &out);
    try std.testing.expectEqualSlices(u8, &.{ 1, 2, 3, 4 }, &out);
    try std.testing.expectEqualSlices(u8, &.{ 0x0d, 0, 4, 0, 0x34, 0x12, 0, 0 }, fake.sent.items[0..8]);

    const device = Device{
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
        .write_buffer_size = 8,
        .flags_raw = 0,
    };
    try writeBlock(fake.transport(), device, .data, 0x20, &.{ 9, 8, 7 });
    try std.testing.expectEqualSlices(u8, &.{ 0x11, 0, 3, 0, 0x20, 0, 0, 0 }, fake.sent.items[8..16]);
    try std.testing.expectEqualSlices(u8, &.{ 9, 8, 7, 0, 0, 0, 0, 0 }, fake.sent.items[16..24]);
}

test "T56 read accepts missing trailer but rejects a short payload" {
    var complete_payload = [_]u8{ 1, 2, 3, 4 };
    var fake = transport.FakeTransport.init(std.testing.allocator, &complete_payload);
    defer fake.deinit();
    var out: [4]u8 = @splat(0);

    try readBlock(fake.transport(), .code, 0, &out);
    try std.testing.expectEqualSlices(u8, &complete_payload, &out);

    fake.response = complete_payload[0..3];
    try std.testing.expectError(transport.Error.Io, readBlock(fake.transport(), .code, 0, &out));
}

test "T56 memory blocks reject oversized buffers before sending" {
    var response: [1]u8 = @splat(0);
    var fake = transport.FakeTransport.init(std.testing.allocator, &response);
    defer fake.deinit();

    var out: [packet.t56_read_payload_max + 1]u8 = @splat(0);
    try std.testing.expectError(transport.Error.Io, readBlock(fake.transport(), .code, 0, &out));

    var device = Device{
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
        .write_buffer_size = 2,
        .flags_raw = 0,
    };
    try std.testing.expectError(transport.Error.Io, writeBlock(fake.transport(), device, .data, 0, &.{ 1, 2, 3 }));
    try std.testing.expectError(transport.Error.Io, writeBlock(fake.transport(), device, .data, 0, &.{}));

    device.write_buffer_size = packet.t56_padded_write_payload_max + 1;
    try std.testing.expectError(transport.Error.Io, writeBlock(fake.transport(), device, .data, 0, &.{1}));

    try std.testing.expectEqual(@as(usize, 0), fake.sent.items.len);
}

test "T56 transaction cleanup failure quarantines transport" {
    var response: [packet.status_len]u8 = @splat(0);
    response[0] = 1;
    var fake = transport.FakeTransport.init(std.testing.allocator, &response);
    fake.short_send_call = 3;
    defer fake.deinit();

    const device = Device{
        .protocol_id = 0,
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
        .read_buffer_size = 1,
        .write_buffer_size = 1,
        .flags_raw = 0,
    };
    try std.testing.expectError(Error.ProgrammerStatusError, beginLoadedTransaction(fake.transport(), device));
    try std.testing.expectEqual(@as(usize, 1), fake.close_count);
}

test "T56 blocks reject address ranges that cross 32-bit memory" {
    var fake = transport.FakeTransport.init(std.testing.allocator, &.{});
    defer fake.deinit();
    var bytes = [_]u8{ 1, 2 };
    const device = Device{
        .protocol_id = 0,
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
        .read_buffer_size = 2,
        .write_buffer_size = 2,
        .flags_raw = 0,
    };

    try std.testing.expectError(transport.Error.Io, readBlock(fake.transport(), .code, std.math.maxInt(u32), &bytes));
    try std.testing.expectError(transport.Error.Io, writeBlock(fake.transport(), device, .code, std.math.maxInt(u32), &bytes));
    try std.testing.expectEqual(@as(usize, 0), fake.sent.items.len);
}

test "read and write T56 fuses and chip ID" {
    var response: [64]u8 = @splat(0);
    response[8] = 0xaa;
    response[9] = 0xbb;
    var fake = transport.FakeTransport.init(std.testing.allocator, &response);
    defer fake.deinit();

    const device = Device{
        .protocol_id = 0x21,
        .variant = 0,
        .voltages_raw = 0,
        .chip_info = 0,
        .pin_map = 0,
        .data_memory_size = 0,
        .data_memory2_size = 0,
        .page_size = 0,
        .pulse_delay = 0,
        .code_memory_size = 0x1000,
        .package_details_raw = 0,
        .read_buffer_size = 0,
        .write_buffer_size = 0,
        .flags_raw = 0,
    };
    var fuses: [2]u8 = @splat(0);
    try readFuses(fake.transport(), device, .config, 2, &fuses);
    try std.testing.expectEqualSlices(u8, &.{ 0xaa, 0xbb }, &fuses);
    try std.testing.expectEqualSlices(u8, &.{ 0x08, 0x21, 2, 0, 0, 0x10, 0, 0 }, fake.sent.items[0..8]);

    try writeFuses(fake.transport(), device, .lock, 1, &.{0x5a});
    try std.testing.expectEqual(@as(u8, 0x14), fake.sent.items[8]);
    try std.testing.expectEqual(@as(u8, 0x21), fake.sent.items[9]);
    try std.testing.expectEqualSlices(u8, &.{ 0xc8, 0x0f, 0, 0 }, fake.sent.items[12..16]);
    try std.testing.expectEqual(@as(u8, 0x5a), fake.sent.items[16]);

    response[0] = 1;
    response[2] = 0x12;
    response[3] = 0x34;
    const id = try getChipId(fake.transport(), 2);
    try std.testing.expectEqual(@as(u8, 1), id.id_type);
    try std.testing.expectEqual(@as(u32, 0x1234), id.value);
}

test "erase and protect commands send expected T56 opcodes" {
    var response: [64]u8 = @splat(0);
    var fake = transport.FakeTransport.init(std.testing.allocator, &response);
    defer fake.deinit();

    try erase(fake.transport(), 2, 0x3f);
    try protectOff(fake.transport());
    try protectOn(fake.transport());

    try std.testing.expectEqual(@as(usize, 15 + 8 + 8), fake.sent.items.len);
    try std.testing.expectEqual(@as(u8, command.erase), fake.sent.items[0]);
    try std.testing.expectEqual(@as(u8, 2), fake.sent.items[2]);
    try std.testing.expectEqual(@as(u8, 0x3f), fake.sent.items[4]);
    try std.testing.expectEqual(@as(u8, command.protect_off), fake.sent.items[15]);
    try std.testing.expectEqual(@as(u8, command.protect_on), fake.sent.items[23]);
}

test "read and write T56 JEDEC rows" {
    var response: [32]u8 = @splat(0);
    response[0] = 0x12;
    response[1] = 0x34;
    var fake = transport.FakeTransport.init(std.testing.allocator, &response);
    defer fake.deinit();

    const device = Device{
        .protocol_id = 0x2a,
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

    var read_data: [2]u8 = @splat(0);
    try readJedecRow(fake.transport(), device, .{ .data = &read_data, .size_bits = 16, .row = 7, .flags = 3 });
    try std.testing.expectEqualSlices(u8, &.{ 0x12, 0x34 }, &read_data);
    try std.testing.expectEqualSlices(u8, &.{ 0x1d, 0x2a, 16, 0, 7, 3, 0, 0 }, fake.sent.items[0..8]);

    var write_data = [_]u8{ 0xab, 0xcd };
    try writeJedecRow(fake.transport(), device, .{ .data = &write_data, .size_bits = 16, .row = 8, .flags = 4 });
    try std.testing.expectEqual(@as(u8, command.write_jedec), fake.sent.items[8]);
    try std.testing.expectEqual(@as(u8, 0x2a), fake.sent.items[9]);
    try std.testing.expectEqual(@as(u8, 16), fake.sent.items[10]);
    try std.testing.expectEqual(@as(u8, 8), fake.sent.items[12]);
    try std.testing.expectEqual(@as(u8, 4), fake.sent.items[13]);
    try std.testing.expectEqualSlices(u8, &.{ 0xab, 0xcd }, fake.sent.items[16..18]);
}

test "T56 empty read is rejected before sending a command" {
    var fake = transport.FakeTransport.init(std.testing.allocator, &.{});
    defer fake.deinit();

    try std.testing.expectError(transport.Error.Io, readBlock(fake.transport(), .code, 0, &.{}));
    try std.testing.expectEqual(@as(usize, 0), fake.send_calls);
}

test "SPI autodetect rejects an incorrect FPGA payload before USB" {
    var fake = transport.FakeTransport.init(std.testing.allocator, &.{});
    defer fake.deinit();

    const wrong_bytes: [50176]u8 = @splat(0);
    try std.testing.expectError(error.InvalidAlgorithm, spiAutodetectWithAlgorithm(fake.transport(), 8, &wrong_bytes));
    try std.testing.expectError(error.InvalidAlgorithm, spiAutodetectWithAlgorithm(fake.transport(), 16, &wrong_bytes));
    try std.testing.expectError(transport.Error.Io, spiAutodetectWithAlgorithm(fake.transport(), 14, &wrong_bytes));
    try std.testing.expectEqual(@as(usize, 0), fake.send_calls);
}

test "logic vector preflight keeps the T56 48-pin layout" {
    const states: [48]logic.State = @splat(.x);
    var out: [states.len]u8 = undefined;
    var fake = transport.FakeTransport.init(std.testing.allocator, &@as([packet.logic_vector_len]u8, @splat(0)));
    defer fake.deinit();
    try testLogicVector(fake.transport(), 3, false, 48, 0, &states, &out);
    try std.testing.expectEqualSlices(u8, &.{ command.logic_ic_test_vector, 3, 48, 0 }, fake.sent.items[0..4]);
    try std.testing.expectError(transport.Error.Io, testLogicVector(fake.transport(), 0x80, false, 48, 0, &states, &out));
    try std.testing.expectEqual(@as(usize, 1), fake.send_calls);
}

test "T56 write frame failure closes the transport" {
    const device = @import("../catalog/catalog.zig").devices[0].descriptor(.t56);
    for ([_]usize{ 1, 2 }) |failed_send| {
        var fake = transport.FakeTransport.init(std.testing.allocator, &.{});
        defer fake.deinit();
        fake.short_send_call = failed_send;
        try std.testing.expectError(Error.T56WriteInterrupted, writeBlock(fake.transport(), device, .code, 0, &.{0xa5}));
        try std.testing.expectEqual(@as(usize, 1), fake.close_count);
        try std.testing.expectEqual(failed_send, fake.send_calls);
    }
}
