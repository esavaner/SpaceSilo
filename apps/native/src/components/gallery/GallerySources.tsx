import { Button, Icon, Modal, ModalButtons, Text, theme, useModal, type LucideIcon } from '@repo/shared/native';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FlatList, Platform, ScrollView } from 'react-native';
import styled from 'styled-components/native';
import { canEditGroup } from '@/hooks/useGroupList';
import { formatSelectionCount } from '@/utils/gallery-actions';
import { CompactStack, Row, SecondaryText, TitleDetails, WrappingRow } from '../layout';
import { useGalleryThumbnail } from '@/components/gallery/GalleryBrowserGrid';
import type { GallerySource, SelectedSource } from './gallery-sources';
import { SourceMark } from './SourceMark';

const Bar = styled(Row)`
  padding: 0 ${theme.spacing[300]} ${theme.spacing[150]};
  min-height: ${theme.spacing[1000]};
`;

const Entry = styled(Row)<{ $muted: boolean }>`
  margin-right: ${theme.spacing[400]};
  opacity: ${({ $muted }) => ($muted ? 0.6 : 1)};
`;

const SourceSection = styled(CompactStack)<{ $spaced: boolean }>`
  padding-top: ${({ $spaced }) => ($spaced ? theme.spacing[300] : 0)};
`;

const Preview = styled.View`
  width: 58px;
  height: 58px;
  margin-right: ${theme.spacing[100]};
  border-radius: ${theme.radius[100]};
  background-color: ${theme.colors.surface.medium};
  overflow: hidden;
`;

function SelectionThumbnail({ item }: { item: SelectedSource['items'][number] }) {
  const { image } = useGalleryThumbnail(item, true);
  return (
    <Preview accessible accessibilityLabel={item.name} accessibilityRole="image">
      {image}
    </Preview>
  );
}

// Put the sources that limit actions first, even when they were selected last.
function reviewOrder(source: SelectedSource) {
  if (!source.group || !canEditGroup(source.group)) return 0;
  if (source.incomplete.length) return 1;
  if (source.albums.length) return 2;
  return 3;
}

function Previews({ items }: { items: SelectedSource['items'] }) {
  return (
    <FlatList
      horizontal
      data={items}
      initialNumToRender={8}
      windowSize={3}
      keyExtractor={(item) => item.id}
      renderItem={({ item }) => <SelectionThumbnail item={item} />}
    />
  );
}

function SelectionNames({ items }: { items: SelectedSource['items'] }) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  return (
    <>
      {items.length > 3 && (
        <Button
          size="small"
          variant="tertiary"
          accessibilityState={{ expanded }}
          onPress={() => setExpanded(!expanded)}
        >
          {t('details')}
          {expanded ? <Icon.ChevronUp size={16} aria-hidden /> : <Icon.ChevronDown size={16} aria-hidden />}
        </Button>
      )}
      {(items.length <= 3 || expanded) && (
        <SecondaryText>{items.map((item) => item.name ?? item.id).join(', ')}</SecondaryText>
      )}
    </>
  );
}

function SourceName({ source, count }: { source: GallerySource; count?: number }) {
  const { group, label, mark } = source;
  return (
    <Row>
      {!!mark && <SourceMark mark={mark} color={group?.personal ? undefined : group?.color} />}
      <Text.S weight={600} style={{ flexShrink: 1 }}>
        {count && `${count} × `}
        {label}
      </Text.S>
    </Row>
  );
}

export function GallerySourceBar({
  visible,
  selected,
  restricted,
  onReview,
}: {
  visible: GallerySource[];
  selected: SelectedSource[];
  restricted: boolean;
  onReview: () => void;
}) {
  const { t } = useTranslation();
  const selecting = selected.length > 0;
  const counts = new Map(selected.map((source) => [source.key, source.items.length]));
  const entries = selecting ? [...selected, ...visible.filter((source) => !counts.has(source.key))] : visible;
  return (
    <Bar>
      <ScrollView
        key={selecting ? 'selection' : 'browse'}
        horizontal
        focusable={Platform.isTV ? false : undefined}
        style={{ flex: 1 }}
      >
        {entries.map((source) => (
          <Entry key={source.key} $muted={selecting && !counts.has(source.key)}>
            <SourceName source={source} count={counts.get(source.key)} />
            {source.group && !canEditGroup(source.group) && <SecondaryText>{t('files.access.read')}</SecondaryText>}
          </Entry>
        ))}
      </ScrollView>
      {selecting && (
        <Button size="small" variant="secondary" onPress={onReview} accessibilityLabel={t('gallery.review.title')}>
          {restricted ? <Icon.TriangleExclamationPoint size={16} aria-hidden /> : <Icon.Info size={16} aria-hidden />}
          {t('gallery.review.open')}
        </Button>
      )}
    </Bar>
  );
}

