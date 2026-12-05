// SPDX-License-Identifier: Apache-2.0

const std = @import("std");
const builtin = @import("builtin");
const catalog = @import("../catalog/catalog.zig");
const endian = @import("../core/endian.zig");
const model = @import("../core/model.zig");
const capabilities = @import("../programmer/capabilities.zig");
const protocol_bytes = @import("../programmer/protocol_bytes.zig");
const session = @import("../programmer/session.zig");
const t48 = @import("../programmer/t48.zig");
const t76 = @import("../programmer/t76.zig");

const command = protocol_bytes.command;
const endpoints = protocol_bytes.endpoint;
const packet = protocol_bytes.packet;

const TransferKind = enum(u32) {
    done = 0,
    out = 1,
    in = 2,
    failed = 3,
};

const OpKind = enum {
    read,
    write,
    pin_check,
};

const State = enum {
    send_info,
    recv_info,
    send_pin_reset,
    send_pin_pulldowns,
    send_pin_ground,
    send_pin_read,
    recv_pin_read,
    send_pin_cleanup,
    send_abort_pin_reset,
    send_t56_bitstream_header,
    send_t56_bitstream_payload,
    send_t76_bitstream_begin,
    recv_t76_bitstream_begin,
    send_t76_bitstream_block,
    send_t76_bitstream_end,
    recv_t76_bitstream_end,
    send_begin,
    send_begin_status,
    recv_begin_status,
    send_chip_id,
    recv_chip_id,
    send_end_after_chip_id,
    send_post_id_begin,
    send_post_id_status,
    recv_post_id_status,
    send_erase,
    recv_erase,
    send_end_after_erase,
    send_second_begin,
    send_second_status,
    recv_second_status,
    send_t76_protect_off,
    send_end_after_t76_protect_off,
    send_post_t76_protect_begin,
    send_post_t76_protect_status,
    recv_post_t76_protect_status,
    send_protect_off,
    send_protect_off_status,
    recv_protect_off_status,
    blank_send_read_cmd,
    blank_recv_read_payload,
    blank_send_read_status,
    blank_recv_read_status,
    send_end_after_blank,
    send_post_blank_begin,
    send_post_blank_status,
    recv_post_blank_status,
    send_write_cmd,
    send_write_payload,
    send_write_status,
    recv_write_status,
    send_end_before_verify,
    send_verify_begin,
    send_verify_begin_status,
    recv_verify_begin_status,
    send_protect_on,
    send_protect_on_status,
    recv_protect_on_status,
    send_read_cmd,
    recv_read_payload,
    send_read_status,
    recv_read_status,
    verify_send_read_cmd,
    verify_recv_read_payload,
    verify_send_read_status,
    verify_recv_read_status,
    send_final_end,
    send_abort_end,
    send_t76_reset,
    recv_t76_reset,
    send_abort_t76_reset,
    recv_abort_t76_reset,
    done,
    failed,
};

const Transfer = struct {
    kind: TransferKind = .done,
    endpoint: u8 = 0,
    ptr: u32 = 0,
    len: u32 = 0,
};

const Operation = struct {
    kind: OpKind,
    requested_programmer: model.Programmer,
    programmer: model.Programmer = .auto,
    device: catalog.DeviceRecord,
    descriptor: t48.Device,
    memory: model.MemoryKind,
    state: State = .send_info,
    awaiting: bool = false,
    skip_id_check: bool = false,
    erase: bool = true,
    erase_num_fuses: u8 = 0,
    erase_pld: u8 = 0,
    verify: bool = false,
    data: []u8 = &.{},
    verify_data: []u8 = &.{},
    block_nonblank: bool = false,
    payload: []u8 = &.{},
    t56_algorithm: []u8 = &.{},
    t76_algorithm: []u8 = &.{},
    algorithm_offset: usize = 0,
    after_t76_upload: State = .send_begin,
    t76_frame: [packet.t76_bitstream_packet_len]u8 = @splat(0),
    t56_payload_pending: bool = false,
    t76_fpga_dirty: bool = false,
    // T76 command replies share EP1. A previous reply may be indistinguishable
    // from the reset acknowledgment when a command or its response was interrupted.
    t76_reply: enum { none, pending, ambiguous_reset } = .none,
    t76_unprotected: bool = false,
    offset: usize = 0,
    command: [packet.begin_len]u8 = @splat(0),
    transfer: Transfer = .{},
    error_code: u32 = 0,
    result: []u8 = &.{},
    error_message: []u8 = &.{},
    short_read_actual: usize = 0,
    short_read_required: usize = 0,
    continue_on_id_mismatch: bool = false,
    unprotect_before: bool = false,
    protect_after: bool = false,
    transaction_open: bool = false,
    pin_ground_index: usize = 0,
    pin_read: t48.PinRead = .{ .high = 0, .overcurrent = 0 },
    pin_drivers_active: bool = false,

    fn deinit(self: *Operation, alloc: std.mem.Allocator) void {
        if (self.data.len != 0) alloc.free(self.data);
        if (self.verify_data.len != 0) alloc.free(self.verify_data);
        if (self.payload.len != 0) alloc.free(self.payload);
        if (self.t56_algorithm.len != 0) alloc.free(self.t56_algorithm);
        if (self.t76_algorithm.len != 0) alloc.free(self.t76_algorithm);
        if (self.result.len != 0) alloc.free(self.result);
        if (self.error_message.len != 0) alloc.free(self.error_message);
        alloc.destroy(self);
    }
};

var last_result: []u8 = &.{};
var last_error_code: u32 = 0;
var last_error: []u8 = &.{};

fn allocator() std.mem.Allocator {
    if (comptime builtin.is_test) return std.testing.allocator;
    if (builtin.target.cpu.arch == .wasm32) return std.heap.wasm_allocator;
    return std.heap.page_allocator;
}

export fn mp_alloc(len: u32) u32 {
    if (len == 0) return 0;
    const bytes = allocator().alloc(u8, len) catch return 0;
    return @intCast(@intFromPtr(bytes.ptr));
}

export fn mp_free(ptr: u32, len: u32) void {
    if (ptr == 0 or len == 0) return;
    const bytes: [*]u8 = @ptrFromInt(ptr);
    allocator().free(bytes[0..len]);
}

export fn mp_result_ptr() u32 {
    return if (last_result.len == 0) 0 else @intCast(@intFromPtr(last_result.ptr));
}

export fn mp_result_len() u32 {
    return @intCast(last_result.len);
}

export fn mp_last_error_ptr() u32 {
    return if (last_error.len == 0) 0 else @intCast(@intFromPtr(last_error.ptr));
}

export fn mp_last_error_code() u32 {
    return last_error_code;
}

export fn mp_last_error_len() u32 {
    return @intCast(last_error.len);
}

export fn mp_device_list(query_ptr: u32, query_len: u32, programmer_value: u32, limit_value: u32) u32 {
    const query = sliceConst(query_ptr, query_len);
    const programmer = programmerFromAbi(programmer_value) catch return setError("invalid programmer");
    const limit: usize = if (limit_value == 0) 100 else limit_value;
    const summaries = catalog.list(allocator(), if (query.len == 0) null else query, programmer, limit) catch return setError("device list failed");
    defer allocator().free(summaries);

    var out: std.Io.Writer.Allocating = .init(allocator());
    defer out.deinit();
    out.writer.writeAll("[") catch return setError("out of memory");
    for (summaries, 0..) |summary, index| {
        if (index != 0) out.writer.writeAll(",") catch return setError("out of memory");
        writeDeviceSummaryJson(&out.writer, summary) catch return setError("out of memory");
    }
    out.writer.writeAll("]") catch return setError("out of memory");
    return setResult(out.toOwnedSlice() catch return setError("out of memory"));
}

export fn mp_device_detail(name_ptr: u32, name_len: u32, programmer_value: u32) u32 {
    const name = sliceConst(name_ptr, name_len);
    const programmer = programmerFromAbi(programmer_value) catch return setError("invalid programmer");
    const device = catalog.find(name, programmer) catch return setResult(allocator().dupe(u8, "null") catch return setError("out of memory"));
    const package = model.decodePackageDetails(device.package_details_raw);
    const flags = model.decodeFlags(device.flags_raw, device.voltages_raw, device.chip_info, device.protocol_id);
    const summary = catalog.DeviceSummary{
        .name = device.canonical_name,
        .aliases = device.aliases,
        .chip_type = device.chip_type,
        .code_memory_size = device.code_memory_size,
        .data_memory_size = device.data_memory_size,
        .user_memory_size = device.data_memory2_size,
        .package_pins = package.pin_count,
        .page_size = device.page_size,
        .chip_id = device.chip_id,
        .chip_id_bytes_count = device.chip_id_bytes_count,
        .blank_value = device.blank_value,
        .can_erase = device.can_erase,
        .supports_unprotect = flags.off_protect_before,
        .supports_protect = flags.protect_after,
        .supports_pin_check = device.pin_check != null and device.supports(.t48),
        .supports_t48 = device.supports(.t48),
        .supports_t56 = device.supports(.t56),
        .supports_t76 = device.supports(.t76),
        .t56_algorithm = device.algorithmFor(.t56),
        .t76_algorithm = device.algorithmFor(.t76),
    };
    var out: std.Io.Writer.Allocating = .init(allocator());
    defer out.deinit();
    writeDeviceSummaryJson(&out.writer, summary) catch return setError("out of memory");
    return setResult(out.toOwnedSlice() catch return setError("out of memory"));
}

export fn mp_programmer_from_system_info(data_ptr: u32, data_len: u32) u32 {
    clearLastError();
    const info = session.parseSystemInfo(sliceConst(data_ptr, data_len)) orelse {
        _ = setError("unsupported programmer system info");
        return 0;
    };
    if (info.status == .bootloader) {
        _ = setError("programmer is in bootloader mode");
        return 0;
    }
    return switch (info.programmer) {
        .t48 => 1,
        .t56 => 2,
        .t76 => 3,
        else => {
            _ = setError("unsupported programmer system info");
            return 0;
        },
    };
}

export fn mp_start_read_rom(programmer_value: u32, device_ptr: u32, device_len: u32, memory_value: u32, skip_id_check: u32, continue_on_id_mismatch: u32, t56_algorithm_ptr: u32, t56_algorithm_len: u32, t76_algorithm_ptr: u32, t76_algorithm_len: u32) u32 {
    if (skip_id_check > 1 or continue_on_id_mismatch > 1) return failStart(error.InvalidInput, "invalid boolean option");
    const programmer = programmerFromAbi(programmer_value) catch return failStart(error.InvalidInput, "invalid programmer");
    const memory = memoryFromAbi(memory_value) catch return failStart(error.InvalidInput, "invalid memory kind");
    const device_name = sliceConst(device_ptr, device_len);
    const device = catalog.find(device_name, programmer) catch return failStart(error.DeviceNotFound, "device not found or unsupported by requested programmer");
    const t56_algorithm = copyOptionalBytes(t56_algorithm_ptr, t56_algorithm_len) catch |err| return failStart(err, "invalid T56 algorithm");
    const t76_algorithm = copyOptionalBytes(t76_algorithm_ptr, t76_algorithm_len) catch |err| {
        if (t56_algorithm.len != 0) allocator().free(t56_algorithm);
        return failStart(err, "invalid T76 algorithm");
    };
    const op = allocator().create(Operation) catch {
        if (t56_algorithm.len != 0) allocator().free(t56_algorithm);
        if (t76_algorithm.len != 0) allocator().free(t76_algorithm);
        return failStart(error.OutOfMemory, "out of memory");
    };
    op.* = .{
        .kind = .read,
        .requested_programmer = programmer,
        .device = device,
        .descriptor = device.descriptor(.t48),
        .memory = memory,
        .skip_id_check = skip_id_check != 0,
        .continue_on_id_mismatch = continue_on_id_mismatch != 0,
        .t56_algorithm = t56_algorithm,
        .t76_algorithm = t76_algorithm,
    };
    return @intCast(@intFromPtr(op));
}

export fn mp_start_pin_check(programmer_value: u32, device_ptr: u32, device_len: u32) u32 {
    const programmer = programmerFromAbi(programmer_value) catch return failStart(error.InvalidInput, "invalid programmer");
    if (capabilities.forProgrammer(programmer)) |value| {
        if (!value.supports_pin_check) return failStart(error.PinCheckUnavailable, "PinCheckUnavailable");
    }
    const device_name = sliceConst(device_ptr, device_len);
    const device = catalog.find(device_name, programmer) catch return failStart(error.DeviceNotFound, "device not found or unsupported by requested programmer");
    if (!validPinCheck(device)) return failStart(error.PinCheckUnavailable, "PinCheckUnavailable");
    const op = allocator().create(Operation) catch return failStart(error.OutOfMemory, "out of memory");
    op.* = .{
        .kind = .pin_check,
        .requested_programmer = programmer,
        .device = device,
        .descriptor = device.descriptor(.t48),
        .memory = .code,
    };
    return @intCast(@intFromPtr(op));
}

