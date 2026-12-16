import { IsIn, IsString, IsUUID, Matches, MaxLength, ValidateIf } from 'class-validator';
import { CreateFileRequest, RemoveFileRequest } from './files.dto';
import { NonEmptyString, NonNegativeInt } from './validation';

export class TransferSessionRequest {
  @IsUUID('4')
  id!: string;
}

export class StartFileTransferRequest extends CreateFileRequest {
  @IsIn(['move', 'copy'])
  action!: 'move' | 'copy';
}

export type TransferSession = { id: string; publicKey: string; maxBytes: number };

class TransferSourceRequest extends TransferSessionRequest {
  @NonEmptyString()
  groupId!: string;

  @NonEmptyString()
  fileUri!: string;

  @ValidateIf((_, value) => value !== undefined)
  @Matches(/^[a-f0-9]{64}$/)
  version?: string;
}

export class LocalTransferRequest extends TransferSourceRequest {
  @ValidateIf((_, value) => value !== undefined)
  @IsIn(['rename'])
  conflict?: 'rename';
}

export class TransferManifestRequest extends TransferSourceRequest {
  @IsIn(['move', 'copy'])
  action!: 'move' | 'copy';

  @Matches(/^[a-zA-Z0-9_-]{43}$/)
  publicKey!: string;
}

export class ReadTransferChunkRequest extends RemoveFileRequest {
  @IsIn(['move', 'copy'])
  action!: 'move' | 'copy';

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
  @Matches(/^[a-f0-9]{64}$/)
  sha256!: string | null;
}

export class CommitTransferRequest extends TransferSessionRequest {
  @ValidateIf((_, value) => value !== undefined)
  @IsIn(['rename'])
  conflict?: 'rename';

  @Matches(/^[a-f0-9]{64}$/)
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
