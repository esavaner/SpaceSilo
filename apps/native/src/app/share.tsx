import { sharePasswordError } from '@/hooks/useValidators';
import { formInputActions } from '@/components/FormInput';
import { passwordLabels } from '@/i18n/control-labels';
import { Redirect } from 'expo-router';
import { useEffect, useState } from 'react';
import { Image, Platform, useWindowDimensions } from 'react-native';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';
import { PREVIEW_TRUNCATED_HEADER, type GuestItem, type GuestPage } from '@repo/shared/common';
import { guestApiBase } from '@/lib/share-url';
import {
  BrandMark,
  Button,
  EmptyState,
  Icon,
  ErrorMessage,
  ListRow,
  LoadingState,
  PasswordInput,
  Text,
  focusOutline,
  theme,
} from '@repo/shared/native';
import sharingIllustration from '@/assets/images/sharing.png';
import { FormActions, ItemDetails, Panel, Row, Section, SecondaryText, SectionHeader } from '@/components/layout';
import { galleryColumnCount } from '@/components/gallery/gallery-items';

const Screen = styled.ScrollView`
  flex: 1;
  background-color: ${theme.colors.surface.weak};
`;

const Content = styled.View`
  width: 100%;
  max-width: 860px;
  align-self: center;
  padding: ${theme.spacing[600]} ${theme.spacing[400]};
  gap: ${theme.spacing[400]};
`;

const Unlock = styled(Panel)`
  width: 100%;
  max-width: 420px;
  align-self: center;
  gap: ${theme.spacing[400]};
`;

const Grid = styled.View`
  flex-direction: row;
  flex-wrap: wrap;
  margin: -2px;
`;

const Tile = styled.Pressable`
  background-color: ${theme.colors.surface.medium};
  align-items: center;
  justify-content: center;
  aspect-ratio: 1;
  overflow: hidden;
  border-radius: ${theme.radius[100]};
  margin: 2px;
  cursor: pointer;
  ${focusOutline('-3px')}
`;

const Overlay = styled.View`
  position: absolute;
  bottom: ${theme.spacing[200]};
  right: ${theme.spacing[200]};
`;

const downloadUrl = (base: string, item: string, archive: boolean) =>
  base + (archive ? '/archive' : '/download') + '?item=' + encodeURIComponent(item);

function DownloadIcon({ base, entry }: { base: string; entry: GuestItem }) {
  const { t } = useTranslation();
  const label = t('sharing.downloadItem', { name: entry.name });
  return (
    <Button
      isIcon
      variant={entry.kind === 'media' ? 'secondary' : 'tertiary'}
      size={entry.kind === 'media' ? 'small' : 'medium'}
      accessibilityLabel={label}
      href={downloadUrl(base, entry.item, entry.preview === 'folder')}
      download
    >
      <Icon.Download size={18} aria-hidden />
    </Button>
  );
}

function GalleryTile({
  entry,
  base,
  open,
  columns,
}: {
  entry: GuestItem;
  base: string;
  open: () => void;
  columns: number;
}) {
  const { t } = useTranslation();
  const [failed, setFailed] = useState(false);
  return (
    <GridCell style={{ width: `${100 / columns}%` }}>
      <Tile accessibilityRole="button" accessibilityLabel={t('sharing.openItem', { name: entry.name })} onPress={open}>
        {failed ? (
          <Text.S numberOfLines={2}>{entry.name}</Text.S>
        ) : (
          <img
            crossOrigin="use-credentials"
            loading="lazy"
            alt={entry.name}
            title={entry.name}
            style={{ width: '100%', height: '100%', objectFit: 'cover' }}
            src={base + '/thumbnail?item=' + encodeURIComponent(entry.item)}
            onError={() => setFailed(true)}
          />
        )}
        {entry.preview === 'video' && (
          <PlayBadge>
            <Icon.Play size={16} aria-hidden />
          </PlayBadge>
        )}
      </Tile>
      <Overlay>
        <DownloadIcon base={base} entry={entry} />
      </Overlay>
    </GridCell>
  );
}

const GridCell = styled.View`
  position: relative;
`;

const PlayBadge = styled.View`
  position: absolute;
  top: ${theme.spacing[200]};
  left: ${theme.spacing[200]};
  padding: ${theme.spacing[100]};
  background-color: ${theme.colors.surface.weak};
  border-radius: ${theme.radius[100]};
`;

