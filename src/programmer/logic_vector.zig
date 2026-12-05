// SPDX-License-Identifier: Apache-2.0

const endian = @import("../core/endian.zig");
const logic = @import("../core/logic.zig");
const protocol_bytes = @import("protocol_bytes.zig");
const transport = @import("transport.zig");

const command = protocol_bytes.command;
const packet = protocol_bytes.packet;

pub fn transfer(trans: transport.Transport, vcc_index: u8, pull_down: bool, pin_count: u16, vector_index: u32, states: []const logic.State, out: []u8) (transport.Error || logic.Error || error{Overcurrent})!void {
    // Logic VCC codes 0..3 select 5, 3.3, 2.5, and 1.8 V. Bit 7 controls the pull direction.
    if (vcc_index > 3) return transport.Error.Io;
    const pin_len: usize = pin_count;
    const max_frame_pins = 2 * (packet.logic_vector_len - packet.short_command_len);
    if (states.len < pin_len or out.len < pin_len or pin_count > max_frame_pins) return error.ShortVector;
    var msg: [packet.logic_vector_len]u8 = @splat(0xff);
    msg[0] = command.logic_ic_test_vector;
    msg[1] = vcc_index;
    if (pull_down) msg[1] |= 0x80;
    endian.storeInt(msg[2..4], pin_count, .little);
    endian.storeInt(msg[4..8], vector_index, .little);
    try logic.packNibbles(msg[8..], states[0..pin_len]);
    try trans.send(&msg);
    const received = try trans.recv(&msg);
    if (received < 8 + (pin_len + 1) / 2) return transport.Error.Io;
    if (msg[1] != 0) return error.Overcurrent;
    try logic.unpackNibbles(out, msg[8..], pin_len);
}
