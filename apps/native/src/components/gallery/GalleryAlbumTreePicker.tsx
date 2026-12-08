import { type AlbumResponse } from '@repo/shared/common';
import { Button, Icon, Text, theme, useThemeColors } from '@repo/shared/native';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';

export type GalleryAlbumTreePickerProps = {
  albums: AlbumResponse[];
  value?: string | null;
  onValueChange: (albumId: string | null) => void;
  rootOption?: {
    label: string;
    description: string;
  };
  loading?: boolean;
  disabled?: boolean;
  disabledAlbumIds?: readonly string[];
  excludedAlbumIds?: readonly string[];
  emptyLabel?: string;
  maxHeight?: number;
  accessibilityContext?: string;
};

type AlbumTreeRow = {
  album: AlbumResponse;
  depth: number;
  ancestors: AlbumResponse[];
  branchContinues: readonly boolean[];
  hasNextSibling: boolean;
};

const MAX_VISIBLE_DEPTH = 4;

export const getAlbumAndDescendantIds = (albums: AlbumResponse[], albumIds: readonly string[]) => {
  const albumsByParent = new Map<string, AlbumResponse[]>();
  const expandedIds = new Set(albumIds);
  const queue = [...albumIds];

  for (const album of albums) {
    if (!album.parentId) {
      continue;
    }

    const siblings = albumsByParent.get(album.parentId) ?? [];
    siblings.push(album);
    albumsByParent.set(album.parentId, siblings);
  }

  for (let index = 0; index < queue.length; index += 1) {
    for (const child of albumsByParent.get(queue[index]) ?? []) {
      if (!expandedIds.has(child.id)) {
        expandedIds.add(child.id);
        queue.push(child.id);
      }
    }
  }

  return expandedIds;
};

const compareAlbums = (left: AlbumResponse, right: AlbumResponse) => {
  const leftDate = new Date(left.capturedAt ?? left.createdAt).getTime();
  const rightDate = new Date(right.capturedAt ?? right.createdAt).getTime();
  const dateDifference = rightDate - leftDate;

  if (Number.isFinite(dateDifference) && dateDifference !== 0) {
    return dateDifference;
  }

  return left.name.localeCompare(right.name);
};

const buildAlbumRows = (albums: AlbumResponse[], excludedAlbumIds: readonly string[]) => {
  const rows: AlbumTreeRow[] = [];
  const visited = new Set<string>();
  const albumsById = new Map(albums.map((album) => [album.id, album]));
  const albumsByParent = new Map<string | null, AlbumResponse[]>();

  for (const album of albums) {
    const parentId = album.parentId ?? null;
    const siblings = albumsByParent.get(parentId) ?? [];
    siblings.push(album);
    albumsByParent.set(parentId, siblings);
  }

  for (const siblings of albumsByParent.values()) {
    siblings.sort(compareAlbums);
  }

  const excluded = getAlbumAndDescendantIds(albums, excludedAlbumIds);

  const appendAlbum = (
    album: AlbumResponse,
    depth: number,
    ancestors: AlbumResponse[],
    branchContinues: readonly boolean[],
    siblingIndex: number,
    siblingCount: number
  ) => {
    if (visited.has(album.id) || excluded.has(album.id)) {
      return;
    }

    visited.add(album.id);
    rows.push({
      album,
      depth,
      ancestors,
      branchContinues,
      hasNextSibling: siblingIndex < siblingCount - 1,
    });

    const children = (albumsByParent.get(album.id) ?? []).filter(
      (child) => !visited.has(child.id) && !excluded.has(child.id)
    );
    const childBranchContinues = depth === 0 ? branchContinues : [...branchContinues, siblingIndex < siblingCount - 1];

    children.forEach((child, index) => {
      appendAlbum(child, depth + 1, [...ancestors, album], childBranchContinues, index, children.length);
    });
  };

  const roots = albums
    .filter((album) => !excluded.has(album.id) && (album.parentId == null || !albumsById.has(album.parentId)))
    .sort(compareAlbums);

  roots.forEach((album, index) => {
    appendAlbum(album, 0, [], [], index, roots.length);
  });

  albums
    .filter((album) => !excluded.has(album.id) && !visited.has(album.id))
    .sort(compareAlbums)
    .forEach((album, index, leftovers) => {
      appendAlbum(album, 0, [], [], index, leftovers.length);
    });

  return rows;
};

const Container = styled.View`
  width: 100%;
`;

const AlbumList = styled.ScrollView<{ $maxHeight: number }>`
  max-height: ${({ $maxHeight }) => `${$maxHeight}px`};
`;

const AlbumRows = styled.View`
  width: 100%;
  gap: ${theme.spacing[200]};
`;