export fn mp_start_write_rom(programmer_value: u32, device_ptr: u32, device_len: u32, memory_value: u32, data_ptr: u32, data_len: u32, erase: u32, erase_num_fuses: u32, erase_pld: u32, verify: u32, skip_id_check: u32, continue_on_id_mismatch: u32, unprotect_before: u32, protect_after: u32, t56_algorithm_ptr: u32, t56_algorithm_len: u32, t76_algorithm_ptr: u32, t76_algorithm_len: u32) u32 {
    if (data_len == 0) return failStart(error.InputTooLarge, "input data is empty");
    if (data_ptr == 0) return failStart(error.InvalidInput, "invalid data pointer");
    if (erase > 1 or verify > 1 or skip_id_check > 1 or continue_on_id_mismatch > 1 or unprotect_before > 1 or protect_after > 1) return failStart(error.InvalidInput, "invalid boolean option");
    if (erase_num_fuses > std.math.maxInt(u8) or erase_pld > std.math.maxInt(u8)) return failStart(error.InvalidInput, "invalid erase option");
    const programmer = programmerFromAbi(programmer_value) catch return failStart(error.InvalidInput, "invalid programmer");
    const memory = memoryFromAbi(memory_value) catch return failStart(error.InvalidInput, "invalid memory kind");
    const device_name = sliceConst(device_ptr, device_len);
    const device = catalog.find(device_name, programmer) catch return failStart(error.DeviceNotFound, "device not found or unsupported by requested programmer");
    const size = memorySize(device, memory);
    if (size == 0) return failStart(error.EmptyMemoryRegion, "EmptyMemoryRegion");
    if (data_len > size) return failStart(error.InputTooLarge, "InputTooLarge");
    if (erase != 0 and memory != .code) return failStart(error.InvalidInput, "erase requires code memory");
    if (erase != 0 and data_len != size) return failStart(error.InputTooLarge, "InputTooLarge");
    if (erase != 0 and !device.can_erase) return failStart(error.InvalidInput, "EraseUnsupported");
    const flags = model.decodeFlags(device.flags_raw, device.voltages_raw, device.chip_info, device.protocol_id);
    if (unprotect_before != 0 and !flags.off_protect_before) return failStart(error.ProtectionUnsupported, "ProtectionUnsupported");
    if (protect_after != 0 and !flags.protect_after) return failStart(error.ProtectionUnsupported, "ProtectionUnsupported");
    const data = allocator().dupe(u8, sliceConst(data_ptr, data_len)) catch return failStart(error.OutOfMemory, "out of memory");
    const t56_algorithm = copyOptionalBytes(t56_algorithm_ptr, t56_algorithm_len) catch |err| {
        allocator().free(data);
        return failStart(err, "invalid T56 algorithm");
    };
    const t76_algorithm = copyOptionalBytes(t76_algorithm_ptr, t76_algorithm_len) catch |err| {
        allocator().free(data);
        if (t56_algorithm.len != 0) allocator().free(t56_algorithm);
        return failStart(err, "invalid T76 algorithm");
    };
    const op = allocator().create(Operation) catch {
        allocator().free(data);
        if (t56_algorithm.len != 0) allocator().free(t56_algorithm);
        if (t76_algorithm.len != 0) allocator().free(t76_algorithm);
        return failStart(error.OutOfMemory, "out of memory");
    };
    op.* = .{
        .kind = .write,
        .requested_programmer = programmer,
        .device = device,
        .descriptor = device.descriptor(.t48),
        .memory = memory,
        .data = data,
        .erase = erase != 0,
        .erase_num_fuses = @intCast(erase_num_fuses),
        .erase_pld = @intCast(erase_pld),
        .verify = verify != 0,
        .skip_id_check = skip_id_check != 0,
        .continue_on_id_mismatch = continue_on_id_mismatch != 0,
        .unprotect_before = unprotect_before != 0,
        .protect_after = protect_after != 0,
        .t56_algorithm = t56_algorithm,
        .t76_algorithm = t76_algorithm,
    };
    return @intCast(@intFromPtr(op));
}

export fn mp_operation_destroy(handle: u32) void {
    if (handle == 0) return;
    operationFromHandle(handle).deinit(allocator());
}

export fn mp_operation_next(handle: u32) u32 {
    const op = operationFromHandle(handle);
    if (op.awaiting) return @backingInt(op.transfer.kind);
    op.transfer = nextTransfer(op) catch |err| {
        setOperationError(op, err);
        op.state = cleanupState(op);
        if (op.state == .send_abort_end or op.state == .send_abort_pin_reset) {
            op.transfer = nextTransfer(op) catch {
                op.state = .failed;
                return @backingInt(TransferKind.failed);
            };
            op.awaiting = op.transfer.kind == .out or op.transfer.kind == .in;
            return @backingInt(op.transfer.kind);
        }
        return @backingInt(TransferKind.failed);
    };
    op.awaiting = op.transfer.kind == .out or op.transfer.kind == .in;
    return @backingInt(op.transfer.kind);
}

export fn mp_transfer_endpoint(handle: u32) u32 {
    return operationFromHandle(handle).transfer.endpoint;
}

export fn mp_transfer_ptr(handle: u32) u32 {
    return operationFromHandle(handle).transfer.ptr;
}

export fn mp_transfer_len(handle: u32) u32 {
    return operationFromHandle(handle).transfer.len;
}

export fn mp_operation_complete(handle: u32, status: u32, data_ptr: u32, data_len: u32) u32 {
    const op = operationFromHandle(handle);
    if (!op.awaiting) return setError("operation is not awaiting a transfer");
    op.awaiting = false;
    if (status != 0 or (op.transfer.kind == .in and data_len > op.transfer.len)) {
        setOperationError(op, error.WebUSBTransferFailed);
        op.state = cleanupState(op);
        return 1;
    }
    completeTransfer(op, sliceConst(data_ptr, data_len)) catch |err| {
        setOperationError(op, err);
        op.state = cleanupState(op);
        return 1;
    };
    return 0;
}

export fn mp_operation_result(handle: u32) u32 {
    const op = operationFromHandle(handle);
    if (op.state != .done) return setError("operation is not complete");
    clearOperationResult(op);
    return switch (op.kind) {
        .read => setOperationResult(op, allocator().dupe(u8, op.data) catch return setError("out of memory")),
        .write => setOperationResult(op, allocator().dupe(u8, "null") catch return setError("out of memory")),
        .pin_check => setOperationResult(op, pinCheckResultJson(op) catch return setError("out of memory")),
    };
}

export fn mp_operation_result_ptr(handle: u32) u32 {
    const op = operationFromHandle(handle);
    return if (op.result.len == 0) 0 else @intCast(@intFromPtr(op.result.ptr));
}

export fn mp_operation_result_len(handle: u32) u32 {
    return @intCast(operationFromHandle(handle).result.len);
}

export fn mp_operation_error_ptr(handle: u32) u32 {
    const op = operationFromHandle(handle);
    return if (op.error_message.len == 0) 0 else @intCast(@intFromPtr(op.error_message.ptr));
}

export fn mp_operation_error_len(handle: u32) u32 {
    return @intCast(operationFromHandle(handle).error_message.len);
}

export fn mp_operation_error_code(handle: u32) u32 {
    return operationFromHandle(handle).error_code;
}

export fn mp_operation_abort(handle: u32) u32 {
    return abortOperation(operationFromHandle(handle));
}

fn abortOperation(op: *Operation) u32 {
    op.awaiting = false;
    setOperationError(op, error.OperationAborted);
    op.state = abortState(op);
    // EP1 cannot carry an in-band cancellation command while raw data is pending.
    return @intFromBool(op.t56_payload_pending);
}

export fn mp_operation_offset(handle: u32) u32 {
    return @intCast(@min(operationFromHandle(handle).offset, std.math.maxInt(u32)));
}

export fn mp_operation_total(handle: u32) u32 {
    const op = operationFromHandle(handle);
    const total = switch (op.kind) {
        .read => op.data.len,
        .write => if (isBlankCheckState(op.state)) memorySize(op.device, op.memory) else if (op.state == .verify_send_read_cmd or op.state == .verify_recv_read_payload) op.verify_data.len else op.data.len,
        .pin_check => (op.device.pin_check orelse return 0).mask.len,
    };
    return @intCast(@min(total, std.math.maxInt(u32)));
}

export fn mp_operation_phase(handle: u32) u32 {
    return phaseCode(operationFromHandle(handle).state);
}

fn nextTransfer(op: *Operation) !Transfer {
    switch (op.state) {
        .send_info => {
            @memset(op.command[0..packet.system_info_request_len], 0);
            return outTransfer(op, endpoints.command, op.command[0..packet.system_info_request_len]);
        },
        .recv_info => return inTransfer(endpoints.command, packet.system_info_response_len),
        .send_pin_reset, .send_abort_pin_reset => {
            const pin_command: *[packet.pin_driver_len]u8 = @ptrCast(&op.command);
            t48.writeResetPinDriversPacket(pin_command);
            return outTransfer(op, endpoints.command, pin_command);
        },
        .send_pin_pulldowns => {
            const pin_command: *[packet.pin_driver_len]u8 = @ptrCast(&op.command);
            t48.writeSetInputPulldownsPacket(pin_command);
            return outTransfer(op, endpoints.command, pin_command);
        },
        .send_pin_ground => {
            const map = op.device.pin_check orelse return error.PinCheckUnavailable;
            if (op.pin_ground_index >= map.gnd_pins.len) return error.PinCheckUnavailable;
            const pin_command: *[packet.short_command_len]u8 = @ptrCast(&op.command);
            try t48.writeSetPinOutputPacket(pin_command, map.gnd_pins[op.pin_ground_index], true);
            return outTransfer(op, endpoints.command, pin_command);
        },
        .send_pin_read => {
            const pin_command: *[packet.short_command_len]u8 = @ptrCast(&op.command);
            t48.writeReadPinsPacket(pin_command);
            return outTransfer(op, endpoints.command, pin_command);
        },
        .recv_pin_read => return inTransfer(endpoints.command, packet.pin_read_response_len),
        .send_pin_cleanup => {
            const pin_command: *[packet.pin_driver_len]u8 = @ptrCast(&op.command);
            t48.writeResetPinDriversPacket(pin_command);
            return outTransfer(op, endpoints.command, pin_command);
        },
        .send_t56_bitstream_header => {
            @memset(op.command[0..packet.bitstream_header_len], 0);
            op.command[0] = command.write_bitstream;
            const bitstream = op.t56_algorithm;
            if (bitstream.len == 0) return error.AlgorithmUnavailable;
            endian.storeInt(op.command[4..8], bitstream.len, .little);
            op.t56_payload_pending = true;
            return outTransfer(op, endpoints.command, op.command[0..packet.bitstream_header_len]);
        },
        .send_t56_bitstream_payload => {
            const bitstream = op.t56_algorithm;
            if (bitstream.len == 0) return error.AlgorithmUnavailable;
            return outTransfer(op, endpoints.command, bitstream);
        },
        .send_t76_bitstream_begin => {
            const bitstream = op.t76_algorithm;
            if (bitstream.len == 0) return error.AlgorithmUnavailable;
            @memset(op.t76_frame[0..packet.short_command_len], 0);
            op.t76_frame[0] = command.write_bitstream;
            op.t76_frame[1] = 0;
            endian.storeInt(op.t76_frame[2..4], packet.t76_bitstream_packet_len, .little);
            endian.storeInt(op.t76_frame[4..8], bitstream.len, .little);
            // A failed USB OUT can still have reached the programmer.
            op.t76_fpga_dirty = true;
            op.t76_reply = .pending;
            return outTransfer(op, endpoints.command, op.t76_frame[0..packet.short_command_len]);
        },
        .recv_t76_bitstream_begin, .recv_t76_bitstream_end, .recv_t76_reset, .recv_abort_t76_reset => return inTransfer(endpoints.command, packet.short_command_len),
        .send_t76_bitstream_block => {
            const bitstream = op.t76_algorithm;
            if (op.algorithm_offset >= bitstream.len) return error.InvalidAlgorithm;
            const len = @min(packet.t76_bitstream_payload_len, bitstream.len - op.algorithm_offset);
            @memset(&op.t76_frame, 0);
            op.t76_frame[0] = command.write_bitstream;
            op.t76_frame[1] = 1;
            endian.storeInt(op.t76_frame[2..4], len, .little);
            @memcpy(op.t76_frame[packet.short_command_len .. packet.short_command_len + len], bitstream[op.algorithm_offset .. op.algorithm_offset + len]);
            return outTransfer(op, endpoints.command, &op.t76_frame);
        },
        .send_t76_bitstream_end => {
            @memset(op.t76_frame[0..packet.short_command_len], 0);
            op.t76_frame[0] = command.write_bitstream;
            op.t76_frame[1] = 2;
            op.t76_reply = .pending;
            return outTransfer(op, endpoints.command, op.t76_frame[0..packet.short_command_len]);
        },
        .send_t76_reset, .send_abort_t76_reset => {
            op.t76_reply = if (op.t76_reply == .none) .pending else .ambiguous_reset;
            @memset(op.command[0..packet.short_command_len], 0);
            op.command[0] = command.write_bitstream;
            op.command[1] = 0xaf;
            endian.storeInt(op.command[4..8], 0xaa55ddee, .little);
            return outTransfer(op, endpoints.command, op.command[0..packet.short_command_len]);
        },
        .send_begin, .send_post_id_begin, .send_second_begin, .send_post_t76_protect_begin, .send_post_blank_begin, .send_verify_begin => {
            writeBeginPacket(op);
            op.transaction_open = true;
            return outTransfer(op, endpoints.command, op.command[0..packet.begin_len]);
        },
        .send_begin_status, .send_post_id_status, .send_second_status, .send_post_t76_protect_status, .send_post_blank_status, .send_verify_begin_status, .send_protect_off_status, .blank_send_read_status, .send_write_status, .send_protect_on_status, .send_read_status, .verify_send_read_status => {
            @memset(op.command[0..packet.short_command_len], 0);
            op.command[0] = command.request_status;
            if (op.programmer == .t76) op.t76_reply = .pending;
            return outTransfer(op, endpoints.command, op.command[0..packet.short_command_len]);
        },
        .recv_begin_status, .recv_post_id_status, .recv_second_status, .recv_post_t76_protect_status, .recv_post_blank_status, .recv_verify_begin_status, .recv_protect_off_status, .blank_recv_read_status, .recv_write_status, .recv_protect_on_status, .recv_read_status, .verify_recv_read_status => return inTransfer(endpoints.command, packet.status_len),
        .send_chip_id => {
            @memset(op.command[0..packet.short_command_len], 0);
            op.command[0] = command.read_id;
            if (op.programmer == .t76) op.t76_reply = .pending;
            return outTransfer(op, endpoints.command, op.command[0..packet.short_command_len]);
        },
        .recv_chip_id => return inTransfer(endpoints.command, packet.chip_id_len),
        .send_erase => {
            const erase_len = if (op.programmer == .t76) packet.t76_code_frame_header_len else packet.erase_len;
            @memset(op.command[0..erase_len], 0);
            op.command[0] = command.erase;
            if (op.programmer == .t76) op.t76_reply = .pending;
            op.command[2] = op.erase_num_fuses;
            op.command[4] = op.erase_pld;
            return outTransfer(op, endpoints.command, op.command[0..erase_len]);
        },
        .recv_erase => return inTransfer(endpoints.command, packet.erase_response_len),
        .send_t76_protect_off, .send_protect_off, .send_protect_on => {
            @memset(op.command[0..packet.short_command_len], 0);
            op.command[0] = if (op.state == .send_protect_on) command.protect_on else command.protect_off;
            return outTransfer(op, endpoints.command, op.command[0..packet.short_command_len]);
        },
        .send_end_after_chip_id, .send_end_after_erase, .send_end_after_t76_protect_off, .send_end_after_blank, .send_end_before_verify, .send_final_end, .send_abort_end => {
            @memset(op.command[0..packet.short_command_len], 0);
            op.command[0] = command.end_transaction;
            return outTransfer(op, endpoints.command, op.command[0..packet.short_command_len]);
        },
        .send_write_cmd => {
            const len = currentWriteLen(op);
            const command_len = if (op.programmer == .t76) packet.t76_code_frame_header_len else packet.short_command_len;
            @memset(op.command[0..command_len], 0);
            op.command[0] = writeCommand(op.memory);
            endian.storeInt(op.command[2..4], len, .little);
            endian.storeInt(op.command[4..8], op.offset, .little);
            if (op.programmer == .t76) {
                endian.storeInt(op.command[8..12], blockCount(op.data.len, op.descriptor.write_buffer_size), .little);
                endian.storeInt(op.command[12..16], len, .little);
            }
            if (op.programmer == .t56) op.t56_payload_pending = true;
            return outTransfer(op, endpoints.command, op.command[0..command_len]);
        },
        .send_write_payload => {
            const len = currentWriteLen(op);
            if (op.programmer == .t76) {
                const transfer_len = packet.t76_code_frame_header_len + len;
                if (transfer_len > op.payload.len) return error.PayloadBufferTooSmall;
                @memset(op.payload[0..packet.t76_code_frame_header_len], 0);
                op.payload[0] = writeCommand(op.memory);
                endian.storeInt(op.payload[2..4], len, .little);
                endian.storeInt(op.payload[4..8], op.offset, .little);
                endian.storeInt(op.payload[12..16], len, .little);
                @memcpy(op.payload[packet.t76_code_frame_header_len..transfer_len], op.data[op.offset .. op.offset + len]);
                return outTransfer(op, endpoints.t76_write_payload, op.payload[0..transfer_len]);
            }
            const transfer_len = @max(@as(usize, op.descriptor.write_buffer_size), len);
            if (transfer_len > op.payload.len) return error.PayloadBufferTooSmall;
            @memset(op.payload[0..transfer_len], 0);
            @memcpy(op.payload[0..len], op.data[op.offset .. op.offset + len]);
            return outTransfer(op, if (op.programmer == .t56) endpoints.command else endpoints.payload, op.payload[0..transfer_len]);
        },
        .blank_send_read_cmd, .send_read_cmd, .verify_send_read_cmd => {
            const len = currentReadLen(op);
            const command_len = if (op.programmer == .t76) packet.t76_code_frame_header_len else packet.short_command_len;
            @memset(op.command[0..command_len], 0);
            op.command[0] = readCommand(op.memory);
            endian.storeInt(op.command[2..4], len, .little);
            endian.storeInt(op.command[4..8], op.offset, .little);
            if (op.programmer == .t76) {
                endian.storeInt(op.command[8..12], blockCount(readTotal(op), len), .little);
            }
            return outTransfer(op, endpoints.command, op.command[0..command_len]);
        },
        .blank_recv_read_payload, .recv_read_payload, .verify_recv_read_payload => {
            const len = currentReadLen(op);
            if (op.programmer == .t56) return inTransfer(endpoints.command, @intCast(len + packet.t56_read_status_slop));
            if (op.programmer == .t76) return inTransfer(endpoints.payload, @intCast(readFrameLen(op)));
            return inTransfer(endpoints.payload, @intCast(@max(len, packet.t48_min_read_payload_len)));
        },
        .done => return .{ .kind = .done },
        .failed => return .{ .kind = .failed },
    }
}

