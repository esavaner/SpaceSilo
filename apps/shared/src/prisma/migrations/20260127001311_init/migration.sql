-- CreateEnum
CREATE TYPE "Role" AS ENUM ('owner', 'admin', 'user');

-- CreateEnum
CREATE TYPE "GroupAccessLevel" AS ENUM ('admin', 'edit', 'read');

-- CreateEnum
CREATE TYPE "GroupInviteStatus" AS ENUM ('pending', 'accepted', 'declined');

-- CreateEnum
CREATE TYPE "BackupDirection" AS ENUM ('outgoing', 'incoming');

-- CreateEnum
CREATE TYPE "InstanceSetupState" AS ENUM ('unconfigured', 'configured');

-- CreateEnum
CREATE TYPE "DeviceMediaReceiptState" AS ENUM ('active', 'trashed', 'purged');

-- CreateTable
CREATE TABLE "InstanceSettings" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "state" "InstanceSetupState" NOT NULL DEFAULT 'unconfigured',
    "serverName" TEXT NOT NULL DEFAULT 'SpaceSilo',
    "disabled" BOOLEAN NOT NULL DEFAULT false,
    "maxUploadSize" BIGINT NOT NULL DEFAULT 10737418240,
    "trashRetentionDays" INTEGER,
    "previewsEnabled" BOOLEAN NOT NULL DEFAULT true,
    "thumbnailMaxSize" INTEGER NOT NULL DEFAULT 300,
    "previewMaxSize" INTEGER NOT NULL DEFAULT 1920,
    "thumbnailRevision" INTEGER NOT NULL DEFAULT 0,
    "previewRevision" INTEGER NOT NULL DEFAULT 0,
    "setupCompletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InstanceSettings_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "InstanceSettings_singleton" CHECK ("id" = 1)
);

-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "password" TEXT NOT NULL,
    "name" TEXT,
    "color" TEXT,
    "role" "Role" NOT NULL DEFAULT 'user',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "disabledAt" TIMESTAMP(3),
    "deletedAt" TIMESTAMP(3),
    "settings" JSONB,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Notification" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "event" JSONB NOT NULL,
    "read" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Notification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Session" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "deviceLabel" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MediaDerivative" (
    "path" TEXT NOT NULL,
    "size" BIGINT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "thumbnailVersion" TEXT,
    "thumbHash" TEXT,

    CONSTRAINT "MediaDerivative_pkey" PRIMARY KEY ("path")
);