function Preview({ item, base }: { item: GuestItem; base: string }) {
  const { t } = useTranslation();
  const url = base + '/preview?item=' + encodeURIComponent(item.item);
  const [failed, setFailed] = useState(false);
  const [text, setText] = useState<string>();
  const [truncated, setTruncated] = useState(false);
  useEffect(() => {
    if (item.preview !== 'text') return;
    const controller = new AbortController();
    void fetch(url, { signal: controller.signal, credentials: 'include' })
      .then(async (response) => {
        if (!response.ok) throw new Error();
        setTruncated(response.headers.get(PREVIEW_TRUNCATED_HEADER) === 'true');
        setText(await response.text());
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [item.preview, url]);

  if (failed || item.preview === 'none') return <SecondaryText>{t('sharing.noPreview')}</SecondaryText>;
  if (item.preview === 'text')
    return text === undefined ? (
      <LoadingState label={t('loading')} />
    ) : (
      <>
        {truncated && <SecondaryText>{t('sharing.truncated')}</SecondaryText>}
        <Text selectable>{text}</Text>
      </>
    );
  const media = {
    crossOrigin: 'use-credentials',
    src: url,
    style: { width: '100%', maxHeight: '65vh', objectFit: 'contain' },
    onError: () => setFailed(true),
  } as const;
  if (item.preview === 'image') return <img {...media} alt={item.name} />;
  const Player = item.preview === 'video' ? 'video' : 'audio';
  return <Player {...media} controls controlsList="nodownload" />;
}

function SharedContent({ fragment }: { fragment: string }) {
  const { t } = useTranslation();
  const match = /^#([\da-f-]{36})\.([\w-]{43})$/.exec(fragment);
  const base = match && guestApiBase(match[1], window.location.search);
  const secret = match?.[2];
  const [password, setPassword] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const [locked, setLocked] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(true);
  const [page, setPage] = useState<GuestPage>();
  const [directory, setDirectory] = useState('');
  const [selected, setSelected] = useState<GuestItem>();

  async function load(item = '', more = false, unlock?: string, signal?: AbortSignal) {
    if (!secret || !base) {
      setBusy(false);
      setError('api.share.unavailable');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const response =
        unlock !== undefined
          ? await fetch(base + '/open', {
              method: 'POST',
              credentials: 'include',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ secret, password: unlock || undefined }),
              signal,
            })
          : await fetch(base + '?item=' + encodeURIComponent(item) + '&skip=' + (more ? page?.items.length : 0), {
              credentials: 'include',
              signal,
            });
      if (response.status === 401 && unlock !== undefined) {
        setLocked(true);
        if (unlock) setError('sharing.wrongPassword');
        return;
      }
      if (!response.ok) {
        setPage(undefined);
        setError(
          response.status === 429
            ? 'api.rateLimit'
            : response.status === 401
              ? 'sharing.grantExpired'
              : response.status === 404
                ? 'api.share.unavailable'
                : 'sharing.loadFailed'
        );
        return;
      }
      const result: GuestPage = await response.json();
      setPage(more && page ? { ...result, items: [...page.items, ...result.items] } : result);
      setDirectory(item);
      setSelected(result.collection ? undefined : result.items[0]);
      setLocked(false);
      setSubmitted(false);
      setPassword('');
    } catch {
      if (!signal?.aborted) setError('sharing.loadFailed');
    } finally {
      if (!signal?.aborted) setBusy(false);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    void load('', false, '', controller.signal);
    return () => controller.abort();
  }, [secret]);

  const passwordError = !password ? 'form.passwordRequired' : sharePasswordError(password);
  const submit = () => {
    setSubmitted(true);
    if (!busy && !passwordError) void load('', false, password);
  };
  const inPreview = page?.collection && selected;
  const { width, height } = useWindowDimensions();
  const columns = Math.min(5, galleryColumnCount(width));
  const media = page?.items.filter((entry) => entry.kind === 'media') ?? [];
  return (
    <Content>
      <Row>
        <BrandMark size={28} />
        <Text.H3>{t('nav.app')}</Text.H3>
      </Row>
      {locked ? (
        <Unlock>
          {height >= 520 && (
            <Image
              source={sharingIllustration}
              resizeMode="contain"
              alt=""
              accessible={false}
              style={{ width: '100%', height: 128 }}
            />
          )}
          <Text.H3 center>{t('sharing.protected')}</Text.H3>
          <PasswordInput
            label={t('form.password')}
            value={password}
            required
            disabled={busy}
            onChangeText={(value) => {
              setPassword(value);
              if (error === 'sharing.wrongPassword') setError('');
            }}
            {...formInputActions(submit)}
            {...passwordLabels(t)}
            error={
              submitted && passwordError ? t(passwordError) : error === 'sharing.wrongPassword' ? t(error) : undefined
            }
          />
          {error && error !== 'sharing.wrongPassword' ? <ErrorMessage>{t(error)}</ErrorMessage> : null}
          <FormActions>
            <Button loading={busy} onPress={submit}>
              {t('continue')}
            </Button>
          </FormActions>
        </Unlock>
      ) : error ? (
        <Unlock>
          <ErrorMessage>{t(error)}</ErrorMessage>
          {secret && (
            <FormActions>
              <Button onPress={() => void load('', false, '')}>{t('retry')}</Button>
            </FormActions>
          )}
        </Unlock>
      ) : page && base ? (
        <Section>
          {(directory || inPreview) && (
            <Row>
              <Button
                variant="tertiary"
                size="small"
                disabled={busy}
                onPress={() =>
                  inPreview ? setSelected(undefined) : void load(directory.split('/').slice(0, -1).join('/'))
                }
              >
                <Icon.ArrowLeft size={16} aria-hidden />
                {t('back')}
              </Button>
            </Row>
          )}
          <SectionHeader>
            <ItemDetails>
              <Text.H2>{selected?.name ?? page.name ?? t('sharing.selection')}</Text.H2>
            </ItemDetails>
            {page.items.length > 0 && (
              <Button href={downloadUrl(base, selected?.item ?? directory, !selected)} download>
                <Icon.Download size={18} aria-hidden />
                {t(selected ? 'download' : 'sharing.downloadAll')}
              </Button>
            )}
          </SectionHeader>
          {selected ? (
            <Panel>
              <Preview key={selected.item} item={selected} base={base} />
            </Panel>
          ) : (
            <>
              {!page.items.length && <EmptyState title={t('sharing.emptyFolder')} />}
              {page.items
                .filter((entry) => entry.kind !== 'media')
                .map((entry) => {
                  const folder = entry.preview === 'folder';
                  const EntryIcon = folder ? Icon.Folder : entry.preview === 'image' ? Icon.Image : Icon.FileText;
                  return (
                    <Row key={entry.item}>
                      <ItemDetails>
                        <ListRow
                          title={entry.name}
                          leading={<EntryIcon size={20} aria-hidden />}
                          trailing={<Icon.ChevronRight size={16} aria-hidden />}
                          disabled={busy}
                          accessibilityLabel={t('sharing.openItem', { name: entry.name })}
                          onPress={() => (folder ? void load(entry.item) : setSelected(entry))}
                        />
                      </ItemDetails>
                      <DownloadIcon base={base} entry={entry} />
                    </Row>
                  );
                })}
              {media.length > 0 && (
                <Grid>
                  {media.map((entry) => (
                    <GalleryTile
                      key={entry.item}
                      entry={entry}
                      base={base}
                      columns={columns}
                      open={() => setSelected(entry)}
                    />
                  ))}
                </Grid>
              )}
              {page.hasMore && (
                <Button variant="secondary" loading={busy} onPress={() => void load(directory, true)}>
                  {t('sharing.more')}
                </Button>
              )}
            </>
          )}
        </Section>
      ) : (
        <LoadingState label={t('loading')} />
      )}
    </Content>
  );
}

export default function GuestShare() {
  const [fragment, setFragment] = useState(() => (Platform.OS === 'web' ? window.location.hash : ''));
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const change = () => setFragment(window.location.hash);
    window.addEventListener('hashchange', change);
    return () => window.removeEventListener('hashchange', change);
  }, []);
  if (Platform.OS !== 'web') return <Redirect href="/" />;
  return (
    <Screen keyboardShouldPersistTaps="handled">
      <SharedContent key={fragment} fragment={fragment} />
    </Screen>
  );
}