fn completeTransfer(op: *Operation, data: []const u8) !void {
    switch (op.state) {
        .send_info => op.state = .recv_info,
        .recv_info => {
            if (data.len < packet.system_info_response_min_len) {
                setShortRead(op, data.len, packet.system_info_response_min_len);
                return error.ShortRead;
            }
            const info = session.parseSystemInfo(data) orelse return error.UnsupportedProgrammer;
            if (info.programmer != .t48 and info.programmer != .t56 and info.programmer != .t76) return error.UnsupportedProgrammer;
            if (info.status == .bootloader) return error.ProgrammerInBootloader;
            if (op.requested_programmer != .auto and op.requested_programmer != info.programmer) return error.ProgrammerMismatch;
            if (!op.device.supports(info.programmer)) return error.UnsupportedProgrammer;
            op.programmer = info.programmer;
            op.descriptor = op.device.descriptor(info.programmer);
            const protocol_capabilities = capabilities.forProgrammer(info.programmer) orelse return error.UnsupportedProgrammer;
            if (op.kind == .pin_check) {
                if (!protocol_capabilities.supports_pin_check or !validPinCheck(op.device)) return error.PinCheckUnavailable;
                op.state = .send_pin_reset;
                return;
            }
            if (info.programmer == .t76) {
                const capacity = memorySize(op.device, op.memory);
                if (capacity != 0) {
                    const reads_whole_region = op.kind == .read or op.erase or op.device.requiresBlankBeforeWrite();
                    const read_len = if (reads_whole_region) capacity else op.data.len;
                    if (!t76.readFits(capacity, op.descriptor.read_buffer_size, read_len)) return error.InvalidInput;
                }
            }
            try validateOperationAlgorithm(op);
            if (op.kind == .read) {
                const size = memorySize(op.device, op.memory);
                if (size == 0) return error.EmptyMemoryRegion;
                op.data = try allocator().alloc(u8, size);
            } else {
                if (protocol_capabilities.requires_verified_write and !op.verify) return error.VerifyRequired;
                const size = memorySize(op.device, op.memory);
                if (size == 0) return error.EmptyMemoryRegion;
                if (op.data.len > size) return error.InputTooLarge;
                if (op.erase and op.memory != .code) return error.InputTooLarge;
                if (op.erase and op.data.len != size) return error.InputTooLarge;
                if (op.erase and !op.device.can_erase) return error.EraseUnsupported;
                if (op.verify) op.verify_data = try allocator().alloc(u8, op.data.len);
                if (info.programmer == .t56 and op.descriptor.write_buffer_size > packet.t56_padded_write_payload_max) return error.PayloadBufferTooSmall;
                const frame_overhead: usize = if (info.programmer == .t76) packet.t76_code_frame_header_len else 0;
                op.payload = try allocator().alloc(u8, @max(@as(usize, op.descriptor.write_buffer_size) + frame_overhead, 1));
            }
            op.state = switch (op.programmer) {
                .t56 => .send_t56_bitstream_header,
                .t76 => startT76Upload(op, .send_begin),
                else => .send_begin,
            };
        },
        .send_pin_reset => {
            op.pin_drivers_active = true;
            op.state = .send_pin_pulldowns;
        },
        .send_pin_pulldowns => op.state = .send_pin_ground,
        .send_pin_ground => {
            const map = op.device.pin_check orelse return error.PinCheckUnavailable;
            op.pin_ground_index += 1;
            op.state = if (op.pin_ground_index < map.gnd_pins.len) .send_pin_ground else .send_pin_read;
        },
        .send_pin_read => op.state = .recv_pin_read,
        .recv_pin_read => {
            if (data.len < packet.pin_read_min_len) {
                setShortRead(op, data.len, packet.pin_read_min_len);
                return error.ShortRead;
            }
            op.pin_read = try t48.parsePinRead(data);
            if (op.pin_read.overcurrent != 0) return error.Overcurrent;
            op.offset = (op.device.pin_check orelse return error.PinCheckUnavailable).mask.len;
            op.state = .send_pin_cleanup;
        },
        .send_pin_cleanup => {
            op.pin_drivers_active = false;
            op.state = .done;
        },
        .send_abort_pin_reset => {
            op.pin_drivers_active = false;
            op.state = .failed;
        },
        .send_t56_bitstream_header => op.state = .send_t56_bitstream_payload,
        .send_t56_bitstream_payload => {
            op.t56_payload_pending = false;
            op.state = .send_begin;
        },
        .send_t76_bitstream_begin => op.state = .recv_t76_bitstream_begin,
        .recv_t76_bitstream_begin => {
            try checkT76Ack(op, data);
            op.algorithm_offset = 0;
            op.state = .send_t76_bitstream_block;
        },
        .send_t76_bitstream_block => {
            const remaining = op.t76_algorithm.len - op.algorithm_offset;
            op.algorithm_offset += @min(packet.t76_bitstream_payload_len, remaining);
            op.state = if (op.algorithm_offset < op.t76_algorithm.len) .send_t76_bitstream_block else .send_t76_bitstream_end;
        },
        .send_t76_bitstream_end => op.state = .recv_t76_bitstream_end,
        .recv_t76_bitstream_end => {
            try checkT76Ack(op, data);
            op.state = op.after_t76_upload;
        },
        .send_begin => {
            op.transaction_open = true;
            op.state = .send_begin_status;
        },
        .send_begin_status => op.state = .recv_begin_status,
        .recv_begin_status => {
            try checkStatus(op, data);
            op.state = if (shouldCheckChipId(op)) .send_chip_id else afterChipIdState(op);
        },
        .send_chip_id => op.state = .recv_chip_id,
        .recv_chip_id => {
            try checkChipId(op, data);
            op.state = .send_end_after_chip_id;
        },
        .send_end_after_chip_id => {
            op.transaction_open = false;
            op.state = .send_post_id_begin;
        },
        .send_post_id_begin => {
            op.transaction_open = true;
            op.state = .send_post_id_status;
        },
        .send_post_id_status => op.state = .recv_post_id_status,
        .recv_post_id_status => {
            try checkStatus(op, data);
            op.state = afterChipIdState(op);
        },
        .send_erase => op.state = .recv_erase,
        .recv_erase => {
            try checkEraseResponse(op, data);
            op.state = .send_end_after_erase;
        },
        .send_end_after_erase => {
            op.transaction_open = false;
            op.state = .send_second_begin;
        },
        .send_second_begin => {
            op.transaction_open = true;
            op.state = .send_second_status;
        },
        .send_second_status => op.state = .recv_second_status,
        .recv_second_status => {
            try checkStatus(op, data);
            op.offset = 0;
            op.state = .blank_send_read_cmd;
        },
        .send_t76_protect_off => {
            op.t76_unprotected = true;
            op.state = .send_end_after_t76_protect_off;
        },
        .send_end_after_t76_protect_off => {
            op.transaction_open = false;
            op.state = .send_post_t76_protect_begin;
        },
        .send_post_t76_protect_begin => {
            op.transaction_open = true;
            op.state = .send_post_t76_protect_status;
        },
        .send_post_t76_protect_status => op.state = .recv_post_t76_protect_status,
        .recv_post_t76_protect_status => {
            try checkStatus(op, data);
            op.state = afterChipIdState(op);
        },
        .send_protect_off => op.state = if (capabilities.forProgrammer(op.programmer).?.status_after_protection) .send_protect_off_status else .send_write_cmd,
        .send_protect_off_status => op.state = .recv_protect_off_status,
        .recv_protect_off_status => {
            try checkStatus(op, data);
            op.state = .send_write_cmd;
        },
        .blank_send_read_cmd => op.state = .blank_recv_read_payload,
        .blank_recv_read_payload => {
            const source = try readBlockData(op, data);
            op.block_nonblank = !std.mem.allEqual(u8, source, op.device.blank_value);
            op.offset += source.len;
            op.state = if (capabilities.forProgrammer(op.programmer).?.status_after_read_block)
                .blank_send_read_status
            else
                try afterBlankReadStatus(op);
        },
        .blank_send_read_status => op.state = .blank_recv_read_status,
        .blank_recv_read_status => {
            try checkStatus(op, data);
            op.state = try afterBlankReadStatus(op);
        },
        .send_end_after_blank => {
            op.transaction_open = false;
            op.state = .send_post_blank_begin;
        },
        .send_post_blank_begin => {
            op.transaction_open = true;
            op.state = .send_post_blank_status;
        },
        .send_post_blank_status => op.state = .recv_post_blank_status,
        .recv_post_blank_status => {
            try checkStatus(op, data);
            op.offset = 0;
            op.state = if (op.unprotect_before and op.programmer != .t76) .send_protect_off else .send_write_cmd;
        },
        .send_write_cmd => op.state = .send_write_payload,
        .send_write_payload => {
            op.t56_payload_pending = false;
            if (capabilities.forProgrammer(op.programmer).?.status_after_write_block) {
                op.state = .send_write_status;
                return;
            }
            const len = currentWriteLen(op);
            op.offset += len;
            if (op.offset < op.data.len) {
                op.state = .send_write_payload;
            } else if (op.verify) {
                op.offset = 0;
                op.state = .send_end_before_verify;
            } else if (op.protect_after) {
                op.state = .send_protect_on;
            } else {
                op.state = .send_final_end;
            }
        },
        .send_write_status => op.state = .recv_write_status,
        .recv_write_status => {
            try checkStatus(op, data);
            op.offset += currentWriteLen(op);
            if (op.offset < op.data.len) {
                op.state = .send_write_cmd;
            } else if (op.verify) {
                op.offset = 0;
                op.state = .send_end_before_verify;
            } else if (op.protect_after) {
                op.state = .send_protect_on;
            } else {
                op.state = .send_final_end;
            }
        },
        .send_end_before_verify => {
            op.transaction_open = false;
            op.state = .send_verify_begin;
        },
        .send_verify_begin => {
            op.transaction_open = true;
            op.state = .send_verify_begin_status;
        },
        .send_verify_begin_status => op.state = .recv_verify_begin_status,
        .recv_verify_begin_status => {
            try checkStatus(op, data);
            op.offset = 0;
            op.state = .verify_send_read_cmd;
        },
        .send_protect_on => op.state = if (capabilities.forProgrammer(op.programmer).?.status_after_protection) .send_protect_on_status else .send_final_end,
        .send_protect_on_status => op.state = .recv_protect_on_status,
        .recv_protect_on_status => {
            try checkStatus(op, data);
            op.state = .send_final_end;
        },
        .send_read_cmd => op.state = .recv_read_payload,
        .recv_read_payload => {
            const source = try readBlockData(op, data);
            @memcpy(op.data[op.offset .. op.offset + source.len], source);
            op.offset += source.len;
            op.state = if (capabilities.forProgrammer(op.programmer).?.status_after_read_block)
                .send_read_status
            else if (op.offset < op.data.len)
                if (op.programmer == .t76) .recv_read_payload else .send_read_cmd
            else
                .send_final_end;
        },
        .send_read_status => op.state = .recv_read_status,
        .recv_read_status => {
            try checkStatus(op, data);
            op.state = if (op.offset < op.data.len) .send_read_cmd else .send_final_end;
        },
        .verify_send_read_cmd => op.state = .verify_recv_read_payload,
        .verify_recv_read_payload => {
            const source = try readBlockData(op, data);
            @memcpy(op.verify_data[op.offset .. op.offset + source.len], source);
            op.offset += source.len;
            op.state = if (capabilities.forProgrammer(op.programmer).?.status_after_read_block)
                .verify_send_read_status
            else if (op.programmer == .t76 and op.offset < op.verify_data.len)
                .verify_recv_read_payload
            else
                try afterVerifyReadStatus(op);
        },
        .verify_send_read_status => op.state = .verify_recv_read_status,
        .verify_recv_read_status => {
            try checkStatus(op, data);
            op.state = try afterVerifyReadStatus(op);
        },
        .send_final_end => {
            op.transaction_open = false;
            op.state = if (op.t76_fpga_dirty) .send_t76_reset else .done;
        },
        .send_abort_end => {
            op.transaction_open = false;
            op.state = if (op.t76_fpga_dirty) .send_abort_t76_reset else .failed;
        },
        .send_t76_reset => op.state = .recv_t76_reset,
        .recv_t76_reset => {
            try checkT76Ack(op, data);
            op.t76_fpga_dirty = false;
            op.state = .done;
        },
        .send_abort_t76_reset => op.state = .recv_abort_t76_reset,
        .recv_abort_t76_reset => {
            try checkT76Ack(op, data);
            op.t76_fpga_dirty = false;
            op.state = .failed;
        },
        .done, .failed => {},
    }
}

