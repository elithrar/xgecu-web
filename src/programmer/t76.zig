// SPDX-License-Identifier: Apache-2.0

const std = @import("std");
const endian = @import("../core/endian.zig");
const model = @import("../core/model.zig");
const capabilities = @import("capabilities.zig");
const protocol_bytes = @import("protocol_bytes.zig");
const transport = @import("transport.zig");
const t48 = @import("t48.zig");

const command = protocol_bytes.command;
const packet = protocol_bytes.packet;

const bitstream_begin: u8 = 0x00;
const bitstream_block: u8 = 0x01;
const bitstream_end: u8 = 0x02;
const reset_fpga: u8 = 0xaf;
const fpga_magic: u32 = 0xaa55ddee;

pub const Error = transport.Error || std.mem.Allocator.Error || error{
    InvalidAlgorithm,
    Overcurrent,
    ProgrammerStatusError,
    T76ReplyUncertain,
};

pub const Device = t48.Device;
pub const Status = t48.Status;
pub const ChipId = t48.ChipId;

pub fn uploadBitstream(trans: transport.Transport, bitstream: []const u8) Error!void {
    if (bitstream.len == 0 or bitstream.len > std.math.maxInt(u32)) return error.InvalidAlgorithm;
    var frame: [packet.t76_bitstream_packet_len]u8 = @splat(0);

    frame[0] = command.write_bitstream;
    frame[1] = bitstream_begin;
    endian.storeInt(frame[2..4], packet.t76_bitstream_packet_len, .little);
    endian.storeInt(frame[4..8], bitstream.len, .little);
    // BEGIN, FINISH and RESET have indistinguishable replies. If a reply
    // may still be queued, a subsequent reset cannot prove the link is clear.
    var reply_pending = true;
    errdefer {
        const reset_ok = if (resetFpga(trans)) true else |_| false;
        if (reply_pending or !reset_ok) trans.close();
    }
    try trans.send(frame[0..packet.short_command_len]);
    try readBitstreamAck(trans, &frame, &reply_pending);

    var offset: usize = 0;
    while (offset < bitstream.len) {
        const len = @min(packet.t76_bitstream_payload_len, bitstream.len - offset);
        @memset(&frame, 0);
        frame[0] = command.write_bitstream;
        frame[1] = bitstream_block;
        endian.storeInt(frame[2..4], len, .little);
        @memcpy(frame[packet.short_command_len .. packet.short_command_len + len], bitstream[offset .. offset + len]);
        try trans.send(&frame);
        offset += len;
    }

    @memset(&frame, 0);
    frame[0] = command.write_bitstream;
    frame[1] = bitstream_end;
    reply_pending = true;
    try trans.send(frame[0..packet.short_command_len]);
    try readBitstreamAck(trans, &frame, &reply_pending);
}

pub fn resetFpga(trans: transport.Transport) Error!void {
    try sendFpgaReset(trans);
    var response: [packet.short_command_len]u8 = @splat(0);
    const received = try trans.recv(&response);
    if (received < response.len or response[1] != 0) return error.ProgrammerStatusError;
}

fn sendFpgaReset(trans: transport.Transport) Error!void {
    var msg: [packet.short_command_len]u8 = @splat(0);
    msg[0] = command.write_bitstream;
    msg[1] = reset_fpga;
    endian.storeInt(msg[4..8], fpga_magic, .little);
    try trans.send(&msg);
}

pub fn beginTransaction(trans: transport.Transport, device: Device, bitstream: []const u8) Error!void {
    try uploadBitstream(trans, bitstream);
    try beginLoadedTransaction(trans, device);
}

/// A failed BEGIN releases both the transaction and the loaded FPGA session.
/// Upload the algorithm again before retrying.
pub fn beginLoadedTransaction(trans: transport.Transport, device: Device) Error!void {
    startTransaction(trans, device) catch |err| {
        if (err != error.T76ReplyUncertain) {
            const ended = if (endTransaction(trans)) true else |_| false;
            const reset = if (resetFpga(trans)) true else |_| false;
            if (!ended or !reset) trans.close();
        }
        return err;
    };
}

fn startTransaction(trans: transport.Transport, device: Device) Error!void {
    var msg: [packet.begin_len]u8 = undefined;
    writeBeginPacket(&msg, device);
    try trans.send(&msg);
    const status = try requestStatus(trans);
    if (status.overcurrent != 0) return error.Overcurrent;
    if (status.error_code != 0) return error.ProgrammerStatusError;
}

