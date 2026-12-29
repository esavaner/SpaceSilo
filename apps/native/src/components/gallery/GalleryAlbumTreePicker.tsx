import { formatAlbumCounts } from '@/utils/gallery-actions';
import { tApiErr } from '@/i18n/translate';
import { compareDates, groupBy, type AlbumSummary } from '@repo/shared/common';
import {
  Button,
  EmptyState,
  ErrorMessage,
  FieldLabel,
  getFieldA11y,
  Icon,
  LoadingState,
  Text,
  theme,
  useThemeColors,
} from '@repo/shared/native';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { ScrollView, View } from 'react-native';
import styled from 'styled-components/native';

const IDENT_COLOR = theme.colors.text.assistive;

type GalleryAlbumTreePickerProps = {
  tree: ReturnType<typeof albumTree>;
  label?: string;
  required?: boolean;
  value?: string | null;
  onValueChange: (albumId: string | null) => void;
  rootOption?: {
    label: string;
    description: string;
  };
  error?: unknown;
  validationError?: string;
  loading?: boolean;
  disabled?: boolean;
  excludedAlbumIds?: readonly string[];
  emptyLabel?: string;
  maxHeight?: number;
  accessibilityContext?: string;
};

type AlbumTreeRow = {
  album?: AlbumSummary;
  path: string;
  depth: number;
  branchContinues: boolean[];
  hasNextSibling: boolean;
};

const MAX_VISIBLE_DEPTH = 4;

export function albumTree(albums: AlbumSummary[], disabled: readonly string[] = []) {
  const children = groupBy(albums, (album) => album.parentId ?? '');
  return { albums, children, disabledIds: withDescendants(children, disabled) };
}

function withDescendants(children: Map<string, AlbumSummary[]>, ids: readonly string[]) {
  const expanded = new Set(ids);
  // Set iteration visits newly added children and stops at already seen IDs, even in a cycle.
  for (const id of expanded) {
    for (const child of children.get(id) ?? []) expanded.add(child.id);
  }
  return expanded;
}

function buildAlbumRows(
  albums: AlbumSummary[],
  children: Map<string, AlbumSummary[]>,
  excluded: Set<string>,
  root?: GalleryAlbumTreePickerProps['rootOption']
) {
  const rows: AlbumTreeRow[] = [];
  if (root) rows.push({ path: root.label, depth: 0, branchContinues: [], hasNextSibling: false });
  const albumIds = new Set(albums.map((album) => album.id));
  const visited = new Set(excluded);
  const append = (siblings: AlbumSummary[], parent?: AlbumTreeRow) => {
    const visible = siblings.filter((album) => !visited.has(album.id));
    visible.sort((a, b) => compareDates(a, b) || a.name.localeCompare(b.name));
    const depth = parent ? parent.depth + 1 : Number(!!root);
    const branchContinues = parent?.depth ? [...parent.branchContinues, parent.hasNextSibling] : [];
    for (const [index, album] of visible.entries()) {
      if (visited.has(album.id)) continue;
      visited.add(album.id);
      const path = parent ? parent.path + ' / ' + album.name : album.name;
      const row = { album, path, depth, branchContinues, hasNextSibling: index < visible.length - 1 };
      rows.push(row);
      const nested = children.get(album.id);
      if (nested) append(nested, row);
    }
  };
  append(albums.filter((album) => !album.parentId || !albumIds.has(album.parentId)));
  // A cycle has no root. Show its members once.
  if (rows.length - Number(!!root) < albums.length) append(albums);
  return rows;
}

const Container = styled.View`
  width: 100%;
`;

const AlbumRows = styled.View`
  width: 100%;
  gap: ${theme.spacing[200]};
  padding: ${theme.spacing[150]} 0;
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

const RailLine = styled.View<{ $half?: boolean }>`
  position: absolute;
  left: 6px;
  top: 0;
  bottom: ${({ $half }) => ($half ? '50%' : '0px')};
  width: 1px;
  background-color: ${IDENT_COLOR};
`;

const ElbowHorizontal = styled.View`
  position: absolute;
  left: 6px;
  top: 50%;
  width: 8px;
  height: 1px;
  background-color: ${IDENT_COLOR};
`;

const AlbumDetails = styled.View`
  flex: 1;
  flex-direction: row;
  flex-wrap: wrap;
  align-items: center;
  column-gap: ${theme.spacing[200]};
  padding: ${theme.spacing[150]} 0;
  min-width: 0;
`;

const AlbumName = styled(Text.M)`
  flex-grow: 1;
  flex-shrink: 1;
  flex-basis: 110px;
  min-width: 0;
`;

const AlbumCounts = styled.View`
  flex-direction: row;
  align-items: center;
  gap: ${theme.spacing[100]};
  flex-wrap: wrap;
  max-width: 100%;
`;

const AlbumCount = styled.View`
  flex-direction: row;
  align-items: center;
  gap: ${theme.spacing[100]};