fn outTransfer(op: *Operation, endpoint: u8, bytes: []const u8) Transfer {
    _ = op;
    const ptr: u32 = if (builtin.target.cpu.arch == .wasm32) @intCast(@intFromPtr(bytes.ptr)) else 0;
    return .{ .kind = .out, .endpoint = endpoint, .ptr = ptr, .len = @intCast(bytes.len) };
}

fn inTransfer(endpoint: u8, len: u32) Transfer {
    return .{ .kind = .in, .endpoint = endpoint, .len = len };
}

fn writeBeginPacket(op: *Operation) void {
    if (op.programmer == .t76) {
        t76.writeBeginPacket(&op.command, op.descriptor);
    } else {
        t48.writeBeginPacket(&op.command, op.programmer, op.descriptor);
    }
}

fn readCommand(memory: model.MemoryKind) u8 {
    return switch (memory) {
        .code => command.read_code,
        .data => command.read_data,
        .user => command.read_user_data,
    };
}

fn writeCommand(memory: model.MemoryKind) u8 {
    return switch (memory) {
        .code => command.write_code,
        .data => command.write_data,
        .user => command.write_user_data,
    };
}

fn readTotal(op: *const Operation) usize {
    return switch (op.state) {
        .blank_send_read_cmd, .blank_recv_read_payload => memorySize(op.device, op.memory),
        .verify_send_read_cmd, .verify_recv_read_payload => op.verify_data.len,
        else => op.data.len,
    };
}

fn readFrameLen(op: *const Operation) usize {
    const descriptor_chunk = @max(@as(usize, op.descriptor.read_buffer_size), 1);
    const chunk = if (op.programmer == .t56) @min(descriptor_chunk, packet.t56_read_payload_max) else descriptor_chunk;
    return @min(chunk, readTotal(op));
}

fn currentReadLen(op: *const Operation) usize {
    return @min(readFrameLen(op), readTotal(op) - op.offset);
}

fn readBlockData(op: *Operation, data: []const u8) ![]const u8 {
    const len = currentReadLen(op);
    // The T76 initializer declares one fixed frame width for the entire stream.
    // The final frame can extend beyond the prefix the caller wants to verify.
    const required = if (op.programmer == .t76) readFrameLen(op) else len;
    if (data.len < required) {
        setShortRead(op, data.len, required);
        return error.ShortRead;
    }
    return data[0..len];
}

fn currentWriteLen(op: *Operation) usize {
    const chunk = @max(@as(usize, op.descriptor.write_buffer_size), 1);
    return @min(chunk, op.data.len - op.offset);
}

fn memorySize(device: catalog.DeviceRecord, memory: model.MemoryKind) usize {
    return switch (memory) {
        .code => device.code_memory_size,
        .data => device.data_memory_size,
        .user => device.data_memory2_size,
    };
}

fn validPinCheck(device: catalog.DeviceRecord) bool {
    const map = device.pin_check orelse return false;
    const package = model.decodePackageDetails(device.package_details_raw);
    if (!device.supports(.t48) or map.gnd_pins.len == 0 or map.mask.len == 0 or
        package.pin_count == 0 or package.pin_count > packet.main_zif_pin_count or package.pin_count % 2 != 0) return false;
    for (map.gnd_pins) |zif_pin| _ = devicePinNumber(zif_pin, package.pin_count) catch return false;
    for (map.mask) |zif_pin| _ = devicePinNumber(zif_pin, package.pin_count) catch return false;
    return true;
}

fn devicePinNumber(zif_pin: u8, package_pins: u8) !u8 {
    if (zif_pin == 0 or zif_pin > packet.main_zif_pin_count) return error.PinCheckUnavailable;
    const half = package_pins / 2;
    const gap = packet.main_zif_pin_count - package_pins;
    const device_pin = if (zif_pin <= half)
        zif_pin
    else if (zif_pin > packet.main_zif_pin_count - half)
        zif_pin - gap
    else
        return error.PinCheckUnavailable;
    if (device_pin == 0 or device_pin > package_pins) return error.PinCheckUnavailable;
    return device_pin;
}

fn cleanupState(op: *Operation) State {
    if (op.t56_payload_pending) return .failed;
    if (op.transaction_open and op.state != .send_final_end and op.state != .send_abort_end) return .send_abort_end;
    if (op.pin_drivers_active and op.state != .send_pin_cleanup and op.state != .send_abort_pin_reset) return .send_abort_pin_reset;
    if (op.t76_fpga_dirty and op.state != .send_t76_reset and op.state != .send_abort_t76_reset and op.state != .recv_abort_t76_reset) return .send_abort_t76_reset;
    return .failed;
}

fn abortState(op: *Operation) State {
    if (op.t56_payload_pending) return .failed;
    if (op.transaction_open) return .send_abort_end;
    if (op.pin_drivers_active) return .send_abort_pin_reset;
    if (op.t76_fpga_dirty) return .send_abort_t76_reset;
    return .failed;
}

fn startT76Upload(op: *Operation, after: State) State {
    op.after_t76_upload = after;
    return .send_t76_bitstream_begin;
}

fn shouldCheckChipId(op: *Operation) bool {
    return !op.skip_id_check and op.device.chip_id != 0 and op.device.chip_id_bytes_count != 0;
}

fn afterChipIdState(op: *Operation) State {
    return switch (op.kind) {
        .read => .send_read_cmd,
        .write => if (needsT76EarlyUnprotect(op))
            .send_t76_protect_off
        else if (op.erase)
            .send_erase
        else if (op.device.requiresBlankBeforeWrite())
            .blank_send_read_cmd
        else if (op.unprotect_before and op.programmer != .t76)
            .send_protect_off
        else
            .send_write_cmd,
        .pin_check => .send_pin_reset,
    };
}

fn needsT76EarlyUnprotect(op: *Operation) bool {
    if (op.programmer != .t76 or op.t76_unprotected) return false;
    const flags = model.decodeFlags(op.device.flags_raw, op.device.voltages_raw, op.device.chip_info, op.device.protocol_id);
    return flags.off_protect_before;
}

fn afterBlankReadStatus(op: *Operation) !State {
    if (op.block_nonblank) return error.TargetNotBlank;
    if (op.offset == memorySize(op.device, op.memory)) return .send_end_after_blank;
    return if (op.programmer == .t76) .blank_recv_read_payload else .blank_send_read_cmd;
}

fn isBlankCheckState(state: State) bool {
    return switch (state) {
        .blank_send_read_cmd, .blank_recv_read_payload, .blank_send_read_status, .blank_recv_read_status, .send_end_after_blank, .send_post_blank_begin, .send_post_blank_status, .recv_post_blank_status => true,
        else => false,
    };
}

fn afterVerifyReadStatus(op: *Operation) !State {
    if (op.offset < op.verify_data.len) return .verify_send_read_cmd;
    if (std.mem.eql(u8, op.data, op.verify_data)) return if (op.protect_after) .send_protect_on else .send_final_end;
    return error.VerifyFailed;
}

fn blockCount(total: usize, chunk: usize) usize {
    if (chunk == 0) return 0;
    return (total + chunk - 1) / chunk;
}

fn validateOperationAlgorithm(op: *Operation) !void {
    const requirement = op.device.algorithmFor(op.programmer) orelse {
        if (capabilities.forProgrammer(op.programmer)) |value| {
            if (value.requires_algorithm) return error.AlgorithmUnavailable;
        }
        return;
    };
    const bytes = if (op.programmer == .t56) op.t56_algorithm else op.t76_algorithm;
    if (bytes.len == 0) return error.AlgorithmUnavailable;
    if (bytes.len != requirement.size) return error.InvalidAlgorithm;
    var digest: [32]u8 = undefined;
    std.crypto.hash.sha2.Sha256.hash(bytes, &digest, .{});
    if (!std.mem.eql(u8, &digest, &requirement.sha256)) return error.InvalidAlgorithm;
}

fn checkT76Ack(op: *Operation, data: []const u8) !void {
    if (op.t76_reply == .ambiguous_reset) return error.AmbiguousResetAcknowledgment;
    if (data.len < packet.short_command_len) {
        setShortRead(op, data.len, packet.short_command_len);
        return error.ShortRead;
    }
    op.t76_reply = .none;
    if (data[1] != 0) return error.ProgrammerStatusError;
}

fn checkStatus(op: *Operation, data: []const u8) !void {
    try checkResponseValidation(op, data.len, capabilities.validateStatusResponse(data));
}

fn checkEraseResponse(op: *Operation, data: []const u8) !void {
    try checkResponseValidation(op, data.len, capabilities.validateEraseResponse(op.programmer, data));
}

fn checkResponseValidation(op: *Operation, actual: usize, validation: capabilities.ResponseValidation) !void {
    if (validation != .short) op.t76_reply = .none;
    return switch (validation) {
        .ok => {},
        .short => |required| {
            setShortRead(op, actual, required);
            return error.ShortRead;
        },
        .overcurrent => error.Overcurrent,
        .programmer_status_error => error.ProgrammerStatusError,
    };
}

fn checkChipId(op: *Operation, data: []const u8) !void {
    const required = 2 + op.device.chip_id_bytes_count;
    if (data.len < required) {
        setShortRead(op, data.len, required);
        return error.ShortRead;
    }
    op.t76_reply = .none;
    const id_type = data[0];
    const id_len = @min(op.device.chip_id_bytes_count, 4);
    const byte_order: endian.Endian = if (id_type == 3 or id_type == 4) .little else .big;
    const actual: u32 = if (id_len == 0) 0 else @intCast(endian.loadInt(data[2 .. 2 + id_len], byte_order));
    const id = t48.ChipId{ .id_type = id_type, .value = actual };
    if (!id.matches(op.device.chip_id) and !op.continue_on_id_mismatch) return error.ChipIdMismatch;
}

fn setShortRead(op: *Operation, actual: usize, required: usize) void {
    op.short_read_actual = actual;
    op.short_read_required = required;
}

fn programmerFromAbi(value: u32) !model.Programmer {
    return switch (value) {
        0 => .auto,
        1 => .t48,
        2 => .t56,
        3 => .t76,
        else => error.InvalidProgrammer,
    };
}

fn memoryFromAbi(value: u32) !model.MemoryKind {
    return switch (value) {
        0 => .code,
        1 => .data,
        2 => .user,
        else => error.InvalidMemoryKind,
    };
}

fn operationFromHandle(handle: u32) *Operation {
    return @ptrFromInt(handle);
}

fn sliceConst(ptr: u32, len: u32) []const u8 {
    if (ptr == 0 or len == 0) return &.{};
    const bytes: [*]const u8 = @ptrFromInt(ptr);
    return bytes[0..len];
}

fn copyOptionalBytes(ptr: u32, len: u32) ![]u8 {
    if (ptr == 0 and len == 0) return &.{};
    if (ptr == 0 or len == 0) return error.InvalidAlgorithm;
    return try allocator().dupe(u8, sliceConst(ptr, len));
}

fn writeJsonString(writer: anytype, text: []const u8) !void {
    try writer.writeByte('"');
    for (text) |byte| {
        switch (byte) {
            '"' => try writer.writeAll("\\\""),
            '\\' => try writer.writeAll("\\\\"),
            '\n' => try writer.writeAll("\\n"),
            '\r' => try writer.writeAll("\\r"),
            '\t' => try writer.writeAll("\\t"),
            0x08 => try writer.writeAll("\\b"),
            0x0c => try writer.writeAll("\\f"),
            0x00...0x07, 0x0b, 0x0e...0x1f => try writer.print("\\u00{x:0>2}", .{byte}),
            else => try writer.writeByte(byte),
        }
    }
    try writer.writeByte('"');
}

fn writeJsonStringArray(writer: anytype, values: []const []const u8) !void {
    try writer.writeByte('[');
    for (values, 0..) |value, index| {
        if (index != 0) try writer.writeByte(',');
        try writeJsonString(writer, value);
    }
    try writer.writeByte(']');
}

fn writeDeviceSummaryJson(writer: anytype, summary: catalog.DeviceSummary) !void {
    try writer.writeAll("{\"name\":");
    try writeJsonString(writer, summary.name);
    try writer.writeAll(",\"aliases\":");
    try writeJsonStringArray(writer, summary.aliases);
    try writer.writeAll(",\"chipType\":");
    try writeJsonString(writer, chipTypeName(summary.chip_type));
    try writer.print(
        ",\"codeMemorySize\":{d},\"dataMemorySize\":{d},\"userMemorySize\":{d},\"packagePins\":{d},\"pageSize\":{d},\"chipId\":{d},\"chipIdBytesCount\":{d},\"blankValue\":{d},\"canErase\":{},\"supportsUnprotect\":{},\"supportsProtect\":{},\"supportsPinCheck\":{},\"supportsT48\":{},\"supportsT56\":{},\"supportsT76\":{},\"algorithms\":[",
        .{
            summary.code_memory_size,
            summary.data_memory_size,
            summary.user_memory_size,
            summary.package_pins,
            summary.page_size,
            summary.chip_id,
            summary.chip_id_bytes_count,
            summary.blank_value,
            summary.can_erase,
            summary.supports_unprotect,
            summary.supports_protect,
            summary.supports_pin_check,
            summary.supports_t48,
            summary.supports_t56,
            summary.supports_t76,
        },
    );
    var wrote_algorithm = false;
    if (summary.t56_algorithm) |requirement| {
        try writeAlgorithmRequirementJson(writer, "t56", requirement);
        wrote_algorithm = true;
    }
    if (summary.t76_algorithm) |requirement| {
        if (wrote_algorithm) try writer.writeByte(',');
        try writeAlgorithmRequirementJson(writer, "t76", requirement);
    }
    try writer.writeAll("]}");
}

fn writeAlgorithmRequirementJson(writer: anytype, programmer: []const u8, requirement: anytype) !void {
    try writer.writeAll("{\"programmer\":");
    try writeJsonString(writer, programmer);
    try writer.writeAll(",\"name\":");
    try writeJsonString(writer, requirement.name);
    try writer.print(",\"size\":{d},\"sha256\":\"", .{requirement.size});
    for (requirement.sha256) |byte| try writer.print("{x:0>2}", .{byte});
    try writer.writeAll("\"}");
}