pub fn writeBeginPacket(msg: *[packet.begin_len]u8, device: Device) void {
    @memset(msg, 0);
    msg[0] = command.begin_transaction;
    msg[1] = device.protocol_id;
    msg[2] = @truncate(device.variant);
    msg[3] = device.icsp;
    endian.storeInt(msg[4..6], device.voltages_raw, .little);
    msg[6] = @truncate(device.chip_info);
    msg[7] = @truncate(device.pin_map);
    endian.storeInt(msg[8..10], device.data_memory_size, .little);
    endian.storeInt(msg[10..12], device.page_size, .little);
    endian.storeInt(msg[12..14], device.pulse_delay, .little);
    endian.storeInt(msg[14..16], device.data_memory2_size, .little);
    endian.storeInt(msg[16..20], device.code_memory_size, .little);
    msg[20] = @truncate(device.voltages_raw >> 16);
    if (device.voltages_raw & 0xf0 == 0xf0) {
        msg[22] = @truncate(device.voltages_raw);
    } else {
        msg[21] = @truncate(device.voltages_raw & 0x0f);
        msg[22] = @truncate(device.voltages_raw & 0xf0);
    }
    if (device.voltages_raw & 0x80000000 != 0) msg[22] = @truncate((device.voltages_raw >> 16) & 0x0f);
    if (device.can_adjust_clock) msg[28] = device.spi_clock;
    endian.storeInt(msg[40..44], device.package_details_raw, .little);
    endian.storeInt(msg[44..46], device.read_buffer_size, .little);
    endian.storeInt(msg[56..60], device.flags_raw, .little);
    msg[63] = @truncate(device.variant >> 8);
}

pub fn endTransaction(trans: transport.Transport) Error!void {
    var msg: [packet.short_command_len]u8 = @splat(0);
    msg[0] = command.end_transaction;
    try trans.send(&msg);
}

/// T76 streams full frames of the width selected by the first read command.
pub fn readFits(capacity: usize, descriptor_width: usize, total: usize) bool {
    const width = @min(total, descriptor_width);
    if (width == 0) return false;
    return 1 + (total - 1) / width <= capacity / width;
}

pub fn readCodeBlock(trans: transport.Transport, device: Device, address: u32, operation_size: usize, out: []u8) Error!void {
    const width = @min(operation_size, @as(usize, device.read_buffer_size));
    if (!validCodeBlock(device, operation_size, address, out.len, width)) return transport.Error.Io;
    const block_count = 1 + (operation_size - 1) / width;
    // The initializer carries a block count and a fixed width. The programmer
    // therefore sends a complete last block, even for a short logical result.
    if (!readFits(device.code_memory_size, device.read_buffer_size, operation_size)) return transport.Error.Io;
    if (address == 0) {
        var msg: [packet.t76_code_frame_header_len]u8 = @splat(0);
        msg[0] = command.read_code;
        endian.storeInt(msg[2..4], out.len, .little);
        endian.storeInt(msg[4..8], address, .little);
        endian.storeInt(msg[8..12], block_count, .little);
        try trans.send(&msg);
    }
    if (out.len == width) return trans.readPayload(out, 0);
    // Keep the normal catalog path small while supporting the full u16 width
    // of low-level descriptors without allocating during a verification pass.
    if (width <= 1024) return readPartialBlock(1024, trans, width, out);
    return readPartialBlock(std.math.maxInt(u16), trans, width, out);
}

noinline fn readPartialBlock(comptime capacity: usize, trans: transport.Transport, width: usize, out: []u8) Error!void {
    var frame: [capacity]u8 = undefined;
    try trans.readPayload(frame[0..width], 0);
    @memcpy(out, frame[0..out.len]);
}

pub fn writeCodeBlock(
    allocator: std.mem.Allocator,
    trans: transport.Transport,
    device: Device,
    address: u32,
    operation_size: usize,
    data: []const u8,
) Error!void {
    const width = @min(operation_size, @as(usize, device.write_buffer_size));
    if (!validCodeBlock(device, operation_size, address, data.len, width)) return transport.Error.Io;
    var header: [packet.t76_code_frame_header_len]u8 = @splat(0);
    header[0] = command.write_code;
    endian.storeInt(header[2..4], data.len, .little);
    endian.storeInt(header[4..8], address, .little);
    endian.storeInt(header[12..16], data.len, .little);
    const frame = try allocator.alloc(u8, header.len + data.len);
    defer allocator.free(frame);
    if (address == 0) {
        const block_count = 1 + (operation_size - 1) / width;
        endian.storeInt(header[8..12], block_count, .little);
        try trans.send(&header);
        @memset(header[8..12], 0);
    }

    @memcpy(frame[0..header.len], &header);
    @memcpy(frame[header.len..], data);
    try trans.writePayload(frame, 0);
}

