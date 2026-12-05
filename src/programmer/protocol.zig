// SPDX-License-Identifier: Apache-2.0

const std = @import("std");
const model = @import("../core/model.zig");
const algorithm_name = @import("../core/algorithm_name.zig");
pub const capabilities = @import("capabilities.zig");
const t48 = @import("t48.zig");
const t56 = @import("t56.zig");
const t76 = @import("t76.zig");
const transport = @import("transport.zig");

pub const Error = t48.Error || t56.Error || t76.Error || std.mem.Allocator.Error || error{
    UnsupportedProgrammer,
    ProgrammerInBootloader,
    AlgorithmUnavailable,
    ChipIdMismatch,
    ProgrammerStatusError,
    Overcurrent,
    EmptyMemoryRegion,
    InputTooLarge,
};

pub const BeginContext = struct {
    bitstream: ?[]u8 = null,

    pub fn deinit(self: BeginContext, allocator: std.mem.Allocator) void {
        if (self.bitstream) |bytes| allocator.free(bytes);
    }
};

pub fn begin(
    allocator: std.mem.Allocator,
    programmer: model.Programmer,
    trans: transport.Transport,
    descriptor: t48.Device,
    bitstream: ?[]const u8,
) Error!BeginContext {
    return switch (programmer) {
        .t48 => {
            try t48.beginTransaction(trans, descriptor);
            return .{};
        },
        .t56 => {
            const source = bitstream orelse return Error.AlgorithmUnavailable;
            if (source.len == 0) return Error.AlgorithmUnavailable;
            const owned = try allocator.dupe(u8, source);
            errdefer allocator.free(owned);
            try t56.beginTransaction(trans, descriptor, owned);
            return .{ .bitstream = owned };
        },
        .t76 => {
            const source = bitstream orelse return Error.AlgorithmUnavailable;
            if (source.len == 0) return Error.AlgorithmUnavailable;
            const owned = try allocator.dupe(u8, source);
            errdefer allocator.free(owned);
            try t76.beginTransaction(trans, descriptor, owned);
            return .{ .bitstream = owned };
        },
        else => Error.UnsupportedProgrammer,
    };
}

pub fn beginLoaded(
    programmer: model.Programmer,
    trans: transport.Transport,
    descriptor: t48.Device,
) Error!void {
    return switch (programmer) {
        .t48 => t48.beginTransaction(trans, descriptor),
        .t56 => t56.beginLoadedTransaction(trans, descriptor),
        .t76 => t76.beginLoadedTransaction(trans, descriptor),
        else => Error.UnsupportedProgrammer,
    };
}

pub fn end(programmer: model.Programmer, trans: transport.Transport) Error!void {
    return switch (programmer) {
        .t48 => t48.endTransaction(trans),
        .t56 => t56.endTransaction(trans),
        .t76 => t76.endTransaction(trans),
        else => Error.UnsupportedProgrammer,
    };
}

pub fn readBlock(programmer: model.Programmer, trans: transport.Transport, descriptor: t48.Device, kind: model.MemoryKind, address: u32, operation_size: usize, out: []u8) Error!void {
    return switch (programmer) {
        .t48 => t48.readBlock(trans, kind, address, out),
        .t56 => t56.readBlock(trans, kind, address, out),
        .t76 => if (kind == .code) t76.readCodeBlock(trans, descriptor, address, operation_size, out) else Error.EmptyMemoryRegion,
        else => Error.UnsupportedProgrammer,
    };
}

pub fn writeBlock(allocator: std.mem.Allocator, programmer: model.Programmer, trans: transport.Transport, descriptor: t48.Device, kind: model.MemoryKind, address: u32, operation_size: usize, data: []const u8) Error!void {
    return switch (programmer) {
        .t48 => t48.writeBlock(allocator, trans, descriptor, kind, address, data),
        .t56 => t56.writeBlock(trans, descriptor, kind, address, data),
        .t76 => if (kind == .code) t76.writeCodeBlock(allocator, trans, descriptor, address, operation_size, data) else Error.EmptyMemoryRegion,
        else => Error.UnsupportedProgrammer,
    };
}