fn pinCheckResultJson(op: *Operation) ![]u8 {
    const map = op.device.pin_check orelse return error.PinCheckUnavailable;
    const package = model.decodePackageDetails(op.device.package_details_raw);
    var out: std.Io.Writer.Allocating = .init(allocator());
    errdefer out.deinit();
    try out.writer.writeAll("{\"passed\":");
    var passed = true;
    for (map.mask) |zif_pin| {
        if (op.pin_read.high & (@as(u64, 1) << @intCast(zif_pin - 1)) == 0) passed = false;
    }
    try out.writer.print("{},\"checkedPins\":[", .{passed});
    for (map.mask, 0..) |zif_pin, index| {
        if (index != 0) try out.writer.writeByte(',');
        try out.writer.print("{d}", .{try devicePinNumber(zif_pin, package.pin_count)});
    }
    try out.writer.writeAll("],\"badPins\":[");
    var bad_index: usize = 0;
    for (map.mask) |zif_pin| {
        if (op.pin_read.high & (@as(u64, 1) << @intCast(zif_pin - 1)) != 0) continue;
        if (bad_index != 0) try out.writer.writeByte(',');
        bad_index += 1;
        try out.writer.print("{d}", .{try devicePinNumber(zif_pin, package.pin_count)});
    }
    try out.writer.writeAll("]}");
    return out.toOwnedSlice();
}

fn chipTypeName(chip_type: model.ChipType) []const u8 {
    return switch (chip_type) {
        .memory => "memory",
        .mcu => "mcu",
        .pld => "pld",
        .sram => "sram",
        .logic => "logic",
        .nand => "nand",
        .emmc => "emmc",
        .vga => "vga",
    };
}

fn setResult(bytes: []u8) u32 {
    clearLastResult();
    clearLastError();
    last_result = bytes;
    return 0;
}

fn setError(message: []const u8) u32 {
    clearLastError();
    clearLastResult();
    last_error = allocator().dupe(u8, message) catch &.{};
    return 1;
}

fn clearLastResult() void {
    if (last_result.len == 0) return;
    allocator().free(last_result);
    last_result = &.{};
}

fn clearLastError() void {
    last_error_code = 0;
    if (last_error.len == 0) return;
    allocator().free(last_error);
    last_error = &.{};
}

fn setOperationResult(op: *Operation, bytes: []u8) u32 {
    clearOperationResult(op);
    clearOperationError(op);
    op.result = bytes;
    return 0;
}

fn clearOperationResult(op: *Operation) void {
    if (op.result.len == 0) return;
    allocator().free(op.result);
    op.result = &.{};
}

fn setOperationError(op: *Operation, err: anyerror) void {
    clearOperationError(op);
    clearOperationResult(op);
    op.error_code = errorCode(err);
    op.error_message = if (err == error.ShortRead and op.short_read_required > 0)
        std.fmt.allocPrint(
            allocator(),
            "ShortRead in {s}: received {d} of {d} required bytes",
            .{ @tagName(op.state), op.short_read_actual, op.short_read_required },
        ) catch &.{}
    else
        allocator().dupe(u8, @errorName(err)) catch &.{};
}

fn clearOperationError(op: *Operation) void {
    if (op.error_message.len == 0) return;
    allocator().free(op.error_message);
    op.error_message = &.{};
}

fn resetAbiGlobalsForTest() void {
    if (!comptime builtin.is_test) return;
    clearLastResult();
    clearLastError();
}

fn errorCode(err: anyerror) u32 {
    return switch (err) {
        error.UnsupportedProgrammer => 10,
        error.ProgrammerMismatch => 11,
        error.DeviceNotFound => 12,
        error.ChipIdMismatch => 13,
        error.Overcurrent => 14,
        error.ProgrammerStatusError => 15,
        error.VerifyFailed => 16,
        error.AlgorithmUnavailable => 17,
        error.PayloadBufferTooSmall => 18,
        error.EmptyMemoryRegion => 19,
        error.InputTooLarge => 20,
        error.ProgrammerInBootloader => 21,
        error.OperationAborted => 22,
        error.WebUSBTransferFailed => 23,
        error.ShortRead => 24,
        error.TargetNotBlank => 25,
        error.PinCheckUnavailable => 26,
        error.ProtectionUnsupported => 27,
        error.InvalidAlgorithm => 28,
        error.VerifyRequired => 29,
        error.InvalidInput => 30,
        else => 1,
    };
}

fn phaseCode(state: State) u32 {
    return switch (state) {
        .send_info, .recv_info, .send_t56_bitstream_header, .send_t56_bitstream_payload, .send_t76_bitstream_begin, .recv_t76_bitstream_begin, .send_t76_bitstream_block, .send_t76_bitstream_end, .recv_t76_bitstream_end, .send_begin, .send_begin_status, .recv_begin_status, .send_post_id_begin, .send_post_id_status, .recv_post_id_status, .send_second_begin, .send_second_status, .recv_second_status, .send_t76_protect_off, .send_end_after_t76_protect_off, .send_post_t76_protect_begin, .send_post_t76_protect_status, .recv_post_t76_protect_status, .send_post_blank_begin, .send_post_blank_status, .recv_post_blank_status => 1,
        .send_pin_reset, .send_pin_pulldowns, .send_pin_ground, .send_pin_read, .recv_pin_read => 5,
        .send_chip_id, .recv_chip_id, .send_end_after_chip_id => 2,
        .send_erase, .recv_erase, .send_end_after_erase => 3,
        .send_protect_off, .send_protect_off_status, .recv_protect_off_status, .send_write_cmd, .send_write_payload, .send_write_status, .recv_write_status, .send_protect_on, .send_protect_on_status, .recv_protect_on_status => 4,
        .blank_send_read_cmd, .blank_recv_read_payload, .blank_send_read_status, .blank_recv_read_status, .send_end_after_blank, .send_read_cmd, .recv_read_payload, .send_read_status, .recv_read_status => 5,
        .send_end_before_verify, .send_verify_begin, .send_verify_begin_status, .recv_verify_begin_status, .verify_send_read_cmd, .verify_recv_read_payload, .verify_send_read_status, .verify_recv_read_status => 6,
        .send_pin_cleanup, .send_abort_pin_reset, .send_final_end, .send_abort_end, .send_t76_reset, .recv_t76_reset, .send_abort_t76_reset, .recv_abort_t76_reset => 7,
        .done => 8,
        .failed => 9,
    };
}

fn failStart(err: anyerror, message: []const u8) u32 {
    _ = setError(message);
    last_error_code = errorCode(err);
    return 0;
}

test "device list ABI returns JSON" {
    if (builtin.target.cpu.arch != .wasm32) return error.SkipZigTest;
    defer resetAbiGlobalsForTest();
    const rc = mp_device_list(0, 0, 1, 10);
    try std.testing.expectEqual(@as(u32, 0), rc);
    const ptr = mp_result_ptr();
    const len = mp_result_len();
    const bytes = sliceConst(ptr, len);
    try std.testing.expect(std.mem.indexOf(u8, bytes, "AT28C64B") != null);
}

test "Wasm ABI rejects an input transfer longer than its request" {
    if (builtin.target.cpu.arch != .wasm32) return error.SkipZigTest;
    var op = Operation{
        .kind = .read,
        .requested_programmer = .t48,
        .device = catalog.devices[0],
        .descriptor = catalog.devices[0].descriptor(.t48),
        .memory = .code,
        .state = .recv_info,
    };
    defer clearOperationError(&op);
    const handle: u32 = @intCast(@intFromPtr(&op));
    try std.testing.expectEqual(@backingInt(TransferKind.in), mp_operation_next(handle));
    var reply: [packet.system_info_response_len + 1]u8 = @splat(0);
    reply[4] = 1;
    reply[6] = 7;
    try std.testing.expectEqual(@as(u32, 1), mp_operation_complete(handle, 0, @intCast(@intFromPtr(&reply)), reply.len));
    try std.testing.expectEqual(errorCode(error.WebUSBTransferFailed), mp_operation_error_code(handle));
    try std.testing.expectEqual(@backingInt(TransferKind.failed), mp_operation_next(handle));
}

test "JSON string writer escapes generated catalog names" {
    var out: std.Io.Writer.Allocating = .init(std.testing.allocator);
    defer out.deinit();
    try writeJsonString(&out.writer, "A\"B\\C\n");
    const bytes = try out.toOwnedSlice();
    defer std.testing.allocator.free(bytes);
    try std.testing.expectEqualStrings("\"A\\\"B\\\\C\\n\"", bytes);
}

test "Wasm start write rejects empty input before operation allocation" {
    defer resetAbiGlobalsForTest();

    const rc = mp_start_write_rom(1, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0);
    try std.testing.expectEqual(@as(u32, 0), rc);
    try std.testing.expectEqualStrings("input data is empty", last_error);
    try std.testing.expectEqual(errorCode(error.InputTooLarge), mp_last_error_code());
}

test "Wasm start write rejects a null pointer with non-empty input" {
    defer resetAbiGlobalsForTest();

    const rc = mp_start_write_rom(1, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0);
    try std.testing.expectEqual(@as(u32, 0), rc);
    try std.testing.expectEqualStrings("invalid data pointer", last_error);
    try std.testing.expectEqual(errorCode(error.InvalidInput), mp_last_error_code());
}

test "ABI result and error buffers clear each other" {
    defer resetAbiGlobalsForTest();

    const alloc = allocator();
    try std.testing.expectEqual(@as(u32, 1), setError("first failure"));
    try std.testing.expectEqualStrings("first failure", last_error);

    const result = try alloc.dupe(u8, "ok");
    try std.testing.expectEqual(@as(u32, 0), setResult(result));
    try std.testing.expectEqualStrings("ok", last_result);
    try std.testing.expectEqual(@as(usize, 0), last_error.len);

    try std.testing.expectEqual(@as(u32, 1), setError("second failure"));
    try std.testing.expectEqualStrings("second failure", last_error);
    try std.testing.expectEqual(@as(usize, 0), last_result.len);
}

test "T48 Wasm write operation sequences write status and verify transfers" {
    const alloc = allocator();
    const data = try alloc.dupe(u8, &.{ 0x12, 0x34, 0x56, 0x78 });
    var op = Operation{
        .kind = .write,
        .requested_programmer = .auto,
        .device = catalog.devices[0],
        .descriptor = catalog.devices[0].descriptor(.t48),
        .memory = .code,
        .state = .recv_info,
        .data = data,
        .erase = false,
        .verify = true,
        .skip_id_check = true,
    };
    defer {
        alloc.free(op.data);
        if (op.verify_data.len != 0) alloc.free(op.verify_data);
        if (op.payload.len != 0) alloc.free(op.payload);
    }

    var info: [packet.system_info_response_len]u8 = @splat(0);
    info[4] = 1;
    info[5] = 2;
    info[6] = 7;
    @memcpy(info[8..24], "2026-07-04......");
    @memcpy(info[24..32], "T48CODE!");
    @memcpy(info[32..54], "SERIAL-T48-00000000000");
    var status: [32]u8 = @splat(0);

    try completeTransfer(&op, &info);
    try expectNextTransfer(&op, .out, 1, 64); // begin
    try completeTransfer(&op, &.{});
    try expectNextTransfer(&op, .out, 1, 8); // begin status command
    try completeTransfer(&op, &.{});
    try completeTransfer(&op, &status);
    try expectNextTransfer(&op, .out, 1, 8); // write command
    try completeTransfer(&op, &.{});
    try expectNextTransfer(&op, .out, 2, 128); // padded T48 payload endpoint
    try std.testing.expectEqualSlices(u8, data, op.payload[0..data.len]);
    try std.testing.expect(std.mem.allEqual(u8, op.payload[data.len..], 0));
    try completeTransfer(&op, &.{});
    try expectNextTransfer(&op, .out, 1, 8); // write status command
    try completeTransfer(&op, &.{});
    try completeTransfer(&op, &status);
    try std.testing.expectEqual(@as(usize, 0), op.offset);
    try expectNextTransfer(&op, .out, 1, 8); // end write transaction before verify
    try completeTransfer(&op, &.{});
    try expectNextTransfer(&op, .out, 1, 64); // begin independent verify transaction
    try completeTransfer(&op, &.{});
    try expectNextTransfer(&op, .out, 1, 8); // verify begin status command
    try completeTransfer(&op, &.{});
    try completeTransfer(&op, &status);
    try expectNextTransfer(&op, .out, 1, 8); // verify read command
    try completeTransfer(&op, &.{});
    try expectNextTransfer(&op, .in, 2, 64); // T48 firmware minimum read frame
    var read_payload: [packet.t48_min_read_payload_len]u8 = @splat(0);
    @memcpy(read_payload[0..data.len], data);
    try completeTransfer(&op, &read_payload);
    try expectNextTransfer(&op, .out, 1, 8); // verify read status command
    try completeTransfer(&op, &.{});
    try completeTransfer(&op, &status);
    try expectNextTransfer(&op, .out, 1, 8); // final end transaction
    try completeTransfer(&op, &.{});
    try std.testing.expectEqual(State.done, op.state);
}

test "Wasm chip ID check ends and restarts the programming transaction" {
    const device = try catalog.find("M27C64A", .t48);
    var op = Operation{
        .kind = .read,
        .requested_programmer = .t48,
        .programmer = .t48,
        .device = device,
        .descriptor = device.descriptor(.t48),
        .memory = .code,
        .state = .recv_chip_id,
        .transaction_open = true,
    };
    var chip_id: [packet.chip_id_len]u8 = @splat(0);
    chip_id[0] = 1;
    chip_id[2] = 0x9b;
    chip_id[3] = 0x08;

    try completeTransfer(&op, &chip_id);
    try expectNextTransfer(&op, .out, endpoints.command, packet.short_command_len);
    try std.testing.expectEqual(command.end_transaction, op.command[0]);
    try completeTransfer(&op, &.{});
    try expectNextTransfer(&op, .out, endpoints.command, packet.begin_len);
    try std.testing.expectEqual(command.begin_transaction, op.command[0]);
}

test "Wasm rejects unknown chip ID formats even when the value matches" {
    for ([_]model.Programmer{ .t48, .t56 }) |programmer| {
        const device = try catalog.find("M27C64A", programmer);
        var op = Operation{
            .kind = .write,
            .requested_programmer = programmer,
            .programmer = programmer,
            .device = device,
            .descriptor = device.descriptor(programmer),
            .memory = .code,
            .state = .recv_chip_id,
            .transaction_open = true,
        };
        try std.testing.expectError(error.ChipIdMismatch, completeTransfer(&op, &.{ 0xff, 0, 0x9b, 0x08 }));
    }
}

