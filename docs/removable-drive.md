# Removable drive backup and recovery

Use a dedicated, unlocked drive with hard links. Windows supports external **NTFS** volumes. Linux supports **ext4, XFS and NTFS** mounted with the kernel [ntfs3 driver](https://docs.kernel.org/filesystems/ntfs3.html). A generic `fuseblk` mount does not establish that the filesystem is NTFS. FAT32 and exFAT are unsupported.

Keep unlock material separately. Anyone who can read the unlocked drive can read profiles, permissions and files. Only Stowfinch should write to it. Keep it outside all library and application roots, with no other mounts inside it.

## Windows development

1. Connect an empty NTFS USB drive. Check its drive letter and filesystem with `Get-Volume` in PowerShell. Windows may create `System Volume Information` and `$RECYCLE.BIN`. Leave these directories alone.
2. Set `DRIVE_PATH=F:/` in `apps/core/.env`, replacing `F` with the correct letter. Alternatively set `$env:DRIVE_PATH = 'F:/'` in the development shell. Use a whole drive, never a subfolder or network share. Clear the variable to disable access. The Linux Compose setting `DRIVE_PARENT` does not apply.
3. Use the normal [development setup](../README.md#development) and run `pnpm.cmd dev` from the repository root. Core needs PostgreSQL. With a native PostgreSQL server, no Docker service is needed. Restart Core after changing the setting.
4. Sign in as owner and open **Backups → Removable drive**. Follow steps 2 and 3 under [Attach, save and eject](#attach-save-and-eject). After the saved date appears, use **Safely Remove Hardware** in Windows and wait for confirmation. If the letter changes, update the setting before reconnecting. Registration still checks the volume and drive marker.

For recovery, set the replacement server's drive letter and have Windows expose the volume read-only before selecting **Library recovery**. A writable volume is rejected. Follow the [recovery review](#recover-from-the-disk-alone) without registering the disk.

## Linux host setup

Use a dedicated parent mount with one empty child named `drive`. Give the app's numeric UID and GID access and preserve them on a replacement host. Keep the parent mounted for the lifetime of the container. [Docker bind propagation](https://docs.docker.com/engine/storage/bind-mounts/#configure-bind-propagation) requires Linux and a shared host mount. Docker Desktop cannot test this.

For example, on Unraid run these commands **on the host** before starting the container. Use a new, empty location and repeat the mount setup after a reboot before starting the app. Skip the self-bind if the parent is already a mount point.

```sh
mkdir -p /mnt/stowfinch-port/drive
mountpoint -q /mnt/stowfinch-port || mount --bind /mnt/stowfinch-port /mnt/stowfinch-port
mount --make-shared /mnt/stowfinch-port
findmnt --mountpoint /mnt/stowfinch-port -o TARGET,PROPAGATION
```

Check for `shared`. Set `DRIVE_PARENT=/mnt/stowfinch-port` in the standard Compose `.env` and start the app **without the disk**. The parent must already exist. Leave the variable blank or unset to disable drive access. Compose then binds `/dev/null` in place of the parent so no host directory is exposed. Run the same command after changing the setting.

```sh
docker compose up -d
```

For an Unraid Docker template, map that parent to `/mnt/stowfinch` with **Read/Write – Slave** (`rslave`). Expose only this dedicated parent. Keep the unprivileged user, dropped capabilities and read-only container root. No Docker socket, raw device or mount privilege belongs in the container.

## Attach, save and eject

1. Open **Backups → Removable drive** as owner. Check that the empty mount directory appears disconnected. Attach the disk, unlock it and mount it through [Unassigned Devices](https://docs.unraid.net/unraid-os/using-unraid-to/manage-storage/file-systems/). Verify the filesystem UUID, mount point and options on the host. Replace the example label below. Bind the **whole mounted filesystem** into the dedicated parent only after checking its identity.
   ```sh
   findmnt --mountpoint /mnt/disks/STOWFINCH -o TARGET,SOURCE,UUID,FSTYPE,OPTIONS
   mountpoint -q /mnt/disks/STOWFINCH && ! mountpoint -q /mnt/stowfinch-port/drive && mount --bind /mnt/disks/STOWFINCH /mnt/stowfinch-port/drive
   ```
2. Choose **Check drive**. On the first visit, verify the displayed capacity and choose **Register drive**. Use an empty drive (an existing `lost+found` is fine). Registration creates a private `.stowfinch` directory and binds the marker to this installation. It never formats, adopts existing backups or starts a run.
3. Choose **Preview backup**. Check the [included files and space estimate](#what-the-preview-counts). If new photos are missing, run **Find new files** in Settings and preview again. Choose **Back up entire library** to start. You can close the app. The server verifies new content and links unchanged files into the new date.
4. Reopen **Removable drive** and wait for the new saved date. On the host run `umount /mnt/stowfinch-port/drive` to remove the extra bind. Choose **Check drive** and confirm it is disconnected. Unmount and eject the actual disk through Unassigned Devices. **Wait for the host to confirm success before unplugging.** If busy, check for open files and retry. Never force or lazy-unmount.
5. After interruption or a full disk, check the filesystem on the host, reconnect the same drive, preview and start again. Matching file versions can resume. Earlier dates stay available. **Preview cleanup** lists older dates and temporary work. **Confirm cleanup** permanently removes the listed dates and staging, including resumable progress. The newest date stays. There is no automatic pruning.

## What the preview counts

The drive saves Files, active notes and [library metadata](../apps/core/README.md#server-backups) from all active shelves. For Gallery it saves only indexed, available originals and companions. The preview counts skipped files under active Gallery shelves. A scan may still exclude duplicates. Trash and received backups stay out. Earlier dates keep their original contents.

**Library size** counts the files in one snapshot. **Reused from last backup** counts unchanged files that can share storage with the previous date. **Estimated new data** includes new file bytes and an allowance for metadata. Resuming a transfer can reduce this estimate. Allow extra room for filesystem overhead and changes after preview.

Each date looks like a complete folder. Windows folder properties can count the same hard-linked bytes once per date and again under temporary transfer names. Check the volume's free space before and after a run to see its overall change. A successful run releases redundant transfer links. Unfinished data and older dates require separate cleanup.

## Recover from the disk alone

Complete normal setup with fresh PostgreSQL, empty roots, new secrets and a new owner. Mount the original drive **read-only on the host** before creating the bind above. Check `ro` with `findmnt`. Keep the source drive offline from writers. Do not register it on the replacement.

In **Backups → Library recovery**, select the replacement and **Removable drive**. Choose a trusted complete date, review the accounts and space needed, then **Transfer from drive**. Keep it mounted until verification finishes. Retry interrupted transfers with the same disk. Review owner mapping and access before **Confirm and import library**. Follow the [post-import checks](../apps/core/README.md#transfer-a-library-to-a-fresh-server) and eject through the host. Neither a peer nor the old database, credentials or pairing keys are required.

## Verification record

- **Automated fixtures** use temporary filesystems, simulated mount events and disposable databases. [Integration](../apps/core/test/integration/backup-drive.test.ts) exercises interruption, changed bytes, hard links and independent restores after source loss. [Chromium](../apps/core/e2e/backup-drive.e2e.ts) checks the owner workflow.
- **Physical Unraid drill pending.** Record Unraid and filesystem versions, container ID before and after attachment, both saved dates and host unmount results. Run the steps above twice with one changed file. Confirm the container stays running, an empty mount directory stays empty, and a different disk cannot resume the run. Recover each date on a separate fresh installation. Compare restored file hashes and check that the read-only disk's contents did not change.