-- CreateTable
CREATE TABLE "Media" (
    "id" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "thumbnailPath" TEXT,
    "derivativeDueAt" TIMESTAMP(3),
    "derivativeAttempts" INTEGER NOT NULL DEFAULT 0,
    "hash" TEXT NOT NULL,
    "stemKey" TEXT NOT NULL,
    "metadata" JSONB,
    "capturedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),
    "ownerId" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,

    CONSTRAINT "Media_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MediaFile" (
    "id" TEXT NOT NULL,
    "originalName" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "hash" TEXT NOT NULL,
    "size" BIGINT NOT NULL,
    "modifiedAt" TIMESTAMP(3),
    "fileVersion" TEXT,
    "available" BOOLEAN NOT NULL DEFAULT true,
    "displayable" BOOLEAN NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'main',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "mediaId" TEXT NOT NULL,

    CONSTRAINT "MediaFile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DeviceMediaCleanupProtection" (
    "mediaId" TEXT NOT NULL,
    "operationId" TEXT NOT NULL,
    "contentVersion" TEXT NOT NULL,

    CONSTRAINT "DeviceMediaCleanupProtection_pkey" PRIMARY KEY ("mediaId","operationId")
);

-- CreateTable
CREATE TABLE "GalleryPurge" (
    "id" TEXT NOT NULL,
    "mediaId" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,
    "paths" TEXT[],
    "committed" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "GalleryPurge_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DeviceMediaReceipt" (
    "id" TEXT NOT NULL,
    "installationId" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "manifestKey" TEXT NOT NULL,
    "manifest" JSONB NOT NULL,
    "mediaId" TEXT,
    "movedToId" TEXT,
    "movedToGroupId" TEXT,
    "movedToVersion" TEXT,
    "creationKey" TEXT,
    "state" "DeviceMediaReceiptState" NOT NULL DEFAULT 'active',
    "lifecycleAt" TIMESTAMP(3),
    "lastVerifiedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "userId" TEXT NOT NULL,

    CONSTRAINT "DeviceMediaReceipt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DeviceMediaDeletionMarker" (
    "userId" TEXT NOT NULL,
    "manifestKey" TEXT NOT NULL,
    "manifest" JSONB NOT NULL,
    "purgedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DeviceMediaDeletionMarker_pkey" PRIMARY KEY ("userId", "manifestKey")
);

-- CreateTable
CREATE TABLE "DeviceMediaUploadSession" (
    "id" TEXT NOT NULL,
    "clientUploadId" TEXT NOT NULL,
    "installationId" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "manifestKey" TEXT NOT NULL,
    "manifest" JSONB NOT NULL,
    "capturedAt" TIMESTAMP(3),
    "albumId" TEXT,
    "personalGroupId" TEXT NOT NULL,
    "collisionMediaId" TEXT,
    "collisionVersion" TEXT,
    "collisionAction" TEXT,
    "replacementStemKey" TEXT,
    "replacementOriginals" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "replacementTargets" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "allowDeletionOverride" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'open',
    "mediaId" TEXT,
    "receiptId" TEXT,
    "placement" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "userId" TEXT NOT NULL,

    CONSTRAINT "DeviceMediaUploadSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DeviceMediaUploadComponent" (
    "id" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "role" TEXT NOT NULL,
    "filename" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "size" BIGINT NOT NULL,
    "modifiedAt" TIMESTAMP(3),
    "bytesReceived" BIGINT NOT NULL DEFAULT 0,
    "stagingPath" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "sessionId" TEXT NOT NULL,

    CONSTRAINT "DeviceMediaUploadComponent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Album" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "capturedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),
    "ownerId" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,
    "parentId" TEXT,

    CONSTRAINT "Album_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Group" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),
    "ownerId" TEXT NOT NULL,
    "personal" BOOLEAN DEFAULT false,
    "color" TEXT,

    CONSTRAINT "Group_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Backup" (
    "id" TEXT NOT NULL,
    "pairId" TEXT NOT NULL,
    "direction" "BackupDirection" NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "schedule" TEXT NOT NULL,
    "copyPhotos" BOOLEAN NOT NULL DEFAULT false,
    "copyFiles" BOOLEAN NOT NULL DEFAULT false,
    "copyNotes" BOOLEAN NOT NULL DEFAULT false,
    "sourceServerLabel" TEXT NOT NULL,
    "sourceServerBaseUrl" TEXT NOT NULL,
    "sourceServerKey" TEXT NOT NULL,
    "destinationServerLabel" TEXT NOT NULL,
    "destinationServerBaseUrl" TEXT NOT NULL,
    "destinationServerKey" TEXT NOT NULL,
    "pending" BOOLEAN NOT NULL DEFAULT true,
    "unlinked" BOOLEAN NOT NULL DEFAULT false,
    "publicKey" TEXT NOT NULL,
    "sealedKey" TEXT,
    "peerKey" TEXT,
    "daily" INTEGER NOT NULL DEFAULT 7,
    "weekly" INTEGER NOT NULL DEFAULT 4,
    "monthly" INTEGER NOT NULL DEFAULT 12,
    "runCount" INTEGER NOT NULL DEFAULT 0,
    "running" BOOLEAN NOT NULL DEFAULT false,
    "lastRunAt" TIMESTAMP(3),
    "lastStartedAt" TIMESTAMP(3),
    "lastFinishedAt" TIMESTAMP(3),
    "lastSuccessAt" TIMESTAMP(3),
    "lastError" TEXT,
    "nextRunAt" TIMESTAMP(3),
    "lastStats" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdById" TEXT NOT NULL,

    CONSTRAINT "Backup_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "BackupNonce" (
    "nonce" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "BackupNonce_pkey" PRIMARY KEY ("nonce")
);
CREATE INDEX "BackupNonce_expiresAt_idx" ON "BackupNonce"("expiresAt");

-- CreateTable
CREATE TABLE "GroupMember" (
    "groupId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "access" "GroupAccessLevel" NOT NULL DEFAULT 'read',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GroupMember_pkey" PRIMARY KEY ("groupId","userId")
);

-- CreateTable
CREATE TABLE "GroupInvite" (
    "id" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,
    "inviteeId" TEXT NOT NULL,
    "inviterId" TEXT NOT NULL,
    "access" "GroupAccessLevel" NOT NULL DEFAULT 'read',
    "status" "GroupInviteStatus" NOT NULL DEFAULT 'pending',
    "read" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GroupInvite_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TrashedFile" (
    "id" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,
    "originalPath" TEXT NOT NULL,
    "isDirectory" BOOLEAN NOT NULL,
    "deletedBy" TEXT NOT NULL,
    "deletedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TrashedFile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Note" (
    "id" TEXT NOT NULL,
    "title" TEXT,
    "content" TEXT NOT NULL,
    "color" TEXT,
    "pinned" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),
    "ownerId" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,

    CONSTRAINT "Note_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "_AlbumToMedia" (
    "A" TEXT NOT NULL,
    "B" TEXT NOT NULL,

    CONSTRAINT "_AlbumToMedia_AB_pkey" PRIMARY KEY ("A","B")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE UNIQUE INDEX "Notification_userId_key_key" ON "Notification"("userId", "key");

-- CreateIndex
CREATE INDEX "Notification_userId_createdAt_idx" ON "Notification"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "Session_userId_idx" ON "Session"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "Media_groupId_stemKey_key" ON "Media"("groupId", "stemKey");

-- CreateIndex
CREATE INDEX "Media_derivativeDueAt_idx" ON "Media"("derivativeDueAt");

-- CreateIndex
CREATE INDEX "Media_groupId_capturedAt_createdAt_idx" ON "Media"("groupId", "capturedAt", "createdAt");

-- CreateIndex
CREATE INDEX "Media_ownerId_createdAt_idx" ON "Media"("ownerId", "createdAt");

-- CreateIndex
CREATE INDEX "MediaFile_mediaId_idx" ON "MediaFile"("mediaId");

-- CreateIndex
CREATE INDEX "MediaFile_hash_idx" ON "MediaFile"("hash");

-- CreateIndex
CREATE UNIQUE INDEX "GalleryPurge_mediaId_key" ON "GalleryPurge"("mediaId");

-- CreateIndex
CREATE INDEX "DeviceMediaReceipt_userId_installationId_sourceId_assetId_idx" ON "DeviceMediaReceipt"("userId", "installationId", "sourceId", "assetId");

-- CreateIndex
CREATE INDEX "DeviceMediaReceipt_userId_manifestKey_idx" ON "DeviceMediaReceipt"("userId", "manifestKey");

-- CreateIndex
CREATE INDEX "DeviceMediaReceipt_mediaId_idx" ON "DeviceMediaReceipt"("mediaId");

-- CreateIndex
CREATE INDEX "DeviceMediaReceipt_movedToId_idx" ON "DeviceMediaReceipt"("movedToId");

-- CreateIndex
CREATE UNIQUE INDEX "DeviceMediaReceipt_userId_installationId_sourceId_assetId_m_key" ON "DeviceMediaReceipt"("userId", "installationId", "sourceId", "assetId", "manifestKey");

-- CreateIndex
CREATE UNIQUE INDEX "DeviceMediaUploadSession_userId_clientUploadId_key" ON "DeviceMediaUploadSession"("userId", "clientUploadId");

-- CreateIndex
CREATE UNIQUE INDEX "DeviceMediaUploadSession_replacement_key" ON "DeviceMediaUploadSession"("personalGroupId", "replacementStemKey");

-- CreateIndex
CREATE INDEX "DeviceMediaUploadSession_userId_status_updatedAt_idx" ON "DeviceMediaUploadSession"("userId", "status", "updatedAt");

-- CreateIndex
CREATE INDEX "DeviceMediaUploadSession_resume_idx" ON "DeviceMediaUploadSession"("userId", "installationId", "sourceId", "assetId", "manifestKey", "status");

-- CreateIndex
CREATE INDEX "DeviceMediaUploadSession_status_expiresAt_idx" ON "DeviceMediaUploadSession"("status", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "DeviceMediaUploadComponent_sessionId_position_key" ON "DeviceMediaUploadComponent"("sessionId", "position");

-- CreateIndex
CREATE UNIQUE INDEX "DeviceMediaUploadComponent_sessionId_role_sha256_key" ON "DeviceMediaUploadComponent"("sessionId", "role", "sha256");

-- CreateIndex
CREATE INDEX "Album_groupId_capturedAt_createdAt_idx" ON "Album"("groupId", "capturedAt", "createdAt");

-- CreateIndex
CREATE INDEX "Album_ownerId_createdAt_idx" ON "Album"("ownerId", "createdAt");

-- CreateIndex
CREATE INDEX "Album_parentId_capturedAt_createdAt_idx" ON "Album"("parentId", "capturedAt", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Backup_pairId_key" ON "Backup"("pairId");
CREATE UNIQUE INDEX "Backup_incoming_key" ON "Backup"("sourceServerKey") WHERE "direction" = 'incoming' AND "unlinked" = false;
CREATE UNIQUE INDEX "Backup_outgoing_key" ON "Backup"("sourceServerKey", "destinationServerKey") WHERE "direction" = 'outgoing';

-- CreateIndex
CREATE INDEX "Backup_direction_active_nextRunAt_idx" ON "Backup"("direction", "active", "nextRunAt");

-- CreateIndex
CREATE INDEX "Backup_createdById_direction_idx" ON "Backup"("createdById", "direction");

-- CreateIndex
CREATE INDEX "Media_groupId_deletedAt_id_idx" ON "Media"("groupId", "deletedAt", "id");

-- CreateIndex
CREATE INDEX "Media_deletedAt_id_idx" ON "Media"("deletedAt", "id") WHERE "deletedAt" IS NOT NULL;
CREATE INDEX "Album_groupId_deletedAt_id_idx" ON "Album"("groupId", "deletedAt", "id");

-- Gallery seeks within each permitted group. Empty albums fall back to their creation date.
CREATE INDEX "Media_gallery_idx" ON "Media" ("groupId", "capturedAt", "id" COLLATE "C")
    WHERE "deletedAt" IS NULL;
CREATE INDEX "Media_gallery_trash_idx" ON "Media" ("groupId", "capturedAt", "id" COLLATE "C")
    WHERE "deletedAt" IS NOT NULL;
CREATE INDEX "Album_gallery_idx" ON "Album" ("groupId", "parentId", COALESCE("capturedAt", "createdAt"), "id" COLLATE "C")
    WHERE "deletedAt" IS NULL;
CREATE INDEX "Note_groupId_deletedAt_id_idx" ON "Note"("groupId", "deletedAt", "id");
CREATE INDEX "TrashedFile_groupId_deletedAt_id_idx" ON "TrashedFile"("groupId", "deletedAt", "id");

-- CreateIndex
CREATE INDEX "Note_groupId_updatedAt_createdAt_idx" ON "Note"("groupId", "updatedAt", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "GroupInvite_groupId_inviteeId_key" ON "GroupInvite"("groupId", "inviteeId");

-- CreateIndex
CREATE INDEX "GroupInvite_inviteeId_status_idx" ON "GroupInvite"("inviteeId", "status");

-- CreateIndex
CREATE INDEX "Note_ownerId_updatedAt_createdAt_idx" ON "Note"("ownerId", "updatedAt", "createdAt");

-- CreateIndex
CREATE INDEX "_AlbumToMedia_B_index" ON "_AlbumToMedia"("B");

-- AddForeignKey
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Session" ADD CONSTRAINT "Session_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Media" ADD CONSTRAINT "Media_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Media" ADD CONSTRAINT "Media_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "Group"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MediaFile" ADD CONSTRAINT "MediaFile_mediaId_fkey" FOREIGN KEY ("mediaId") REFERENCES "Media"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeviceMediaCleanupProtection" ADD CONSTRAINT "DeviceMediaCleanupProtection_mediaId_fkey" FOREIGN KEY ("mediaId") REFERENCES "Media"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeviceMediaReceipt" ADD CONSTRAINT "DeviceMediaReceipt_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeviceMediaDeletionMarker" ADD CONSTRAINT "DeviceMediaDeletionMarker_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeviceMediaUploadSession" ADD CONSTRAINT "DeviceMediaUploadSession_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeviceMediaUploadComponent" ADD CONSTRAINT "DeviceMediaUploadComponent_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "DeviceMediaUploadSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Album" ADD CONSTRAINT "Album_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Album" ADD CONSTRAINT "Album_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "Group"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Album" ADD CONSTRAINT "Album_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "Album"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Group" ADD CONSTRAINT "Group_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Backup" ADD CONSTRAINT "Backup_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GroupMember" ADD CONSTRAINT "GroupMember_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "Group"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GroupMember" ADD CONSTRAINT "GroupMember_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GroupInvite" ADD CONSTRAINT "GroupInvite_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "Group"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GroupInvite" ADD CONSTRAINT "GroupInvite_inviteeId_fkey" FOREIGN KEY ("inviteeId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GroupInvite" ADD CONSTRAINT "GroupInvite_inviterId_fkey" FOREIGN KEY ("inviterId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TrashedFile" ADD CONSTRAINT "TrashedFile_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "Group"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Note" ADD CONSTRAINT "Note_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Note" ADD CONSTRAINT "Note_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "Group"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_AlbumToMedia" ADD CONSTRAINT "_AlbumToMedia_A_fkey" FOREIGN KEY ("A") REFERENCES "Album"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_AlbumToMedia" ADD CONSTRAINT "_AlbumToMedia_B_fkey" FOREIGN KEY ("B") REFERENCES "Media"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TYPE "ShareKind" AS ENUM ('file', 'folder', 'media', 'album');

CREATE TABLE "ShareLink" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "creatorId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "groupId" TEXT NOT NULL REFERENCES "Group"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "passwordHash" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "views" INTEGER NOT NULL DEFAULT 0,
    "revision" INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX "ShareLink_creatorId_createdAt_idx" ON "ShareLink"("creatorId", "createdAt");
CREATE INDEX "ShareLink_groupId_idx" ON "ShareLink"("groupId");

CREATE TABLE "ShareLinkItem" (
    "linkId" TEXT NOT NULL REFERENCES "ShareLink"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "position" INTEGER NOT NULL,
    "kind" "ShareKind" NOT NULL,
    "target" TEXT NOT NULL,
    "fileIdentity" TEXT,
    "name" TEXT NOT NULL,
    PRIMARY KEY ("linkId", "position")
);

INSERT INTO "InstanceSettings" ("id", "state", "updatedAt")
VALUES (1, 'unconfigured', CURRENT_TIMESTAMP);