test "T56 and T76 Wasm transaction restarts do not re-upload the algorithm" {
    const restart_states = [_]State{
        .send_end_after_chip_id,
        .send_end_after_erase,
        .send_end_after_blank,
        .send_end_before_verify,
    };
    for ([_]model.Programmer{ .t56, .t76 }) |programmer| {
        for (restart_states) |restart_state| {
            var op = Operation{
                .kind = .write,
                .requested_programmer = programmer,
                .programmer = programmer,
                .device = catalog.devices[0],
                .descriptor = catalog.devices[0].descriptor(programmer),
                .memory = .code,
                .state = restart_state,
                .transaction_open = true,
            };

            try completeTransfer(&op, &.{});
            const transfer = try nextTransfer(&op);
            try std.testing.expectEqual(TransferKind.out, transfer.kind);
            try std.testing.expectEqual(endpoints.command, transfer.endpoint);
            try std.testing.expectEqual(@as(u32, packet.begin_len), transfer.len);
            try std.testing.expectEqual(command.begin_transaction, op.command[0]);
        }
    }
}

test "Wasm non-erasable writes reject a nonblank target" {
    const device = try catalog.find("M27C64A", .t48);
    var write_data = [_]u8{0xaa};
    var op = Operation{
        .kind = .write,
        .requested_programmer = .t48,
        .programmer = .t48,
        .device = device,
        .descriptor = device.descriptor(.t48),
        .memory = .code,
        .state = .recv_begin_status,
        .data = &write_data,
        .erase = false,
        .skip_id_check = true,
        .transaction_open = true,
    };
    var status: [packet.status_len]u8 = @splat(0);

    try completeTransfer(&op, &status);
    try expectNextTransfer(&op, .out, endpoints.command, packet.short_command_len);
    try std.testing.expectEqual(command.read_code, op.command[0]);
    try completeTransfer(&op, &.{});
    try expectNextTransfer(&op, .in, endpoints.payload, 512);
    var target: [512]u8 = @splat(0xff);
    target[0] = 0;
    try completeTransfer(&op, &target);
    try expectNextTransfer(&op, .out, endpoints.command, packet.short_command_len);
    try std.testing.expectEqual(command.request_status, op.command[0]);
    try completeTransfer(&op, &.{});
    try expectNextTransfer(&op, .in, endpoints.command, packet.status_len);
    try std.testing.expectError(error.TargetNotBlank, completeTransfer(&op, &status));
}

test "T48 and T56 Wasm report hardware faults during a nonblank block read" {
    for ([_]model.Programmer{ .t48, .t56 }) |programmer| {
        const device = try catalog.find("M27C64A", programmer);
        for ([_]usize{ 0, 12 }) |fault_byte| {
            var op = Operation{
                .kind = .write,
                .requested_programmer = programmer,
                .programmer = programmer,
                .device = device,
                .descriptor = device.descriptor(programmer),
                .memory = .code,
                .state = .blank_recv_read_payload,
                .transaction_open = true,
            };
            const last_block: [packet.t48_min_read_payload_len]u8 = @splat(0);
            op.offset = device.code_memory_size - last_block.len;
            try completeTransfer(&op, &last_block);
            try expectNextTransfer(&op, .out, endpoints.command, packet.short_command_len);
            try std.testing.expectEqual(command.request_status, op.command[0]);
            try completeTransfer(&op, &.{});
            try expectNextTransfer(&op, .in, endpoints.command, packet.status_len);
            var status: [packet.status_len]u8 = @splat(0);
            status[fault_byte] = 1;
            const fault = if (fault_byte == 12) error.Overcurrent else error.ProgrammerStatusError;
            try std.testing.expectError(fault, completeTransfer(&op, &status));
        }
    }
}

test "Wasm blank check uses a separate write transaction" {
    const device = try catalog.find("M27C64A", .t48);
    var write_data = [_]u8{0xaa};
    var op = Operation{
        .kind = .write,
        .requested_programmer = .t48,
        .programmer = .t48,
        .device = device,
        .descriptor = device.descriptor(.t48),
        .memory = .code,
        .state = .blank_recv_read_payload,
        .data = &write_data,
        .offset = device.code_memory_size - 4,
        .erase = false,
        .skip_id_check = true,
        .transaction_open = true,
    };
    op.descriptor.read_buffer_size = 4;
    var target: [packet.t48_min_read_payload_len]u8 = @splat(0xff);
    var status: [packet.status_len]u8 = @splat(0);

    try completeTransfer(&op, &target);
    try expectNextTransfer(&op, .out, endpoints.command, packet.short_command_len);
    try std.testing.expectEqual(command.request_status, op.command[0]);
    try completeTransfer(&op, &.{});
    try completeTransfer(&op, &status);
    try expectNextTransfer(&op, .out, endpoints.command, packet.short_command_len);
    try std.testing.expectEqual(command.end_transaction, op.command[0]);
    try completeTransfer(&op, &.{});
    try expectNextTransfer(&op, .out, endpoints.command, packet.begin_len);
    try std.testing.expectEqual(command.begin_transaction, op.command[0]);
}

test "Wasm blank-checks after an electrical erase" {
    var write_data = [_]u8{0xaa};
    var op = Operation{
        .kind = .write,
        .requested_programmer = .t48,
        .programmer = .t48,
        .device = catalog.devices[0],
        .descriptor = catalog.devices[0].descriptor(.t48),
        .memory = .code,
        .state = .recv_second_status,
        .data = &write_data,
        .erase = true,
        .skip_id_check = true,
        .transaction_open = true,
    };
    var status: [packet.status_len]u8 = @splat(0);

    try completeTransfer(&op, &status);
    try expectNextTransfer(&op, .out, endpoints.command, packet.short_command_len);
    try std.testing.expectEqual(command.read_code, op.command[0]);
}

test "Wasm system info probe requests the full response buffer" {
    var op = Operation{
        .kind = .read,
        .requested_programmer = .auto,
        .device = catalog.devices[0],
        .descriptor = catalog.devices[0].descriptor(.t48),
        .memory = .code,
        .state = .recv_info,
    };

    try expectNextTransfer(&op, .in, endpoints.command, packet.system_info_response_len);
}

test "T48 Wasm pin check resets drivers and reports device pins" {
    var op = Operation{
        .kind = .pin_check,
        .requested_programmer = .t48,
        .device = catalog.devices[0],
        .descriptor = catalog.devices[0].descriptor(.t48),
        .memory = .code,
        .state = .recv_info,
    };
    var info: [packet.system_info_response_min_len]u8 = @splat(0);
    info[4] = 1;
    info[6] = 7;

    try completeTransfer(&op, &info);
    try std.testing.expectEqual(State.send_pin_reset, op.state);
    try expectNextTransfer(&op, .out, endpoints.command, packet.pin_driver_len);
    try std.testing.expectEqual(command.reset_pin_drivers, op.command[0]);
    try completeTransfer(&op, &.{});
    try expectNextTransfer(&op, .out, endpoints.command, packet.pin_driver_len);
    try std.testing.expectEqual(command.set_pulldowns, op.command[0]);
    try completeTransfer(&op, &.{});
    try expectNextTransfer(&op, .out, endpoints.command, packet.short_command_len);
    try std.testing.expectEqual(command.set_pin_output, op.command[0]);
    try std.testing.expectEqual(@as(u8, 13), op.command[4]);
    try completeTransfer(&op, &.{});
    try expectNextTransfer(&op, .out, endpoints.command, packet.short_command_len);
    try std.testing.expectEqual(command.read_pins, op.command[0]);
    try completeTransfer(&op, &.{});

    var pins: [packet.pin_read_response_len]u8 = @splat(0xff);
    pins[1] = 0;
    pins[8] &= ~@as(u8, 0x02);
    try completeTransfer(&op, &pins);
    try expectNextTransfer(&op, .out, endpoints.command, packet.pin_driver_len);
    try std.testing.expectEqual(command.reset_pin_drivers, op.command[0]);
    try completeTransfer(&op, &.{});
    try std.testing.expectEqual(State.done, op.state);

    const result = try pinCheckResultJson(&op);
    defer allocator().free(result);
    try std.testing.expect(std.mem.indexOf(u8, result, "\"passed\":false") != null);
    try std.testing.expect(std.mem.indexOf(u8, result, "\"badPins\":[2]") != null);
    try std.testing.expect(std.mem.indexOf(u8, result, "28]") != null);
}

test "T48 Wasm pin-check failures require driver reset cleanup" {
    var op = Operation{
        .kind = .pin_check,
        .requested_programmer = .t48,
        .programmer = .t48,
        .device = catalog.devices[0],
        .descriptor = catalog.devices[0].descriptor(.t48),
        .memory = .code,
        .state = .recv_pin_read,
        .pin_drivers_active = true,
    };
    var pins: [packet.pin_read_response_len]u8 = @splat(0);
    pins[1] = 1;

    try std.testing.expectError(error.Overcurrent, completeTransfer(&op, &pins));
    op.state = cleanupState(&op);
    try std.testing.expectEqual(State.send_abort_pin_reset, op.state);
    try expectNextTransfer(&op, .out, endpoints.command, packet.pin_driver_len);
    try std.testing.expectEqual(command.reset_pin_drivers, op.command[0]);

    op.state = .recv_pin_read;
    try std.testing.expectError(error.ShortRead, completeTransfer(&op, pins[0 .. packet.pin_read_min_len - 1]));
    try std.testing.expectEqual(packet.pin_read_min_len, op.short_read_required);
}

test "aborting before T48 pin cleanup still resets drivers" {
    var op = Operation{
        .kind = .pin_check,
        .requested_programmer = .t48,
        .programmer = .t48,
        .device = catalog.devices[0],
        .descriptor = catalog.devices[0].descriptor(.t48),
        .memory = .code,
        .state = .send_pin_cleanup,
        .pin_drivers_active = true,
    };

    op.state = abortState(&op);
    try std.testing.expectEqual(State.send_abort_pin_reset, op.state);
    try expectNextTransfer(&op, .out, endpoints.command, packet.pin_driver_len);
    try std.testing.expectEqual(command.reset_pin_drivers, op.command[0]);
}

test "Wasm system info ShortRead reports the protocol minimum" {
    var op = Operation{
        .kind = .read,
        .requested_programmer = .auto,
        .device = catalog.devices[0],
        .descriptor = catalog.devices[0].descriptor(.t48),
        .memory = .code,
        .state = .recv_info,
    };
    var short: [packet.system_info_response_min_len - 1]u8 = @splat(0);

    try std.testing.expectError(error.ShortRead, completeTransfer(&op, &short));
    setOperationError(&op, error.ShortRead);
    defer clearOperationError(&op);

    try std.testing.expectEqualStrings(
        "ShortRead in recv_info: received 62 of 63 required bytes",
        op.error_message,
    );
}

test "Wasm rejects partial data before an erase transaction" {
    var data = [_]u8{0xaa};
    var op = Operation{
        .kind = .write,
        .requested_programmer = .t48,
        .device = catalog.devices[0],
        .descriptor = catalog.devices[0].descriptor(.t48),
        .memory = .code,
        .state = .recv_info,
        .data = &data,
        .erase = true,
    };
    var info: [packet.system_info_response_min_len]u8 = @splat(0);
    info[4] = 1;
    info[6] = 7;

    try std.testing.expectError(error.InputTooLarge, completeTransfer(&op, &info));
    try std.testing.expectEqual(State.recv_info, op.state);
}

test "Wasm rejects electrical erase for UV EPROM after programmer detection" {
    const device = try catalog.find("M27C64A", .t48);
    var data: [8192]u8 = @splat(0xff);
    var op = Operation{
        .kind = .write,
        .requested_programmer = .t48,
        .device = device,
        .descriptor = device.descriptor(.t48),
        .memory = .code,
        .state = .recv_info,
        .data = &data,
        .erase = true,
    };
    var info: [packet.system_info_response_min_len]u8 = @splat(0);
    info[4] = 1;
    info[6] = 7;

    try std.testing.expectError(error.EraseUnsupported, completeTransfer(&op, &info));
    try std.testing.expectEqual(State.recv_info, op.state);
}

test "T48 Wasm erase response status is validated" {
    var data = [_]u8{0xaa};
    var op = Operation{
        .kind = .write,
        .requested_programmer = .t48,
        .programmer = .t48,
        .device = catalog.devices[0],
        .descriptor = catalog.devices[0].descriptor(.t48),
        .memory = .code,
        .state = .recv_erase,
        .data = &data,
    };
    var status: [32]u8 = @splat(0);
    status[0] = 1;
    try std.testing.expectError(error.ProgrammerStatusError, completeTransfer(&op, &status));
}

test "T48 Wasm accepts short-packet erase acknowledgement" {
    var data = [_]u8{0xaa};
    var op = Operation{
        .kind = .write,
        .requested_programmer = .t48,
        .programmer = .t48,
        .device = catalog.devices[0],
        .descriptor = catalog.devices[0].descriptor(.t48),
        .memory = .code,
        .state = .recv_erase,
        .data = &data,
    };
    var response: [packet.t48_erase_ack_len]u8 = @splat(0);
    response[0] = command.erase;

    try completeTransfer(&op, &response);
    try std.testing.expectEqual(State.send_end_after_erase, op.state);
}

test "T48 Wasm rejects truncated erase acknowledgement" {
    var data = [_]u8{0xaa};
    var op = Operation{
        .kind = .write,
        .requested_programmer = .t48,
        .programmer = .t48,
        .device = catalog.devices[0],
        .descriptor = catalog.devices[0].descriptor(.t48),
        .memory = .code,
        .state = .recv_erase,
        .data = &data,
    };
    var response: [packet.t48_erase_ack_len - 1]u8 = @splat(0);

    try std.testing.expectError(error.ShortRead, completeTransfer(&op, &response));
    try std.testing.expectEqual(@as(usize, response.len), op.short_read_actual);
    try std.testing.expectEqual(@as(usize, packet.t48_erase_ack_len), op.short_read_required);
}

test "T48 Wasm rejects incomplete extended erase status" {
    var data = [_]u8{0xaa};
    var op = Operation{
        .kind = .write,
        .requested_programmer = .t48,
        .programmer = .t48,
        .device = catalog.devices[0],
        .descriptor = catalog.devices[0].descriptor(.t48),
        .memory = .code,
        .state = .recv_erase,
        .data = &data,
    };
    var response: [12]u8 = @splat(0);

    try std.testing.expectError(error.ShortRead, completeTransfer(&op, &response));
    try std.testing.expectEqual(@as(usize, response.len), op.short_read_actual);
    try std.testing.expectEqual(@as(usize, 13), op.short_read_required);
}