export function GallerySelectionReview({
  selected,
  archiveAction,
  onDeselect,
}: {
  selected: SelectedSource[];
  archiveAction?: { label: string; icon: LucideIcon; onPress: () => void };
  onDeselect: (items: SelectedSource['items']) => void;
}) {
  const { t } = useTranslation();
  const { closeModal } = useModal();
  const deselect = (items: SelectedSource['items']) => {
    onDeselect(items);
    closeModal();
  };
  const mixed = selected.length > 1;
  const hasAlbums = selected.some((source) => source.albums.length);
  const ordered = [...selected].sort((a, b) => reviewOrder(a) - reviewOrder(b));
  return (
    <Modal closeLabel={t('close')} title={t('gallery.review.title')} size="wide">
      {mixed && <SecondaryText>{t(hasAlbums ? 'gallery.review.mixedAlbums' : 'gallery.review.mixed')}</SecondaryText>}
      {ordered.map((source, index) => {
        const { key, group, items, photos, albums, incomplete } = source;
        const access = group ? t(`files.access.${group.access}`) : t('gallery.review.unknown');
        return (
          <SourceSection key={key} $spaced={index > 0}>
            <WrappingRow>
              <TitleDetails style={{ flexBasis: 185 }}>
                <SourceName source={source} />
                <SecondaryText>
                  {formatSelectionCount(t, items.length - albums.length, albums.length)} ·{' '}
                  <Text.S weight={group && canEditGroup(group) ? 400 : 700} color={theme.colors.text.secondary}>
                    {access}
                  </Text.S>
                </SecondaryText>
              </TitleDetails>
              {mixed && (
                <Row>
                  <Button
                    size="small"
                    variant="secondary"
                    accessibilityLabel={t('gallery.review.keepSource', { source: source.label })}
                    onPress={() => deselect(selected.flatMap((other) => (other === source ? [] : other.items)))}
                  >
                    {t('gallery.review.keepOnly')}
                  </Button>
                  <Button
                    size="small"
                    isIcon
                    variant="tertiary"
                    hitSlop={4}
                    title={t('gallery.review.deselectSource', { source: source.label })}
                    accessibilityLabel={t('gallery.review.deselectSource', { source: source.label })}
                    onPress={() => deselect(items)}
                  >
                    <Icon.X size={18} aria-hidden />
                  </Button>
                </Row>
              )}
            </WrappingRow>
            {photos.length > 0 && <Previews items={photos} />}
            {[
              { problem: t('gallery.review.albumHelp'), affected: albums },
              { problem: t('gallery.review.incompleteHelp'), affected: incomplete },
            ].map(
              ({ problem, affected }) =>
                affected.length > 0 && (
                  <CompactStack key={problem}>
                    <WrappingRow>
                      <TitleDetails style={{ flexBasis: 185 }}>
                        <Text.S weight={600}>{problem}</Text.S>
                        <SelectionNames items={affected} />
                      </TitleDetails>
                      {affected.length < items.length && (
                        <Button size="small" variant="tertiary" onPress={() => deselect(affected)}>
                          {t('gallery.review.deselect')}
                        </Button>
                      )}
                    </WrappingRow>
                    <Previews items={affected} />
                  </CompactStack>
                )
            )}
          </SourceSection>
        );
      })}
      {archiveAction && (
        <ModalButtons>
          <Button
            onPress={() => {
              closeModal();
              archiveAction.onPress();
            }}
          >
            <archiveAction.icon size={18} aria-hidden />
            {archiveAction.label}
          </Button>
        </ModalButtons>
      )}
    </Modal>
  );
}
