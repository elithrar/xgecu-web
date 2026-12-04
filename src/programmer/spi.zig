// SPDX-License-Identifier: Apache-2.0

const endian = @import("../core/endian.zig");
const protocol = @import("protocol_bytes.zig");
const transport = @import("transport.zig");

pub const Package = enum(u8) {
    pins8 = 0,
    pins16 = 1,

    pub fn fromPins(pins: u8) transport.Error!Package {
        return switch (pins) {
            8 => .pins8,
            16 => .pins16,
            else => transport.Error.Io,
        };
    }
};

pub fn detect(trans: transport.Transport, package: Package, comptime response_len: usize) transport.Error!u32 {
    var request = [_]u8{0} ** 10;
    request[0] = protocol.command.autodetect;
    request[8] = @intFromEnum(package);
    try trans.send(&request);

    var response: [response_len]u8 = undefined;
    if (try trans.recv(&response) < 5) return transport.Error.Io;
    return @intCast(endian.loadInt(response[2..5], .big));
}