test "Wasm ShortRead errors report state and required length" {
    var data: [4]u8 = @splat(0xaa);
    var verify_data: [4]u8 = @splat(0);
    var op = Operation{
        .kind = .write,
        .requested_programmer = .t48,
        .programmer = .t48,
        .device = catalog.devices[0],
        .descriptor = catalog.devices[0].descriptor(.t48),
        .memory = .code,
        .state = .verify_recv_read_payload,
        .data = &data,
        .verify_data = &verify_data,
        .verify = true,
    };

    try std.testing.expectError(error.ShortRead, completeTransfer(&op, &.{0xaa}));
    setOperationError(&op, error.ShortRead);
    defer clearOperationError(&op);

    try std.testing.expectEqual(@as(u32, 24), op.error_code);
    try std.testing.expectEqualStrings(
        "ShortRead in verify_recv_read_payload: received 1 of 4 required bytes",
        op.error_message,
    );
}

test "Wasm protection runs after verification and checks status" {
    var data = [_]u8{0xaa};
    var verify_data = [_]u8{0xaa};
    var op = Operation{
        .kind = .write,
        .requested_programmer = .t48,
        .programmer = .t48,
        .device = catalog.devices[0],
        .descriptor = catalog.devices[0].descriptor(.t48),
        .memory = .code,
        .state = .verify_recv_read_status,
        .data = &data,
        .verify_data = &verify_data,
        .offset = 1,
        .verify = true,
        .protect_after = true,
        .transaction_open = true,
    };
    var status: [packet.status_len]u8 = @splat(0);

    try completeTransfer(&op, &status);
    try expectNextTransfer(&op, .out, endpoints.command, packet.short_command_len);
    try std.testing.expectEqual(command.protect_on, op.command[0]);
    try completeTransfer(&op, &.{});
    try expectNextTransfer(&op, .out, endpoints.command, packet.short_command_len);
    try std.testing.expectEqual(command.request_status, op.command[0]);
    try completeTransfer(&op, &.{});
    try expectNextTransfer(&op, .in, endpoints.command, packet.status_len);
    status[0] = 1;
    try std.testing.expectError(error.ProgrammerStatusError, completeTransfer(&op, &status));
}

test "T76 Wasm unprotects before erase and restarts without protection status polling" {
    var data = [_]u8{0xff};
    var op = Operation{
        .kind = .write,
        .requested_programmer = .t76,
        .programmer = .t76,
        .device = catalog.devices[0],
        .descriptor = catalog.devices[0].descriptor(.t76),
        .memory = .code,
        .state = .recv_begin_status,
        .data = &data,
        .erase = true,
        .skip_id_check = true,
        .transaction_open = true,
    };
    var status: [packet.status_len]u8 = @splat(0);

    try completeTransfer(&op, &status);
    try expectNextTransfer(&op, .out, endpoints.command, packet.short_command_len);
    try std.testing.expectEqual(command.protect_off, op.command[0]);
    try completeTransfer(&op, &.{});
    try std.testing.expect(op.t76_unprotected);

    try expectNextTransfer(&op, .out, endpoints.command, packet.short_command_len);
    try std.testing.expectEqual(command.end_transaction, op.command[0]);
    try completeTransfer(&op, &.{});
    try expectNextTransfer(&op, .out, endpoints.command, packet.begin_len);
    try std.testing.expectEqual(command.begin_transaction, op.command[0]);
    try completeTransfer(&op, &.{});
    try expectNextTransfer(&op, .out, endpoints.command, packet.short_command_len);
    try std.testing.expectEqual(command.request_status, op.command[0]);
    try completeTransfer(&op, &.{});
    try expectNextTransfer(&op, .in, endpoints.command, packet.status_len);
    try completeTransfer(&op, &status);

    try std.testing.expectEqual(State.send_erase, op.state);
    op.erase = false;
    op.unprotect_before = true;
    try std.testing.expectEqual(State.send_write_cmd, afterChipIdState(&op));
}

test "T76 Wasm protect-on proceeds directly to transaction cleanup" {
    var op = Operation{
        .kind = .write,
        .requested_programmer = .t76,
        .programmer = .t76,
        .device = catalog.devices[0],
        .descriptor = catalog.devices[0].descriptor(.t76),
        .memory = .code,
        .state = .send_protect_on,
        .transaction_open = true,
    };

    try expectNextTransfer(&op, .out, endpoints.command, packet.short_command_len);
    try std.testing.expectEqual(command.protect_on, op.command[0]);
    try completeTransfer(&op, &.{});
    try expectNextTransfer(&op, .out, endpoints.command, packet.short_command_len);
    try std.testing.expectEqual(command.end_transaction, op.command[0]);
}

test "T56 Wasm reads are capped to native protocol payload window" {
    var bytes: [512]u8 = @splat(0);
    var op = Operation{
        .kind = .read,
        .requested_programmer = .t56,
        .programmer = .t56,
        .device = catalog.devices[0],
        .descriptor = catalog.devices[0].descriptor(.t56),
        .memory = .code,
        .state = .send_read_cmd,
        .data = &bytes,
    };
    op.descriptor.read_buffer_size = 512;
    try std.testing.expectEqual(@as(usize, packet.t56_read_payload_max), currentReadLen(&op));
}

test "T56 Wasm write payload uses owned payload buffer" {
    var data: [20]u8 = @splat(0xaa);
    var payload: [1024]u8 = @splat(0);
    var op = Operation{
        .kind = .write,
        .requested_programmer = .t56,
        .programmer = .t56,
        .device = catalog.devices[0],
        .descriptor = catalog.devices[0].descriptor(.t56),
        .memory = .code,
        .state = .send_write_payload,
        .data = &data,
        .payload = &payload,
    };
    op.descriptor.write_buffer_size = 1024;
    const transfer = try nextTransfer(&op);
    try std.testing.expectEqual(TransferKind.out, transfer.kind);
    try std.testing.expectEqual(@as(u8, 1), transfer.endpoint);
    try std.testing.expectEqual(@as(u32, 1024), transfer.len);
    try std.testing.expectEqualSlices(u8, &data, payload[0..data.len]);
    try std.testing.expectEqual(@as(u8, 0), payload[data.len]);
}

test "T76 Wasm upload uses framed blocks and acknowledged boundaries" {
    var algorithm: [600]u8 = @splat(0xa5);
    var op = Operation{
        .kind = .read,
        .requested_programmer = .t76,
        .programmer = .t76,
        .device = catalog.devices[0],
        .descriptor = catalog.devices[0].descriptor(.t76),
        .memory = .code,
        .state = .send_t76_bitstream_begin,
        .t76_algorithm = &algorithm,
        .after_t76_upload = .send_begin,
    };
    var ack: [packet.short_command_len]u8 = @splat(0);

    try expectNextTransfer(&op, .out, endpoints.command, packet.short_command_len);
    try completeTransfer(&op, &.{});
    try expectNextTransfer(&op, .in, endpoints.command, packet.short_command_len);
    try completeTransfer(&op, &ack);
    try expectNextTransfer(&op, .out, endpoints.command, packet.t76_bitstream_packet_len);
    try std.testing.expectEqual(@as(u8, 1), op.t76_frame[1]);
    try completeTransfer(&op, &.{});
    try expectNextTransfer(&op, .out, endpoints.command, packet.t76_bitstream_packet_len);
    try completeTransfer(&op, &.{});
    try expectNextTransfer(&op, .out, endpoints.command, packet.short_command_len);
    try std.testing.expectEqual(@as(u8, 2), op.t76_frame[1]);
    try completeTransfer(&op, &.{});
    try expectNextTransfer(&op, .in, endpoints.command, packet.short_command_len);
    try completeTransfer(&op, &ack);
    try std.testing.expectEqual(State.send_begin, op.state);
    try std.testing.expect(op.t76_fpga_dirty);
}

test "a queued T76 upload reply cannot confirm an abort reset after failed OUT or short ACK" {
    for ([_]bool{ false, true }) |short_ack| {
        var algorithm = [_]u8{0xa5};
        var op = Operation{
            .kind = .read,
            .requested_programmer = .t76,
            .programmer = .t76,
            .device = catalog.devices[0],
            .descriptor = catalog.devices[0].descriptor(.t76),
            .memory = .code,
            .state = .send_t76_bitstream_begin,
            .t76_algorithm = &algorithm,
        };
        defer clearOperationError(&op);
        try expectNextTransfer(&op, .out, endpoints.command, packet.short_command_len);
        if (short_ack) {
            try completeTransfer(&op, &.{});
            try expectNextTransfer(&op, .in, endpoints.command, packet.short_command_len);
            try std.testing.expectError(error.ShortRead, completeTransfer(&op, &.{ 0, 0 }));
        }
        // The upload reply may still be queued after either a failed OUT or a truncated ACK.
        const Ack = [packet.short_command_len]u8;
        var replies: std.ArrayList(Ack) = .empty;
        defer replies.deinit(std.testing.allocator);
        try replies.append(std.testing.allocator, @splat(0));
        op.state = cleanupState(&op);
        try std.testing.expectEqual(@as(u32, 0), abortOperation(&op));
        try expectNextTransfer(&op, .out, endpoints.command, packet.short_command_len);
        try std.testing.expectEqualSlices(u8, &.{ command.write_bitstream, 0xaf }, op.command[0..2]);
        var reset_reply: Ack = @splat(0);
        reset_reply[1] = 1;
        try replies.append(std.testing.allocator, reset_reply);
        try completeTransfer(&op, &.{});
        try expectNextTransfer(&op, .in, endpoints.command, packet.short_command_len);
        const first_reply = replies.orderedRemove(0);
        try std.testing.expectError(error.AmbiguousResetAcknowledgment, completeTransfer(&op, &first_reply));
        try std.testing.expect(op.t76_fpga_dirty);
        try std.testing.expectEqual(State.failed, cleanupState(&op));
        try std.testing.expectEqual(@as(u8, 1), replies.items[0][1]);
    }
}

test "a short T76 transaction reply keeps a later reply from confirming reset" {
    const device = catalog.devices[0];
    for ([_]State{ .send_begin_status, .send_chip_id, .send_erase }) |state| {
        var op = Operation{
            .kind = .write,
            .requested_programmer = .t76,
            .programmer = .t76,
            .device = device,
            .descriptor = device.descriptor(.t76),
            .memory = .code,
            .state = state,
            .transaction_open = true,
            .t76_fpga_dirty = true,
        };
        try std.testing.expectEqual(TransferKind.out, (try nextTransfer(&op)).kind);
        try completeTransfer(&op, &.{});
        try std.testing.expectEqual(TransferKind.in, (try nextTransfer(&op)).kind);
        try std.testing.expectError(error.ShortRead, completeTransfer(&op, &.{0}));

        op.state = cleanupState(&op);
        try expectNextTransfer(&op, .out, endpoints.command, packet.short_command_len);
        try std.testing.expectEqual(command.end_transaction, op.command[0]);
        try completeTransfer(&op, &.{});
        try expectNextTransfer(&op, .out, endpoints.command, packet.short_command_len);
        try std.testing.expectEqualSlices(u8, &.{ command.write_bitstream, 0xaf }, op.command[0..2]);
        try completeTransfer(&op, &.{});
        try expectNextTransfer(&op, .in, endpoints.command, packet.short_command_len);
        const ack: [packet.short_command_len]u8 = @splat(0);
        try std.testing.expectError(error.AmbiguousResetAcknowledgment, completeTransfer(&op, &ack));
        try std.testing.expect(op.t76_fpga_dirty);
    }
}

test "T76 Wasm writes one init command then endpoint 5 frames without status polling" {
    var data: [129]u8 = @splat(0x5a);
    var payload: [144]u8 = @splat(0);
    var op = Operation{
        .kind = .write,
        .requested_programmer = .t76,
        .programmer = .t76,
        .device = catalog.devices[0],
        .descriptor = catalog.devices[0].descriptor(.t76),
        .memory = .code,
        .state = .send_write_cmd,
        .data = &data,
        .payload = &payload,
        .transaction_open = true,
    };
    op.descriptor.write_buffer_size = 128;

    try expectNextTransfer(&op, .out, endpoints.command, packet.t76_code_frame_header_len);
    try std.testing.expectEqual(@as(u64, 2), endian.loadInt(op.command[8..12], .little));
    try completeTransfer(&op, &.{});
    try expectNextTransfer(&op, .out, endpoints.t76_write_payload, 144);
    try completeTransfer(&op, &.{});
    try std.testing.expectEqual(State.send_write_payload, op.state);
    try expectNextTransfer(&op, .out, endpoints.t76_write_payload, 17);
    try completeTransfer(&op, &.{});
    try std.testing.expectEqual(State.send_final_end, op.state);
}

test "T76 Wasm reads one init command then consecutive endpoint 2 payloads" {
    var bytes: [1500]u8 = @splat(0);
    var op = Operation{
        .kind = .read,
        .requested_programmer = .t76,
        .programmer = .t76,
        .device = catalog.devices[0],
        .descriptor = catalog.devices[0].descriptor(.t76),
        .memory = .code,
        .state = .send_read_cmd,
        .data = &bytes,
        .transaction_open = true,
    };
    op.descriptor.read_buffer_size = 1024;
    var first: [1024]u8 = @splat(0x11);
    var second: [1024]u8 = @splat(0x22);

    try expectNextTransfer(&op, .out, endpoints.command, packet.t76_code_frame_header_len);
    try std.testing.expectEqual(@as(u64, 2), endian.loadInt(op.command[8..12], .little));
    try completeTransfer(&op, &.{});
    try expectNextTransfer(&op, .in, endpoints.payload, 1024);
    try completeTransfer(&op, &first);
    try std.testing.expectEqual(State.recv_read_payload, op.state);
    try expectNextTransfer(&op, .in, endpoints.payload, 1024);
    try completeTransfer(&op, &second);
    try std.testing.expectEqual(State.send_final_end, op.state);
}