pub fn getChipId(trans: transport.Transport, chip_id_bytes_count: u8) Error!ChipId {
    var request: [packet.short_command_len]u8 = @splat(0);
    request[0] = command.read_id;
    var response: [packet.chip_id_len]u8 = @splat(0);
    const received = try transactionReply(trans, &request, &response);
    const id_length = @min(chip_id_bytes_count, 4);
    if (received < 2 + id_length) return discardUncertainReply(trans);
    const id_type = response[0];
    const value: u32 = if (id_length == 0) 0 else switch (id_type) {
        3, 4 => @intCast(endian.loadInt(response[2 .. 2 + id_length], .little)),
        else => @intCast(endian.loadInt(response[2 .. 2 + id_length], .big)),
    };
    return .{ .id_type = id_type, .value = value };
}

pub fn erase(trans: transport.Transport, num_fuses: u8, pld: u8) Error!void {
    var msg: [packet.t76_code_frame_header_len]u8 = @splat(0);
    msg[0] = command.erase;
    msg[2] = num_fuses;
    msg[4] = pld;
    var response: [packet.erase_response_len]u8 = @splat(0);
    const received = try transactionReply(trans, &msg, &response);
    return switch (capabilities.validateEraseResponse(.t76, response[0..received])) {
        .ok => {},
        .short => discardUncertainReply(trans),
        .overcurrent => error.Overcurrent,
        .programmer_status_error => error.ProgrammerStatusError,
    };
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

pub fn requestStatus(trans: transport.Transport) Error!Status {
    var request: [packet.short_command_len]u8 = @splat(0);
    request[0] = command.request_status;
    var response: [packet.status_len]u8 = @splat(0);
    const received = try transactionReply(trans, &request, &response);
    return capabilities.parseStatus(response[0..received]) orelse discardUncertainReply(trans);
}

fn transactionReply(trans: transport.Transport, request: []const u8, response: []u8) Error!usize {
    trans.send(request) catch return discardUncertainReply(trans);
    return trans.recv(response) catch discardUncertainReply(trans);
}

fn discardUncertainReply(trans: transport.Transport) error{T76ReplyUncertain} {
    // A failed transfer or incomplete reply leaves reset confirmation ambiguous.
    endTransaction(trans) catch {};
    sendFpgaReset(trans) catch {};
    trans.close();
    return error.T76ReplyUncertain;
}

fn readBitstreamAck(trans: transport.Transport, buffer: *[packet.t76_bitstream_packet_len]u8, reply_pending: *bool) Error!void {
    const received = try trans.recv(buffer[0..packet.short_command_len]);
    if (received < packet.short_command_len) return error.ProgrammerStatusError;
    reply_pending.* = false;
    if (buffer[1] != 0) return error.ProgrammerStatusError;
}

fn validCodeBlock(device: Device, operation_size: usize, address: u32, len: usize, width: usize) bool {
    return width != 0 and operation_size <= device.code_memory_size and address < operation_size and
        address % width == 0 and len == @min(width, operation_size - address);
}

test "T76 resets a partially uploaded algorithm and closes if reset cannot be confirmed" {
    const bitstream: [packet.t76_bitstream_payload_len + 1]u8 = @splat(0x5a);
    const ack: [packet.short_command_len]u8 = @splat(0);
    // The begin, both blocks, and the finish can each fail after reaching USB.
    for (1..5) |failed_send| {
        var fake = transport.FakeTransport.init(std.testing.allocator, &ack);
        defer fake.deinit();
        fake.short_send_call = failed_send;
        try std.testing.expectError(transport.Error.Io, uploadBitstream(fake.transport(), &bitstream));
        try std.testing.expectEqual(failed_send + 1, fake.send_calls);
        const reset = fake.sent.items[fake.sent.items.len - packet.short_command_len ..];
        try std.testing.expectEqualSlices(u8, &.{ command.write_bitstream, reset_fpga }, reset[0..2]);
        try std.testing.expectEqual(@as(u64, fpga_magic), endian.loadInt(reset[4..8], .little));
        const pending_ack = failed_send == 1 or failed_send == 4;
        try std.testing.expectEqual(@as(usize, @intFromBool(pending_ack)), fake.close_count);
    }
    for ([_]usize{ 1, 2 }) |failed_recv| {
        var fake = transport.FakeTransport.init(std.testing.allocator, &ack);
        defer fake.deinit();
        fake.fail_recv_call = failed_recv;
        try std.testing.expectError(transport.Error.Io, uploadBitstream(fake.transport(), &bitstream));
        // The next eight bytes might be the delayed BEGIN/FINISH reply even
        // when they look like a successful reset acknowledgment.
        try std.testing.expectEqual(failed_recv + 1, fake.recv_calls);
        try std.testing.expectEqual(@as(usize, 1), fake.close_count);
    }
    var unresponsive = transport.FakeTransport.init(std.testing.allocator, &.{});
    defer unresponsive.deinit();
    try std.testing.expectError(Error.ProgrammerStatusError, uploadBitstream(unresponsive.transport(), &bitstream));
    try std.testing.expectEqual(@as(usize, 2), unresponsive.send_calls);
    try std.testing.expectEqual(@as(usize, 1), unresponsive.close_count);
    try std.testing.expectError(Error.InvalidAlgorithm, uploadBitstream(unresponsive.transport(), &.{}));
    try std.testing.expectEqual(@as(usize, 2), unresponsive.send_calls);
}

test "T76 begin descriptor includes algorithm number and ROM attributes" {
    const device = Device{
        .protocol_id = 0x07,
        .variant = 0x3313,
        .voltages_raw = 0x5070,
        .chip_info = 0x0006,
        .pin_map = 0x0c16,
        .data_memory_size = 0,
        .data_memory2_size = 0,
        .page_size = 0,
        .pulse_delay = 100,
        .code_memory_size = 0x10000,
        .package_details_raw = 0x1c000000,
        .read_buffer_size = 0x400,
        .write_buffer_size = 0x80,
        .flags_raw = 0x68,
    };
    var msg: [packet.begin_len]u8 = undefined;
    writeBeginPacket(&msg, device);
    try std.testing.expectEqual(@as(u8, command.begin_transaction), msg[0]);
    try std.testing.expectEqual(@as(u8, 0x13), msg[2]);
    try std.testing.expectEqual(@as(u8, 0x33), msg[63]);
    try std.testing.expectEqual(@as(u64, 0x10000), endian.loadInt(msg[16..20], .little));
    try std.testing.expectEqual(@as(u64, 0x400), endian.loadInt(msg[44..46], .little));

    var status: [packet.status_len]u8 = @splat(0);
    var fake = transport.FakeTransport.init(std.testing.allocator, &status);
    defer fake.deinit();
    try beginLoadedTransaction(fake.transport(), device);
    try std.testing.expectEqual(@as(usize, packet.begin_len + packet.short_command_len), fake.sent.items.len);
    try std.testing.expectEqual(command.begin_transaction, fake.sent.items[0]);
    try std.testing.expectEqual(command.request_status, fake.sent.items[packet.begin_len]);
}

test "T76 code write uses init command and framed payload" {
    var fake = transport.FakeTransport.init(std.testing.allocator, &.{});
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
        .code_memory_size = 256,
        .package_details_raw = 0,
        .read_buffer_size = 64,
        .write_buffer_size = 128,
        .flags_raw = 0,
    };
    try writeCodeBlock(std.testing.allocator, fake.transport(), device, 0, 3, &.{ 1, 2, 3 });
    try std.testing.expectEqual(@as(usize, 16), fake.sent.items.len);
    try std.testing.expectEqual(@as(u8, command.write_code), fake.sent.items[0]);
    try std.testing.expectEqual(@as(u64, 1), endian.loadInt(fake.sent.items[8..12], .little));
    try std.testing.expectEqual(@as(usize, 19), fake.payload_sent.items.len);
    try std.testing.expectEqualSlices(u8, &.{ 1, 2, 3 }, fake.payload_sent.items[16..19]);
}

