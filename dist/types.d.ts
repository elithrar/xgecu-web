export type ProgrammerKind = "auto" | "t48" | "t56" | "t76";
export type MemoryKind = "code" | "data" | "user";
export type ChipType = "memory" | "mcu" | "pld" | "sram" | "logic" | "nand" | "emmc" | "vga";
export interface DeviceSummary {
    name: string;
    aliases: readonly string[];
    chipType: ChipType;
    codeMemorySize: number;
    dataMemorySize: number;
    userMemorySize: number;
    packagePins: number;
    pageSize: number;
    chipId: number;
    chipIdBytesCount: number;
    blankValue: number;
    /** Whether the programmer can electrically erase this target. */
    canErase: boolean;
    /** Whether catalog metadata supports disabling write protection before programming. */
    supportsUnprotect: boolean;
    /** Whether catalog metadata supports enabling write protection after programming. */
    supportsProtect: boolean;
    /** Whether catalog metadata supports a T48 pin-contact check. */
    supportsPinCheck: boolean;
    supportsT48: boolean;
    supportsT56: boolean;
    supportsT76: boolean;
    algorithms: readonly AlgorithmRequirement[];
}
export type DeviceDetail = DeviceSummary;
export interface AlgorithmRequirement {
    programmer: "t56" | "t76";
    name: string;
    size: number;
    sha256: string;
}
/**
 * Supplies a locally obtained algorithm payload. Xgecu Web never downloads or
 * redistributes vendor algorithm bytes.
 */
export type AlgorithmProvider = (requirement: AlgorithmRequirement) => Promise<Uint8Array>;
export interface DeviceListQuery {
    search?: string;
    programmer?: ProgrammerKind;
    /** Maximum results. Defaults to the full catalog for an empty search and 100 otherwise. */
    limit?: number;
}
export interface ProgrammerInfo {
    productName?: string;
    manufacturerName?: string;
    serialNumber?: string;
    vendorId: number;
    productId: number;
    opened: boolean;
}
export interface ProgrammerConnection extends ProgrammerInfo {
    readonly device: USBDeviceLike;
    close(): Promise<void>;
}
export interface ReadROMOptions {
    programmer: ProgrammerConnection;
    device: string;
    memory?: MemoryKind;
    programmerKind?: ProgrammerKind;
    skipIdCheck?: boolean;
    continueOnIdMismatch?: boolean;
    signal?: AbortSignal;
    onProgress?: RomProgressHandler;
}
export interface WriteROMOptions {
    programmer: ProgrammerConnection;
    device: string;
    data: Uint8Array;
    memory?: MemoryKind;
    programmerKind?: ProgrammerKind;
    erase?: boolean;
    eraseNumFuses?: number;
    erasePld?: number;
    verify?: boolean;
    skipIdCheck?: boolean;
    continueOnIdMismatch?: boolean;
    /**
     * Requests generic pre-write unprotection. T76 targets whose catalog flags
     * require unprotection are always unprotected before erase and restarted.
     */
    unprotectBefore?: boolean;
    protectAfter?: boolean;
    signal?: AbortSignal;
    onProgress?: RomProgressHandler;
}
export interface PinCheckOptions {
    programmer: ProgrammerConnection;
    device: string;
    programmerKind?: "auto" | "t48";
    signal?: AbortSignal;
}
export interface PinCheckResult {
    passed: boolean;
    /** Device package pin numbers exercised by the check. */
    checkedPins: number[];
    /** Checked device pins that did not reach the expected logic level. */
    badPins: number[];
}
export type RomOperationPhase = "connecting" | "identifying" | "erasing" | "writing" | "reading" | "verifying" | "cleanup" | "done" | "failed";
export interface RomProgressEvent {
    phase: RomOperationPhase;
    offset: number;
    total: number;
}
export type RomProgressHandler = (event: RomProgressEvent) => void | Promise<void>;
export interface XgecuWebUSB {
    deviceList(query?: DeviceListQuery): DeviceSummary[];
    resolveDevice(name: string, programmer?: ProgrammerKind): DeviceDetail | null;
    getProgrammers(): Promise<ProgrammerInfo[]>;
    requestProgrammer(): Promise<ProgrammerConnection>;
    connectProgrammer(device: USBDeviceLike): Promise<ProgrammerConnection>;
    /** Query system information on an open connection; does not power a target chip. */
    identifyProgrammer(programmer: ProgrammerConnection): Promise<Exclude<ProgrammerKind, "auto">>;
    checkPinContacts(options: PinCheckOptions): Promise<PinCheckResult>;
    readROM(options: ReadROMOptions): Promise<Uint8Array>;
    writeROM(options: WriteROMOptions): Promise<void>;
}
export interface USBDeviceLike {
    readonly opened: boolean;
    readonly vendorId: number;
    readonly productId: number;
    readonly productName?: string;
    readonly manufacturerName?: string;
    readonly serialNumber?: string;
    readonly configuration: USBConfigurationLike | null;
    open(): Promise<void>;
    close(): Promise<void>;
    selectConfiguration(configurationValue: number): Promise<void>;
    claimInterface(interfaceNumber: number): Promise<void>;
    selectAlternateInterface?(interfaceNumber: number, alternateSetting: number): Promise<void>;
    releaseInterface?(interfaceNumber: number): Promise<void>;
    transferOut(endpointNumber: number, data: BufferSource): Promise<USBOutTransferResultLike>;
    transferIn(endpointNumber: number, length: number): Promise<USBInTransferResultLike>;
}
export interface USBConfigurationLike {
    readonly configurationValue: number;
    readonly interfaces?: readonly USBInterfaceLike[];
}
export interface USBInterfaceLike {
    readonly claimed?: boolean;
    readonly interfaceNumber: number;
    readonly alternate: USBAlternateInterfaceLike;
    readonly alternates: readonly USBAlternateInterfaceLike[];
}
export interface USBAlternateInterfaceLike {
    readonly alternateSetting: number;
    readonly endpoints: readonly USBEndpointLike[];
}
export interface USBEndpointLike {
    readonly endpointNumber: number;
    readonly direction: "in" | "out";
    readonly type: "bulk" | "interrupt" | "isochronous";
}
export interface USBOutTransferResultLike {
    readonly status: "ok" | "stall" | "babble";
    readonly bytesWritten: number;
}
export interface USBInTransferResultLike {
    readonly status: "ok" | "stall" | "babble";
    readonly data?: DataView;
}
export interface USBNavigatorLike {
    requestDevice(options: {
        filters: Array<{
            vendorId: number;
            productId?: number;
        }>;
    }): Promise<USBDeviceLike>;
    getDevices(): Promise<USBDeviceLike[]>;
}
declare global {
    interface Navigator {
        usb?: USBNavigatorLike;
    }
}
//# sourceMappingURL=types.d.ts.map