test "T76 verifies a partial write using two complete read frames" {
    const device = try catalog.find("AT28C64B", .t76);
    var image: [513]u8 = @splat(0x5a);
    var readback: [image.len]u8 = undefined;
    var flash: [1024]u8 = @splat(0xff);
    var frame: [packet.t76_code_frame_header_len + 512]u8 = undefined;
    var op = Operation{
        .kind = .write,
        .requested_programmer = .t76,
        .programmer = .t76,
        .device = device,
        .descriptor = device.descriptor(.t76),
        .memory = .code,
        .state = .send_write_cmd,
        .data = &image,
        .verify_data = &readback,
        .payload = &frame,
        .verify = true,
        .transaction_open = true,
        .t76_fpga_dirty = true,
    };
    op.descriptor.read_buffer_size = 512;
    op.descriptor.write_buffer_size = 512;

    try expectNextTransfer(&op, .out, endpoints.command, packet.t76_code_frame_header_len);
    try completeTransfer(&op, &.{});
    for ([_]usize{ 512, 1 }) |len| {
        try expectNextTransfer(&op, .out, endpoints.t76_write_payload, @intCast(packet.t76_code_frame_header_len + len));
        const offset: usize = @intCast(endian.loadInt(frame[4..8], .little));
        @memcpy(flash[offset..][0..len], frame[packet.t76_code_frame_header_len..][0..len]);
        try completeTransfer(&op, &.{});
    }
    for ([_]u32{ packet.short_command_len, packet.begin_len, packet.short_command_len }) |len| {
        try expectNextTransfer(&op, .out, endpoints.command, len);
        try completeTransfer(&op, &.{});
    }
    const status: [packet.status_len]u8 = @splat(0);
    try expectNextTransfer(&op, .in, endpoints.command, status.len);
    try completeTransfer(&op, &status);
    try expectNextTransfer(&op, .out, endpoints.command, packet.t76_code_frame_header_len);
    try std.testing.expectEqual(@as(u64, 512), endian.loadInt(op.command[2..4], .little));
    try std.testing.expectEqual(@as(u64, 2), endian.loadInt(op.command[8..12], .little));
    try completeTransfer(&op, &.{});
    try expectNextTransfer(&op, .in, endpoints.payload, 512);
    try completeTransfer(&op, flash[0..512]);
    try expectNextTransfer(&op, .in, endpoints.payload, 512);
    var truncated = op;
    try std.testing.expectError(error.ShortRead, completeTransfer(&truncated, flash[512..513]));
    try completeTransfer(&op, flash[512..]);
    try std.testing.expectEqualSlices(u8, &image, &readback);
    try std.testing.expectEqual(@as(u8, 0xff), flash[513]);
    try std.testing.expectEqual(State.send_final_end, op.state);
    for (0..2) |_| {
        try expectNextTransfer(&op, .out, endpoints.command, packet.short_command_len);
        try completeTransfer(&op, &.{});
    }
    const ack: [packet.short_command_len]u8 = @splat(0);
    try expectNextTransfer(&op, .in, endpoints.command, ack.len);
    try completeTransfer(&op, &ack);
    try std.testing.expectEqual(State.done, op.state);
}

test "T76 rejects an unreadable final frame before starting an upload" {
    var device = try catalog.find("AT28C64B", .t76);
    device.code_memory_size = 65;
    device.read_buffer_size = 64;
    var op = Operation{
        .kind = .read,
        .requested_programmer = .t76,
        .device = device,
        .descriptor = device.descriptor(.t76),
        .memory = .code,
        .state = .recv_info,
    };
    var info: [packet.system_info_response_min_len]u8 = @splat(0);
    info[4] = 1;
    info[6] = 8;
    try std.testing.expectError(error.InvalidInput, completeTransfer(&op, &info));
    try std.testing.expect(!op.t76_fpga_dirty);
}

test "T56 Wasm read, blank-check, and verify paths poll block status" {
    var read_data: [4]u8 = @splat(0);
    var read_op = Operation{
        .kind = .read,
        .requested_programmer = .t56,
        .programmer = .t56,
        .device = catalog.devices[0],
        .descriptor = catalog.devices[0].descriptor(.t56),
        .memory = .code,
        .state = .recv_read_payload,
        .data = &read_data,
        .transaction_open = true,
    };
    read_op.descriptor.read_buffer_size = 4;
    try completeTransfer(&read_op, &.{ 1, 2, 3, 4 });
    try std.testing.expectEqual(State.send_read_status, read_op.state);

    var write_data = [_]u8{0xff};
    var blank_op = Operation{
        .kind = .write,
        .requested_programmer = .t56,
        .programmer = .t56,
        .device = catalog.devices[0],
        .descriptor = catalog.devices[0].descriptor(.t56),
        .memory = .code,
        .state = .blank_recv_read_payload,
        .data = &write_data,
        .offset = catalog.devices[0].code_memory_size - 4,
        .transaction_open = true,
    };
    blank_op.descriptor.read_buffer_size = 4;
    try completeTransfer(&blank_op, &.{ 0xff, 0xff, 0xff, 0xff });
    try std.testing.expectEqual(State.blank_send_read_status, blank_op.state);

    var expected = [_]u8{ 1, 2, 3, 4 };
    var actual: [4]u8 = @splat(0);
    var verify_op = Operation{
        .kind = .write,
        .requested_programmer = .t56,
        .programmer = .t56,
        .device = catalog.devices[0],
        .descriptor = catalog.devices[0].descriptor(.t56),
        .memory = .code,
        .state = .verify_recv_read_payload,
        .data = &expected,
        .verify_data = &actual,
        .verify = true,
        .transaction_open = true,
    };
    verify_op.descriptor.read_buffer_size = 4;
    try completeTransfer(&verify_op, &expected);
    try std.testing.expectEqual(State.verify_send_read_status, verify_op.state);
}

test "T76 Wasm erase requires the full response frame" {
    var op = Operation{
        .kind = .write,
        .requested_programmer = .t76,
        .programmer = .t76,
        .device = catalog.devices[0],
        .descriptor = catalog.devices[0].descriptor(.t76),
        .memory = .code,
        .state = .recv_erase,
    };
    var response: [packet.erase_response_len]u8 = @splat(0);

    try std.testing.expectError(error.ShortRead, checkEraseResponse(&op, response[0 .. response.len - 1]));
    try std.testing.expectEqual(@as(usize, packet.erase_response_len), op.short_read_required);
    try checkEraseResponse(&op, &response);
}

test "T76 Wasm rejects disabling mandatory readback verification" {
    var algorithm = [_]u8{ 1, 2, 3 };
    var digest: [32]u8 = undefined;
    std.crypto.hash.sha2.Sha256.hash(&algorithm, &digest, .{});
    var device = catalog.devices[0];
    device.t76_algorithm = .{ .name = "TEST", .size = algorithm.len, .sha256 = digest };
    var data = [_]u8{0xaa};
    var op = Operation{
        .kind = .write,
        .requested_programmer = .t76,
        .device = device,
        .descriptor = device.descriptor(.t76),
        .memory = .code,
        .state = .recv_info,
        .data = &data,
        .verify = false,
        .t76_algorithm = &algorithm,
    };
    var info: [packet.system_info_response_len]u8 = @splat(0);
    info[4] = 1;
    info[6] = 8;

    try std.testing.expectError(error.VerifyRequired, completeTransfer(&op, &info));
}

test "Wasm rejects T56 and T76 algorithms that do not match catalog digest" {
    for ([_]model.Programmer{ .t56, .t76 }) |programmer| {
        var bytes = [_]u8{ 1, 2, 3 };
        var digest: [32]u8 = undefined;
        std.crypto.hash.sha2.Sha256.hash(&bytes, &digest, .{});
        var device = catalog.devices[0];
        switch (programmer) {
            .t56 => device.t56_algorithm = .{ .name = "TEST", .size = bytes.len, .sha256 = digest },
            .t76 => device.t76_algorithm = .{ .name = "TEST", .size = bytes.len, .sha256 = digest },
            else => unreachable,
        }
        var op = Operation{
            .kind = .read,
            .requested_programmer = programmer,
            .programmer = programmer,
            .device = device,
            .descriptor = device.descriptor(programmer),
            .memory = .code,
            .t56_algorithm = if (programmer == .t56) &bytes else &.{},
            .t76_algorithm = if (programmer == .t76) &bytes else &.{},
        };

        try validateOperationAlgorithm(&op);
        bytes[0] ^= 0xff;
        try std.testing.expectError(error.InvalidAlgorithm, validateOperationAlgorithm(&op));
    }
}

fn expectNextTransfer(op: *Operation, kind: TransferKind, endpoint: u8, len: u32) !void {
    const transfer = try nextTransfer(op);
    try std.testing.expectEqual(kind, transfer.kind);
    try std.testing.expectEqual(endpoint, transfer.endpoint);
    try std.testing.expectEqual(len, transfer.len);
}

test "auto pin check on T56 fails as unavailable before requesting an algorithm" {
    const device = try catalog.find("AT28C64B", .auto);
    var op = Operation{
        .kind = .pin_check,
        .requested_programmer = .auto,
        .device = device,
        .descriptor = device.descriptor(.t48),
        .memory = .code,
        .state = .recv_info,
    };
    var info: [packet.system_info_response_min_len]u8 = @splat(0);
    info[4] = 1;
    info[6] = 6;
    try std.testing.expectError(error.PinCheckUnavailable, completeTransfer(&op, &info));
}

test "interrupted T56 bitstream reports unsafe command framing on abort" {
    const device = try catalog.find("AT28C64B", .t56);
    var algorithm = [_]u8{ 1, 2, 3, 4 };
    var op = Operation{
        .kind = .read,
        .requested_programmer = .t56,
        .programmer = .t56,
        .device = device,
        .descriptor = device.descriptor(.t56),
        .memory = .code,
        .state = .send_t56_bitstream_header,
        .t56_algorithm = &algorithm,
    };
    defer clearOperationError(&op);
    try expectNextTransfer(&op, .out, endpoints.command, packet.bitstream_header_len);
    try std.testing.expectEqual(command.write_bitstream, op.command[0]);
    try completeTransfer(&op, &.{});
    try expectNextTransfer(&op, .out, endpoints.command, algorithm.len);
    var interrupted = op;
    defer clearOperationError(&interrupted);
    try std.testing.expect(abortOperation(&interrupted) != 0);
    try std.testing.expectEqual(State.failed, interrupted.state);

    try completeTransfer(&op, &.{});
    try std.testing.expectEqual(State.send_begin, op.state);
    try std.testing.expectEqual(@as(u32, 0), abortOperation(&op));
}

test "aborting between T56 write command and page payload cannot send END on EP1" {
    const device = try catalog.find("AT28C64B", .t56);
    var bytes = [_]u8{0xa5};
    var page: [128]u8 = undefined;
    var op = Operation{
        .kind = .write,
        .requested_programmer = .t56,
        .programmer = .t56,
        .device = device,
        .descriptor = device.descriptor(.t56),
        .memory = .code,
        .data = &bytes,
        .payload = &page,
        .state = .send_write_cmd,
        .transaction_open = true,
    };
    defer clearOperationError(&op);
    try expectNextTransfer(&op, .out, endpoints.command, packet.short_command_len);
    try completeTransfer(&op, &.{});
    var interrupted = op;
    defer clearOperationError(&interrupted);
    try std.testing.expect(abortOperation(&interrupted) != 0);
    try std.testing.expectEqual(State.failed, interrupted.state);
    try expectNextTransfer(&op, .out, endpoints.command, page.len);
    try completeTransfer(&op, &.{});
    try std.testing.expectEqual(@as(u32, 0), abortOperation(&op));
    try std.testing.expectEqual(State.send_abort_end, op.state);
}

test "T56 and T76 read a ROM through the full operation with a synthetic algorithm" {
    const Driver = struct {
        fn send(op: *Operation, len: u32) !void {
            try expectNextTransfer(op, .out, endpoints.command, len);
            try completeTransfer(op, &.{});
        }

        fn receive(op: *Operation, endpoint: u8, len: u32, bytes: []const u8) !void {
            try expectNextTransfer(op, .in, endpoint, len);
            try completeTransfer(op, bytes);
        }

        fn status(op: *Operation) !void {
            try send(op, packet.short_command_len);
            try receive(op, endpoints.command, packet.status_len, &@as([packet.status_len]u8, @splat(0)));
        }
    };

    var algorithm: [512]u8 = @splat(0x3c);
    var digest: [32]u8 = undefined;
    std.crypto.hash.sha2.Sha256.hash(&algorithm, &digest, .{});
    var image: [128]u8 = undefined;
    for (&image, 0..) |*byte, offset| byte.* = @intCast(offset);

    for ([_]model.Programmer{ .t56, .t76 }) |programmer| {
        const rom = if (programmer == .t56) image[0..65] else image[0..];
        var device = try catalog.find("AT28C64B", programmer);
        device.code_memory_size = @intCast(rom.len);
        device.read_buffer_size = 64;
        const requirement: @import("../catalog/schema.zig").AlgorithmRequirement = .{ .name = "TEST", .size = algorithm.len, .sha256 = digest };
        if (programmer == .t56) device.t56_algorithm = requirement else device.t76_algorithm = requirement;
        var op = Operation{
            .kind = .read,
            .requested_programmer = .auto,
            .device = device,
            .descriptor = device.descriptor(.auto),
            .memory = .code,
            .t56_algorithm = if (programmer == .t56) &algorithm else &.{},
            .t76_algorithm = if (programmer == .t76) &algorithm else &.{},
        };
        defer allocator().free(op.data);

        var info: [packet.system_info_response_min_len]u8 = @splat(0);
        info[4] = 1;
        info[6] = if (programmer == .t56) 6 else 8;
        try Driver.send(&op, packet.system_info_request_len);
        try Driver.receive(&op, endpoints.command, packet.system_info_response_len, &info);
        if (programmer == .t56) {
            try Driver.send(&op, packet.bitstream_header_len);
            try Driver.send(&op, algorithm.len);
        } else {
            const ack: [packet.short_command_len]u8 = @splat(0);
            try Driver.send(&op, packet.short_command_len);
            try Driver.receive(&op, endpoints.command, ack.len, &ack);
            try Driver.send(&op, packet.t76_bitstream_packet_len);
            try Driver.send(&op, packet.t76_bitstream_packet_len);
            try Driver.send(&op, packet.short_command_len);
            try Driver.receive(&op, endpoints.command, ack.len, &ack);
        }

        try Driver.send(&op, packet.begin_len);
        try Driver.status(&op);
        if (programmer == .t56) {
            for ([_][]const u8{ rom[0..64], rom[64..] }) |chunk| {
                try Driver.send(&op, packet.short_command_len);
                try Driver.receive(&op, endpoints.command, @intCast(chunk.len + packet.t56_read_status_slop), chunk);
                try Driver.status(&op);
            }
        } else {
            try Driver.send(&op, packet.t76_code_frame_header_len);
            try Driver.receive(&op, endpoints.payload, 64, rom[0..64]);
            try Driver.receive(&op, endpoints.payload, 64, rom[64..]);
        }

        try Driver.send(&op, packet.short_command_len);
        if (programmer == .t76) {
            try Driver.send(&op, packet.short_command_len);
            const ack: [packet.short_command_len]u8 = @splat(0);
            try Driver.receive(&op, endpoints.command, ack.len, &ack);
        }
        try std.testing.expectEqual(TransferKind.done, (try nextTransfer(&op)).kind);
        try std.testing.expectEqualSlices(u8, rom, op.data);
    }
}