test "T76 code write allocates its frame before sending the initializer" {
    var fake = transport.FakeTransport.init(std.testing.allocator, &.{});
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
        .code_memory_size = 256,
        .package_details_raw = 0,
        .read_buffer_size = 64,
        .write_buffer_size = 128,
        .flags_raw = 0,
    };
    var storage: [0]u8 = .{};
    var fixed = std.heap.FixedBufferAllocator.init(&storage);

    try std.testing.expectError(error.OutOfMemory, writeCodeBlock(fixed.allocator(), fake.transport(), device, 0, 3, &.{ 1, 2, 3 }));
    try std.testing.expectEqual(@as(usize, 0), fake.sent.items.len);
    try std.testing.expectEqual(@as(usize, 0), fake.payload_sent.items.len);
}

test "T76 transaction cleanup failure quarantines transport" {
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

test "T76 code read advertises the requested operation block count" {
    var response: [128]u8 = @splat(0xff);
    var fake = transport.FakeTransport.init(std.testing.allocator, &response);
    fake.payload_response = &response;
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
        .code_memory_size = 256,
        .package_details_raw = 0,
        .read_buffer_size = 128,
        .write_buffer_size = 128,
        .flags_raw = 0,
    };
    var out: [128]u8 = @splat(0);

    try readCodeBlock(fake.transport(), device, 0, 129, &out);

    try std.testing.expectEqual(@as(usize, 16), fake.sent.items.len);
    try std.testing.expectEqual(@as(u64, 2), endian.loadInt(fake.sent.items[8..12], .little));
    try readCodeBlock(fake.transport(), device, 128, 129, out[0..1]);
    try std.testing.expectEqual(@as(usize, 1), fake.send_calls);
    try std.testing.expectEqual(@as(usize, 128), fake.last_read_payload_len);
    try std.testing.expectEqual(@as(u8, 0xff), out[0]);
    fake.payload_response = response[0..1];
    try std.testing.expectError(transport.Error.Io, readCodeBlock(fake.transport(), device, 128, 129, out[0..1]));
    var short_device = device;
    short_device.code_memory_size = 129;
    try std.testing.expectError(transport.Error.Io, readCodeBlock(fake.transport(), short_device, 0, 129, &out));
    try std.testing.expectEqual(@as(usize, 1), fake.send_calls);
}