const AlbumRow = styled.View`
  width: 100%;
  flex-direction: row;
  align-items: stretch;
`;

const TreeIndent = styled.View<{ $depth: number }>`
  width: ${({ $depth }) => `${$depth * 14}px`};
  flex-direction: row;
  align-self: stretch;
  flex-shrink: 0;
`;

const BranchLevel = styled.View`
  width: 14px;
  align-self: stretch;
  position: relative;
  flex-shrink: 0;
`;

const RailLine = styled.View`
  position: absolute;
  left: 6px;
  top: 0;
  bottom: 0;
  width: 1px;
  background-color: ${theme.colors.border.default};
`;

const ElbowVertical = styled.View`
  position: absolute;
  left: 6px;
  top: 0;
  bottom: 50%;
  width: 1px;
  background-color: ${theme.colors.border.default};
`;

const ElbowHorizontal = styled.View`
  position: absolute;
  left: 6px;
  top: 50%;
  width: 8px;
  height: 1px;
  background-color: ${theme.colors.border.default};
`;

const AlbumButton = styled(Button)`
  flex: 1;
  min-width: 0;
  align-self: stretch;
  justify-content: flex-start;
  padding: ${theme.spacing[300]};
`;

const AlbumDetails = styled.View`
  flex: 1;
  flex-direction: row;
  align-items: center;
  gap: ${theme.spacing[200]};
  min-width: 0;
`;

const AlbumName = styled(Text.M)`
  flex: 1;
  min-width: 0;
`;

const AlbumCounts = styled.View`
  flex-direction: row;
  align-items: center;
  gap: ${theme.spacing[100]};
  margin-left: auto;
  flex-shrink: 0;
`;

const AlbumCount = styled.View`
  flex-direction: row;
  align-items: center;
  gap: ${theme.spacing[100]};
`;

const StateText = styled(Text.S)`
  color: ${theme.colors.text.secondary};
`;