`;

export const GalleryAlbumTreePicker = ({
  tree: { albums, children, disabledIds },
  label,
  required,
  value,
  onValueChange,
  rootOption,
  error,
  validationError,
  loading = false,
  disabled = false,
  excludedAlbumIds = [],
  emptyLabel,
  maxHeight,
  accessibilityContext,
}: GalleryAlbumTreePickerProps) => {
  const { t } = useTranslation();
  const colors = useThemeColors();
  const { messages, describedBy, hasError, accessibilityHint } = getFieldA11y(useId(), {
    error: validationError,
    disabled,
  });
  if (error) return <ErrorMessage>{tApiErr(t, error, 'albums.loadFailed')}</ErrorMessage>;

  const selectionMode = value !== undefined;
  const excludedIds = withDescendants(children, excludedAlbumIds);
  const treeRows = buildAlbumRows(albums, children, excludedIds, rootOption);
  const maxVisibleDepth = rootOption ? MAX_VISIBLE_DEPTH + 1 : MAX_VISIBLE_DEPTH;
  const empty = !loading && treeRows.every(({ album }) => album && disabledIds.has(album.id));
  const rows =
    empty && emptyLabel ? (
      <EmptyState description={emptyLabel} />
    ) : (
      <AlbumRows
        role={selectionMode ? 'radiogroup' : undefined}
        accessibilityLabel={label}
        aria-required={required}
        aria-invalid={hasError || undefined}
        aria-describedby={describedBy}
        accessibilityHint={accessibilityHint}
      >
        {treeRows.map((row) => {
          const { depth, album, path, branchContinues, hasNextSibling } = row;
          const albumId = album?.id ?? null;
          const selected = selectionMode && value === albumId;
          const rowDisabled = album ? disabledIds.has(album.id) : false;
          const unavailable = disabled || loading || rowDisabled;
          const iconColor =
            selected && !unavailable ? colors.text.light : unavailable ? colors.text.disabled : undefined;
          const label = album?.name ?? path;
          const { subalbumCount = 0, photoCount = 0 } = album ?? {};
          const description = album ? formatAlbumCounts(t, album) : rootOption?.description;
          const descriptionColor = iconColor ?? colors.text.secondary;
          const accessibilityLabel = [accessibilityContext ?? label, path, description].filter(Boolean).join('. ');
          const visibleDepth = Math.min(depth, maxVisibleDepth);
          const hiddenDepth = depth - visibleDepth;

          return (
            <AlbumRow key={albumId ?? 'root'}>
              {visibleDepth > 0 ? (
                <TreeIndent $depth={visibleDepth}>
                  {Array.from({ length: visibleDepth }, (_, level) => {
                    const isElbow = level === visibleDepth - 1;

                    return (
                      <BranchLevel key={level}>
                        {isElbow ? (
                          <>
                            <RailLine $half={!hasNextSibling} />
                            <ElbowHorizontal />
                          </>
                        ) : branchContinues[level + hiddenDepth] ? (
                          <RailLine />
                        ) : null}
                      </BranchLevel>
                    );
                  })}
                </TreeIndent>
              ) : null}

              <Button
                variant={selected ? 'primary' : 'secondary'}
                onPress={() => {
                  if (unavailable) return;
                  onValueChange(albumId);
                }}
                disabled={unavailable}
                role={selectionMode ? 'radio' : 'button'}
                accessibilityRole={selectionMode ? 'radio' : 'button'}
                accessibilityLabel={accessibilityLabel}
                accessibilityHint={description}
                accessibilityState={{
                  ...(selectionMode && { checked: selected }),
                  disabled: unavailable,
                  busy: loading,
                }}
                aria-checked={selectionMode ? selected : undefined}
                style={{ flex: 1 }}
              >
                <Icon.Folder size={18} aria-hidden />
                <AlbumDetails>
                  <AlbumName color={iconColor ?? colors.text.default} numberOfLines={2}>
                    {label}
                  </AlbumName>
                  {!album ? (
                    <Text.Caption color={descriptionColor} style={{ width: '100%' }}>
                      {description}
                    </Text.Caption>
                  ) : subalbumCount > 0 || photoCount > 0 ? (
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
                {selected ? <Icon.Check size={18} aria-hidden /> : <View style={{ width: 18, height: 18 }} />}
              </Button>
            </AlbumRow>
          );
        })}
        {loading && <LoadingState label={t('albums.loading')} />}
      </AlbumRows>
    );
  return (
    <Container>
      {label ? <FieldLabel label={label} required={required} disabled={disabled} /> : null}
      {maxHeight ? (
        <ScrollView style={{ maxHeight }} keyboardShouldPersistTaps="handled" nestedScrollEnabled bounces={false}>
          {rows}
        </ScrollView>
      ) : (
        rows
      )}
      {messages}
    </Container>
  );
};
