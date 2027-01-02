import koffi from 'koffi';
import { toNamespacedPath } from 'node:path';
import { promisify } from 'node:util';
import { Err } from './api-message';

const invalid = () => Err.Conflict('api.backup.driveInvalid');

function windowsVolumeApi() {
  const kernel = koffi.load('kernel32.dll');
  const volumeName = kernel.func('int GetVolumeNameForVolumeMountPointW(str16, _Out_ void *, uint32)');
  const volumeInfo = kernel.func(
    'int GetVolumeInformationByHandleW(intptr_t, void *, uint32, _Out_ void *, void *, _Out_ void *, _Out_ void *, uint32)'
  );
  const freeSpace = kernel.func('int GetDiskFreeSpaceExW(str16, _Out_ void *, void *, void *)');
  const createFile = kernel.func('intptr_t CreateFileW(str16, uint32, uint32, void *, uint32, uint32, intptr_t)');
  const control = kernel.func(
    'int DeviceIoControl(intptr_t, uint32, void *, uint32, _Out_ void *, uint32, _Out_ void *, void *)'
  );
  const close = kernel.func('int CloseHandle(intptr_t)');
  const flush = promisify(kernel.func('int FlushFileBuffers(intptr_t)').async);

  function name(letter: string) {
    const buffer = Buffer.alloc(100);
    if (!volumeName(letter, buffer, 50)) throw Err.Conflict('api.backup.driveMissing');
    return buffer.toString('utf16le').split('\0')[0];
  }

  function requireExternal(root: string) {
    // Query the volume device without requesting raw disk read or write access.
    const device = createFile(root.slice(0, -1), 0, 7, null, 3, 0, 0);
    if (device === -1) throw invalid();
    try {
      // IOCTL_STORAGE_QUERY_PROPERTY, StorageDeviceProperty, PropertyStandardQuery.
      const descriptor = Buffer.alloc(1024);
      const bytes = Buffer.alloc(4);
      if (!control(device, 0x2d1400, Buffer.alloc(12), 12, descriptor, descriptor.length, bytes, null)) throw invalid();
      // STORAGE_DEVICE_DESCRIPTOR.RemovableMedia or BusTypeUsb (external SSDs report fixed media).
      if (bytes.readUInt32LE() < 32 || (!descriptor[10] && descriptor.readUInt32LE(28) !== 7)) throw invalid();
    } finally {
      close(device);
    }
  }

  function directory(path: string, access: number) {
    // OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT.
    const handle = createFile(toNamespacedPath(path), access, 7, null, 3, 0x02200000, 0);
    if (handle === -1) throw invalid();
    return handle;
  }

  async function syncDirectory(path: string) {
    const handle = directory(path, 0x40000000); // GENERIC_WRITE
    try {
      if (!(await flush(handle))) throw invalid();
    } finally {
      close(handle);
    }
  }

  function open(path: string, handles: AsyncDisposableStack) {
    if (!/^[a-z]:[\\/]?$/i.test(path)) throw invalid();
    const letter = path[0].toUpperCase() + ':\\';
    // Address every file through the volume GUID. A reused letter cannot redirect a write.
    const root = name(letter);
    requireExternal(root);
    const handle = directory(root, 0x80000000); // GENERIC_READ
    handles.defer(() => close(handle));
    const serial = Buffer.alloc(4);
    const flags = Buffer.alloc(4);
    const type = Buffer.alloc(64);
    function inspect(): 'ro' | 'rw' {
      if (!volumeInfo(handle, null, 0, serial, null, flags, type, 32)) throw invalid();
      // FILE_SUPPORTS_HARD_LINKS and FILE_READ_ONLY_VOLUME.
      if (type.toString('utf16le').split('\0')[0] !== 'NTFS' || !(flags.readUInt32LE() & 0x400000)) throw invalid();
      return flags.readUInt32LE() & 0x80000 ? 'ro' : 'rw';
    }
    const mode = inspect();
    const dev = BigInt(serial.readUInt32LE());
    return {
      root,
      mode,
      dev,
      ntfs: true,
      instance: root + dev,
      syncRoot: () => syncDirectory(root),
      async check() {
        if (name(letter) !== root || inspect() !== mode || BigInt(serial.readUInt32LE()) !== dev) throw invalid();
      },
    };
  }

  function available(root: string) {
    const free = Buffer.alloc(8);
    if (!freeSpace(root, free, null, null)) throw Err.ServiceUnavailable('api.backup.spaceUnavailable');
    return Number(free.readBigUInt64LE());
  }

  return { open, available, syncDirectory };
}

export const windowsVolume = process.platform === 'win32' ? windowsVolumeApi() : undefined;
