// SPDX-License-Identifier: Apache-2.0

const transport = @import("transport.zig");
const protocol = @import("protocol_bytes.zig");
const endian = @import("../core/endian.zig");

pub const PackageType = enum(u8) { dip8 = 0, dip16 = 1 };

pub fn packageType(pins: u8) transport.Error!PackageType {
    return switch (pins) {
        8 => .dip8,
        16 => .dip16,
        else => transport.Error.Io,
    };
}

pub fn probe(trans: transport.Transport, package: PackageType, comptime response_len: usize) transport.Error!u32 {
    var request: [protocol.packet.autodetect_command_len]u8 = @splat(0);
    request[0] = protocol.command.autodetect;
    request[8] = @intFromEnum(package);
    try trans.send(&request);
    var response: [response_len]u8 = undefined;
    const received = try trans.recv(&response);
    if (received < 5) return transport.Error.Io;
    return @intCast(endian.loadInt(response[2..5], .big));
}