pub fn getChipId(programmer: model.Programmer, trans: transport.Transport, chip_id_bytes_count: u8) Error!t48.ChipId {
    return switch (programmer) {
        .t48 => t48.getChipId(trans, chip_id_bytes_count),
        .t56 => t56.getChipId(trans, chip_id_bytes_count),
        .t76 => t76.getChipId(trans, chip_id_bytes_count),
        else => Error.UnsupportedProgrammer,
    };
}

pub fn erase(programmer: model.Programmer, trans: transport.Transport, num_fuses: u8, pld: u8) Error!void {
    return switch (programmer) {
        .t48 => t48.erase(trans, num_fuses, pld),
        .t56 => t56.erase(trans, num_fuses, pld),
        .t76 => t76.erase(trans, num_fuses, pld),
        else => Error.UnsupportedProgrammer,
    };
}

pub fn requestStatus(programmer: model.Programmer, trans: transport.Transport) Error!t48.Status {
    return switch (programmer) {
        .t48 => t48.requestStatus(trans),
        .t56 => t56.requestStatus(trans),
        .t76 => t76.requestStatus(trans),
        else => Error.UnsupportedProgrammer,
    };
}

pub fn defaultSpiClock(programmer: model.Programmer, protocol_id: u8) u8 {
    return switch (programmer) {
        .t48, .t56 => 0x01,
        .t76 => if (protocol_id == 0x03) 0x02 else 0x01,
        else => 0,
    };
}

pub fn canAdjustClock(programmer: model.Programmer, protocol_id: u8) bool {
    return switch (programmer) {
        .t48, .t56, .t76 => protocol_id == 0x03 or protocol_id == 0x04 or protocol_id == 0x0f,
        else => false,
    };
}

pub fn algorithmName(buffer: []u8, programmer: model.Programmer, device: anytype) !?[]const u8 {
    const value = capabilities.forProgrammer(programmer) orelse return null;
    if (!value.requires_algorithm) return null;
    const flags = model.decodeFlags(device.flags_raw, device.voltages_raw, device.chip_info, device.protocol_id);
    return try algorithm_name.resolve(buffer, .{
        .programmer = programmer,
        .protocol_id = device.protocol_id,
        .variant = device.variant,
        .reversed_package = flags.reversed_package,
    });
}

test "protocol rejects unsupported programmer at dispatch boundary" {
    var fake = transport.FakeTransport.init(std.testing.allocator, &.{});
    defer fake.deinit();
    var out: [1]u8 = @splat(0);
    const descriptor: t48.Device = .{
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
    try std.testing.expectError(Error.UnsupportedProgrammer, readBlock(.auto, fake.transport(), descriptor, .code, 0, out.len, &out));
}

test "T56 begin requires a non-empty algorithm bitstream" {
    var fake = transport.FakeTransport.init(std.testing.allocator, &.{});
    defer fake.deinit();
    const device = t48.Device{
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
        .read_buffer_size = 0,
        .write_buffer_size = 0,
        .flags_raw = 0,
    };
    try std.testing.expectError(Error.AlgorithmUnavailable, begin(std.testing.allocator, .t56, fake.transport(), device, null));
    try std.testing.expectError(Error.AlgorithmUnavailable, begin(std.testing.allocator, .t56, fake.transport(), device, &.{}));
}

test "SPI autodetect requires an eight- or sixteen-pin package before sending" {
    inline for (.{ t48, t56 }) |backend| {
        var fake = transport.FakeTransport.init(std.testing.allocator, &.{ 0, 0, 0xef, 0x40, 0x18 });
        defer fake.deinit();

        try std.testing.expectError(transport.Error.Io, backend.spiAutodetect(fake.transport(), 24));
        try std.testing.expectEqual(@as(usize, 0), fake.send_calls);

        for ([_]u8{ 8, 16 }, 0..) |pins, selector| {
            if (backend == t56) {
                try std.testing.expectError(error.AlgorithmUnavailable, backend.spiAutodetect(fake.transport(), pins));
                try std.testing.expectEqual(@as(usize, 0), fake.send_calls);
                continue;
            }
            fake.sent.clearRetainingCapacity();
            try std.testing.expectEqual(@as(u32, 0xef4018), try backend.spiAutodetect(fake.transport(), pins));
            try std.testing.expectEqualSlices(u8, &.{ 0x37, 0, 0, 0, 0, 0, 0, 0, @intCast(selector), 0 }, fake.sent.items);
        }
    }
}