test "T76 transfers stay within the declared stream and count blocks at the requested size" {
    var device = (try @import("../catalog/catalog.zig").find("AT28C64B", .t76)).descriptor(.t76);
    device.write_buffer_size = 2;
    const payload = [_]u8{ 0xa5, 0x5a };
    var fake = transport.FakeTransport.init(std.testing.allocator, &.{});
    defer fake.deinit();
    var out: [2]u8 = undefined;
    for ([_]u32{ 0, 1, 2, std.math.maxInt(u32) }) |address| {
        try std.testing.expectError(transport.Error.Io, readCodeBlock(fake.transport(), device, address, 1, &out));
        try std.testing.expectError(transport.Error.Io, writeCodeBlock(std.testing.allocator, fake.transport(), device, address, 1, &payload));
    }
    try std.testing.expectEqual(@as(usize, 0), fake.send_calls);
    try std.testing.expectEqual(@as(usize, 0), fake.read_payload_calls);
    try std.testing.expectEqual(@as(usize, 0), fake.write_payload_calls);

    try writeCodeBlock(std.testing.allocator, fake.transport(), device, 0, 3, &payload);
    try writeCodeBlock(std.testing.allocator, fake.transport(), device, 2, 3, payload[0..1]);
    try std.testing.expectEqual(@as(u64, 2), endian.loadInt(fake.sent.items[8..12], .little));
    try std.testing.expectEqual(@as(usize, 1), fake.send_calls);
    try std.testing.expectEqual(@as(usize, 2), fake.write_payload_calls);
}

test "T76 protection commands do not poll status" {
    var fake = transport.FakeTransport.init(std.testing.allocator, &.{});
    defer fake.deinit();

    try protectOff(fake.transport());
    try protectOn(fake.transport());

    try std.testing.expectEqual(@as(usize, packet.short_command_len * 2), fake.sent.items.len);
    try std.testing.expectEqual(command.protect_off, fake.sent.items[0]);
    try std.testing.expectEqual(command.protect_on, fake.sent.items[packet.short_command_len]);
}

test "T76 closes on ambiguous transaction replies after best-effort power-down" {
    const response: [packet.status_len]u8 = @splat(0);
    for ([_]u8{ command.request_status, command.read_id, command.erase }) |opcode| {
        const Failure = enum { short_send, failed_recv, short_reply };
        for ([_]Failure{ .short_send, .failed_recv, .short_reply }) |failure| {
            var fake = transport.FakeTransport.init(std.testing.allocator, &response);
            defer fake.deinit();
            switch (failure) {
                .short_send => fake.short_send_call = 1,
                .failed_recv => fake.fail_recv_call = 1,
                .short_reply => fake.response = response[0..1],
            }
            switch (opcode) {
                command.request_status => try std.testing.expectError(error.T76ReplyUncertain, requestStatus(fake.transport())),
                command.read_id => try std.testing.expectError(error.T76ReplyUncertain, getChipId(fake.transport(), 2)),
                command.erase => try std.testing.expectError(error.T76ReplyUncertain, erase(fake.transport(), 0, 0)),
                else => unreachable,
            }
            try std.testing.expectEqualSlices(u8, &.{ opcode, command.end_transaction, command.write_bitstream }, fake.sent_frame_heads.items);
            try std.testing.expectEqual(@as(usize, @intFromBool(failure != .short_send)), fake.recv_calls);
            try std.testing.expectEqual(@as(usize, 1), fake.close_count);
        }
    }
}