export const GalleryAlbumTreePicker = ({
  albums,
  value,
  onValueChange,
  rootOption,
  loading = false,
  disabled = false,
  disabledAlbumIds = [],
  excludedAlbumIds = [],
  emptyLabel,
  maxHeight = 320,
  accessibilityContext,
}: GalleryAlbumTreePickerProps) => {
  const { t } = useTranslation();
  const colors = useThemeColors();
  const selectionMode = value !== undefined;
  const disabledIds = getAlbumAndDescendantIds(albums, disabledAlbumIds);
  const albumRows = buildAlbumRows(albums, excludedAlbumIds);

  const formatCount = (count: number, label: 'album' | 'photo') => {
    const nounKey = label === 'album' ? 'albums' : 'photos';
    return `${count} ${t(`common.nouns.${nounKey}`)}`;
  };

  const describeAlbum = (album: AlbumResponse) => {
    const subalbumCount = album.subalbumCount ?? album.subalbumIds?.length ?? 0;
    const photoCount = album.photoCount ?? album.photoIds?.length ?? 0;
    const description = [
      subalbumCount && formatCount(subalbumCount, 'album'),
      photoCount && formatCount(photoCount, 'photo'),
    ]
      .filter(Boolean)
      .join(' / ');

    return { description: description || '', subalbumCount, photoCount };
  };

  const listMaxHeight = Math.max(0, maxHeight);

  return (
    <Container>
      <AlbumList $maxHeight={listMaxHeight} keyboardShouldPersistTaps="handled" nestedScrollEnabled bounces={false}>
        <AlbumRows role={selectionMode ? 'radiogroup' : undefined}>
          {rootOption ? (
            <AlbumRow>
              {(() => {
                const selected = selectionMode && value === null;
                const unavailable = disabled || loading;
                const iconColor =
                  selected && !unavailable
                    ? colors.text.inverted
                    : unavailable
                      ? colors.text.disabled
                      : colors.text.default;
                const accessibilityLabel = [accessibilityContext, rootOption.label, rootOption.description]
                  .filter(Boolean)
                  .join('. ');

                return (
                  <AlbumButton
                    variant={selected ? 'primary' : 'secondary'}
                    onPress={() => {
                      if (unavailable) return;
                      onValueChange(null);
                    }}
                    disabled={unavailable}
                    role={selectionMode ? 'radio' : 'button'}
                    accessibilityRole={selectionMode ? 'radio' : 'button'}
                    accessibilityLabel={accessibilityLabel}
                    accessibilityHint={rootOption.description}
                    accessibilityState={
                      selectionMode
                        ? { checked: selected, disabled: unavailable, busy: loading }
                        : { disabled: unavailable, busy: loading }
                    }
                    aria-checked={selectionMode ? selected : undefined}
                  >
                    <Icon.Folder color={iconColor} size={18} />
                    <AlbumDetails>
                      <Text.M
                        color={
                          selected && !unavailable
                            ? colors.text.inverted
                            : unavailable
                              ? colors.text.disabled
                              : colors.text.default
                        }
                        numberOfLines={1}
                      >
                        {rootOption.label}
                      </Text.M>
                      <Text.Caption
                        color={
                          selected && !unavailable
                            ? colors.text.inverted
                            : unavailable
                              ? colors.text.disabled
                              : colors.text.secondary
                        }
                        numberOfLines={2}
                      >
                        {rootOption.description}
                      </Text.Caption>
                    </AlbumDetails>
                    {selected ? <Icon.Check color={iconColor} size={18} /> : null}
                  </AlbumButton>
                );
              })()}
            </AlbumRow>
          ) : null}

          {loading ? <StateText>{t('gallery.albumModal.loadingAlbums')}</StateText> : null}

          {!loading && albumRows.length === 0 ? (
            <StateText>{emptyLabel ?? t('gallery.albumModal.emptyState')}</StateText>
          ) : null}

          {albumRows.map((row) => {
            const { album, depth, ancestors, branchContinues, hasNextSibling } = row;
            const selected = selectionMode && value === album.id;
            const rowDisabled = disabledIds.has(album.id);
            const unavailable = disabled || loading || rowDisabled;
            const iconColor =
              selected && !unavailable
                ? colors.text.inverted
                : unavailable
                  ? colors.text.disabled
                  : colors.text.default;
            const fullPath = [...ancestors, album].map((ancestor) => ancestor.name).join(' / ');
            const { description, subalbumCount, photoCount } = describeAlbum(album);
            const descriptionColor =
              selected && !unavailable
                ? colors.text.inverted
                : unavailable
                  ? colors.text.disabled
                  : colors.text.secondary;
            const accessibilityLabel = [accessibilityContext, fullPath, description].filter(Boolean).join('. ');
            const visibleDepth = Math.min(depth, MAX_VISIBLE_DEPTH);

            return (
              <AlbumRow key={album.id}>
                {visibleDepth > 0 ? (
                  <TreeIndent $depth={visibleDepth}>
                    {Array.from({ length: visibleDepth }, (_, level) => {
                      const isElbow = level === visibleDepth - 1;

                      return (
                        <BranchLevel key={level}>
                          {isElbow ? (
                            <>
                              {hasNextSibling ? <RailLine /> : <ElbowVertical />}
                              <ElbowHorizontal />
                            </>
                          ) : branchContinues[level] ? (
                            <RailLine />
                          ) : null}
                        </BranchLevel>
                      );
                    })}
                  </TreeIndent>
                ) : null}

                <AlbumButton
                  variant={selected ? 'primary' : 'secondary'}
                  onPress={() => {
                    if (unavailable) return;
                    onValueChange(album.id);
                  }}
                  disabled={unavailable}
                  role={selectionMode ? 'radio' : 'button'}
                  accessibilityRole={selectionMode ? 'radio' : 'button'}
                  accessibilityLabel={accessibilityLabel}
                  accessibilityHint={description}
                  accessibilityState={
                    selectionMode
                      ? { checked: selected, disabled: unavailable, busy: loading }
                      : { disabled: unavailable, busy: loading }
                  }
                  aria-checked={selectionMode ? selected : undefined}
                >
                  <Icon.Folder color={iconColor} size={18} />
                  <AlbumDetails>
                    <AlbumName
                      color={
                        selected && !unavailable
                          ? colors.text.inverted
                          : unavailable
                            ? colors.text.disabled
                            : colors.text.default
                      }
                      numberOfLines={1}
                    >
                      {album.name}
                    </AlbumName>
                    {subalbumCount > 0 || photoCount > 0 ? (
                      <AlbumCounts>
                        {subalbumCount > 0 && (
                          <AlbumCount>
                            <Icon.Folder color={descriptionColor} size={14} aria-hidden />
                            <Text.Caption color={descriptionColor}>{subalbumCount}</Text.Caption>
                          </AlbumCount>
                        )}
                        {subalbumCount > 0 && photoCount > 0 && <Text.Caption color={descriptionColor}>/</Text.Caption>}
                        {photoCount > 0 && (
                          <AlbumCount>
                            <Icon.FileText color={descriptionColor} size={14} aria-hidden />
                            <Text.Caption color={descriptionColor}>{photoCount}</Text.Caption>
                          </AlbumCount>
                        )}
                      </AlbumCounts>
                    ) : null}
                  </AlbumDetails>
                  {selected ? <Icon.Check color={iconColor} size={18} /> : null}
                </AlbumButton>
              </AlbumRow>
            );
          })}
        </AlbumRows>
      </AlbumList>
    </Container>
  );
};
