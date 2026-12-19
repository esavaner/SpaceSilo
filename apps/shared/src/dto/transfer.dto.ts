import { SHA256_HEX } from '../constants/common';
import {
  ArrayNotEmpty,
  IsBoolean,
  IsDateString,
  IsIn,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import { CreateFileRequest, RemoveFileRequest } from './files.dto';
import { NestedArray, NonEmptyString, NonNegativeInt } from './validation';

const transferActions = ['move', 'copy'] as const;
export type TransferAction = (typeof transferActions)[number];

class TransferSessionRequest {
  @IsUUID('4')
  id!: string;
}

export class StartFileTransferRequest extends CreateFileRequest {
  @IsIn(transferActions)
  action!: TransferAction;
}

export type TransferSession = { id: string; publicKey: string; maxBytes: number };

class TransferSourceRequest extends TransferSessionRequest {
  @NonEmptyString()
  groupId!: string;

  @NonEmptyString()
  fileUri!: string;

  @ValidateIf((_, value) => value !== undefined)
  @Matches(SHA256_HEX)
  version?: string;
}

export class LocalTransferRequest extends TransferSourceRequest {
  @ValidateIf((_, value) => value !== undefined)
  @IsIn(['rename'])
  conflict?: 'rename';
}

export class TransferManifestRequest extends TransferSourceRequest {
  @IsIn(transferActions)
  action!: TransferAction;

  @Matches(/^[a-zA-Z0-9_-]{43}$/)
  publicKey!: string;
}

export class ReadTransferChunkRequest extends RemoveFileRequest {
  @IsIn(transferActions)
  action!: TransferAction;

  @NonNegativeInt()
  offset!: number;
}

export class WriteTransferChunkRequest extends TransferSessionRequest {
  @IsString()
  path!: string;

  @NonNegativeInt()
  offset!: number;
}

export class PrepareTransferEntryRequest extends TransferSessionRequest {
  @IsString()
  path!: string;

  @NonNegativeInt()
  size!: number;

  @ValidateIf((_, value) => value !== null)
  @Matches(SHA256_HEX)
  sha256!: string | null;
}

export class CommitTransferRequest extends TransferSessionRequest {
  @ValidateIf((_, value) => value !== undefined)
  @IsIn(['rename'])
  conflict?: 'rename';

  @Matches(SHA256_HEX)
  digest!: string;

  @IsUUID('4')
  challenge!: string;
}

export type TransferReceipt = { filePath: string; digest: string; signature: string };

export class CompleteTransferRequest {
  @NonEmptyString()
  @MaxLength(32000)
  ticket!: string;

  @Matches(/^[a-zA-Z0-9_-]{86}$/)
  signature!: string;
}

// Paths are relative to one selected item. The empty path denotes its root.
export type TransferEntry = Omit<PrepareTransferEntryRequest, 'id'>;

export type TransferManifest = {
  entries: TransferEntry[];
  // Content covers the full set of paths, kinds, lengths and file digests.
  digest: string;
  // Revision also covers source identities and change times.
  revision: string;
};

export type TransferSnapshot = TransferManifest & { challenge: string; ticket?: string };

export class StartGalleryTransferRequest {
  @NonEmptyString()
  groupId!: string;

  @IsIn(transferActions)
  action!: TransferAction;
}

export class GallerySnapshotRequest extends StartGalleryTransferRequest {
  @ValidateIf((_, value) => value !== undefined)
  @NonEmptyString()
  destinationGroupId?: string;

  @IsUUID('4')
  id!: string;

  @Matches(/^[a-zA-Z0-9_-]{43}$/)
  publicKey!: string;

  @NonEmptyString()
  mediaId!: string;

  @IsDateString()
  version!: string;
}

export class ReadGalleryChunkRequest {
  @NonEmptyString()
  groupId!: string;

  @NonEmptyString()
  mediaId!: string;

  @NonEmptyString()
  fileId!: string;

  @NonNegativeInt()
  offset!: number;
}

class GalleryTransferEntry {
  // The relay identifies a component by its opaque file ID, never by a storage path.
  @Matches(/^[a-zA-Z0-9_-]+$/)
  path!: string;

  @NonEmptyString()
  @MaxLength(255)
  name!: string;

  @NonEmptyString()
  @MaxLength(255)
  role!: string;

  @Matches(SHA256_HEX)
  sha256!: string;

  @NonNegativeInt()
  size!: number;
}

export class CommitGalleryTransferRequest extends TransferSessionRequest {
  @NonEmptyString()
  mediaId!: string;

  @Matches(SHA256_HEX)
  digest!: string;

  @IsUUID('4')
  challenge!: string;

  @IsDateString()
  capturedAt!: string;

  @IsBoolean()
  captureDateEdited!: boolean;

  @NestedArray(() => GalleryTransferEntry)
  @ArrayNotEmpty()
  entries!: GalleryTransferEntry[];

  @ValidateIf((_, value) => value !== undefined)
  @NonEmptyString()
  localGroupId?: string;
}

export type GalleryTransferSnapshot = Omit<CommitGalleryTransferRequest, 'id' | 'localGroupId'> & { ticket?: string };
export type GalleryTransferReceipt = (TransferReceipt & { duplicate: false }) | { duplicate: true; filePath: string };
